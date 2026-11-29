function stringifyDisplayCell(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') {
    return value.replace(/\r?\n/g, '\\n');
  }
  return String(value);
}

export function formatAsciiTable(columns, rows) {
  if (columns.length === 0 && rows.length === 0) {
    return '(0 rows)';
  }
  const cols = columns.length > 0 ? columns : Object.keys(rows[0] || {});
  const matrix = rows.map((r) => cols.map((c) => stringifyDisplayCell(r[c])));
  const widths = cols.map((col, idx) => {
    let max = col.length;
    for (const row of matrix) {
      if (row[idx].length > max) max = row[idx].length;
    }
    return Math.min(max, 80);
  });

  const padCell = (txt, w) => {
    const clipped = txt.length > w ? `${txt.slice(0, Math.max(0, w - 3))}...` : txt;
    return clipped.padEnd(w, ' ');
  };

  const sep = `+-${widths.map((w) => '-'.repeat(w)).join('-+-')}-+`;
  const header = `| ${cols.map((c, i) => padCell(c, widths[i])).join(' | ')} |`;
  const lines = [sep, header, sep];
  for (const row of matrix) {
    lines.push(`| ${row.map((cell, i) => padCell(cell, widths[i])).join(' | ')} |`);
  }
  lines.push(sep);
  lines.push(`(${rows.length} row${rows.length === 1 ? '' : 's'})`);
  return lines.join('\n');
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsv(columns, rows) {
  const cols = columns.length > 0 ? columns : Object.keys(rows[0] || {});
  if (cols.length === 0) return '';
  const lines = [cols.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(cols.map((c) => escapeCsvCell(row[c])).join(','));
  }
  return lines.join('\n');
}

export function formatInfoText(info) {
  const lines = [];
  lines.push(`Database:       ${info.file}`);
  lines.push(`SQLite version: ${info.sqliteVersion}`);
  lines.push(
    `Sizes (bytes):  file=${info.fileBytes}, wal=${info.walBytes}, shm=${info.shmBytes}, total=${info.totalBytes}`
  );
  lines.push(
    `Storage:        journal_mode=${info.journalMode}, page_size=${info.pageSize}, pages=${info.pageCount}, encoding=${info.encoding}`
  );
  lines.push('');
  lines.push(`Tables (${info.tables.length}):`);
  if (info.tables.length === 0) {
    lines.push('  (none)');
  } else {
    for (const t of info.tables) {
      lines.push(
        `  - ${t.name}: ${t.rowCount} row(s), ${t.columns.length} col(s), ${t.indexes.length} index(es), ${t.foreignKeys.length} FK(s)`
      );
    }
  }

  lines.push('');
  lines.push(`Views (${info.views.length}):`);
  if (info.views.length === 0) {
    lines.push('  (none)');
  } else {
    for (const v of info.views) {
      lines.push(`  - ${v.name} (${v.columns.length} col(s))`);
    }
  }

  lines.push('');
  lines.push(`Indexes (${info.indexes.length}):`);
  if (info.indexes.length === 0) {
    lines.push('  (none)');
  } else {
    for (const idx of info.indexes) {
      lines.push(
        `  - ${idx.name} ON ${idx.table}(${idx.columns.join(', ')})${idx.unique ? ' [UNIQUE]' : ''}`
      );
    }
  }

  lines.push('');
  lines.push(`Foreign Keys (${info.foreignKeys.length}):`);
  if (info.foreignKeys.length === 0) {
    lines.push('  (none)');
  } else {
    for (const fk of info.foreignKeys) {
      lines.push(
        `  - ${fk.table}(${fk.columns.join(', ')}) -> ${fk.referencesTable}(${fk.referencesColumns.join(', ')}) [${fk.indexed ? 'indexed' : 'UNINDEXED'}]`
      );
    }
  }

  if (info.unindexedForeignKeys.length > 0) {
    lines.push('');
    lines.push(`Unindexed FK Hints (${info.unindexedForeignKeys.length}):`);
    for (const hint of info.unindexedForeignKeys) {
      lines.push(`  ! ${hint.message}`);
      lines.push(`    Fix: ${hint.suggestedSql}`);
    }
  }

  return lines.join('\n');
}
