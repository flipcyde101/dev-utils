import { FixtureInputError } from '../contract.mjs';
import { createHash } from 'node:crypto';

export const description =
  'Generate deterministic synthetic scheduling, CRM and notification stub exchanges with idempotency keys and bounded failure cases, then replay duplicates.';

export const usage =
  'Supply schemaVersion 1 JSON with seed, policy {maxAttempts, dedupeByIdempotencyKey}, cases[] and replay[] events; values outside the synthetic schema are rejected.';

const TOP_KEYS = new Set(['schemaVersion', 'seed', 'policy', 'cases', 'replay', 'expectedDigest']);
const POLICY_KEYS = new Set(['maxAttempts', 'dedupeByIdempotencyKey']);
const CASE_KEYS = new Set(['caseId', 'adapter', 'scenario', 'failures']);
const REPLAY_KEYS = new Set(['eventId', 'caseId']);

const ADAPTERS = ['scheduling', 'crm', 'notification'];
const SCENARIOS = ['success', 'recover', 'exhaust'];
const MAX_CASES = 24;
const MAX_REPLAY = 64;
const MAX_ATTEMPTS = 4;
const SYNTHETIC_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
// Generated values must stay inside this closed vocabulary.
const GENERATED_VALUE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FORBIDDEN_VALUE_RE = /(?:[a-z][a-z0-9+.-]*:\/\/|@|\bwww\.|\.(?:com|net|org|io)\b)/i;
const STAGES = ['lead', 'qualified', 'customer'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new FixtureInputError(`Unsupported field in ${label}.`);
  }
}

function syntheticId(value, label) {
  if (typeof value !== 'string' || !SYNTHETIC_ID_RE.test(value)) {
    throw new FixtureInputError(`${label} must be a lowercase synthetic identifier of letters, digits and hyphens.`);
  }
  return value;
}

function parseInput(input) {
  if (!isPlainObject(input) || input.schemaVersion !== 1) {
    throw new FixtureInputError('Input must be an object with schemaVersion 1.');
  }
  assertAllowedKeys(input, TOP_KEYS, 'input');
  const seed = syntheticId(input.seed, 'seed');
  if (!isPlainObject(input.policy)) throw new FixtureInputError('policy must be an object.');
  assertAllowedKeys(input.policy, POLICY_KEYS, 'policy');
  const { maxAttempts } = input.policy;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS) {
    throw new FixtureInputError(`policy.maxAttempts must be an integer between 1 and ${MAX_ATTEMPTS}.`);
  }
  const dedupe = input.policy.dedupeByIdempotencyKey;
  if (typeof dedupe !== 'boolean') throw new FixtureInputError('policy.dedupeByIdempotencyKey must be a boolean.');

  if (!Array.isArray(input.cases) || input.cases.length < 1 || input.cases.length > MAX_CASES) {
    throw new FixtureInputError(`cases must contain between 1 and ${MAX_CASES} items.`);
  }
  const caseIds = new Set();
  const cases = input.cases.map((raw, i) => {
    const label = `cases[${i}]`;
    if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
    assertAllowedKeys(raw, CASE_KEYS, label);
    const caseId = syntheticId(raw.caseId, `${label}.caseId`);
    if (caseIds.has(caseId)) throw new FixtureInputError(`${label}.caseId duplicates an earlier case.`);
    caseIds.add(caseId);
    if (!ADAPTERS.includes(raw.adapter)) throw new FixtureInputError(`${label}.adapter must be scheduling, crm or notification.`);
    if (!SCENARIOS.includes(raw.scenario)) throw new FixtureInputError(`${label}.scenario must be success, recover or exhaust.`);
    let failures = 0;
    if (raw.scenario === 'recover') {
      if (!Number.isInteger(raw.failures) || raw.failures < 1 || raw.failures >= maxAttempts) {
        throw new FixtureInputError(`${label}.failures must be an integer from 1 to policy.maxAttempts minus 1.`);
      }
      failures = raw.failures;
    } else if (raw.failures !== undefined) {
      throw new FixtureInputError(`${label}.failures is only allowed for the recover scenario.`);
    }
    return { caseId, adapter: raw.adapter, scenario: raw.scenario, failures };
  });

  let replay = [];
  if (input.replay !== undefined) {
    if (!Array.isArray(input.replay) || input.replay.length > MAX_REPLAY) {
      throw new FixtureInputError(`replay must be an array of at most ${MAX_REPLAY} events.`);
    }
    const eventIds = new Set();
    replay = input.replay.map((raw, i) => {
      const label = `replay[${i}]`;
      if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
      assertAllowedKeys(raw, REPLAY_KEYS, label);
      const eventId = syntheticId(raw.eventId, `${label}.eventId`);
      if (eventIds.has(eventId)) throw new FixtureInputError(`${label}.eventId duplicates an earlier event.`);
      eventIds.add(eventId);
      const caseId = syntheticId(raw.caseId, `${label}.caseId`);
      if (!caseIds.has(caseId)) throw new FixtureInputError(`${label}.caseId must reference a case in this input.`);
      return { eventId, caseId };
    });
  }

  let expectedDigest = null;
  if (input.expectedDigest !== undefined) {
    if (typeof input.expectedDigest !== 'string' || !DIGEST_RE.test(input.expectedDigest)) {
      throw new FixtureInputError('expectedDigest must be a 64 character lowercase hex digest.');
    }
    expectedDigest = input.expectedDigest;
  }
  return { seed, maxAttempts, dedupe, cases, replay, expectedDigest };
}

function digestParts(...parts) {
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

function shortHash(length, ...parts) {
  return digestParts(...parts).slice(0, length);
}

function requestFor(seed, spec, attempt, idempotencyKey) {
  const ref = (prefix, tag) => `${prefix}-${shortHash(8, seed, spec.caseId, tag)}`;
  const requestId = `req-${shortHash(12, seed, spec.caseId, 'request', attempt)}`;
  const pick = (list, tag) => list[parseInt(shortHash(4, seed, spec.caseId, tag), 16) % list.length];
  if (spec.adapter === 'scheduling') {
    return {
      requestId,
      operation: 'scheduling.create_booking',
      idempotencyKey,
      body: {
        slotRef: ref('slot', 'slot'),
        attendeeRef: ref('attendee', 'attendee'),
        durationMinutes: pick([15, 30, 45, 60], 'duration')
      }
    };
  }
  if (spec.adapter === 'crm') {
    return {
      requestId,
      operation: 'crm.upsert_contact',
      idempotencyKey,
      body: { contactRef: ref('contact', 'contact'), stage: pick(STAGES, 'stage') }
    };
  }
  return {
    requestId,
    operation: 'notification.send',
    idempotencyKey,
    body: { recipientRef: ref('recipient', 'recipient'), templateId: ref('tmpl', 'template'), channel: 'stub-channel' }
  };
}

function buildCase(seed, maxAttempts, spec) {
  const idempotencyKey = `idem-${spec.adapter}-${shortHash(16, seed, 'idempotency', spec.caseId)}`;
  const failingAttempts = spec.scenario === 'success' ? 0 : spec.scenario === 'recover' ? spec.failures : maxAttempts;
  const attempts = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const request = requestFor(seed, spec, attempt, idempotencyKey);
    let response;
    if (attempt <= failingAttempts) {
      const limited = attempt % 2 === 0;
      response = {
        status: limited ? 429 : 503,
        body: { ok: false, error: limited ? 'stub-rate-limited' : 'stub-unavailable', retryable: true }
      };
    } else {
      response = { status: 200, body: { ok: true, effectId: `eff-${shortHash(12, seed, 'effect', spec.caseId)}` } };
    }
    attempts.push({ attempt, request, response });
    if (response.status === 200) break;
  }
  const last = attempts[attempts.length - 1];
  const outcome = last.response.status !== 200 ? 'failed' : attempts.length === 1 ? 'applied' : 'recovered';
  return {
    caseId: spec.caseId,
    adapter: spec.adapter,
    scenario: spec.scenario,
    idempotencyKey,
    attempts,
    outcome,
    effectId: outcome === 'failed' ? null : last.response.body.effectId
  };
}

export function generatePack(input) {
  const parsed = parseInput(input);
  return buildPack(parsed);
}

function buildPack(parsed) {
  const cases = parsed.cases.map((spec) => buildCase(parsed.seed, parsed.maxAttempts, spec));
  const digest = digestParts(JSON.stringify(cases));
  return { cases, digest };
}

function collectStrings(value, out, path) {
  if (typeof value === 'string') out.push({ path, value });
  else if (Array.isArray(value)) value.forEach((item, i) => collectStrings(item, out, `${path}[${i}]`));
  else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) collectStrings(item, out, `${path}.${key}`);
  }
}

function replayEvents(parsed, pack) {
  const byId = new Map(pack.cases.map((c) => [c.caseId, c]));
  const ledger = new Map();
  const counts = new Map();
  const results = [];
  let duplicatesIgnored = 0;
  for (const event of parsed.replay) {
    const stub = byId.get(event.caseId);
    if (stub.outcome === 'failed') {
      results.push({ eventId: event.eventId, caseId: event.caseId, result: 'failed-no-effect' });
      continue;
    }
    if (parsed.dedupe && ledger.has(stub.idempotencyKey)) {
      duplicatesIgnored++;
      results.push({ eventId: event.eventId, caseId: event.caseId, result: 'duplicate-ignored' });
      continue;
    }
    const applied = (counts.get(stub.idempotencyKey) ?? 0) + 1;
    counts.set(stub.idempotencyKey, applied);
    ledger.set(stub.idempotencyKey, stub.effectId);
    results.push({ eventId: event.eventId, caseId: event.caseId, result: 'applied' });
  }
  return { results, counts, duplicatesIgnored };
}

export function evaluate(input) {
  const parsed = parseInput(input);
  const findings = [];
  const pack = buildPack(parsed);

  const again = buildPack(parsed);
  if (again.digest !== pack.digest) {
    findings.push({ code: 'GENERATION_NOT_DETERMINISTIC', path: 'pack', message: 'Two generations from the same input produced different packs.' });
  }

  const strings = [];
  collectStrings(pack.cases, strings, 'pack.cases');
  const outside = strings.filter(
    (entry) => !GENERATED_VALUE_RE.test(entry.value) || FORBIDDEN_VALUE_RE.test(entry.value)
  );
  for (const entry of outside) {
    findings.push({ code: 'VALUE_OUTSIDE_SYNTHETIC_SCHEMA', path: entry.path, message: 'A generated value is outside the synthetic fixture vocabulary.' });
  }

  const keys = pack.cases.map((c) => c.idempotencyKey);
  if (new Set(keys).size !== keys.length) {
    findings.push({ code: 'IDEMPOTENCY_KEY_COLLISION', path: 'pack.cases', message: 'Two distinct cases share an idempotency key.' });
  }
  pack.cases.forEach((stub, i) => {
    if (stub.attempts.length > parsed.maxAttempts) {
      findings.push({ code: 'ATTEMPTS_NOT_BOUNDED', path: `pack.cases[${i}].attempts`, message: 'A case exceeded policy.maxAttempts.' });
    }
  });

  if (parsed.expectedDigest !== null && parsed.expectedDigest !== pack.digest) {
    findings.push({ code: 'PACK_DIGEST_MISMATCH', path: 'expectedDigest', message: 'The supplied digest does not match the generated pack.' });
  }

  const replay = replayEvents(parsed, pack);
  // Repeated input only exercises duplicate suppression for a case that is expected to produce an effect.
  // Repeating a case that exhausts every attempt proves nothing, because no effect exists to suppress.
  const expectsEffect = new Map(pack.cases.map((c) => [c.caseId, c.outcome !== 'failed']));
  const eventCounts = new Map();
  for (const event of parsed.replay) eventCounts.set(event.caseId, (eventCounts.get(event.caseId) ?? 0) + 1);
  const repeatedEligible = pack.cases
    .filter((c) => expectsEffect.get(c.caseId) && (eventCounts.get(c.caseId) ?? 0) > 1)
    .map((c) => c.caseId);
  const repeatedWithoutEffect = pack.cases
    .filter((c) => !expectsEffect.get(c.caseId) && (eventCounts.get(c.caseId) ?? 0) > 1)
    .map((c) => c.caseId);
  const effectExactlyOnce = repeatedEligible.every(
    (caseId) => (replay.counts.get(pack.cases.find((c) => c.caseId === caseId).idempotencyKey) ?? 0) === 1
  );
  const duplicateSeen = repeatedEligible.length > 0 && effectExactlyOnce;
  let duplicateEffects = 0;
  const byKey = [];
  for (const stub of pack.cases) {
    const applied = replay.counts.get(stub.idempotencyKey) ?? 0;
    if (applied > 0) byKey.push({ idempotencyKey: stub.idempotencyKey, effectsApplied: applied });
    if (applied > 1) {
      duplicateEffects += applied - 1;
      const appliedIndexes = [];
      replay.results.forEach((entry, i) => {
        if (entry.caseId === stub.caseId && entry.result === 'applied') appliedIndexes.push(i);
      });
      const eventIndex = appliedIndexes[1];
      findings.push({
        code: 'DUPLICATE_EFFECT',
        path: `replay[${eventIndex}]`,
        message: 'A replayed duplicate event produced a second effect for the same idempotency key.'
      });
    }
  }

  const hasFail = findings.length > 0;
  if (!hasFail && !duplicateSeen) {
    findings.push({
      code: 'REPLAY_DUPLICATE_NOT_EXERCISED',
      path: 'replay',
      message:
        repeatedWithoutEffect.length > 0
          ? 'Only cases that never produce an effect were repeated, so duplicate effect suppression is unproven.'
          : 'No replay event repeats a case that is expected to produce an effect, so duplicate handling is unproven.'
    });
  }
  const status = hasFail ? 'fail' : duplicateSeen ? 'pass' : 'unknown';

  return {
    status,
    findings,
    details: {
      model: 'workflow-stub-fixtures-v1',
      seed: parsed.seed,
      maxAttempts: parsed.maxAttempts,
      dedupeByIdempotencyKey: parsed.dedupe,
      packDigest: pack.digest,
      adapters: ADAPTERS.filter((name) => pack.cases.some((c) => c.adapter === name)),
      pack: pack.cases,
      replay: {
        events: replay.results,
        effectsApplied: [...replay.counts.values()].reduce((sum, n) => sum + n, 0),
        duplicateEventsIgnored: replay.duplicatesIgnored,
        duplicateEffects,
        effectsByIdempotencyKey: byKey,
        duplicateExercised: duplicateSeen,
        repeatedEligibleCases: repeatedEligible,
        repeatedCasesWithoutEffect: repeatedWithoutEffect
      }
    }
  };
}
