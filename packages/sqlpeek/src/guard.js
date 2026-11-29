const FORBIDDEN_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'REPLACE',
  'UPSERT',
  'MERGE',
  'DROP',
  'ALTER',
  'CREATE',
  'TRUNCATE',
  'RENAME',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'REINDEX',
  'ANALYZE',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE'
]);

const ALLOWED_LEAD_KEYWORDS = new Set(['SELECT', 'WITH', 'EXPLAIN', 'VALUES', 'PRAGMA']);

const SAFE_NO_ARG_PRAGMAS = new Set([
  'table_list',
  'database_list',
  'compile_options',
  'collation_list',
  'function_list',
  'module_list',
  'pragma_list',
  'journal_mode',
  'page_count',
  'page_size',
  'freelist_count',
  'encoding',
  'user_version',
  'application_id',
  'schema_version',
  'data_version',
  'foreign_keys',
  'auto_vacuum',
  'synchronous',
  'integrity_check',
  'quick_check',
  'foreign_key_check',
  'stats'
]);

const SAFE_CALL_PRAGMAS = new Set([
  'table_info',
  'table_xinfo',
  'table_list',
  'index_list',
  'index_info',
  'index_xinfo',
  'foreign_key_list',
  'foreign_key_check',
  'integrity_check',
  'quick_check'
]);

export class ReadOnlyViolationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReadOnlyViolationError';
    this.code = 'SQLPEEK_WRITE_FORBIDDEN';
  }
}

function sanitizeSqlLiteralsAndComments(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';

    if (ch === '-' && next === '-') {
      const nl = sql.indexOf('\n', i + 2);
      if (nl === -1) break;
      out += ' \n';
      i = nl + 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) {
        throw new ReadOnlyViolationError('Unterminated block comment in SQL query');
      }
      out += ' ';
      i = end + 2;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (i + 1 < sql.length && sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += quote === "'" ? " '__STR__' " : ' __IDENT__ ';
      continue;
    }

    if (ch === '[') {
      const end = sql.indexOf(']', i + 1);
      if (end === -1) {
        out += ' __IDENT__ ';
        break;
      }
      out += ' __IDENT__ ';
      i = end + 1;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

export function validateReadOnlySql(rawSql) {
  if (typeof rawSql !== 'string' || !rawSql.trim()) {
    throw new ReadOnlyViolationError('SQL query must be a non-empty string');
  }

  const sanitized = sanitizeSqlLiteralsAndComments(rawSql).trim();
  if (!sanitized) {
    throw new ReadOnlyViolationError('SQL query contains no executable statement');
  }

  const parts = sanitized
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new ReadOnlyViolationError('SQL query contains no executable statement');
  }
  if (parts.length > 1) {
    throw new ReadOnlyViolationError('Multiple semicolon-separated SQL statements are forbidden in read-only mode');
  }

  const stmt = parts[0];
  const tokens = stmt.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
  if (tokens.length === 0) {
    throw new ReadOnlyViolationError('Unable to parse SQL statement keyword');
  }

  const lead = tokens[0].toUpperCase();
  if (!ALLOWED_LEAD_KEYWORDS.has(lead)) {
    throw new ReadOnlyViolationError(`Statement type "${lead}" is forbidden in read-only mode`);
  }

  for (let idx = 0; idx < tokens.length; idx += 1) {
    const upper = tokens[idx].toUpperCase();
    if (FORBIDDEN_KEYWORDS.has(upper)) {
      throw new ReadOnlyViolationError(`Write or DDL keyword "${upper}" is forbidden in read-only mode`);
    }
    if (idx > 0 && upper === 'PRAGMA') {
      throw new ReadOnlyViolationError('Nested PRAGMA statements are forbidden');
    }
  }

  if (lead === 'PRAGMA') {
    if (stmt.includes('=')) {
      throw new ReadOnlyViolationError('PRAGMA write assignments ("=") are forbidden in read-only mode');
    }
    const pragmaBody = stmt.slice(tokens[0].length).trim();
    const m = pragmaBody.match(/^(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)(\s*\([\s\S]*\))?$/);
    if (!m) {
      throw new ReadOnlyViolationError('Malformed or disallowed PRAGMA syntax in read-only mode');
    }
    const pragmaName = m[1].toLowerCase();
    const hasCallArgs = Boolean(m[2]);
    if (hasCallArgs) {
      if (!SAFE_CALL_PRAGMAS.has(pragmaName)) {
        throw new ReadOnlyViolationError(
          `PRAGMA "${pragmaName}(...)" is disallowed because function-style PRAGMAs can mutate SQLite state`
        );
      }
    } else if (!SAFE_NO_ARG_PRAGMAS.has(pragmaName)) {
      throw new ReadOnlyViolationError(`PRAGMA "${pragmaName}" is not on the read-only inspection allowlist`);
    }
  }

  if (lead === 'WITH') {
    const hasSelectOrValues = tokens.some((t) => {
      const u = t.toUpperCase();
      return u === 'SELECT' || u === 'VALUES';
    });
    if (!hasSelectOrValues) {
      throw new ReadOnlyViolationError('WITH clause must terminate in a read-only SELECT or VALUES query');
    }
  }

  return true;
}
