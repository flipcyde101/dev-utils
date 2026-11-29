import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  inspectDatabase,
  executeReadOnlyQuery,
  ReadOnlyViolationError
} from './db.js';
import { formatAsciiTable, formatCsv, formatInfoText } from './format.js';
import { startStudioServer } from './server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_PATH = path.resolve(__dirname, '..', 'package.json');

function getVersion() {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
  return pkg.version;
}

export function formatHelp() {
  return `sqlpeek v${getVersion()}
Strict read-only SQLite CLI inspector and localhost web studio (Node 24 node:sqlite).

Usage:
  sqlpeek info <dbFile> [--json]
  sqlpeek query <dbFile> <sql> [--limit 100] [--json | --csv]
  sqlpeek ui <dbFile> [--port 4326]
  sqlpeek --help | --version

Commands:
  info <dbFile>          Inspect SQLite version, WAL/SHM sizes, tables, views, indexes, row counts, and FK hints
  query <dbFile> <sql>   Execute a strictly validated read-only SQL query
  ui <dbFile>            Start dark localhost SQLite studio bound to 127.0.0.1

Options:
  --limit <n>            Maximum rows returned by query (default: 100)
  --json                 Format output as JSON
  --csv                  Format query output as RFC 4180 CSV
  --port <n>             Port for sqlpeek ui on 127.0.0.1 (default: 4326, use 0 for random port)
  -h, --help             Show this help output
  -v, --version          Show package version
`;
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout || ((msg) => process.stdout.write(`${msg}\n`));
  const stderr = io.stderr || ((msg) => process.stderr.write(`${msg}\n`));

  const args = [...argv];
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    stdout(formatHelp().trimEnd());
    return { exitCode: args.length === 0 ? 1 : 0 };
  }
  if (args.includes('--version') || args.includes('-v')) {
    stdout(getVersion());
    return { exitCode: 0 };
  }

  const command = args.shift();
  if (command !== 'info' && command !== 'query' && command !== 'ui') {
    stderr(`Unknown command: ${command}`);
    return { exitCode: 1 };
  }

  const positionals = [];
  let json = false;
  let csv = false;
  let limit = 100;
  let port = 4326;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--csv') {
      csv = true;
    } else if (arg === '--limit') {
      const next = args[i + 1];
      if (next === undefined) {
        stderr('Missing numeric value for --limit');
        return { exitCode: 1 };
      }
      limit = Number(next);
      i += 1;
    } else if (arg.startsWith('--limit=')) {
      limit = Number(arg.slice('--limit='.length));
    } else if (arg === '--port') {
      const next = args[i + 1];
      if (next === undefined) {
        stderr('Missing numeric value for --port');
        return { exitCode: 1 };
      }
      port = Number(next);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    } else if (arg.startsWith('-')) {
      stderr(`Unknown flag: ${arg}`);
      return { exitCode: 1 };
    } else {
      positionals.push(arg);
    }
  }

  if (json && csv) {
    stderr('Cannot combine --json and --csv');
    return { exitCode: 1 };
  }

  try {
    if (command === 'info') {
      const [dbFile] = positionals;
      if (!dbFile) {
        stderr('Usage: sqlpeek info <dbFile> [--json]');
        return { exitCode: 1 };
      }
      const info = inspectDatabase(dbFile);
      if (json) {
        stdout(JSON.stringify(info, null, 2));
      } else {
        stdout(formatInfoText(info));
      }
      return { exitCode: 0, info };
    }

    if (command === 'query') {
      const [dbFile, sql] = positionals;
      if (!dbFile || !sql) {
        stderr('Usage: sqlpeek query <dbFile> <sql> [--limit 100] [--json | --csv]');
        return { exitCode: 1 };
      }
      const result = executeReadOnlyQuery(dbFile, sql, { limit });
      if (json) {
        stdout(JSON.stringify(result.rows, null, 2));
      } else if (csv) {
        stdout(formatCsv(result.columns, result.rows));
      } else {
        stdout(formatAsciiTable(result.columns, result.rows));
      }
      return { exitCode: 0, result };
    }

    const [dbFile] = positionals;
    if (!dbFile) {
      stderr('Usage: sqlpeek ui <dbFile> [--port 4326]');
      return { exitCode: 1 };
    }
    const handle = await startStudioServer(dbFile, { port });
    stdout(`sqlpeek Studio listening at ${handle.url}`);
    return { exitCode: 0, serverHandle: handle };
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    if (err instanceof ReadOnlyViolationError) {
      return { exitCode: 2 };
    }
    return { exitCode: 2 };
  }
}
