import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateReplay } from '../src/vendor/replaybound-core.mjs';
import { loadFixture } from '../src/contract.mjs';
import { description, evaluate, usage } from '../src/tools/informer-readiness-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/informer-readiness-check.json', import.meta.url));

function ev(id, type, ts, informerId, scopeId = 'c1') {
  const e = { id, scopeId, type, timestampMs: ts };
  if (informerId) e.informerId = informerId;
  return e;
}

function fixture(events) {
  return { schemaVersion: 1, scopeId: 'c1', expectedInformers: ['pods', 'nodes'], events };
}

const normalEvents = () => [
  ev('a', 'registered', 10, 'pods'),
  ev('b', 'registered', 11, 'nodes'),
  ev('c', 'synced', 50, 'pods'),
  ev('d', 'synced', 60, 'nodes'),
  ev('e', 'ready', 70)
];

test('informer-readiness-check exports one-line metadata and passes the saved fixture', async () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  assert.ok(!description.includes('\n') && !usage.includes('\n'));
  const saved = await loadFixture(examplePath);
  const result = evaluate(saved);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.outcome, 'normal_startup');
  assert.equal(result.details.eventSummary.ignoredForeignScopeEvents, 1);
  assert.equal(result.details.informers[0].scopedId, 'collector-a/pods');

  const cli = spawnSync(process.execPath, ['cli.mjs', 'informer-readiness-check', 'examples/informer-readiness-check.json'], {
    cwd: root, encoding: 'utf8', timeout: 8000, windowsHide: true
  });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).details.outcome, 'normal_startup');
});

test('informer-readiness-check reports a legitimate timeout as its own passing outcome', () => {
  const result = evaluate(fixture([
    ev('a', 'registered', 10, 'pods'),
    ev('b', 'registered', 11, 'nodes'),
    ev('c', 'synced', 50, 'pods'),
    ev('d', 'timeout', 5000)
  ]));
  assert.equal(result.status, 'pass');
  assert.equal(result.details.outcome, 'reported_timeout');
  assert.deepEqual(result.details.pendingAtTerminal, ['c1/nodes']);
  assert.notEqual(result.details.outcome, 'normal_startup');
});

test('informer-readiness-check fails early readiness, including a late registration', () => {
  const early = evaluate(fixture([
    ev('a', 'registered', 10, 'pods'),
    ev('b', 'registered', 11, 'nodes'),
    ev('c', 'synced', 50, 'pods'),
    ev('d', 'ready', 55),
    ev('e', 'synced', 90, 'nodes')
  ]));
  assert.equal(early.status, 'fail');
  assert.equal(early.details.outcome, 'early_ready');
  assert.deepEqual(early.findings.map((f) => f.code), ['EARLY_READY']);
  assert.match(early.findings[0].message, /c1\/nodes/);
  assert.match(early.findings[0].message, /not synced/);

  const late = evaluate(fixture([
    ev('a', 'registered', 10, 'pods'),
    ev('c', 'synced', 50, 'pods'),
    ev('d', 'ready', 55),
    ev('b', 'registered', 60, 'nodes')
  ]));
  assert.equal(late.status, 'fail');
  assert.match(late.findings[0].message, /not registered/);
});

test('informer-readiness-check fails inconsistent timestamps, sync order, terminal conflicts and spurious timeouts', () => {
  const outOfOrder = evaluate(fixture([
    ev('a', 'registered', 10, 'pods'),
    ev('b', 'registered', 11, 'nodes'),
    ev('c', 'synced', 60, 'pods'),
    ev('d', 'synced', 20, 'nodes'),
    ev('e', 'ready', 70)
  ]));
  assert.equal(outOfOrder.status, 'fail');
  assert.ok(outOfOrder.findings.some((f) => f.code === 'EVENT_TIMESTAMP_ORDER' && f.path === 'events[3].timestampMs'));
  assert.equal(outOfOrder.details.outcome, 'normal_startup');

  const syncFirst = evaluate(fixture([
    ev('a', 'synced', 5, 'pods'),
    ev('b', 'registered', 10, 'pods'),
    ev('c', 'registered', 11, 'nodes'),
    ev('d', 'synced', 20, 'nodes'),
    ev('e', 'ready', 70)
  ]));
  assert.equal(syncFirst.status, 'fail');
  assert.ok(syncFirst.findings.some((f) => f.code === 'SYNC_WITHOUT_REGISTRATION'));
  assert.equal(syncFirst.details.outcome, 'early_ready');

  const conflicting = evaluate(fixture([...normalEvents(), ev('f', 'timeout', 80)]));
  assert.equal(conflicting.status, 'fail');
  assert.ok(conflicting.findings.some((f) => f.code === 'CONFLICTING_TERMINAL_EVENTS'));

  const spurious = evaluate(fixture([
    ev('a', 'registered', 10, 'pods'),
    ev('b', 'registered', 11, 'nodes'),
    ev('c', 'synced', 50, 'pods'),
    ev('d', 'synced', 60, 'nodes'),
    ev('e', 'timeout', 100)
  ]));
  assert.equal(spurious.status, 'fail');
  assert.equal(spurious.details.outcome, 'timeout_despite_sync');

  const duplicateReg = evaluate(fixture([...normalEvents(), ev('f', 'registered', 12, 'pods')]));
  assert.ok(duplicateReg.findings.some((f) => f.code === 'DUPLICATE_REGISTRATION'));

  const unexpected = evaluate(fixture([...normalEvents(), ev('f', 'registered', 12, 'secrets')]));
  assert.ok(unexpected.findings.some((f) => f.code === 'UNEXPECTED_INFORMER'));
});

test('informer-readiness-check returns unknown for missing terminal or in-scope evidence', () => {
  const noTerminal = evaluate(fixture(normalEvents().slice(0, 4)));
  assert.equal(noTerminal.status, 'unknown');
  assert.deepEqual(noTerminal.findings.map((f) => f.code), ['MISSING_TERMINAL_EVENT']);
  assert.equal(noTerminal.details.terminal, null);

  const foreignOnly = evaluate(fixture([ev('a', 'ready', 10, undefined, 'other')]));
  assert.equal(foreignOnly.status, 'unknown');
  assert.equal(foreignOnly.findings[0].code, 'MISSING_SCOPE_EVENTS');
  assert.equal(foreignOnly.details.eventSummary.ignoredForeignScopeEvents, 1);

  const foreignReadyIgnored = evaluate(fixture([...normalEvents().slice(0, 4), ev('z', 'ready', 61, undefined, 'other')]));
  assert.equal(foreignReadyIgnored.status, 'unknown');
});

test('informer-readiness-check throws field-specific TypeError on structural violations', () => {
  assert.throws(() => evaluate(null), { name: 'TypeError', message: /input/ });
  assert.throws(() => evaluate({ schemaVersion: 2 }), { name: 'TypeError', message: /schemaVersion/ });
  assert.throws(() => evaluate({ ...fixture(normalEvents()), expectedInformers: [] }), { name: 'TypeError', message: /expectedInformers/ });
  const badTs = fixture(normalEvents());
  badTs.events[1].timestampMs = 1.5;
  assert.throws(() => evaluate(badTs), { name: 'TypeError', message: /events\[1\]\.timestampMs/ });
  const readyWithInformer = fixture(normalEvents());
  readyWithInformer.events[4].informerId = 'pods';
  assert.throws(() => evaluate(readyWithInformer), { name: 'TypeError', message: /events\[4\]\.informerId/ });
  const rawLog = fixture(normalEvents());
  rawLog.events[0].log = 'raw line';
  assert.throws(() => evaluate(rawLog), { name: 'TypeError', message: /events\[0\]\.log/ });
  const dup = fixture(normalEvents());
  dup.events[1].id = 'a';
  assert.throws(() => evaluate(dup), { name: 'TypeError', message: /events\[1\]\.id/ });
  const tooMany = fixture(Array.from({ length: 65 }, (_, i) => ev(`x${i}`, 'synced', i, 'pods')));
  assert.throws(() => evaluate(tooMany), { name: 'TypeError', message: /events/ });
});

test('informer lifecycle output is accepted by the pinned Replaybound core', () => {
  const normal = evaluate(fixture(normalEvents()));
  assert.deepEqual(normal.details.replayboundLifecycle, [
    { name: 'START', runId: 'c1' },
    { name: 'COMPLETED', runId: 'c1' }
  ]);
  const replayNormal = evaluateReplay({
    schemaVersion: 1,
    scenarios: [{
      id: 'normal',
      events: normal.details.replayboundLifecycle,
      observed: [{ state: 'RUNNING', effects: [] }, { state: 'TERMINAL', effects: [] }]
    }]
  });
  assert.equal(replayNormal.state, 'PASS');

  const timed = evaluate(fixture([ev('a', 'registered', 10, 'pods'), ev('d', 'timeout', 5000)]));
  assert.deepEqual(timed.details.replayboundLifecycle.map((e) => e.name), ['START', 'STOP']);
  const replayTimeout = evaluateReplay({
    schemaVersion: 1,
    scenarios: [{
      id: 'timeout',
      events: timed.details.replayboundLifecycle,
      observed: [{ state: 'RUNNING', effects: [] }, { state: 'STOP_REQUESTED', effects: ['STOP_REQUEST'] }]
    }]
  });
  assert.equal(replayTimeout.state, 'PASS');
});
