import { InputError, requireRecord, requireText } from '../src/common.mjs';

function parseCsv(csvText, sideLabel) {
  const text = csvText.replace(/^\uFEFF/u, '');
  if (!text.length) throw new InputError(`${sideLabel} must contain a header row.`);

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let justClosedQuote = false;
  let rowStartLine = 1;
  let line = 1;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        if (ch === '\n') line += 1;
        else if (ch === '\r' && text[i + 1] !== '\n') line += 1;
        cell += ch;
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === ',') {
        row.push(cell);
        cell = '';
        justClosedQuote = false;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i += 1;
        row.push(cell);
        rows.push({ line: rowStartLine, cells: row });
        row = [];
        cell = '';
        justClosedQuote = false;
        line += 1;
        rowStartLine = line;
        continue;
      }
      throw new InputError(`${sideLabel} has unexpected character after closing quote on line ${line}.`);
    }

    if (ch === '"') {
      if (cell.length > 0) {
        throw new InputError(`${sideLabel} has unescaped quote inside field on line ${line}.`);
      }
      inQuotes = true;
      continue;
    }

    if (ch === ',') {
      row.push(cell);
      cell = '';
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push({ line: rowStartLine, cells: row });
      row = [];
      cell = '';
      line += 1;
      rowStartLine = line;
      continue;
    }

    cell += ch;
  }

  if (inQuotes) {
    throw new InputError(`${sideLabel} has an unclosed quoted field starting on line ${rowStartLine}.`);
  }

  if (justClosedQuote || cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push({ line: rowStartLine, cells: row });
  }

  if (rows.length === 0) {
    throw new InputError(`${sideLabel} must contain a header row.`);
  }

  const headers = rows[0].cells;
  if (headers.length === 0 || headers.some(h => h === '')) {
    throw new InputError(`${sideLabel} header row must have non-empty column names.`);
  }
  const seenHeaders = new Set();
  for (const header of headers) {
    if (seenHeaders.has(header)) {
      throw new InputError(`${sideLabel} has duplicate column header '${header}'.`);
    }
    seenHeaders.add(header);
  }

  const records = [];
  for (let r = 1; r < rows.length; r += 1) {
    const entry = rows[r];
    if (entry.cells.length !== headers.length) {
      throw new InputError(`${sideLabel} row at line ${entry.line} has ${entry.cells.length} cell(s), expected ${headers.length}.`);
    }
    // Define own data properties even for a valid header such as __proto__.
    const values = Object.fromEntries(headers.map((header, c) => [header, entry.cells[c]]));
    records.push({ rowNumber: r, line: entry.line, values });
  }

  return { headers, records };
}

function indexByKey(records, key) {
  const groups = new Map();
  for (const record of records) {
    const keyValue = record.values[key];
    const bucket = groups.get(keyValue) ?? [];
    bucket.push(record);
    groups.set(keyValue, bucket);
  }
  return groups;
}

export function analyze(input) {
  requireRecord(input);
  const beforeCsv = requireText(input.beforeCsv, 'beforeCsv');
  const afterCsv = requireText(input.afterCsv, 'afterCsv');
  const key = requireText(input.key, 'key', 512);
  if (!key) throw new InputError('key must be a non-empty column name.');

  const before = parseCsv(beforeCsv, 'beforeCsv');
  const after = parseCsv(afterCsv, 'afterCsv');

  if (!before.headers.includes(key)) {
    throw new InputError(`Key column '${key}' is absent from beforeCsv.`);
  }
  if (!after.headers.includes(key)) {
    throw new InputError(`Key column '${key}' is absent from afterCsv.`);
  }

  const allColumns = [...new Set([...before.headers, ...after.headers])];
  const addedColumns = after.headers.filter(col => !before.headers.includes(col));
  const removedColumns = before.headers.filter(col => !after.headers.includes(col));

  const beforeMap = indexByKey(before.records, key);
  const afterMap = indexByKey(after.records, key);
  const orderedKeys = [...new Set([...beforeMap.keys(), ...afterMap.keys()])];

  const added = [];
  const removed = [];
  const changed = [];
  const unchangedKeys = [];
  const duplicates = [];

  for (const keyValue of orderedKeys) {
    const beforeRows = beforeMap.get(keyValue) ?? [];
    const afterRows = afterMap.get(keyValue) ?? [];

    if (beforeRows.length > 1 || afterRows.length > 1) {
      duplicates.push({
        key: keyValue,
        beforeRows: beforeRows.map(r => r.rowNumber),
        beforeLines: beforeRows.map(r => r.line),
        afterRows: afterRows.map(r => r.rowNumber),
        afterLines: afterRows.map(r => r.line),
      });
      continue;
    }

    if (beforeRows.length === 0 && afterRows.length === 1) {
      added.push({
        key: keyValue,
        afterRow: afterRows[0].rowNumber,
        afterLine: afterRows[0].line,
        values: afterRows[0].values,
      });
      continue;
    }

    if (beforeRows.length === 1 && afterRows.length === 0) {
      removed.push({
        key: keyValue,
        beforeRow: beforeRows[0].rowNumber,
        beforeLine: beforeRows[0].line,
        values: beforeRows[0].values,
      });
      continue;
    }

    const beforeRow = beforeRows[0];
    const afterRow = afterRows[0];
    const cellChanges = [];
    for (const column of allColumns) {
      const hasBefore = Object.hasOwn(beforeRow.values, column);
      const hasAfter = Object.hasOwn(afterRow.values, column);
      const beforeVal = hasBefore ? beforeRow.values[column] : null;
      const afterVal = hasAfter ? afterRow.values[column] : null;
      if (hasBefore !== hasAfter || beforeVal !== afterVal) {
        cellChanges.push({
          column,
          before: beforeVal,
          after: afterVal,
          presentBefore: hasBefore,
          presentAfter: hasAfter,
        });
      }
    }

    if (cellChanges.length > 0) {
      changed.push({
        key: keyValue,
        beforeRow: beforeRow.rowNumber,
        afterRow: afterRow.rowNumber,
        changes: cellChanges,
      });
    } else {
      unchangedKeys.push(keyValue);
    }
  }

  const counts = {
    beforeRows: before.records.length,
    afterRows: after.records.length,
    added: added.length,
    removed: removed.length,
    changed: changed.length,
    unchanged: unchangedKeys.length,
    duplicates: duplicates.length,
  };

  return {
    summary: `Compared CSV by '${key}': ${counts.added} added, ${counts.removed} removed, ${counts.changed} changed, ${counts.unchanged} unchanged, ${counts.duplicates} duplicate key(s).`,
    status: duplicates.length > 0 ? 'duplicates-detected' : 'ok',
    key,
    columns: {
      before: before.headers,
      after: after.headers,
      added: addedColumns,
      removed: removedColumns,
    },
    counts,
    added,
    removed,
    changed,
    unchangedKeys,
    duplicates,
  };
}
