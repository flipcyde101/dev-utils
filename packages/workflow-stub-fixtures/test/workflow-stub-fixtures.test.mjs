import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate, generatePack } from '../src/tools/workflow-stub-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/workflow-stub-fixtures.json', import.meta.url));

const spec = (overrides = {}) => ({
  schemaVersion: 1,
  seed: 'seed-test',
  policy: { maxAttempts: 3, dedupeByIdempotencyKey: true },
  cases: [
    { caseId: 'sched', adapter: 'scheduling', scenario: 'success' },
    { caseId: 'crm', adapter: 'crm', scenario: 'recover', failures: 1 }
  ],
  replay: [
    { eventId: 'e1', caseId: 'sched' },
    { eventId: 'e2', caseId: 'sched' }
  ],
  ...overrides
});

test('saved fixture loads and passes; duplicate replay produces one effect', async () => {
  assert.equal(typeof description, 'string');
  assert.ok(!description.includes('\n'));
  assert.equal(typeof usage, 'string');
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.details.adapters, ['scheduling', 'crm', 'notification']);
  assert.equal(result.details.replay.duplicateExercised, true);
  assert.equal(result.details.replay.duplicateEventsIgnored, 2);
  assert.equal(result.details.replay.duplicateEffects, 0);
  // sched-ok, crm-recover and notify-ok each applied once; notify-exhaust has no effect.
  assert.equal(result.details.replay.effectsApplied, 3);
  const results = Object.fromEntries(result.details.replay.events.map((e) => [e.eventId, e.result]));
  assert.deepEqual(results, {
    'evt-001': 'applied',
    'evt-002': 'duplicate-ignored',
    'evt-003': 'applied',
    'evt-004': 'duplicate-ignored',
    'evt-005': 'failed-no-effect',
    'evt-006': 'applied'
  });

  const cli = spawnSync(process.execPath, ['cli.mjs', 'workflow-stub-fixtures', 'examples/workflow-stub-fixtures.json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true
  });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).status, 'pass');
});

test('generation is deterministic and keyed by seed and case', async () => {
  const fixture = await loadFixture(examplePath);
  const a = generatePack(fixture);
  const b = generatePack(structuredClone(fixture));
  assert.deepEqual(a, b);
  assert.match(a.digest, /^[a-f0-9]{64}$/);
  const other = generatePack({ ...fixture, seed: 'seed-synthetic-002' });
  assert.notEqual(other.digest, a.digest);
  const keys = a.cases.map((c) => c.idempotencyKey);
  assert.equal(new Set(keys).size, keys.length);
  for (const stub of a.cases) {
    for (const attempt of stub.attempts) assert.equal(attempt.request.idempotencyKey, stub.idempotencyKey);
  }
});

test('failure and recovery cases are finite and bounded', async () => {
  const pack = generatePack(await loadFixture(examplePath));
  const byId = Object.fromEntries(pack.cases.map((c) => [c.caseId, c]));
  assert.equal(byId['sched-ok'].outcome, 'applied');
  assert.equal(byId['sched-ok'].attempts.length, 1);
  assert.equal(byId['crm-recover'].outcome, 'recovered');
  assert.deepEqual(byId['crm-recover'].attempts.map((a) => a.response.status), [503, 429, 200]);
  assert.equal(byId['notify-exhaust'].outcome, 'failed');
  assert.equal(byId['notify-exhaust'].attempts.length, 3);
  assert.equal(byId['notify-exhaust'].effectId, null);
  for (const stub of pack.cases) assert.ok(stub.attempts.length <= 3);
});

test('generated values stay synthetic: no urls, emails or real recipients', async () => {
  const pack = generatePack(await loadFixture(examplePath));
  const text = JSON.stringify(pack);
  assert.ok(!/:\/\//.test(text));
  assert.ok(!text.includes('@'));
  assert.ok(!/https?/i.test(text));
  const notify = pack.cases.find((c) => c.adapter === 'notification');
  assert.match(notify.attempts[0].request.body.recipientRef, /^recipient-[a-f0-9]{8}$/);
});

test('a stub that does not dedupe on the idempotency key fails with DUPLICATE_EFFECT', () => {
  const result = evaluate(spec({ policy: { maxAttempts: 3, dedupeByIdempotencyKey: false } }));
  assert.equal(result.status, 'fail');
  assert.equal(result.findings[0].code, 'DUPLICATE_EFFECT');
  assert.equal(result.findings[0].path, 'replay[1]');
  assert.equal(result.details.replay.duplicateEffects, 1);
  assert.equal(result.details.replay.effectsApplied, 2);
});

test('a stale expected digest fails and a matching digest passes', () => {
  const base = evaluate(spec());
  assert.equal(base.status, 'pass');
  assert.equal(base.details.replay.effectsApplied, 1);
  const ok = evaluate(spec({ expectedDigest: base.details.packDigest }));
  assert.equal(ok.status, 'pass');
  const stale = evaluate(spec({ expectedDigest: 'a'.repeat(64) }));
  assert.equal(stale.status, 'fail');
  assert.equal(stale.findings[0].code, 'PACK_DIGEST_MISMATCH');
});

test('no replayed duplicate leaves duplicate handling unknown', () => {
  const none = evaluate(spec({ replay: undefined }));
  assert.equal(none.status, 'unknown');
  assert.equal(none.findings[0].code, 'REPLAY_DUPLICATE_NOT_EXERCISED');
  const single = evaluate(spec({ replay: [{ eventId: 'e1', caseId: 'sched' }, { eventId: 'e2', caseId: 'crm' }] }));
  assert.equal(single.status, 'unknown');
  assert.equal(single.details.replay.effectsApplied, 2);
});

test('repeating a case that exhausts every attempt does not prove duplicate suppression', () => {
  const exhaustCases = [
    { caseId: 'sched', adapter: 'scheduling', scenario: 'success' },
    { caseId: 'boom', adapter: 'notification', scenario: 'exhaust' }
  ];
  const exhaustOnly = evaluate(
    spec({
      cases: exhaustCases,
      replay: [
        { eventId: 'e1', caseId: 'boom' },
        { eventId: 'e2', caseId: 'boom' },
        { eventId: 'e3', caseId: 'sched' }
      ]
    })
  );
  assert.equal(exhaustOnly.status, 'unknown');
  assert.equal(exhaustOnly.findings[0].code, 'REPLAY_DUPLICATE_NOT_EXERCISED');
  assert.match(exhaustOnly.findings[0].message, /never produce an effect/);
  assert.equal(exhaustOnly.details.replay.duplicateExercised, false);
  assert.deepEqual(exhaustOnly.details.replay.repeatedEligibleCases, []);
  assert.deepEqual(exhaustOnly.details.replay.repeatedCasesWithoutEffect, ['boom']);
  assert.equal(exhaustOnly.details.replay.effectsApplied, 1);

  const onlyExhaust = evaluate(
    spec({
      cases: [{ caseId: 'boom', adapter: 'notification', scenario: 'exhaust' }],
      replay: [
        { eventId: 'e1', caseId: 'boom' },
        { eventId: 'e2', caseId: 'boom' }
      ]
    })
  );
  assert.equal(onlyExhaust.status, 'unknown');
  assert.equal(onlyExhaust.details.replay.effectsApplied, 0);

  // With dedupe disabled an exhaust-only repeat still cannot show a duplicate effect, so it stays unknown.
  const noDedupe = evaluate(
    spec({
      policy: { maxAttempts: 3, dedupeByIdempotencyKey: false },
      cases: exhaustCases,
      replay: [
        { eventId: 'e1', caseId: 'boom' },
        { eventId: 'e2', caseId: 'boom' }
      ]
    })
  );
  assert.equal(noDedupe.status, 'unknown');

  // An eligible repeat next to the exhaust repeat does exercise duplicate handling and verifies exactly one effect.
  const both = evaluate(
    spec({
      cases: exhaustCases,
      replay: [
        { eventId: 'e1', caseId: 'boom' },
        { eventId: 'e2', caseId: 'boom' },
        { eventId: 'e3', caseId: 'sched' },
        { eventId: 'e4', caseId: 'sched' }
      ]
    })
  );
  assert.equal(both.status, 'pass');
  assert.equal(both.details.replay.duplicateExercised, true);
  assert.deepEqual(both.details.replay.repeatedEligibleCases, ['sched']);
  assert.equal(both.details.replay.effectsApplied, 1);
  assert.equal(both.details.replay.duplicateEventsIgnored, 1);
});

test('values outside the synthetic fixture schema are rejected with TypeError', () => {
  assert.throws(() => evaluate(null), TypeError);
  assert.throws(() => evaluate(spec({ schemaVersion: 2 })), TypeError);
  assert.throws(() => evaluate(spec({ extra: 1 })), TypeError);
  assert.throws(() => evaluate(spec({ seed: 'https://example.invalid/x' })), TypeError);
  assert.throws(() => evaluate(spec({ seed: 'Upper' })), TypeError);
  assert.throws(() => evaluate(spec({ policy: { maxAttempts: 9, dedupeByIdempotencyKey: true } })), TypeError);
  assert.throws(() => evaluate(spec({ policy: { maxAttempts: 3 } })), TypeError);
  assert.throws(() => evaluate(spec({ cases: [] })), TypeError);
  assert.throws(
    () => evaluate(spec({ cases: [{ caseId: 'person@host', adapter: 'crm', scenario: 'success' }] })),
    TypeError
  );
  assert.throws(() => evaluate(spec({ cases: [{ caseId: 'a', adapter: 'billing', scenario: 'success' }] })), TypeError);
  assert.throws(() => evaluate(spec({ cases: [{ caseId: 'a', adapter: 'crm', scenario: 'loop' }] })), TypeError);
  assert.throws(
    () => evaluate(spec({ cases: [{ caseId: 'a', adapter: 'crm', scenario: 'recover', failures: 3 }] })),
    TypeError
  );
  assert.throws(
    () => evaluate(spec({ cases: [{ caseId: 'a', adapter: 'crm', scenario: 'success', failures: 1 }] })),
    TypeError
  );
  assert.throws(
    () => evaluate(spec({ cases: [{ caseId: 'a', adapter: 'crm', scenario: 'success', recipient: 'x' }] })),
    TypeError
  );
  assert.throws(
    () =>
      evaluate(
        spec({
          cases: [
            { caseId: 'a', adapter: 'crm', scenario: 'success' },
            { caseId: 'a', adapter: 'crm', scenario: 'success' }
          ]
        })
      ),
    TypeError
  );
  assert.throws(() => evaluate(spec({ replay: [{ eventId: 'e1', caseId: 'missing' }] })), TypeError);
  assert.throws(
    () => evaluate(spec({ replay: [{ eventId: 'e1', caseId: 'sched' }, { eventId: 'e1', caseId: 'sched' }] })),
    TypeError
  );
  assert.throws(() => evaluate(spec({ expectedDigest: 'XYZ' })), TypeError);
});
