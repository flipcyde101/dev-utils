import { FixtureInputError } from '../contract.mjs';
export const description = 'Verify captured CLI JSON config output against a versioned key, type and order contract with default and override provenance.';
export const usage = 'Supply contract (format, version, ordered keys), capture.text and provenance entries (key, source default or override, origin).';

// Capture classes: empty (blank text or an empty object) is unknown evidence, malformed
// (invalid JSON or a non-object top level) fails, populated is checked against the contract.
// Values are never echoed. JSON text cannot expose duplicate keys, so the last value wins.

const ROOT_KEYS = new Set(['schemaVersion', 'contract', 'capture', 'provenance']);
const CONTRACT_KEYS = new Set(['format', 'version', 'keys']);
const KEY_SPEC_KEYS = new Set(['name', 'type', 'optional', 'default']);
const CAPTURE_KEYS = new Set(['text']);
const PROVENANCE_KEYS = new Set(['key', 'source', 'origin']);
const TYPES = new Set(['string', 'integer', 'number', 'boolean', 'object', 'array', 'null']);
const SOURCES = new Set(['default', 'override']);
const SAFE_TOKEN = /^[A-Za-z0-9._:-]{1,128}$/;
const KEY_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const MAX_CAPTURE_CHARS = 65536;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new FixtureInputError(`${path}.${key}: unexpected field.`);
  }
}

function requireToken(value, path) {
  if (typeof value !== 'string' || !SAFE_TOKEN.test(value)) {
    throw new FixtureInputError(`${path}: expected a non-empty safe identifier token.`);
  }
  return value;
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(value, type) {
  const actual = typeOf(value);
  return actual === type || (type === 'number' && actual === 'integer');
}

function safeName(name, index) {
  return KEY_NAME.test(name) ? `"${name}"` : `#${index}`;
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('input: expected an object.');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion: expected 1.');
  assertAllowedKeys(input, ROOT_KEYS, 'input');

  if (!isPlainObject(input.contract)) throw new FixtureInputError('contract: expected an object.');
  assertAllowedKeys(input.contract, CONTRACT_KEYS, 'contract');
  const format = requireToken(input.contract.format, 'contract.format');
  const version = requireToken(input.contract.version, 'contract.version');
  if (!Array.isArray(input.contract.keys) || input.contract.keys.length === 0 || input.contract.keys.length > 64) {
    throw new FixtureInputError('contract.keys: expected 1 to 64 key specifications.');
  }
  const specs = [];
  const specByName = new Map();
  input.contract.keys.forEach((raw, index) => {
    const path = `contract.keys[${index}]`;
    if (!isPlainObject(raw)) throw new FixtureInputError(`${path}: expected an object.`);
    assertAllowedKeys(raw, KEY_SPEC_KEYS, path);
    if (typeof raw.name !== 'string' || !KEY_NAME.test(raw.name)) {
      throw new FixtureInputError(`${path}.name: expected a key name starting with a letter.`);
    }
    if (specByName.has(raw.name)) throw new FixtureInputError(`${path}.name: duplicate key name.`);
    if (typeof raw.type !== 'string' || !TYPES.has(raw.type)) {
      throw new FixtureInputError(`${path}.type: expected string, integer, number, boolean, object, array or null.`);
    }
    if (raw.optional !== undefined && typeof raw.optional !== 'boolean') {
      throw new FixtureInputError(`${path}.optional: expected a boolean.`);
    }
    const hasDefault = Object.prototype.hasOwnProperty.call(raw, 'default');
    if (hasDefault && !matchesType(raw.default, raw.type)) {
      throw new FixtureInputError(`${path}.default: does not match the declared type.`);
    }
    const spec = {
      name: raw.name,
      type: raw.type,
      optional: raw.optional === true,
      hasDefault,
      defaultJson: hasDefault ? JSON.stringify(raw.default) : null,
      index
    };
    specs.push(spec);
    specByName.set(spec.name, spec);
  });

  if (!isPlainObject(input.capture)) throw new FixtureInputError('capture: expected an object.');
  assertAllowedKeys(input.capture, CAPTURE_KEYS, 'capture');
  if (typeof input.capture.text !== 'string' || input.capture.text.length > MAX_CAPTURE_CHARS) {
    throw new FixtureInputError(`capture.text: expected a string of at most ${MAX_CAPTURE_CHARS} characters.`);
  }

  if (!Array.isArray(input.provenance) || input.provenance.length > 128) {
    throw new FixtureInputError('provenance: expected an array of at most 128 entries.');
  }
  const provenance = input.provenance.map((raw, index) => {
    const path = `provenance[${index}]`;
    if (!isPlainObject(raw)) throw new FixtureInputError(`${path}: expected an object.`);
    assertAllowedKeys(raw, PROVENANCE_KEYS, path);
    if (typeof raw.key !== 'string' || !KEY_NAME.test(raw.key)) {
      throw new FixtureInputError(`${path}.key: expected a key name starting with a letter.`);
    }
    if (typeof raw.source !== 'string' || !SOURCES.has(raw.source)) {
      throw new FixtureInputError(`${path}.source: expected default or override.`);
    }
    let origin = null;
    if (raw.origin !== undefined) origin = requireToken(raw.origin, `${path}.origin`);
    else if (raw.source === 'override') throw new FixtureInputError(`${path}.origin: required for override provenance.`);
    return { index, key: raw.key, source: raw.source, origin };
  });

  const failFindings = [];
  const unknownFindings = [];

  // Provenance consistency does not depend on the capture.
  const provenanceByKey = new Map();
  for (const entry of provenance) {
    if (!specByName.has(entry.key)) {
      failFindings.push({
        code: 'UNKNOWN_PROVENANCE_KEY',
        path: `provenance[${entry.index}].key`,
        message: `Provenance names "${entry.key}", which is not a contract key.`
      });
      continue;
    }
    const prior = provenanceByKey.get(entry.key);
    if (!prior) {
      provenanceByKey.set(entry.key, entry);
    } else if (prior.source !== entry.source || prior.origin !== entry.origin) {
      failFindings.push({
        code: 'CONFLICTING_PROVENANCE',
        path: `provenance[${entry.index}]`,
        message: `Key "${entry.key}" has conflicting provenance (${prior.source} versus ${entry.source}).`
      });
    }
  }

  let captureState = 'populated';
  let captured = null;
  const trimmed = input.capture.text.trim();
  if (trimmed === '') {
    captureState = 'empty';
  } else {
    let parsed;
    let parseable = true;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parseable = false;
    }
    if (!parseable) {
      captureState = 'malformed';
      failFindings.push({ code: 'MALFORMED_CAPTURE', path: 'capture.text', message: 'Capture is not valid JSON.' });
    } else if (!isPlainObject(parsed)) {
      captureState = 'malformed';
      failFindings.push({
        code: 'MALFORMED_CAPTURE',
        path: 'capture.text',
        message: `Capture top level is ${typeOf(parsed)} instead of an object.`
      });
    } else if (Object.keys(parsed).length === 0) {
      captureState = 'empty';
    } else {
      captured = parsed;
    }
  }
  if (captureState === 'empty') {
    unknownFindings.push({
      code: 'EMPTY_CAPTURE',
      path: 'capture.text',
      message: 'Capture is empty; no configuration evidence to compare.'
    });
  }

  const keyDetails = [];
  if (captured) {
    const observed = Object.keys(captured);
    const knownObserved = [];
    observed.forEach((name, index) => {
      const spec = specByName.get(name);
      if (!spec) {
        failFindings.push({
          code: 'UNEXPECTED_KEY',
          path: `capture.keys[${index}]`,
          message: `Capture key ${safeName(name, index)} is not in contract ${format} ${version}.`
        });
      } else {
        knownObserved.push({ spec, index });
      }
    });

    for (const spec of specs) {
      if (!spec.optional && !Object.prototype.hasOwnProperty.call(captured, spec.name)) {
        failFindings.push({
          code: 'MISSING_KEY',
          path: `contract.keys[${spec.index}]`,
          message: `Required key "${spec.name}" is absent from the capture.`
        });
      }
    }

    const expectedOrder = specs.filter((spec) => knownObserved.some((entry) => entry.spec === spec));
    for (let i = 0; i < knownObserved.length; i++) {
      if (knownObserved[i].spec !== expectedOrder[i]) {
        failFindings.push({
          code: 'KEY_ORDER_MISMATCH',
          path: `capture.keys[${knownObserved[i].index}]`,
          message: `Key "${knownObserved[i].spec.name}" appears where "${expectedOrder[i].name}" is expected.`
        });
        break;
      }
    }

    for (const { spec, index } of knownObserved) {
      const value = captured[spec.name];
      const actualType = typeOf(value);
      if (!matchesType(value, spec.type)) {
        failFindings.push({
          code: 'TYPE_MISMATCH',
          path: `capture.keys[${index}]`,
          message: `Key "${spec.name}" is ${actualType} instead of ${spec.type}.`
        });
      }
      const entry = provenanceByKey.get(spec.name);
      if (!entry) {
        unknownFindings.push({
          code: 'MISSING_PROVENANCE',
          path: `capture.keys[${index}]`,
          message: `Key "${spec.name}" has no default or override provenance.`
        });
      } else if (entry.source === 'default' && spec.hasDefault && JSON.stringify(value) !== spec.defaultJson) {
        failFindings.push({
          code: 'DEFAULT_PROVENANCE_VALUE_CONFLICT',
          path: `provenance[${entry.index}]`,
          message: `Key "${spec.name}" is attributed to its default but differs from the contract default.`
        });
      }
      keyDetails.push({
        key: spec.name,
        type: actualType,
        provenance: entry ? { source: entry.source, origin: entry.origin } : null
      });
    }
  }

  const findings = [...failFindings, ...unknownFindings];
  const status = failFindings.length > 0 ? 'fail' : unknownFindings.length > 0 ? 'unknown' : 'pass';
  return {
    status,
    findings,
    details: {
      contract: { format, version },
      captureState,
      keys: keyDetails
    }
  };
}
