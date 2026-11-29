import { createHash } from 'node:crypto';
import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 1000;

function normalizeReplaceColumns(raw, tableName) {
  const map = new Map();
  if (raw === undefined || raw === null) return map;

  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i];
      if (typeof item === 'string') {
        const col = item.trim();
        if (!col) throw new InputError(`${tableName}.replaceColumns[${i}] must not be empty.`);
        map.set(col, inferKindFromName(col));
      } else {
        const spec = requireRecord(item, `${tableName}.replaceColumns[${i}]`);
        const col = requireText(spec.column, `${tableName}.replaceColumns[${i}].column`, 256).trim();
        if (!col) throw new InputError(`${tableName}.replaceColumns[${i}].column must not be empty.`);
        const kind = spec.kind === undefined ? inferKindFromName(col) : requireText(spec.kind, 'kind', 64).trim().toLowerCase();
        map.set(col, kind);
      }
    }
    return map;
  }

  if (typeof raw === 'object') {
    for (const [col, kindVal] of Object.entries(raw)) {
      if (!col.trim()) throw new InputError(`${tableName}.replaceColumns keys must not be empty.`);
      const kind = requireText(kindVal, `${tableName}.replaceColumns.${col}`, 64).trim().toLowerCase();
      map.set(col, kind);
    }
    return map;
  }

  throw new InputError(`${tableName}.replaceColumns must be an array or object.`);
}

function inferKindFromName(columnName) {
  const lower = columnName.toLowerCase();
  if (lower.includes('email')) return 'email';
  if (lower.includes('phone') || lower.includes('mobile')) return 'phone';
  if (lower.includes('token') || lower.includes('secret') || lower.includes('password') || lower.includes('key')) return 'token';
  if (lower.includes('name')) return 'name';
  return 'text';
}

function normalizeForeignKeys(raw, tableName) {
  if (raw === undefined || raw === null) return [];
  const list = requireArray(raw, `${tableName}.foreignKeys`, 256);
  return list.map((item, idx) => {
    const rec = requireRecord(item, `${tableName}.foreignKeys[${idx}]`);
    const column = requireText(rec.column, `${tableName}.foreignKeys[${idx}].column`, 256).trim();
    const rawTargetTable = rec.referencesTable ?? rec.targetTable ?? rec.refTable ?? rec.table;
    const referencesTable = requireText(rawTargetTable, `${tableName}.foreignKeys[${idx}].referencesTable`, 256).trim();
    const rawTargetCol = rec.referencesColumn ?? rec.targetColumn ?? rec.refColumn ?? rec.referencesKey;
    const referencesColumn = rawTargetCol === undefined ? null : requireText(rawTargetCol, `${tableName}.foreignKeys[${idx}].referencesColumn`, 256).trim();
    if (!column || !referencesTable) {
      throw new InputError(`${tableName}.foreignKeys[${idx}] requires column and referencesTable.`);
    }
    if (rawTargetCol !== undefined && !referencesColumn) {
      throw new InputError(`${tableName}.foreignKeys[${idx}].referencesColumn must not be empty.`);
    }
    return { column, referencesTable, referencesColumn };
  });
}

function formatSyntheticValue(kind, columnName, originalValue, digestHex, attempt) {
  if (typeof originalValue === 'number') {
    const base = parseInt(digestHex.slice(0, 8), 16) + attempt;
    if (Number.isInteger(originalValue)) {
      return 100_000 + (base % 900_000);
    }
    return Number((100 + (base % 90_000) / 100).toFixed(2));
  }
  if (typeof originalValue === 'boolean') {
    return !originalValue;
  }

  const suffix = attempt > 0 ? `_${attempt}` : '';
  const tag = columnName.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'field';
  if (kind === 'email') return `user_${digestHex.slice(0, 8)}${suffix}@example.invalid`;
  if (kind === 'phone') {
    const n = parseInt(digestHex.slice(0, 8), 16) + attempt;
    const mid = String(10 + (n % 90)).padStart(2, '0');
    const tail = String(1000 + (Math.floor(n / 90) % 9000)).padStart(4, '0');
    return `555-01${mid}-${tail}`;
  }
  if (kind === 'token') return `syn_tok_${digestHex.slice(0, 10)}${suffix}`;
  if (kind === 'name') return `Sample_${digestHex.slice(0, 6)}${suffix}`;
  return `syn_${tag}_${digestHex.slice(0, 8)}${suffix}`;
}

function keySignature(value) {
  return `${typeof value}:${String(value)}`;
}

function cloneSafeValue(value) {
  if (value === null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function topologicalSortTables(tableList, tableMap) {
  const inDegree = new Map();
  const dependents = new Map();
  for (const t of tableList) {
    inDegree.set(t.name, 0);
    dependents.set(t.name, []);
  }
  for (const t of tableList) {
    const parentSet = new Set();
    for (const fk of t.foreignKeys) {
      if (fk.referencesTable === t.name) continue;
      if (!parentSet.has(fk.referencesTable)) {
        parentSet.add(fk.referencesTable);
        inDegree.set(t.name, inDegree.get(t.name) + 1);
        dependents.get(fk.referencesTable).push(t.name);
      }
    }
  }

  const queue = tableList.filter(t => inDegree.get(t.name) === 0).map(t => t.name);
  const ordered = [];
  while (queue.length > 0) {
    const name = queue.shift();
    ordered.push(tableMap.get(name));
    for (const childName of dependents.get(name)) {
      const next = inDegree.get(childName) - 1;
      inDegree.set(childName, next);
      if (next === 0) queue.push(childName);
    }
  }

  if (ordered.length !== tableList.length) {
    throw new InputError('Circular foreign key dependency detected across tables.');
  }
  return ordered;
}

export function analyze(input) {
  requireRecord(input);
  const rawTables = requireArray(input.tables, 'tables', 256);

  let limit = DEFAULT_LIMIT;
  if (input.limit !== undefined) {
    if (!Number.isInteger(input.limit) || input.limit < 0 || input.limit > MAX_LIMIT) {
      throw new InputError(`limit must be an integer between 0 and ${MAX_LIMIT}.`);
    }
    limit = input.limit;
  }

  let seed = 'safe-sample-v1';
  if (input.seed !== undefined) {
    if (typeof input.seed === 'number') {
      if (!Number.isFinite(input.seed)) throw new InputError('seed must be a finite number or non-empty string.');
      seed = String(input.seed);
    } else if (typeof input.seed === 'string') {
      if (!input.seed.length || input.seed.length > 256) throw new InputError('seed must be non-empty within 256 characters.');
      seed = input.seed;
    } else {
      throw new InputError('seed must be a finite number or non-empty string.');
    }
  }

  const tableMap = new Map();
  const parsedTables = rawTables.map((raw, idx) => {
    const rec = requireRecord(raw, `tables[${idx}]`);
    const name = requireText(rec.name, `tables[${idx}].name`, 256).trim();
    if (!name) throw new InputError(`tables[${idx}].name must not be empty.`);
    if (tableMap.has(name)) throw new InputError(`Duplicate table name '${name}'.`);

    const rows = requireArray(rec.rows, `${name}.rows`, 50_000).map((row, rIdx) => {
      const rowObj = requireRecord(row, `${name}.rows[${rIdx}]`);
      return rowObj;
    });

    const primaryKey = rec.primaryKey === null || rec.primaryKey === undefined
      ? null
      : requireText(rec.primaryKey, `${name}.primaryKey`, 256).trim();
    if (rec.primaryKey !== null && rec.primaryKey !== undefined && !primaryKey) {
      throw new InputError(`${name}.primaryKey must not be empty when provided.`);
    }

    const foreignKeys = normalizeForeignKeys(rec.foreignKeys, name);
    const replaceMap = normalizeReplaceColumns(rec.replaceColumns, name);
    const parsed = { index: idx, name, rows, primaryKey, foreignKeys, replaceMap };
    tableMap.set(name, parsed);
    return parsed;
  });

  for (const table of parsedTables) {
    for (const fk of table.foreignKeys) {
      const target = tableMap.get(fk.referencesTable);
      if (!target) {
        throw new InputError(`${table.name} foreign key '${fk.column}' references unknown table '${fk.referencesTable}'.`);
      }
      if (!fk.referencesColumn) {
        if (!target.primaryKey) {
          throw new InputError(`${table.name} foreign key '${fk.column}' omits referencesColumn and '${target.name}' has no primaryKey.`);
        }
        fk.referencesColumn = target.primaryKey;
      }
    }
  }

  const orderedTables = topologicalSortTables(parsedTables, tableMap);

  const domains = new Map();
  function domain(table, column) {
    const key = JSON.stringify([table.name, column]);
    if (!domains.has(key)) {
      domains.set(key, { table: table.name, column, kind: table.replaceMap.get(column), neighbors: new Set(), references: false });
    }
    return domains.get(key);
  }

  for (const table of orderedTables) {
    for (const column of table.replaceMap.keys()) domain(table, column);
    for (const fk of table.foreignKeys) {
      const child = domain(table, fk.column);
      const parent = domain(tableMap.get(fk.referencesTable), fk.referencesColumn);
      child.references = true;
      child.neighbors.add(parent);
      parent.neighbors.add(child);
    }
  }

  const replacementByDomain = new Map();
  const visited = new Set();
  for (const initial of domains.values()) {
    if (visited.has(initial)) continue;
    const component = [initial];
    visited.add(initial);
    for (const member of component) {
      for (const neighbor of member.neighbors) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        component.push(neighbor);
      }
    }
    const declaration = component.find(member => member.kind !== undefined);
    if (!declaration) continue;
    const root = component.find(member => !member.references) ?? initial;
    const replacement = { ...root, kind: root.kind ?? declaration.kind };
    for (const member of component) replacementByDomain.set(member, replacement);
  }

  const domainMaps = new Map();
  const domainUsed = new Map();

  function getSynthetic(domainTable, domainColumn, kind, originalValue) {
    if (originalValue === null || originalValue === undefined) return originalValue;
    const domainKey = `${domainTable}\0${domainColumn}`;
    let valueMap = domainMaps.get(domainKey);
    let usedSet = domainUsed.get(domainKey);
    if (!valueMap) {
      valueMap = new Map();
      usedSet = new Set();
      domainMaps.set(domainKey, valueMap);
      domainUsed.set(domainKey, usedSet);
    }

    const sig = keySignature(originalValue);
    if (valueMap.has(sig)) return valueMap.get(sig);

    const digestHex = createHash('sha256')
      .update(`${seed}\0${domainTable}\0${domainColumn}\0${sig}`)
      .digest('hex');

    let attempt = 0;
    let candidate = formatSyntheticValue(kind, domainColumn, originalValue, digestHex, attempt);
    while (candidate === originalValue || usedSet.has(keySignature(candidate))) {
      attempt += 1;
      candidate = formatSyntheticValue(kind, domainColumn, originalValue, digestHex, attempt);
    }

    valueMap.set(sig, candidate);
    usedSet.add(keySignature(candidate));
    return candidate;
  }

  const retainedKeysByTable = new Map();
  const resultsByName = new Map();

  for (const table of orderedTables) {
    const externalFks = table.foreignKeys.filter(fk => fk.referencesTable !== table.name);
    const selfFks = table.foreignKeys.filter(fk => fk.referencesTable === table.name);

    const candidateRows = [];
    let droppedOrphanCount = 0;

    for (const row of table.rows) {
      let valid = true;
      for (const fk of externalFks) {
        const val = row[fk.column];
        if (val === null || val === undefined) continue;
        const parentKeys = retainedKeysByTable.get(fk.referencesTable)?.get(fk.referencesColumn);
        if (!parentKeys || !parentKeys.has(keySignature(val))) {
          valid = false;
          break;
        }
      }
      if (!valid) {
        droppedOrphanCount += 1;
        continue;
      }
      candidateRows.push(row);
    }

    const retainedRows = [];
    const selfRetainedSet = new Set();

    for (const row of candidateRows) {
      if (retainedRows.length >= limit) break;
      let selfValid = true;
      for (const fk of selfFks) {
        const val = row[fk.column];
        if (val === null || val === undefined) continue;
        const ownVal = row[fk.referencesColumn];
        const sig = keySignature(val);
        if (sig !== keySignature(ownVal) && !selfRetainedSet.has(sig)) {
          selfValid = false;
          break;
        }
      }
      if (!selfValid) {
        droppedOrphanCount += 1;
        continue;
      }
      retainedRows.push(row);
      if (table.primaryKey && row[table.primaryKey] !== null && row[table.primaryKey] !== undefined) {
        selfRetainedSet.add(keySignature(row[table.primaryKey]));
      }
      for (const fk of selfFks) {
        if (row[fk.referencesColumn] !== null && row[fk.referencesColumn] !== undefined) {
          selfRetainedSet.add(keySignature(row[fk.referencesColumn]));
        }
      }
    }

    const tableKeys = new Map();
    const recordKeyColumn = colName => {
      if (!colName) return;
      if (!tableKeys.has(colName)) tableKeys.set(colName, new Set());
      const set = tableKeys.get(colName);
      for (const row of retainedRows) {
        const val = row[colName];
        if (val !== null && val !== undefined) set.add(keySignature(val));
      }
    };
    recordKeyColumn(table.primaryKey);
    for (const other of orderedTables) {
      for (const fk of other.foreignKeys) {
        if (fk.referencesTable === table.name) recordKeyColumn(fk.referencesColumn);
      }
    }
    retainedKeysByTable.set(table.name, tableKeys);

    const sampledRows = retainedRows.map(row => {
      const out = {};
      for (const [col, val] of Object.entries(row)) {
        if (val === null || val === undefined) {
          out[col] = val;
          continue;
        }
        const replacement = replacementByDomain.get(domains.get(JSON.stringify([table.name, col])));
        if (replacement) {
          out[col] = getSynthetic(replacement.table, replacement.column, replacement.kind, val);
          continue;
        }

        out[col] = cloneSafeValue(val);
      }
      return out;
    });

    resultsByName.set(table.name, {
      name: table.name,
      primaryKey: table.primaryKey,
      foreignKeys: table.foreignKeys,
      replacedColumns: [...table.replaceMap.keys()],
      originalRowCount: table.rows.length,
      sampledRowCount: sampledRows.length,
      droppedOrphanCount,
      rows: sampledRows,
    });
  }

  const orderedOutputTables = parsedTables.map(t => resultsByName.get(t.name));
  const sampleByTable = {};
  for (const t of orderedOutputTables) sampleByTable[t.name] = t.rows;

  const totalOriginal = orderedOutputTables.reduce((sum, t) => sum + t.originalRowCount, 0);
  const totalSampled = orderedOutputTables.reduce((sum, t) => sum + t.sampledRowCount, 0);
  const totalReplacedColumns = orderedOutputTables.reduce((sum, t) => sum + t.replacedColumns.length, 0);

  return {
    summary: `Sampled ${totalSampled}/${totalOriginal} row(s) across ${orderedOutputTables.length} table(s) with limit ${limit} and ${totalReplacedColumns} replaced column declaration(s).`,
    limit,
    seed,
    counts: {
      tables: orderedOutputTables.length,
      originalRows: totalOriginal,
      sampledRows: totalSampled,
      replacedColumnDeclarations: totalReplacedColumns,
    },
    tables: orderedOutputTables,
    sampleByTable,
  };
}
