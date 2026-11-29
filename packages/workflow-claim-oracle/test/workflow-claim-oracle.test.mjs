import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate } from '../src/tools/workflow-claim-oracle.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/workflow-claim-oracle.json', import.meta.url));

const read = (workerId, version) => ({ kind: 'worker_read', workerId, version });
const claim = (workerId, expectedVersion, outcome, newVersion, observedStatus = 'running') =>
  outcome === 'claimed'
    ? { kind: 'claim_attempt', workerId, expectedVersion, outcome, newVersion, observedStatus }
    : { kind: 'claim_attempt', workerId, expectedVersion, outcome, observedStatus };
const finish = (workerId, status, observedStatus = status) => ({ kind: 'finish', workerId, status, observedStatus });
const lost = (workerId) => ({ kind: 'worker_lost', workerId, observedStatus: 'crashed' });
const retry = (newVersion) => ({ kind: 'retry', newVersion });
const single = (maxRetries, records, recordedOutcome = null, extra = []) => ({
  schemaVersion: 1,
  policy: { maxRetries },
  executions: [{ id: 'exec-1', recordedOutcome, records }, ...extra]
});
const codes = (result) => result.findings.map((f) => f.code);

test('saved fixture loads and passes with one claim per attempt, via evaluator and CLI', async () => {
  assert.equal(typeof description, 'string');
  assert.ok(!description.includes('\n'));
  assert.equal(typeof usage, 'string');
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.replayboundAvailable, true);
  assert.equal(result.details.firstDivergence, null);
  const race = result.details.executions.find((e) => e.id === 'exec-101');
  assert.equal(race.attemptSummaries[0].readers, 2);
  assert.equal(race.attemptSummaries[0].recordedSuccessfulClaims, 1);
  const retried = result.details.executions.find((e) => e.id === 'exec-102');
  assert.equal(retried.attempts, 2);
  assert.equal(retried.retriesUsed, 1);
  assert.equal(retried.referenceOutcome, 'success');
  assert.equal(result.details.executions.find((e) => e.id === 'exec-100').expectedOutcome, 'success');

  const cli = spawnSync(process.execPath, ['cli.mjs', 'workflow-claim-oracle', 'examples/workflow-claim-oracle.json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true
  });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).status, 'pass');
});

test('two workers that both claim the same read version fail with the first divergence', () => {
  const result = evaluate(
    single(
      2,
      [
        read('worker-a', 0),
        read('worker-b', 0),
        claim('worker-a', 0, 'claimed', 1),
        claim('worker-b', 0, 'claimed', 1),
        finish('worker-a', 'success')
      ],
      'success'
    )
  );
  assert.equal(result.status, 'fail');
  assert.ok(codes(result).includes('STALE_DOUBLE_CLAIM'));
  assert.deepEqual(result.details.firstDivergence, { executionId: 'exec-1', recordIndex: 3, code: 'STALE_DOUBLE_CLAIM' });
  assert.equal(result.details.executions[0].attemptSummaries[0].recordedSuccessfulClaims, 2);
  assert.equal(result.details.executions[0].attemptSummaries[0].referenceSuccessfulClaims, 1);
});

test('stale claim after retry, rejected valid claim and unbumped versions fail', () => {
  const stale = evaluate(
    single(
      2,
      [
        read('worker-a', 0),
        claim('worker-a', 0, 'claimed', 1),
        lost('worker-a'),
        retry(2),
        read('worker-a', 0),
        claim('worker-a', 0, 'claimed', 1)
      ]
    )
  );
  assert.equal(stale.status, 'fail');
  assert.ok(codes(stale).includes('STALE_CLAIM_ACCEPTED'));

  const rejected = evaluate(single(0, [read('worker-a', 0), claim('worker-a', 0, 'conflict', undefined)]));
  assert.ok(codes(rejected).includes('VALID_CLAIM_REJECTED'));

  const unbumped = evaluate(single(0, [read('worker-a', 0), claim('worker-a', 0, 'claimed', 5)]));
  assert.ok(codes(unbumped).includes('VERSION_NOT_BUMPED'));

  const mismatchedRead = evaluate(single(0, [read('worker-a', 0), claim('worker-a', 3, 'conflict', undefined)]));
  assert.ok(codes(mismatchedRead).includes('CLAIM_VERSION_NOT_FROM_READ'));

  const future = evaluate(single(0, [read('worker-a', 9)]));
  assert.ok(codes(future).includes('IMPOSSIBLE_READ_VERSION'));
});

test('retry cap, retry ordering and lost or non-holder finishes are enforced', () => {
  const overCap = evaluate(
    single(1, [
      read('w1', 0),
      claim('w1', 0, 'claimed', 1),
      lost('w1'),
      retry(2),
      read('w2', 2),
      claim('w2', 2, 'claimed', 3),
      lost('w2'),
      retry(4)
    ])
  );
  assert.equal(overCap.status, 'fail');
  assert.deepEqual(overCap.details.firstDivergence, { executionId: 'exec-1', recordIndex: 7, code: 'RETRY_CAP_EXCEEDED' });

  const atCap = evaluate(
    single(1, [read('w1', 0), claim('w1', 0, 'claimed', 1), lost('w1'), retry(2), read('w2', 2), claim('w2', 2, 'claimed', 3), lost('w2')], 'error')
  );
  assert.equal(atCap.status, 'pass');
  assert.equal(atCap.details.executions[0].referenceOutcome, 'error');

  assert.ok(codes(evaluate(single(2, [retry(1)]))).includes('RETRY_NOT_ALLOWED'));
  assert.ok(
    codes(evaluate(single(2, [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'success'), retry(2)]))).includes(
      'RETRY_AFTER_TERMINAL'
    )
  );
  assert.ok(
    codes(evaluate(single(2, [read('w1', 0), claim('w1', 0, 'claimed', 1), lost('w1'), retry(9)]))).includes(
      'RETRY_VERSION_NOT_BUMPED'
    )
  );
  assert.ok(
    codes(evaluate(single(2, [read('w1', 0), read('w2', 0), claim('w1', 0, 'claimed', 1), finish('w2', 'success')]))).includes(
      'FINISH_BY_NON_HOLDER'
    )
  );
  assert.ok(codes(evaluate(single(2, [finish('w1', 'success')]))).includes('FINISH_WITHOUT_CLAIM'));
  assert.ok(
    codes(
      evaluate(single(2, [read('w1', 0), claim('w1', 0, 'claimed', 1), lost('w1'), finish('w1', 'success', 'success')]))
    ).includes('LATE_FINISH_FROM_LOST_WORKER')
  );
});

test('terminal parent and child outcomes are checked', () => {
  const failedChild = {
    id: 'exec-2',
    parentId: 'exec-1',
    recordedOutcome: 'error',
    records: [read('w2', 0), claim('w2', 0, 'claimed', 1), finish('w2', 'error')]
  };
  const parentRecords = [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'success')];
  const wrongParent = evaluate(single(0, parentRecords, 'success', [failedChild]));
  assert.equal(wrongParent.status, 'fail');
  assert.ok(codes(wrongParent).includes('PARENT_SUCCESS_WITH_FAILED_CHILD'));

  const rightParent = evaluate(single(0, parentRecords, 'error', [failedChild]));
  assert.equal(rightParent.status, 'pass');
  assert.equal(rightParent.details.executions[0].expectedOutcome, 'error');
  assert.equal(rightParent.details.executions[0].referenceOutcome, 'success');

  const pendingChild = { id: 'exec-2', parentId: 'exec-1', records: [read('w2', 0), claim('w2', 0, 'claimed', 1)] };
  const early = evaluate(single(0, parentRecords, 'success', [pendingChild]));
  assert.equal(early.status, 'fail');
  assert.ok(codes(early).includes('PARENT_TERMINAL_BEFORE_CHILD'));

  const mismatch = evaluate(single(0, parentRecords, 'error'));
  assert.ok(codes(mismatch).includes('TERMINAL_OUTCOME_MISMATCH'));
  const premature = evaluate(single(2, [read('w1', 0), claim('w1', 0, 'claimed', 1)], 'success'));
  assert.ok(codes(premature).includes('TERMINAL_BEFORE_COMPLETE'));
});

test('lifecycle divergence from replaybound is located at the record', () => {
  const diverged = evaluate(
    single(0, [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'success', 'running')], 'success')
  );
  assert.equal(diverged.status, 'fail');
  assert.deepEqual(diverged.details.firstDivergence, { executionId: 'exec-1', recordIndex: 2, code: 'LIFECYCLE_DIVERGENCE' });
  const finding = diverged.findings.find((f) => f.code === 'LIFECYCLE_DIVERGENCE');
  assert.equal(finding.path, 'executions[0].records[2]');
  assert.equal(diverged.details.executions[0].replayboundLifecycle.state, 'FAIL');
});

test('missing evidence stays unknown rather than pass or fail', () => {
  const noTerminal = evaluate(single(0, [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'success')], null));
  assert.equal(noTerminal.status, 'unknown');
  assert.deepEqual(codes(noTerminal), ['TERMINAL_EVIDENCE_MISSING']);

  const noRead = evaluate(single(0, [claim('w1', 0, 'claimed', 1), finish('w1', 'success')], 'success'));
  assert.equal(noRead.status, 'unknown');
  assert.ok(codes(noRead).includes('READ_EVIDENCE_MISSING'));

  const noObservation = evaluate(
    single(0, [read('w1', 0), { kind: 'claim_attempt', workerId: 'w1', expectedVersion: 0, outcome: 'claimed', newVersion: 1 }], null)
  );
  assert.equal(noObservation.status, 'unknown');
  assert.ok(codes(noObservation).includes('LIFECYCLE_OBSERVATION_MISSING'));

  const withFail = evaluate(
    single(0, [read('w1', 0), read('w2', 0), claim('w1', 0, 'claimed', 1), claim('w2', 0, 'claimed', 1)], null)
  );
  assert.equal(withFail.status, 'fail');
});

test('empty, reader-only and unfinished executions without a recorded terminal outcome never pass', () => {
  const empty = evaluate(single(2, [], null));
  assert.equal(empty.status, 'unknown');
  assert.deepEqual(codes(empty), ['EXECUTION_RECORDS_EMPTY']);
  assert.equal(empty.findings[0].path, 'executions[0].records');

  const readerOnly = evaluate(single(2, [read('w1', 0), read('w2', 0)], null));
  assert.equal(readerOnly.status, 'unknown');
  assert.deepEqual(codes(readerOnly), ['CLAIM_EVIDENCE_MISSING']);

  const unfinished = evaluate(single(2, [read('w1', 0), claim('w1', 0, 'claimed', 1)], null));
  assert.equal(unfinished.status, 'unknown');
  assert.deepEqual(codes(unfinished), ['COMPLETION_EVIDENCE_MISSING']);

  const lostNoRetry = evaluate(single(2, [read('w1', 0), claim('w1', 0, 'claimed', 1), lost('w1')], null));
  assert.equal(lostNoRetry.status, 'unknown');
  assert.deepEqual(codes(lostNoRetry), ['COMPLETION_EVIDENCE_MISSING']);

  const parentWaitingOnChild = evaluate(
    single(0, [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'success')], null, [
      { id: 'exec-2', parentId: 'exec-1', recordedOutcome: null, records: [read('w2', 0), claim('w2', 0, 'claimed', 1)] }
    ])
  );
  assert.equal(parentWaitingOnChild.status, 'unknown');
  assert.equal(parentWaitingOnChild.findings.filter((f) => f.code === 'COMPLETION_EVIDENCE_MISSING').length, 2);

  // One unproven execution keeps an otherwise clean multi-execution input from passing.
  const mixed = evaluate(
    single(0, [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'success')], 'success', [
      { id: 'exec-2', records: [] }
    ])
  );
  assert.equal(mixed.status, 'unknown');
});

test('definite divergence still takes precedence over missing completion, and legitimate terminals still pass', () => {
  const failWins = evaluate(single(0, [read('w1', 0), read('w2', 0), claim('w1', 0, 'claimed', 1), claim('w2', 0, 'claimed', 1)], null));
  assert.equal(failWins.status, 'fail');
  assert.ok(codes(failWins).includes('STALE_DOUBLE_CLAIM'));
  assert.ok(codes(failWins).includes('COMPLETION_EVIDENCE_MISSING'));

  const emptyWithOutcome = evaluate(single(0, [], 'success'));
  assert.equal(emptyWithOutcome.status, 'fail');
  assert.ok(codes(emptyWithOutcome).includes('TERMINAL_BEFORE_COMPLETE'));

  const success = evaluate(single(0, [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'success')], 'success'));
  assert.equal(success.status, 'pass');
  const exhausted = evaluate(single(0, [read('w1', 0), claim('w1', 0, 'claimed', 1), finish('w1', 'error')], 'error'));
  assert.equal(exhausted.status, 'pass');
  assert.equal(exhausted.details.executions[0].referenceOutcome, 'error');
});

test('results are deterministic and never echo raw input values', () => {
  const input = single(0, [read('worker-secretish', 0), claim('worker-secretish', 0, 'claimed', 1), finish('worker-secretish', 'error', 'success')], 'error');
  const a = evaluate(input);
  const b = evaluate(structuredClone(input));
  assert.deepEqual(a, b);
  assert.ok(codes(a).includes('FINISH_STATUS_MISMATCH'));
  assert.ok(!JSON.stringify(a.findings).includes('secretish'));
});

test('structural violations throw TypeError', () => {
  const ok = () => single(2, [read('w1', 0)]);
  assert.throws(() => evaluate(null), TypeError);
  assert.throws(() => evaluate({ ...ok(), schemaVersion: 2 }), TypeError);
  assert.throws(() => evaluate({ ...ok(), extra: true }), TypeError);
  assert.throws(() => evaluate({ ...ok(), policy: { maxRetries: -1 } }), TypeError);
  assert.throws(() => evaluate({ ...ok(), executions: [] }), TypeError);
  assert.throws(() => evaluate(single(2, [{ kind: 'worker_read', workerId: 'w1', version: 0, token: 'x' }])), TypeError);
  assert.throws(() => evaluate(single(2, [{ kind: 'nope' }])), TypeError);
  assert.throws(() => evaluate(single(2, [read('https://host/x', 0)])), TypeError);
  assert.throws(
    () => evaluate(single(2, [{ kind: 'claim_attempt', workerId: 'w1', expectedVersion: 0, outcome: 'claimed' }])),
    TypeError
  );
  assert.throws(
    () => evaluate(single(2, [{ kind: 'claim_attempt', workerId: 'w1', expectedVersion: 0, outcome: 'conflict', newVersion: 1 }])),
    TypeError
  );
  assert.throws(() => evaluate(single(2, [], 'maybe')), TypeError);
  assert.throws(() => evaluate(single(2, [], null, [{ id: 'exec-1', records: [] }])), TypeError);
  assert.throws(() => evaluate(single(2, [], null, [{ id: 'exec-2', parentId: 'missing', records: [] }])), TypeError);
  const cycle = {
    schemaVersion: 1,
    policy: { maxRetries: 0 },
    executions: [
      { id: 'a', parentId: 'b', records: [] },
      { id: 'b', parentId: 'a', records: [] }
    ]
  };
  assert.throws(() => evaluate(cycle), TypeError);
});
