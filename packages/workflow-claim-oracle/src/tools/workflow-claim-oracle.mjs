import { evaluateReplay } from '../vendor/replaybound-core.mjs';
import { FixtureInputError } from '../contract.mjs';
export const description =
  'Check recorded n8n worker reads, optimistic version claims, conflicts, retries and parent/child outcomes against a replaybound-backed reference.';

export const usage =
  'Supply schemaVersion 1 JSON with policy {maxRetries, initialVersion?} and executions[] of worker_read, claim_attempt, worker_lost, retry and finish records.';

const MODEL = 'n8n-claim-oracle-v1';
const TOP_KEYS = new Set(['schemaVersion', 'policy', 'executions']);
const POLICY_KEYS = new Set(['maxRetries', 'initialVersion']);
const EXEC_KEYS = new Set(['id', 'parentId', 'recordedOutcome', 'records']);
const RECORD_KEYS = {
  worker_read: new Set(['kind', 'workerId', 'version']),
  claim_attempt: new Set(['kind', 'workerId', 'expectedVersion', 'outcome', 'newVersion', 'observedStatus']),
  worker_lost: new Set(['kind', 'workerId', 'observedStatus']),
  retry: new Set(['kind', 'newVersion']),
  finish: new Set(['kind', 'workerId', 'status', 'observedStatus'])
};
const OBSERVED_STATUSES = new Set(['new', 'waiting', 'running', 'success', 'error', 'crashed']);
const STATUS_TO_STATE = {
  new: 'IDLE',
  waiting: 'IDLE',
  running: 'RUNNING',
  success: 'TERMINAL',
  error: 'TERMINAL',
  crashed: 'OUTCOME_UNKNOWN'
};
const OUTCOMES = new Set(['success', 'error']);

const MAX_EXECUTIONS = 64;
const MAX_RECORDS = 64;
const MAX_RETRIES = 10;
const MAX_VERSION = 1000000;
const SAFE_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new FixtureInputError(`Unsupported field in ${label}.`);
  }
}

function safeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value) || value.includes('..') || value.includes('://')) {
    throw new FixtureInputError(`${label} must be a safe identifier string.`);
  }
  return value;
}

function versionInt(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_VERSION) {
    throw new FixtureInputError(`${label} must be an integer between 0 and ${MAX_VERSION}.`);
  }
  return value;
}

function optionalObserved(value, label) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !OBSERVED_STATUSES.has(value)) {
    throw new FixtureInputError(`${label} must be one of new, waiting, running, success, error or crashed.`);
  }
  return value;
}

function parseRecord(raw, label) {
  if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
  const allowed = typeof raw.kind === 'string' ? RECORD_KEYS[raw.kind] : undefined;
  if (!allowed) throw new FixtureInputError(`${label}.kind must be worker_read, claim_attempt, worker_lost, retry or finish.`);
  assertAllowedKeys(raw, allowed, label);
  switch (raw.kind) {
    case 'worker_read':
      return {
        kind: raw.kind,
        workerId: safeId(raw.workerId, `${label}.workerId`),
        version: versionInt(raw.version, `${label}.version`)
      };
    case 'claim_attempt': {
      if (raw.outcome !== 'claimed' && raw.outcome !== 'conflict') {
        throw new FixtureInputError(`${label}.outcome must be claimed or conflict.`);
      }
      let newVersion = null;
      if (raw.outcome === 'claimed') {
        newVersion = versionInt(raw.newVersion, `${label}.newVersion`);
      } else if (raw.newVersion !== undefined) {
        throw new FixtureInputError(`${label}.newVersion is only allowed on a claimed outcome.`);
      }
      return {
        kind: raw.kind,
        workerId: safeId(raw.workerId, `${label}.workerId`),
        expectedVersion: versionInt(raw.expectedVersion, `${label}.expectedVersion`),
        outcome: raw.outcome,
        newVersion,
        observedStatus: optionalObserved(raw.observedStatus, `${label}.observedStatus`)
      };
    }
    case 'worker_lost':
      return {
        kind: raw.kind,
        workerId: safeId(raw.workerId, `${label}.workerId`),
        observedStatus: optionalObserved(raw.observedStatus, `${label}.observedStatus`)
      };
    case 'retry':
      return { kind: raw.kind, newVersion: versionInt(raw.newVersion, `${label}.newVersion`) };
    default: {
      if (!OUTCOMES.has(raw.status)) throw new FixtureInputError(`${label}.status must be success or error.`);
      return {
        kind: 'finish',
        workerId: safeId(raw.workerId, `${label}.workerId`),
        status: raw.status,
        observedStatus: optionalObserved(raw.observedStatus, `${label}.observedStatus`)
      };
    }
  }
}

function parseInput(input) {
  if (!isPlainObject(input) || input.schemaVersion !== 1) {
    throw new FixtureInputError('Input must be an object with schemaVersion 1.');
  }
  assertAllowedKeys(input, TOP_KEYS, 'input');
  if (!isPlainObject(input.policy)) throw new FixtureInputError('policy must be an object.');
  assertAllowedKeys(input.policy, POLICY_KEYS, 'policy');
  const { maxRetries } = input.policy;
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES) {
    throw new FixtureInputError(`policy.maxRetries must be an integer between 0 and ${MAX_RETRIES}.`);
  }
  const initialVersion =
    input.policy.initialVersion === undefined ? 0 : versionInt(input.policy.initialVersion, 'policy.initialVersion');

  if (!Array.isArray(input.executions) || input.executions.length < 1 || input.executions.length > MAX_EXECUTIONS) {
    throw new FixtureInputError(`executions must contain between 1 and ${MAX_EXECUTIONS} items.`);
  }
  const ids = new Set();
  const executions = input.executions.map((raw, i) => {
    const label = `executions[${i}]`;
    if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
    assertAllowedKeys(raw, EXEC_KEYS, label);
    const id = safeId(raw.id, `${label}.id`);
    if (ids.has(id)) throw new FixtureInputError(`${label}.id duplicates an earlier execution.`);
    ids.add(id);
    const parentId = raw.parentId === undefined || raw.parentId === null ? null : safeId(raw.parentId, `${label}.parentId`);
    if (parentId === id) throw new FixtureInputError(`${label}.parentId cannot reference itself.`);
    let recordedOutcome = null;
    if (raw.recordedOutcome !== undefined && raw.recordedOutcome !== null) {
      if (!OUTCOMES.has(raw.recordedOutcome)) throw new FixtureInputError(`${label}.recordedOutcome must be success, error or null.`);
      recordedOutcome = raw.recordedOutcome;
    }
    if (!Array.isArray(raw.records) || raw.records.length > MAX_RECORDS) {
      throw new FixtureInputError(`${label}.records must be an array of at most ${MAX_RECORDS} items.`);
    }
    return {
      id,
      parentId,
      recordedOutcome,
      records: raw.records.map((record, j) => parseRecord(record, `${label}.records[${j}]`))
    };
  });

  const byId = new Map(executions.map((e, index) => [e.id, index]));
  for (let i = 0; i < executions.length; i++) {
    const { parentId } = executions[i];
    if (parentId !== null && !byId.has(parentId)) {
      throw new FixtureInputError(`executions[${i}].parentId must reference an execution in this input.`);
    }
    let cursor = executions[i];
    for (let hops = 0; cursor.parentId !== null; hops++) {
      if (hops > executions.length) throw new FixtureInputError(`executions[${i}] has a parent cycle.`);
      cursor = executions[byId.get(cursor.parentId)];
    }
  }
  return { maxRetries, initialVersion, executions, byId };
}

function runReplayScenario(execId, scenario) {
  const observed = [];
  for (const state of scenario.observed) {
    if (state === null) break;
    observed.push({ state, effects: [] });
  }
  return evaluateReplay({
    schemaVersion: 1,
    scenarios: [{ id: `${execId}:a${scenario.attempt}`, events: scenario.events, observed }]
  });
}

function analyzeExecution(execution, execIndex, policy, add) {
  const state = {
    version: policy.initialVersion,
    holder: null,
    lost: false,
    attempt: 1,
    retries: 0,
    lastEnd: null,
    terminalDone: false
  };
  const reads = new Map();
  const attempts = [{ attempt: 1, readers: new Set(), recordedClaims: 0, referenceClaims: 0 }];
  const scenarios = [{ attempt: 1, events: [], observed: [], map: [] }];
  const base = `executions[${execIndex}].records`;
  const fail = (index, code, message, field) =>
    add('fail', execIndex, index, code, `${base}[${index}]${field ? '.' + field : ''}`, message);
  const unknown = (index, code, message) => add('unknown', execIndex, index, code, `${base}[${index}]`, message);

  execution.records.forEach((record, i) => {
    const cur = attempts[attempts.length - 1];
    const scenario = scenarios[scenarios.length - 1];
    switch (record.kind) {
      case 'worker_read': {
        if (record.version > state.version) {
          fail(i, 'IMPOSSIBLE_READ_VERSION', 'A worker read a version that the reference has not reached.', 'version');
        }
        reads.set(record.workerId, record.version);
        cur.readers.add(record.workerId);
        break;
      }
      case 'claim_attempt': {
        const readVersion = reads.get(record.workerId);
        if (readVersion === undefined) {
          unknown(i, 'READ_EVIDENCE_MISSING', 'No earlier worker read is recorded for this claim, so its expected version is unproven.');
        } else if (readVersion !== record.expectedVersion) {
          fail(i, 'CLAIM_VERSION_NOT_FROM_READ', 'The claim expected version differs from the version this worker last read.', 'expectedVersion');
        }
        const versionMatches = record.expectedVersion === state.version;
        const referenceClaimed = versionMatches && state.holder === null && !state.terminalDone;
        if (record.outcome === 'claimed') cur.recordedClaims++;
        if (record.outcome === 'claimed' && !referenceClaimed) {
          if (state.holder !== null || cur.referenceClaims > 0) {
            fail(i, 'STALE_DOUBLE_CLAIM', 'A second claim succeeded although another worker already holds this execution.', 'outcome');
          } else {
            fail(i, 'STALE_CLAIM_ACCEPTED', 'A claim with a stale expected version was accepted.', 'outcome');
          }
        } else if (record.outcome === 'conflict' && referenceClaimed) {
          fail(i, 'VALID_CLAIM_REJECTED', 'A claim with the current version and no holder was reported as a conflict.', 'outcome');
        } else if (record.outcome === 'claimed' && record.newVersion !== state.version + 1) {
          fail(i, 'VERSION_NOT_BUMPED', 'A successful claim must advance the version by exactly one.', 'newVersion');
        }
        if (versionMatches) {
          scenario.events.push({ name: 'START', runId: record.workerId });
          scenario.observed.push(record.observedStatus === null ? null : STATUS_TO_STATE[record.observedStatus]);
          scenario.map.push(i);
        }
        if (referenceClaimed) {
          state.version += 1;
          state.holder = record.workerId;
          cur.referenceClaims++;
        }
        break;
      }
      case 'worker_lost': {
        if (state.holder !== record.workerId) {
          fail(i, 'LOST_WORKER_NOT_HOLDER', 'A worker was reported lost but does not hold the claim.', 'workerId');
          break;
        }
        state.lost = true;
        state.lastEnd = 'lost';
        scenario.events.push({ name: 'DISCONNECT', runId: record.workerId });
        scenario.observed.push(record.observedStatus === null ? null : STATUS_TO_STATE[record.observedStatus]);
        scenario.map.push(i);
        break;
      }
      case 'retry': {
        if (state.terminalDone) {
          fail(i, 'RETRY_AFTER_TERMINAL', 'A retry was recorded after the execution already succeeded.');
        } else if (state.lastEnd !== 'lost' && state.lastEnd !== 'error') {
          fail(i, 'RETRY_NOT_ALLOWED', 'A retry needs a lost worker or an error finish in the current attempt.');
        }
        if (state.retries + 1 > policy.maxRetries) {
          fail(i, 'RETRY_CAP_EXCEEDED', 'This retry exceeds policy.maxRetries.');
        }
        if (record.newVersion !== state.version + 1) {
          fail(i, 'RETRY_VERSION_NOT_BUMPED', 'A retry must advance the version by exactly one.', 'newVersion');
        }
        state.retries += 1;
        state.attempt += 1;
        state.version += 1;
        state.holder = null;
        state.lost = false;
        state.lastEnd = null;
        state.terminalDone = false;
        attempts.push({ attempt: state.attempt, readers: new Set(), recordedClaims: 0, referenceClaims: 0 });
        scenarios.push({ attempt: state.attempt, events: [], observed: [], map: [] });
        break;
      }
      default: {
        if (state.terminalDone) {
          fail(i, 'DUPLICATE_FINISH', 'A finish was recorded after the execution already succeeded.');
          break;
        }
        if (state.holder !== record.workerId) {
          const code = state.holder === null ? 'FINISH_WITHOUT_CLAIM' : 'FINISH_BY_NON_HOLDER';
          fail(i, code, 'A finish came from a worker that does not hold the claim.', 'workerId');
          break;
        }
        if (state.lost) {
          fail(i, 'LATE_FINISH_FROM_LOST_WORKER', 'A finish arrived from a worker already reported lost.');
        }
        if ((record.observedStatus === 'success' || record.observedStatus === 'error') && record.observedStatus !== record.status) {
          fail(i, 'FINISH_STATUS_MISMATCH', 'The observed execution status disagrees with the finish status.', 'observedStatus');
        }
        state.lastEnd = record.status;
        if (record.status === 'success') state.terminalDone = true;
        scenario.events.push({ name: 'COMPLETED', runId: record.workerId });
        scenario.observed.push(record.observedStatus === null ? null : STATUS_TO_STATE[record.observedStatus]);
        scenario.map.push(i);
      }
    }
  });

  let checked = 0;
  let overall = 'PASS';
  for (const scenario of scenarios) {
    if (scenario.events.length === 0) continue;
    const result = runReplayScenario(execution.id, scenario);
    checked += result.checked;
    if (result.state === 'FAIL') {
      const eventIndex = result.counterexample.events.length - 1;
      const { expected, observed } = result.counterexample;
      add(
        'fail',
        execIndex,
        scenario.map[eventIndex],
        'LIFECYCLE_DIVERGENCE',
        `${base}[${scenario.map[eventIndex]}]`,
        `Recorded status diverges from the replaybound reference lifecycle (expected ${expected.state}, observed ${observed.state}).`
      );
      overall = 'FAIL';
    } else if (result.state === 'UNKNOWN' && overall !== 'FAIL') {
      overall = 'UNKNOWN';
      add(
        'unknown',
        execIndex,
        scenario.map[Math.min(result.checked, scenario.map.length - 1)],
        'LIFECYCLE_OBSERVATION_MISSING',
        `${base}[${scenario.map[Math.min(result.checked, scenario.map.length - 1)]}]`,
        'Recorded status is missing for part of this attempt, so the replaybound lifecycle comparison is incomplete.'
      );
    }
  }
  const replaySummary = { checked, state: overall };

  let referenceOutcome = 'pending';
  if (state.lastEnd === 'success') referenceOutcome = 'success';
  else if ((state.lastEnd === 'error' || state.lastEnd === 'lost') && state.retries >= policy.maxRetries) {
    referenceOutcome = 'error';
  }

  return {
    referenceOutcome,
    attempts: attempts.length,
    retriesUsed: state.retries,
    finalVersion: state.version,
    recordCount: execution.records.length,
    claimAttempts: execution.records.filter((r) => r.kind === 'claim_attempt').length,
    attemptSummaries: attempts.map((a) => ({
      attempt: a.attempt,
      readers: a.readers.size,
      recordedSuccessfulClaims: a.recordedClaims,
      referenceSuccessfulClaims: a.referenceClaims
    })),
    replayboundLifecycle: replaySummary
  };
}

export function evaluate(input) {
  const policy = parseInput(input);
  const raw = [];
  const add = (level, execIndex, recordIndex, code, path, message) => {
    raw.push({ level, execIndex, recordIndex, finding: { code, path, message } });
  };

  const analyses = policy.executions.map((execution, index) => analyzeExecution(execution, index, policy, add));

  const children = new Map();
  policy.executions.forEach((execution, index) => {
    if (execution.parentId === null) return;
    const list = children.get(execution.parentId) ?? [];
    list.push(index);
    children.set(execution.parentId, list);
  });

  const expected = new Map();
  const expectedFor = (index) => {
    if (expected.has(index)) return expected.get(index);
    const own = analyses[index].referenceOutcome;
    const kids = (children.get(policy.executions[index].id) ?? []).map(expectedFor);
    let combined = own;
    if (own === 'success') {
      if (kids.includes('error')) combined = 'error';
      else if (kids.includes('pending')) combined = 'pending';
    }
    expected.set(index, combined);
    return combined;
  };

  policy.executions.forEach((execution, index) => {
    const combined = expectedFor(index);
    const own = analyses[index].referenceOutcome;
    const path = `executions[${index}].recordedOutcome`;
    const recorded = execution.recordedOutcome;
    if (recorded === null) {
      // No recorded terminal outcome. A pending reference is not a pass: without a recorded completion the
      // execution is unproven, whether it is empty, reader-only, claimed but unfinished, or terminal in the reference.
      const analysis = analyses[index];
      if (analysis.recordCount === 0) {
        add('unknown', index, -1, 'EXECUTION_RECORDS_EMPTY', `executions[${index}].records`, 'No records are captured for this execution, so nothing is proven.');
      } else if (analysis.claimAttempts === 0) {
        add('unknown', index, -1, 'CLAIM_EVIDENCE_MISSING', `executions[${index}].records`, 'No claim attempt is recorded for this execution, so a claim and its completion are unproven.');
      } else if (combined === 'pending') {
        add('unknown', index, 1e6, 'COMPLETION_EVIDENCE_MISSING', path, 'The execution has no recorded terminal completion, so its outcome is unproven.');
      } else {
        add('unknown', index, 1e6, 'TERMINAL_EVIDENCE_MISSING', path, 'The reference reaches a terminal outcome but none is recorded.');
      }
      return;
    }
    if (recorded === combined) return;
    let code = combined === 'pending' ? 'TERMINAL_BEFORE_COMPLETE' : 'TERMINAL_OUTCOME_MISMATCH';
    let message = `Recorded outcome ${recorded} differs from the reference outcome ${combined}.`;
    if (children.has(execution.id) && own === 'success' && combined !== 'success') {
      if (combined === 'error' && recorded === 'success') {
        code = 'PARENT_SUCCESS_WITH_FAILED_CHILD';
        message = 'The parent is recorded as success although a child execution ended in error.';
      } else if (combined === 'pending') {
        code = 'PARENT_TERMINAL_BEFORE_CHILD';
        message = 'The parent is recorded as terminal while a child execution is not complete.';
      }
    }
    add('fail', index, 1e6, code, path, message);
  });

  raw.sort((a, b) => a.execIndex - b.execIndex || a.recordIndex - b.recordIndex || (a.level === 'fail' ? -1 : 1));
  const findings = raw.map((entry) => entry.finding);
  const firstFail = raw.find((entry) => entry.level === 'fail');
  const hasUnknown = raw.some((entry) => entry.level === 'unknown');
  const status = firstFail ? 'fail' : hasUnknown ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      model: MODEL,
      replayboundAvailable: true,
      reuse: 'replaybound.evaluateReplay',
      maxRetries: policy.maxRetries,
      executionCount: policy.executions.length,
      firstDivergence: firstFail
        ? {
            executionId: policy.executions[firstFail.execIndex].id,
            recordIndex: firstFail.recordIndex >= 0 && firstFail.recordIndex < 1e6 ? firstFail.recordIndex : null,
            code: firstFail.finding.code
          }
        : null,
      executions: policy.executions.map((execution, index) => ({
        id: execution.id,
        parentId: execution.parentId,
        referenceOutcome: analyses[index].referenceOutcome,
        expectedOutcome: expected.get(index),
        recordedOutcome: execution.recordedOutcome,
        attempts: analyses[index].attempts,
        retriesUsed: analyses[index].retriesUsed,
        finalVersion: analyses[index].finalVersion,
        attemptSummaries: analyses[index].attemptSummaries,
        replayboundLifecycle: analyses[index].replayboundLifecycle
      }))
    }
  };
}
