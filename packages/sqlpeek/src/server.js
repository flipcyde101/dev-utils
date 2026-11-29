import http from 'node:http';
import {
  inspectDatabase,
  executeReadOnlyQuery,
  fetchTablePreview,
  ReadOnlyViolationError,
  TableNotFoundError
} from './db.js';

function renderStudioHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>sqlpeek Studio - Read-Only SQLite Inspector</title>
  <style>
    :root {
      --bg: #090d16;
      --panel: #111827;
      --panel-alt: #1e293b;
      --border: #334155;
      --fg: #f8fafc;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --warn: #fbbf24;
      --danger: #f87171;
      --ok: #4ade80;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--fg);
      height: 100vh;
      display: grid;
      grid-template-rows: auto 1fr;
    }
    header {
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      padding: 0.85rem 1.4rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 1rem;
      flex-wrap: wrap;
    }
    header h1 { margin: 0; font-size: 1.05rem; display: flex; align-items: center; gap: 0.6rem; }
    .ro-pill {
      font-size: 0.72rem;
      padding: 0.15rem 0.5rem;
      border-radius: 999px;
      background: rgba(74, 222, 128, 0.15);
      color: var(--ok);
      border: 1px solid rgba(74, 222, 128, 0.35);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .meta { color: var(--muted); font-size: 0.82rem; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
    .workspace {
      display: grid;
      grid-template-columns: 270px 1fr;
      overflow: hidden;
    }
    aside {
      background: var(--panel);
      border-right: 1px solid var(--border);
      padding: 1rem;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 1.1rem;
    }
    .side-title {
      font-size: 0.74rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      margin-bottom: 0.4rem;
      font-weight: 600;
    }
    .nav-btn {
      width: 100%;
      text-align: left;
      background: transparent;
      color: var(--fg);
      border: 1px solid transparent;
      border-radius: 0.4rem;
      padding: 0.42rem 0.6rem;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      font-size: 0.86rem;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    .nav-btn:hover, .nav-btn.active {
      background: var(--panel-alt);
      border-color: var(--border);
    }
    .count { color: var(--muted); font-size: 0.78rem; }
    main {
      padding: 1.2rem 1.5rem;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 1.1rem;
    }
    .editor-box, .panel-box {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 0.6rem;
      padding: 1rem;
    }
    textarea {
      width: 100%;
      min-height: 86px;
      background: var(--bg);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: 0.45rem;
      padding: 0.65rem;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 0.88rem;
      resize: vertical;
    }
    .toolbar {
      margin-top: 0.65rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      flex-wrap: wrap;
    }
    button.primary {
      background: var(--accent);
      color: #082f49;
      border: none;
      border-radius: 0.4rem;
      padding: 0.45rem 0.95rem;
      font-weight: 700;
      cursor: pointer;
    }
    .hint-box {
      background: rgba(251, 191, 36, 0.1);
      border: 1px solid rgba(251, 191, 36, 0.35);
      color: var(--warn);
      border-radius: 0.5rem;
      padding: 0.7rem 0.9rem;
      font-size: 0.84rem;
    }
    .err-box {
      background: rgba(248, 113, 113, 0.12);
      border: 1px solid rgba(248, 113, 113, 0.4);
      color: var(--danger);
      border-radius: 0.5rem;
      padding: 0.7rem 0.9rem;
      font-size: 0.85rem;
    }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
    th, td {
      text-align: left;
      padding: 0.48rem 0.65rem;
      border-bottom: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      white-space: nowrap;
    }
    th { color: var(--muted); background: rgba(255, 255, 255, 0.02); }
    .null-val { color: var(--muted); font-style: italic; }
  </style>
</head>
<body>
  <header>
    <h1>sqlpeek Studio <span class="ro-pill">Read-Only</span></h1>
    <div class="meta" id="db-meta">Loading SQLite metadata...</div>
  </header>
  <div class="workspace">
    <aside>
      <div>
        <div class="side-title">Tables</div>
        <div id="tables-nav"></div>
      </div>
      <div>
        <div class="side-title">Views</div>
        <div id="views-nav"></div>
      </div>
    </aside>
    <main>
      <div id="hints-area"></div>
      <div class="editor-box">
        <div class="side-title">Read-Only SQL Runner (SELECT / WITH / EXPLAIN / PRAGMA)</div>
        <textarea id="sql-input">SELECT name, type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name;</textarea>
        <div class="toolbar">
          <div class="meta" id="query-status">Ready</div>
          <button class="primary" id="run-btn" type="button">Run Query</button>
        </div>
      </div>
      <div id="error-area"></div>
      <div class="panel-box">
        <div class="side-title" id="grid-title">Results</div>
        <div class="table-wrap" id="grid-wrap"></div>
      </div>
    </main>
  </div>
  <script>
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));

    function renderGrid(columns, rows, label) {
      document.getElementById('grid-title').textContent = label;
      const wrap = document.getElementById('grid-wrap');
      if (!columns || columns.length === 0) {
        wrap.innerHTML = '<div class="meta">(0 rows)</div>';
        return;
      }
      const head = '<thead><tr>' + columns.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr></thead>';
      const body = '<tbody>' + rows.map((r) =>
        '<tr>' + columns.map((c) => {
          const v = r[c];
          return v === null || v === undefined
            ? '<td class="null-val">NULL</td>'
            : '<td>' + esc(v) + '</td>';
        }).join('') + '</tr>'
      ).join('') + '</tbody>';
      wrap.innerHTML = '<table>' + head + body + '</table>';
    }

    async function loadTable(name) {
      document.getElementById('error-area').innerHTML = '';
      const res = await fetch('/api/table/' + encodeURIComponent(name) + '?limit=100');
      const data = await res.json();
      if (!res.ok) {
        document.getElementById('error-area').innerHTML = '<div class="err-box">' + esc(data.error) + '</div>';
        return;
      }
      document.getElementById('sql-input').value = 'SELECT * FROM "' + name.replace(/"/g, '""') + '" LIMIT 100;';
      renderGrid(data.columns, data.rows, name + ' (' + data.rows.length + ' of ' + data.totalRows + ' rows)');
    }

    async function runQuery() {
      document.getElementById('error-area').innerHTML = '';
      const sql = document.getElementById('sql-input').value;
      const res = await fetch('/api/query?sql=' + encodeURIComponent(sql) + '&limit=200');
      const data = await res.json();
      if (!res.ok) {
        document.getElementById('error-area').innerHTML = '<div class="err-box">' + esc(data.error) + '</div>';
        document.getElementById('query-status').textContent = 'Query rejected or failed';
        return;
      }
      document.getElementById('query-status').textContent =
        data.rowCount + ' row(s) in ' + data.durationMs + ' ms' + (data.truncated ? ' (truncated)' : '');
      renderGrid(data.columns, data.rows, 'Query Results (' + data.rowCount + ' rows)');
    }

    async function init() {
      const res = await fetch('/api/schema');
      const s = await res.json();
      document.getElementById('db-meta').textContent =
        'SQLite ' + s.sqliteVersion + ' | ' + s.journalMode + ' | file ' + s.fileBytes + 'B (WAL ' + s.walBytes + 'B)';

      document.getElementById('tables-nav').innerHTML = s.tables.map((t) =>
        '<button class="nav-btn" data-tbl="' + esc(t.name) + '"><span>' + esc(t.name) + '</span><span class="count">' + t.rowCount + '</span></button>'
      ).join('') || '<div class="meta">None</div>';

      document.getElementById('views-nav').innerHTML = s.views.map((v) =>
        '<button class="nav-btn" data-tbl="' + esc(v.name) + '"><span>' + esc(v.name) + '</span><span class="count">view</span></button>'
      ).join('') || '<div class="meta">None</div>';

      if (s.unindexedForeignKeys && s.unindexedForeignKeys.length > 0) {
        document.getElementById('hints-area').innerHTML =
          '<div class="hint-box"><strong>Unindexed Foreign Keys (' + s.unindexedForeignKeys.length + '):</strong><br/>' +
          s.unindexedForeignKeys.map((h) => esc(h.message)).join('<br/>') + '</div>';
      }

      document.querySelectorAll('[data-tbl]').forEach((btn) => {
        btn.addEventListener('click', () => loadTable(btn.getAttribute('data-tbl')));
      });

      if (s.tables.length > 0) {
        loadTable(s.tables[0].name);
      } else {
        runQuery();
      }
    }

    document.getElementById('run-btn').addEventListener('click', runQuery);
    init();
  </script>
</body>
</html>`;
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(JSON.stringify(payload, null, 2));
}

export function startStudioServer(dbFile, options = {}) {
  const host = '127.0.0.1';
  const requestedPort = options.port === undefined ? 4326 : Number(options.port);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`Invalid port: ${options.port}`);
  }

  inspectDatabase(dbFile);

  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${host}`);
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Only GET requests are permitted in read-only studio' });
        return;
      }

      if (url.pathname === '/') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        });
        res.end(renderStudioHtml());
        return;
      }

      if (url.pathname === '/api/schema') {
        const schema = inspectDatabase(dbFile);
        sendJson(res, 200, schema);
        return;
      }

      if (url.pathname.startsWith('/api/table/')) {
        const rawName = url.pathname.slice('/api/table/'.length);
        const tableName = decodeURIComponent(rawName);
        const limit = url.searchParams.get('limit') || 100;
        const offset = url.searchParams.get('offset') || 0;
        const preview = fetchTablePreview(dbFile, tableName, { limit, offset });
        sendJson(res, 200, preview);
        return;
      }

      if (url.pathname === '/api/query') {
        const sql = url.searchParams.get('sql') || '';
        const limit = url.searchParams.get('limit') || 100;
        if (!sql.trim()) {
          sendJson(res, 400, { error: 'Missing required "sql" query parameter' });
          return;
        }
        const result = executeReadOnlyQuery(dbFile, sql, { limit });
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: 'Endpoint not found' });
    } catch (err) {
      if (err instanceof ReadOnlyViolationError) {
        sendJson(res, 403, { error: err.message, code: err.code });
        return;
      }
      if (err instanceof TableNotFoundError) {
        sendJson(res, 404, { error: err.message, code: err.code });
        return;
      }
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
      resolve({
        server,
        host,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          })
      });
    });
  });
}
