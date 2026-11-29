import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateReadOnlySql, ReadOnlyViolationError } from './guard.js';

export class TableNotFoundError extends Error {
  constructor(tableName) {
    super(`Table or view not found: ${tableName}`);
    this.name = 'TableNotFoundError';
    this.code = 'SQLPEEK_TABLE_NOT_FOUND';
  }
}

export function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function normalizeCellValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'bigint') {
    const asNum = Number(val);
    return Number.isSafeInteger(asNum) ? asNum : val.toString();
  }
  if (val instanceof Uint8Array) {
    const previewHex = Buffer.from(val.subarray(0, 16)).toString('hex');
    const suffix = val.byteLength > 16 ? '...' : '';
    return `<BLOB ${val.byteLength}B 0x${previewHex}${suffix}>`;
  }
  return val;
}

export function normalizeRow(rawRow) {
  const out = {};
  for (const key of Object.keys(rawRow)) {
    out[key] = normalizeCellValue(rawRow[key]);
  }
  return out;
}

export function openReadOnlyDatabase(dbFile) {
  if (!dbFile) {
    throw new Error('Database file path is required');
  }
  const absPath = path.resolve(dbFile);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Database file does not exist: ${absPath}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`Database path is not a regular file: ${absPath}`);
  }
  return {
    absPath,
    db: new DatabaseSync(absPath, { readOnly: true })
  };
}

function getSidecarSize(filePath) {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

function isForeignKeyCoveredByIndex(fkColumns, tableColumns, tableIndexes) {
  if (fkColumns.length === 0) return true;

  if (fkColumns.length === 1) {
    const pkCols = tableColumns.filter((c) => c.pk > 0);
    if (
      pkCols.length === 1 &&
      pkCols[0].name.toLowerCase() === fkColumns[0].toLowerCase()
    ) {
      return true;
    }
  }

  const fkLower = fkColumns.map((c) => c.toLowerCase());
  for (const idx of tableIndexes) {
    if (idx.partial) continue;
    if (idx.columns.length < fkLower.length) continue;
    const prefix = idx.columns.slice(0, fkLower.length).map((c) => c.toLowerCase());
    const allPresent = fkLower.every((col) => prefix.includes(col));
    if (allPresent) return true;
  }
  return false;
}

export function inspectDatabase(dbFile) {
  const { absPath, db } = openReadOnlyDatabase(dbFile);
  try {
    const fileBytes = fs.statSync(absPath).size;
    const walBytes = getSidecarSize(`${absPath}-wal`);
    const shmBytes = getSidecarSize(`${absPath}-shm`);

    const versionRow = db.prepare('SELECT sqlite_version() AS version').get();
    const journalRow = db.prepare('PRAGMA journal_mode').get();
    const pageSizeRow = db.prepare('PRAGMA page_size').get();
    const pageCountRow = db.prepare('PRAGMA page_count').get();
    const encodingRow = db.prepare('PRAGMA encoding').get();
    const fkEnabledRow = db.prepare('PRAGMA foreign_keys').get();

    const masterObjects = db
      .prepare(
        `SELECT type, name, tbl_name AS tableName, sql
         FROM sqlite_master
         WHERE name NOT LIKE 'sqlite_%'
         ORDER BY type, name`
      )
      .all()
      .map(normalizeRow);

    const tableRows = masterObjects.filter((o) => o.type === 'table');
    const viewRows = masterObjects.filter((o) => o.type === 'view');
    const masterIndexSqlMap = new Map(
      masterObjects.filter((o) => o.type === 'index').map((o) => [o.name, o.sql])
    );

    const tables = [];
    const allIndexes = [];
    const allForeignKeys = [];
    const unindexedForeignKeys = [];

    for (const tbl of tableRows) {
      const qTable = quoteIdent(tbl.name);
      const countRow = db.prepare(`SELECT COUNT(*) AS count FROM ${qTable}`).get();
      const rowCount = Number(normalizeCellValue(countRow.count));

      const columns = db
        .prepare(`PRAGMA table_info(${qTable})`)
        .all()
        .map((col) => ({
          cid: Number(col.cid),
          name: String(col.name),
          type: String(col.type || ''),
          notNull: Boolean(col.notnull),
          defaultValue: normalizeCellValue(col.dflt_value),
          pk: Number(col.pk)
        }));

      const rawIdxList = db.prepare(`PRAGMA index_list(${qTable})`).all();
      const tableIndexes = [];
      for (const idx of rawIdxList) {
        const idxName = String(idx.name);
        const qIdx = quoteIdent(idxName);
        const idxCols = db
          .prepare(`PRAGMA index_info(${qIdx})`)
          .all()
          .sort((a, b) => Number(a.seqno) - Number(b.seqno))
          .map((ic) => String(ic.name))
          .filter(Boolean);

        const idxObj = {
          name: idxName,
          table: tbl.name,
          unique: Boolean(idx.unique),
          origin: String(idx.origin || 'c'),
          partial: Boolean(idx.partial),
          columns: idxCols,
          sql: masterIndexSqlMap.get(idxName) || null
        };
        tableIndexes.push(idxObj);
        allIndexes.push(idxObj);
      }

      const rawFkRows = db.prepare(`PRAGMA foreign_key_list(${qTable})`).all();
      const fkById = new Map();
      for (const fkRow of rawFkRows) {
        const id = Number(fkRow.id);
        if (!fkById.has(id)) {
          fkById.set(id, {
            id,
            table: tbl.name,
            columns: [],
            referencesTable: String(fkRow.table),
            referencesColumns: [],
            onUpdate: String(fkRow.on_update || 'NO ACTION'),
            onDelete: String(fkRow.on_delete || 'NO ACTION'),
            seqEntries: []
          });
        }
        fkById.get(id).seqEntries.push({
          seq: Number(fkRow.seq),
          from: String(fkRow.from),
          to: fkRow.to ? String(fkRow.to) : ''
        });
      }

      const tableForeignKeys = [];
      for (const fk of fkById.values()) {
        fk.seqEntries.sort((a, b) => a.seq - b.seq);
        fk.columns = fk.seqEntries.map((e) => e.from);
        fk.referencesColumns = fk.seqEntries.map((e) => e.to);
        delete fk.seqEntries;

        const indexed = isForeignKeyCoveredByIndex(fk.columns, columns, tableIndexes);
        const fkRecord = { ...fk, indexed };
        tableForeignKeys.push(fkRecord);
        allForeignKeys.push(fkRecord);

        if (!indexed) {
          const safeIdxName = `idx_${tbl.name}_${fk.columns.join('_')}`.replace(/[^A-Za-z0-9_]/g, '_');
          const quotedCols = fk.columns.map(quoteIdent).join(', ');
          unindexedForeignKeys.push({
            type: 'unindexed-fk',
            table: tbl.name,
            columns: fk.columns,
            referencesTable: fk.referencesTable,
            referencesColumns: fk.referencesColumns,
            message: `Foreign key ${tbl.name}(${fk.columns.join(', ')}) -> ${fk.referencesTable}(${fk.referencesColumns.join(', ')}) has no covering leading index`,
            suggestedSql: `CREATE INDEX ${quoteIdent(safeIdxName)} ON ${quoteIdent(tbl.name)} (${quotedCols});`
          });
        }
      }

      tables.push({
        name: tbl.name,
        rowCount,
        columns,
        indexes: tableIndexes,
        foreignKeys: tableForeignKeys,
        sql: tbl.sql
      });
    }

    const views = viewRows.map((v) => {
      const qView = quoteIdent(v.name);
      let columns = [];
      try {
        columns = db
          .prepare(`PRAGMA table_info(${qView})`)
          .all()
          .map((c) => ({ name: String(c.name), type: String(c.type || '') }));
      } catch {
        columns = [];
      }
      return {
        name: v.name,
        columns,
        sql: v.sql
      };
    });

    return {
      file: absPath,
      sqliteVersion: String(versionRow.version),
      fileBytes,
      walBytes,
      shmBytes,
      totalBytes: fileBytes + walBytes + shmBytes,
      journalMode: String(Object.values(journalRow)[0] || 'unknown'),
      pageSize: Number(Object.values(pageSizeRow)[0] || 0),
      pageCount: Number(Object.values(pageCountRow)[0] || 0),
      encoding: String(Object.values(encodingRow)[0] || 'UTF-8'),
      foreignKeysPragma: Boolean(Object.values(fkEnabledRow)[0]),
      tables,
      views,
      indexes: allIndexes,
      foreignKeys: allForeignKeys,
      unindexedForeignKeys,
      hints: unindexedForeignKeys
    };
  } finally {
    db.close();
  }
}

export function executeReadOnlyQuery(dbFile, sql, options = {}) {
  validateReadOnlySql(sql);

  const rawLimit = options.limit === undefined ? 100 : Number(options.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100000) {
    throw new Error(`Invalid --limit value: ${options.limit} (expected integer 1..100000)`);
  }

  const started = performance.now();
  const { db } = openReadOnlyDatabase(dbFile);
  try {
    const stmt = db.prepare(sql);
    let columns = [];
    try {
      if (typeof stmt.columns === 'function') {
        columns = stmt.columns().map((c) => String(c.name));
      }
    } catch {
      columns = [];
    }

    const rows = [];
    let truncated = false;
    for (const rawRow of stmt.iterate()) {
      if (rows.length >= rawLimit) {
        truncated = true;
        break;
      }
      rows.push(normalizeRow(rawRow));
    }

    if (columns.length === 0 && rows.length > 0) {
      columns = Object.keys(rows[0]);
    }

    const durationMs = Math.round((performance.now() - started) * 100) / 100;
    return {
      sql: sql.trim(),
      columns,
      rows,
      rowCount: rows.length,
      limit: rawLimit,
      truncated,
      durationMs
    };
  } finally {
    db.close();
  }
}

export function fetchTablePreview(dbFile, tableName, options = {}) {
  if (!tableName || typeof tableName !== 'string') {
    throw new TableNotFoundError(String(tableName));
  }
  const limit = Math.min(1000, Math.max(1, Number(options.limit || 100)));
  const offset = Math.max(0, Number(options.offset || 0));

  const { db } = openReadOnlyDatabase(dbFile);
  try {
    const obj = db
      .prepare(
        `SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? AND name NOT LIKE 'sqlite_%'`
      )
      .get(tableName);

    if (!obj) {
      throw new TableNotFoundError(tableName);
    }

    const qName = quoteIdent(obj.name);
    const totalRow = db.prepare(`SELECT COUNT(*) AS count FROM ${qName}`).get();
    const totalRows = Number(normalizeCellValue(totalRow.count));

    const stmt = db.prepare(`SELECT * FROM ${qName} LIMIT ? OFFSET ?`);
    const columns = typeof stmt.columns === 'function' ? stmt.columns().map((c) => String(c.name)) : [];
    const rows = stmt.all(limit, offset).map(normalizeRow);

    return {
      name: String(obj.name),
      type: String(obj.type),
      totalRows,
      limit,
      offset,
      columns: columns.length > 0 ? columns : rows[0] ? Object.keys(rows[0]) : [],
      rows
    };
  } finally {
    db.close();
  }
}

export { ReadOnlyViolationError };
