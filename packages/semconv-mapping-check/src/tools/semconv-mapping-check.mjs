import { FixtureInputError } from '../contract.mjs';
import { createHash } from 'node:crypto';

export const description = 'Validate GenAI semantic convention mappings against a versioned, digest-pinned truth table.';
export const usage = 'Supply mappingSource, truthTable rules, and normalized generic_provider, agent and inference events.';

const CATEGORIES = new Set(['generic_provider', 'agent', 'inference']);
const ROOT_KEYS = new Set(['schemaVersion', 'mappingSource', 'truthTable', 'events']);
const SOURCE_KEYS = new Set(['format', 'version', 'sourceDigest']);
const RULE_KEYS = new Set(['inputKind', 'category', 'expectedOperation']);
const EVENT_KEYS = new Set(['id', 'inputKind', 'category', 'observedOperation']);
const SAFE_TOKEN = /^[A-Za-z0-9._:-]{1,128}$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new FixtureInputError(`${path}.${key}: unexpected field.`);
    }
  }
}

function requireToken(value, path) {
  if (typeof value !== 'string' || !SAFE_TOKEN.test(value)) {
    throw new FixtureInputError(`${path}: expected a non-empty safe identifier token.`);
  }
  return value;
}

function normalizeRule(rule, index) {
  const path = `truthTable[${index}]`;
  if (!isPlainObject(rule)) {
    throw new FixtureInputError(`${path}: expected an object.`);
  }
  assertAllowedKeys(rule, RULE_KEYS, path);
  const inputKind = requireToken(rule.inputKind, `${path}.inputKind`);
  if (typeof rule.category !== 'string' || !CATEGORIES.has(rule.category)) {
    throw new FixtureInputError(`${path}.category: expected generic_provider, agent or inference.`);
  }
  let expectedOperation = null;
  if (rule.expectedOperation !== null) {
    expectedOperation = requireToken(rule.expectedOperation, `${path}.expectedOperation`);
  }
  return { inputKind, category: rule.category, expectedOperation };
}

export function computeTruthTableDigest(mappingSource, truthTable) {
  if (!isPlainObject(mappingSource)) {
    throw new FixtureInputError('mappingSource: expected an object.');
  }
  const format = requireToken(mappingSource.format, 'mappingSource.format');
  const version = requireToken(mappingSource.version, 'mappingSource.version');
  if (!Array.isArray(truthTable) || truthTable.length === 0 || truthTable.length > 200) {
    throw new FixtureInputError('truthTable: expected 1 to 200 mapping rules.');
  }
  const rules = truthTable.map((rule, index) => normalizeRule(rule, index));
  const canonical = JSON.stringify({ format, version, truthTable: rules });
  return 'sha256:' + createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function evaluate(input) {
  if (!isPlainObject(input)) {
    throw new FixtureInputError('input: expected an object.');
  }
  if (input.schemaVersion !== 1) {
    throw new FixtureInputError('schemaVersion: expected 1.');
  }
  assertAllowedKeys(input, ROOT_KEYS, 'input');

  if (!isPlainObject(input.mappingSource)) {
    throw new FixtureInputError('mappingSource: expected an object.');
  }
  assertAllowedKeys(input.mappingSource, SOURCE_KEYS, 'mappingSource');
  const format = requireToken(input.mappingSource.format, 'mappingSource.format');
  const version = requireToken(input.mappingSource.version, 'mappingSource.version');
  const sourceDigest = input.mappingSource.sourceDigest;
  if (typeof sourceDigest !== 'string' || !DIGEST_PATTERN.test(sourceDigest)) {
    throw new FixtureInputError('mappingSource.sourceDigest: expected sha256:<64-lowercase-hex>.');
  }

  if (!Array.isArray(input.truthTable) || input.truthTable.length === 0 || input.truthTable.length > 200) {
    throw new FixtureInputError('truthTable: expected 1 to 200 mapping rules.');
  }
  const rules = input.truthTable.map((rule, index) => normalizeRule(rule, index));
  const ruleByKind = new Map();
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (ruleByKind.has(rule.inputKind)) {
      throw new FixtureInputError(`truthTable[${i}].inputKind: duplicate inputKind "${rule.inputKind}".`);
    }
    ruleByKind.set(rule.inputKind, rule);
  }

  if (!Array.isArray(input.events) || input.events.length === 0 || input.events.length > 500) {
    throw new FixtureInputError('events: expected 1 to 500 events.');
  }
  const seenEventIds = new Set();
  const events = input.events.map((event, index) => {
    const path = `events[${index}]`;
    if (!isPlainObject(event)) {
      throw new FixtureInputError(`${path}: expected an object.`);
    }
    assertAllowedKeys(event, EVENT_KEYS, path);
    const id = requireToken(event.id, `${path}.id`);
    if (seenEventIds.has(id)) {
      throw new FixtureInputError(`${path}.id: duplicate event id "${id}".`);
    }
    seenEventIds.add(id);
    const inputKind = requireToken(event.inputKind, `${path}.inputKind`);
    if (typeof event.category !== 'string' || !CATEGORIES.has(event.category)) {
      throw new FixtureInputError(`${path}.category: expected generic_provider, agent or inference.`);
    }
    let observedOperation;
    if (event.observedOperation === undefined || event.observedOperation === null) {
      observedOperation = event.observedOperation;
    } else {
      observedOperation = requireToken(event.observedOperation, `${path}.observedOperation`);
    }
    return { id, inputKind, category: event.category, observedOperation };
  });

  const failFindings = [];
  const unknownFindings = [];

  const computedDigest = computeTruthTableDigest(input.mappingSource, input.truthTable);
  const digestVerified = computedDigest === sourceDigest;
  if (!digestVerified) {
    failFindings.push({
      code: 'SOURCE_DIGEST_MISMATCH',
      path: 'mappingSource.sourceDigest',
      message: 'Pinned sourceDigest does not match canonical truth table rules and version.'
    });
  }

  const agentOperations = new Set();
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (rule.category === 'generic_provider' && rule.expectedOperation !== null) {
      failFindings.push({
        code: 'PROVIDER_TRUTH_CONFLATION',
        path: `truthTable[${i}].expectedOperation`,
        message: `Generic provider kind "${rule.inputKind}" must remain unmapped (null).`
      });
    } else if (rule.category === 'agent') {
      if (rule.expectedOperation === null) {
        failFindings.push({
          code: 'MISSING_EXPECTED_OPERATION',
          path: `truthTable[${i}].expectedOperation`,
          message: `Agent kind "${rule.inputKind}" requires a non-null expectedOperation.`
        });
      } else {
        agentOperations.add(rule.expectedOperation);
      }
    } else if (rule.category === 'inference') {
      if (rule.expectedOperation === null) {
        failFindings.push({
          code: 'MISSING_EXPECTED_OPERATION',
          path: `truthTable[${i}].expectedOperation`,
          message: `Inference kind "${rule.inputKind}" requires a non-null expectedOperation.`
        });
      }
    }
  }

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (rule.category === 'inference' && rule.expectedOperation !== null && agentOperations.has(rule.expectedOperation)) {
      failFindings.push({
        code: 'AGENT_INFERENCE_CONFLATION',
        path: `truthTable[${i}].expectedOperation`,
        message: `Operation "${rule.expectedOperation}" cannot represent both agent and inference categories.`
      });
    }
  }

  const byCategory = { generic_provider: 0, agent: 0, inference: 0 };
  let matched = 0;
  let mismatched = 0;
  let unknown = 0;

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    byCategory[event.category] += 1;
    const rule = ruleByKind.get(event.inputKind);
    if (!rule) {
      unknown += 1;
      unknownFindings.push({
        code: 'MISSING_TRUTH_MAPPING',
        path: `events[${i}].inputKind`,
        message: `No truth table mapping exists for inputKind "${event.inputKind}".`
      });
      continue;
    }
    if (event.category !== rule.category) {
      mismatched += 1;
      failFindings.push({
        code: 'EVENT_CATEGORY_MISMATCH',
        path: `events[${i}].category`,
        message: `Event "${event.id}" has category "${event.category}" instead of "${rule.category}".`
      });
      continue;
    }
    if (event.observedOperation === undefined) {
      unknown += 1;
      unknownFindings.push({
        code: 'MISSING_OBSERVED_MAPPING',
        path: `events[${i}]`,
        message: `Event "${event.id}" is missing an observedOperation capture.`
      });
      continue;
    }
    if (event.observedOperation !== rule.expectedOperation) {
      mismatched += 1;
      if (rule.category === 'generic_provider') {
        failFindings.push({
          code: 'GENERIC_PROVIDER_MAPPED',
          path: `events[${i}].observedOperation`,
          message: `Generic provider event "${event.id}" mapped to "${event.observedOperation}" instead of staying unmapped.`
        });
      } else {
        failFindings.push({
          code: 'OPERATION_MAPPING_MISMATCH',
          path: `events[${i}].observedOperation`,
          message: `Event "${event.id}" mapped to "${String(event.observedOperation)}" instead of "${rule.expectedOperation}".`
        });
      }
      continue;
    }
    matched += 1;
  }

  for (const category of ['generic_provider', 'agent', 'inference']) {
    if (byCategory[category] === 0) {
      unknownFindings.push({
        code: 'MISSING_CATEGORY_EVIDENCE',
        path: 'events',
        message: `No "${category}" event supplied for comparison.`
      });
    }
  }

  const findings = [...failFindings, ...unknownFindings];
  const status = failFindings.length > 0 ? 'fail' : unknownFindings.length > 0 ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      mappingSource: {
        format,
        version,
        sourceDigest,
        digestVerified
      },
      ruleCount: rules.length,
      eventSummary: {
        total: events.length,
        matched,
        mismatched,
        unknown,
        byCategory
      }
    }
  };
}
