# sqlpeek

Zero-dependency, strictly read-only SQLite CLI inspector and localhost web studio built on Node 24's built-in `node:sqlite`.

## Requirements

- Node.js 24 or newer (uses `node:sqlite` `DatabaseSync` with `{ readOnly: true }`)
- On Windows PowerShell where execution policy blocks `npm.ps1`, run `npm.cmd test` or `node --test`.

## Safety Guarantees

1. **Engine-level read-only**: Every connection opens via `new DatabaseSync(dbFile, { readOnly: true })` after verifying the file already exists on disk.
2. **Statement-level guard**: `sqlpeek query` and `/api/query` parse and reject `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `DROP`, `ALTER`, `CREATE`, `ATTACH`, `DETACH`, `VACUUM`, transaction commands, multi-statement strings, and `PRAGMA` writes (`=` or mutating function-call pragmas).

## Usage

```bash
# Inspect SQLite version, file/WAL/SHM byte sizes, journal mode, tables, views, indexes, row counts, and unindexed FK hints
node ./bin/sqlpeek.js info ./app.db
node ./bin/sqlpeek.js info ./app.db --json

# Run read-only queries with table, JSON, or CSV output
node ./bin/sqlpeek.js query ./app.db "SELECT id, email FROM users ORDER BY id" --limit 50
node ./bin/sqlpeek.js query ./app.db "SELECT id, email FROM users" --json
node ./bin/sqlpeek.js query ./app.db "SELECT id, email FROM users" --csv

# Start dark localhost web studio bound to 127.0.0.1:4326
node ./bin/sqlpeek.js ui ./app.db --port 4326
```

## Development & Tests

```powershell
npm.cmd test
# or directly:
node --test
```

## License

MIT
