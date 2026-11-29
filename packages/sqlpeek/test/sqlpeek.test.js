import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  inspectDatabase,
  executeReadOnlyQuery,
  validateReadOnlySql,
  ReadOnlyViolationError,
  startStudioServer
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const BIN_PATH = path.join(REPO_ROOT, 'bin', 'sqlpeek.js');

function createFixtureDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlpeek-test-'));
  const dbPath = path.join(dir, 'sample.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL
    );
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reviewer_id INTEGER REFERENCES users(id),
      title TEXT NOT NULL
    );
    CREATE INDEX idx_posts_author ON posts(author_id);
    CREATE VIEW post_summaries AS
      SELECT p.id, p.title, u.email AS author_email
      FROM posts p
      JOIN users u ON u.id = p.author_id;

    INSERT INTO users (id, email, role) VALUES
      (1, 'ada@example.com', 'admin'),
      (2, 'grace@example.com', 'editor');
    INSERT INTO posts (id, author_id, reviewer_id, title) VALUES
      (10, 1, 2, 'Analytical Engine Notes'),
      (11, 2, NULL, 'Compiler Foundations');
  `);
  db.close();
  return {
    dir,
    dbPath,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('sqlpeek info reports SQLite metadata, row counts, views, indexes, and unindexed FK hints without mutating file', () => {
  const fx = createFixtureDb();
  try {
    const beforeHash = sha256File(fx.dbPath);
    const info = inspectDatabase(fx.dbPath);

    assert.match(info.sqliteVersion, /^\d+\.\d+/);
    assert.ok(info.fileBytes > 0);
    assert.equal(info.walBytes, 0);
    assert.equal(info.shmBytes, 0);
    assert.equal(info.tables.length, 2);
    assert.equal(info.views.length, 1);
    assert.equal(info.views[0].name, 'post_summaries');

    const users = info.tables.find((t) => t.name === 'users');
    const posts = info.tables.find((t) => t.name === 'posts');
    assert.equal(users.rowCount, 2);
    assert.equal(posts.rowCount, 2);

    assert.equal(info.foreignKeys.length, 2);
    assert.equal(info.unindexedForeignKeys.length, 1);
    assert.deepEqual(info.unindexedForeignKeys[0].columns, ['reviewer_id']);
    assert.equal(info.unindexedForeignKeys[0].table, 'posts');

    const cliRun = spawnSync(process.execPath, [BIN_PATH, 'info', fx.dbPath, '--json'], {
      encoding: 'utf8'
    });
    assert.equal(cliRun.status, 0);
    const cliJson = JSON.parse(cliRun.stdout);
    assert.equal(cliJson.unindexedForeignKeys.length, 1);

    const afterHash = sha256File(fx.dbPath);
    assert.equal(afterHash, beforeHash, 'database file bytes must stay strictly untouched');
  } finally {
    fx.cleanup();
  }
});

test('sqlpeek query supports SELECT table/JSON/CSV, --limit, and rejects all write/DDL/PRAGMA mutations', () => {
  const fx = createFixtureDb();
  try {
    const beforeHash = sha256File(fx.dbPath);

    const jsonRun = spawnSync(
      process.execPath,
      [BIN_PATH, 'query', fx.dbPath, "SELECT id, email, 'DROP TABLE users' AS note FROM users ORDER BY id", '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(jsonRun.status, 0, jsonRun.stderr);
    const rows = JSON.parse(jsonRun.stdout);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].email, 'ada@example.com');
    assert.equal(rows[0].note, 'DROP TABLE users');

    const csvRun = spawnSync(
      process.execPath,
      [BIN_PATH, 'query', fx.dbPath, 'SELECT id, title FROM posts ORDER BY id', '--limit', '1', '--csv'],
      { encoding: 'utf8' }
    );
    assert.equal(csvRun.status, 0);
    const csvLines = csvRun.stdout.trim().split(/\r?\n/);
    assert.deepEqual(csvLines, ['id,title', '10,Analytical Engine Notes']);

    const tableRun = spawnSync(
      process.execPath,
      [BIN_PATH, 'query', fx.dbPath, 'SELECT id, email FROM users ORDER BY id'],
      { encoding: 'utf8' }
    );
    assert.equal(tableRun.status, 0);
    assert.match(tableRun.stdout, /ada@example\.com/);

    const forbiddenStatements = [
      "INSERT INTO users (email, role) VALUES ('mallory@example.com', 'guest')",
      "UPDATE users SET role = 'superadmin' WHERE id = 1",
      'DELETE FROM posts WHERE id = 10',
      'DROP TABLE posts',
      'ALTER TABLE users ADD COLUMN bio TEXT',
      "ATTACH DATABASE ':memory:' AS aux",
      'PRAGMA user_version = 42',
      'PRAGMA journal_mode(WAL)',
      'WITH t AS (SELECT 1) DELETE FROM posts',
      'SELECT 1; DROP TABLE users'
    ];

    for (const badSql of forbiddenStatements) {
      assert.throws(() => validateReadOnlySql(badSql), ReadOnlyViolationError, `expected guard to reject: ${badSql}`);
      assert.throws(() => executeReadOnlyQuery(fx.dbPath, badSql), ReadOnlyViolationError);
    }

    const cliWriteRun = spawnSync(
      process.execPath,
      [BIN_PATH, 'query', fx.dbPath, 'DELETE FROM users'],
      { encoding: 'utf8' }
    );
    assert.equal(cliWriteRun.status, 2);
    assert.match(cliWriteRun.stderr, /forbidden/i);

    const afterHash = sha256File(fx.dbPath);
    assert.equal(afterHash, beforeHash, 'DB bytes must remain strictly identical after rejected write attempts');
  } finally {
    fx.cleanup();
  }
});

test('strict read-only protection refuses to create nonexistent database file', () => {
  const missingPath = path.join(os.tmpdir(), `sqlpeek-missing-${Date.now()}.db`);
  const res = spawnSync(process.execPath, [BIN_PATH, 'info', missingPath], { encoding: 'utf8' });
  assert.notEqual(res.status, 0);
  assert.equal(fs.existsSync(missingPath), false);
});

test('sqlpeek ui serves studio HTML and /api/schema, /api/table/:name, /api/query on --port 0', async () => {
  const fx = createFixtureDb();
  try {
    const handle = await startStudioServer(fx.dbPath, { port: 0 });
    try {
      assert.equal(handle.host, '127.0.0.1');
      assert.ok(handle.port > 0);

      const htmlRes = await fetch(`${handle.url}/`);
      assert.equal(htmlRes.status, 200);
      assert.match(await htmlRes.text(), /sqlpeek Studio/);

      const schemaRes = await fetch(`${handle.url}/api/schema`);
      assert.equal(schemaRes.status, 200);
      const schema = await schemaRes.json();
      assert.equal(schema.tables.length, 2);

      const tableRes = await fetch(`${handle.url}/api/table/users`);
      assert.equal(tableRes.status, 200);
      const tableData = await tableRes.json();
      assert.equal(tableData.totalRows, 2);
      assert.equal(tableData.rows[0].email, 'ada@example.com');

      const missingTableRes = await fetch(`${handle.url}/api/table/not_a_table`);
      assert.equal(missingTableRes.status, 404);

      const queryRes = await fetch(
        `${handle.url}/api/query?sql=${encodeURIComponent('SELECT author_email FROM post_summaries ORDER BY id')}`
      );
      assert.equal(queryRes.status, 200);
      const queryData = await queryRes.json();
      assert.equal(queryData.rowCount, 2);

      const badQueryRes = await fetch(
        `${handle.url}/api/query?sql=${encodeURIComponent('DROP TABLE users')}`
      );
      assert.equal(badQueryRes.status, 403);
    } finally {
      await handle.close();
    }

    const child = spawn(process.execPath, [BIN_PATH, 'ui', fx.dbPath, '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    try {
      const line = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for sqlpeek ui')), 5000);
        child.stdout.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          if (text.includes('http://127.0.0.1:')) {
            clearTimeout(timer);
            resolve(text.trim());
          }
        });
        child.once('error', reject);
      });
      const match = line.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      assert.ok(match);
      const res = await fetch(`${match[0]}/api/schema`);
      assert.equal(res.status, 200);
    } finally {
      child.kill();
    }
  } finally {
    fx.cleanup();
  }
});

test('CLI --help and --version succeed', () => {
  const helpRun = spawnSync(process.execPath, [BIN_PATH, '--help'], { encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /sqlpeek info/);

  const verRun = spawnSync(process.execPath, [BIN_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(verRun.status, 0);
  assert.match(verRun.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test('repository contains zero U+2014 em dashes', () => {
  const emDash = String.fromCodePoint(0x2014);
  function checkDir(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        checkDir(full);
      } else if (entry.isFile()) {
        const text = fs.readFileSync(full, 'utf8');
        assert.equal(
          text.includes(emDash),
          false,
          `Found forbidden U+2014 character in ${path.relative(REPO_ROOT, full)}`
        );
      }
    }
  }
  checkDir(REPO_ROOT);
});
