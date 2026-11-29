import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const SUPPORTED_KINDS = new Set(['id', 'fixed-id', 'date', 'decimal', 'number', 'text', 'string']);
const FORMULA_PREFIX_RE = /^(?:[=+\-@]|[\t\r ]+[=+\-@])/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SCIENTIFIC_ID_RE = /^[+-]?\d+(?:[.,]\d+)?[eE][+-]?\d+$/;

function parseCsvRows(csvText) {
  const text = csvText.replace(/^\uFEFF/u, '');
  if (!text.length) throw new InputError('csv must contain a header row.');

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let justClosedQuote = false;
  let line = 1;
  let rowStartLine = 1;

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
      throw new InputError(`Unexpected character after closing quote on CSV line ${line}.`);
    }

    if (ch === '"') {
      if (cell.length > 0) throw new InputError(`Unescaped quote inside CSV cell on line ${line}.`);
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

  if (inQuotes) throw new InputError(`Unclosed quoted field starting on CSV line ${rowStartLine}.`);
  if (justClosedQuote || cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push({ line: rowStartLine, cells: row });
  }
  if (rows.length === 0) throw new InputError('csv must contain a header row.');

  const headers = rows[0].cells;
  if (headers.some(h => !h)) throw new InputError('CSV header row must have non-empty column names.');
  if (new Set(headers).size !== headers.length) throw new InputError('CSV header row contains duplicate column names.');

  for (let r = 1; r < rows.length; r += 1) {
    if (rows[r].cells.length !== headers.length) {
      throw new InputError(`CSV row on line ${rows[r].line} has ${rows[r].cells.length} cell(s), expected ${headers.length}.`);
    }
  }
  return { headers, dataRows: rows.slice(1) };
}

function isValidIsoDate(value) {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isPlainSignedDecimal(value, decimalSeparator) {
  const pattern = decimalSeparator === ','
    ? /^[+-]?\d+(?:,\d+)?$/
    : /^[+-]?\d+(?:\.\d+)?$/;
  return pattern.test(value);
}

export function analyze(input) {
  requireRecord(input);
  const csv = requireText(input.csv, 'csv');
  const decimalSeparator = input.decimalSeparator === undefined
    ? '.'
    : requireText(input.decimalSeparator, 'decimalSeparator', 4);
  if (decimalSeparator !== '.' && decimalSeparator !== ',') {
    throw new InputError("decimalSeparator must be '.' or ','.");
  }

  const { headers, dataRows } = parseCsvRows(csv);
  const rawColumns = requireArray(input.columns, 'columns', 512);
  if (rawColumns.length === 0) throw new InputError('columns must specify at least one column check.');

  const columnSpecs = new Map();
  for (let i = 0; i < rawColumns.length; i += 1) {
    const col = requireRecord(rawColumns[i], `columns[${i}]`);
    const name = requireText(col.name, `columns[${i}].name`, 256);
    if (!headers.includes(name)) {
      throw new InputError(`Column '${name}' does not exist in the CSV header.`);
    }
    if (columnSpecs.has(name)) {
      throw new InputError(`Duplicate column specification for '${name}'.`);
    }
    const kind = requireText(col.kind, `columns[${i}].kind`, 64).trim().toLowerCase();
    if (!SUPPORTED_KINDS.has(kind)) {
      throw new InputError(`Unsupported column kind '${kind}' for '${name}'.`);
    }
    let width = null;
    if (col.width !== undefined) {
      if (!Number.isInteger(col.width) || col.width < 1) {
        throw new InputError(`columns[${i}].width must be a positive integer.`);
      }
      width = col.width;
    }
    columnSpecs.set(name, { name, kind, width });
  }

  const issues = [];

  for (let r = 0; r < dataRows.length; r += 1) {
    const rowNumber = r + 1;
    const csvLine = dataRows[r].line;
    const cells = dataRows[r].cells;

    for (let c = 0; c < headers.length; c += 1) {
      const column = headers[c];
      const value = cells[c];
      const spec = columnSpecs.get(column);
      const isDecimalKind = spec?.kind === 'decimal' || spec?.kind === 'number';

      if (value.length > 0 && FORMULA_PREFIX_RE.test(value)) {
        const allowSignedLiteral = isDecimalKind && (value.startsWith('-') || value.startsWith('+')) && isPlainSignedDecimal(value, decimalSeparator);
        if (!allowSignedLiteral) {
          issues.push({
            row: rowNumber,
            line: csvLine,
            column,
            columnIndex: c,
            kind: 'unexpected-formula',
            value,
            detail: `Cell starts with spreadsheet formula trigger '${value.trimStart()[0]}'; kept inert without evaluation.`,
          });
          continue;
        }
      }

      if (!spec || value === '') continue;

      if (spec.kind === 'id' || spec.kind === 'fixed-id') {
        if (SCIENTIFIC_ID_RE.test(value)) {
          issues.push({
            row: rowNumber,
            line: csvLine,
            column,
            columnIndex: c,
            kind: 'scientific-notation-id',
            value,
            detail: 'Identifier appears coerced into scientific notation.',
          });
        } else if (spec.width !== null && value.length !== spec.width) {
          if (/^\d+$/.test(value) && value.length < spec.width) {
            issues.push({
              row: rowNumber,
              line: csvLine,
              column,
              columnIndex: c,
              kind: 'lost-leading-zero',
              value,
              expectedWidth: spec.width,
              detail: `Numeric ID '${value}' has length ${value.length}, expected fixed width ${spec.width} (likely dropped ${spec.width - value.length} leading zero(s)).`,
            });
          } else {
            issues.push({
              row: rowNumber,
              line: csvLine,
              column,
              columnIndex: c,
              kind: 'fixed-width-mismatch',
              value,
              expectedWidth: spec.width,
              detail: `Identifier '${value}' has length ${value.length}, expected fixed width ${spec.width}.`,
            });
          }
        }
      } else if (spec.kind === 'date') {
        if (!isValidIsoDate(value)) {
          issues.push({
            row: rowNumber,
            line: csvLine,
            column,
            columnIndex: c,
            kind: 'invalid-date',
            value,
            detail: `Cell '${value}' is not an unambiguous ISO YYYY-MM-DD calendar date.`,
          });
        }
      } else if (isDecimalKind) {
        if (!isPlainSignedDecimal(value, decimalSeparator)) {
          const alternateSep = decimalSeparator === '.' ? ',' : '.';
          const kind = isPlainSignedDecimal(value, alternateSep) ? 'decimal-locale-mismatch' : 'invalid-decimal';
          issues.push({
            row: rowNumber,
            line: csvLine,
            column,
            columnIndex: c,
            kind,
            value,
            expectedDecimalSeparator: decimalSeparator,
            detail: kind === 'decimal-locale-mismatch'
              ? `Decimal '${value}' uses '${alternateSep}' instead of expected '${decimalSeparator}'.`
              : `Cell '${value}' is not a valid decimal number.`,
          });
        }
      } else if ((spec.kind === 'text' || spec.kind === 'string') && spec.width !== null && value.length !== spec.width) {
        issues.push({
          row: rowNumber,
          line: csvLine,
          column,
          columnIndex: c,
          kind: 'fixed-width-mismatch',
          value,
          expectedWidth: spec.width,
          detail: `Text '${value}' has length ${value.length}, expected width ${spec.width}.`,
        });
      }
    }
  }

  return {
    summary: issues.length === 0
      ? `Checked ${dataRows.length} CSV row(s) across ${columnSpecs.size} column rule(s): no spreadsheet export anomalies found.`
      : `Checked ${dataRows.length} CSV row(s): flagged ${issues.length} spreadsheet export anomaly(ies) without evaluating cells.`,
    clean: issues.length === 0,
    evaluatedCells: false,
    rowCount: dataRows.length,
    decimalSeparator,
    issueCount: issues.length,
    issues,
  };
}
