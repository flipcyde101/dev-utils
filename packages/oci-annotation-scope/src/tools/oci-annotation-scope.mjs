import { FixtureInputError } from '../contract.mjs';
// Tool 08: oci-annotation-scope
// Compares one set of expected annotation key/value pairs separately at four scopes:
// the OCI index, the explicit selected index descriptor, the child manifest and the image config.
// A parent annotation is never counted as inherited by a child scope. Pure function over
// supplied objects: no registry, path or network access.
import { createHash } from 'node:crypto';

export const name = 'oci-annotation-scope';
export const description =
  'Check expected OCI annotation key/values separately at index, selected descriptor, child manifest and image config per platform variant, with no inheritance.';
export const usage =
  'Supply schemaVersion 1 JSON with expected {key: value}, index {annotations}, variants [{platform, descriptor, manifest, config}] and optional selectedPlatforms; null means not captured, {present: false} means verified absent.';

const SCOPES = ['index', 'descriptor', 'manifest', 'config'];
const TOP_KEYS = ['schemaVersion', 'expected', 'scopes', 'index', 'variants', 'selectedPlatforms'];
const VARIANT_KEYS = ['platform', 'descriptor', 'manifest', 'config'];
const NODE_KEYS = ['present', 'digest', 'annotations'];
const PLATFORM_KEYS = ['os', 'architecture', 'variant'];
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._/:-]{0,127}$/;
const TOKEN_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_KEYS = 64;
const MAX_VARIANTS = 16;
const MAX_VALUE = 512;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function allowKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new FixtureInputError(`${label} contains an unsupported field.`);
  }
}

function parseAnnotations(value, label, { maxKeys = MAX_KEYS } = {}) {
  if (!isObj(value)) throw new FixtureInputError(`${label} must be an object of string values.`);
  const keys = Object.keys(value);
  if (keys.length > maxKeys) throw new FixtureInputError(`${label} has too many entries.`);
  const map = new Map();
  for (const key of keys) {
    if (DANGEROUS.has(key) || !KEY_RE.test(key)) throw new FixtureInputError(`${label} has an invalid annotation key.`);
    const v = value[key];
    if (typeof v !== 'string' || v.length > MAX_VALUE || CONTROL_RE.test(v)) {
      throw new FixtureInputError(`${label} values must be short single-line strings.`);
    }
    map.set(key, v);
  }
  return map;
}

function platformKey(raw, label) {
  if (typeof raw === 'string') {
    const parts = raw.split('/');
    if (parts.length < 2 || parts.length > 3 || !parts.every((p) => TOKEN_RE.test(p))) {
      throw new FixtureInputError(`${label} must be os/architecture or os/architecture/variant.`);
    }
    return raw;
  }
  if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object or a platform string.`);
  allowKeys(raw, PLATFORM_KEYS, label);
  const parts = [raw.os, raw.architecture];
  if (raw.variant !== undefined && raw.variant !== null) parts.push(raw.variant);
  if (parts.length < 2 || !parts.every((p) => typeof p === 'string' && TOKEN_RE.test(p))) {
    throw new FixtureInputError(`${label} needs os and architecture tokens.`);
  }
  return parts.join('/');
}

// Returns {state: 'not_captured'|'absent'|'captured', annotations?: Map}.
function parseNode(raw, label) {
  if (raw === undefined || raw === null) return { state: 'not_captured' };
  if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object or null.`);
  allowKeys(raw, NODE_KEYS, label);
  if (raw.digest !== undefined && (typeof raw.digest !== 'string' || !DIGEST_RE.test(raw.digest))) {
    throw new FixtureInputError(`${label}.digest must be a sha256 digest.`);
  }
  if (raw.present !== undefined && typeof raw.present !== 'boolean') {
    throw new FixtureInputError(`${label}.present must be a boolean.`);
  }
  const digest = raw.digest ?? null;
  if (raw.present === false) return { state: 'absent', digest };
  if (raw.annotations === undefined || raw.annotations === null) return { state: 'captured', annotations: new Map(), digest };
  return { state: 'captured', annotations: parseAnnotations(raw.annotations, `${label}.annotations`), digest };
}

const short = (text) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);

export function evaluate(input) {
  if (!isObj(input)) throw new FixtureInputError('input must be an object.');
  allowKeys(input, TOP_KEYS, 'input');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1.');

  const expected = parseAnnotations(input.expected, 'expected');
  if (expected.size === 0) throw new FixtureInputError('expected must contain at least one annotation.');

  let scopes = SCOPES;
  if (input.scopes !== undefined) {
    if (!Array.isArray(input.scopes) || input.scopes.length === 0 ||
        !input.scopes.every((s) => SCOPES.includes(s)) || new Set(input.scopes).size !== input.scopes.length) {
      throw new FixtureInputError('scopes must be a unique non-empty subset of index, descriptor, manifest, config.');
    }
    scopes = SCOPES.filter((s) => input.scopes.includes(s));
  }

  let indexRaw = input.index;
  let index;
  if (indexRaw === undefined || indexRaw === null) index = { state: 'not_captured' };
  else {
    if (!isObj(indexRaw)) throw new FixtureInputError('index must be an object or null.');
    index = parseNode(indexRaw, 'index');
  }

  if (!Array.isArray(input.variants) || input.variants.length > MAX_VARIANTS) {
    throw new FixtureInputError('variants must be an array of at most 16 entries.');
  }
  const variants = new Map();
  input.variants.forEach((raw, i) => {
    const label = `variants[${i}]`;
    if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object.`);
    allowKeys(raw, VARIANT_KEYS, label);
    const key = platformKey(raw.platform, `${label}.platform`);
    if (variants.has(key)) throw new FixtureInputError('variants must not repeat a platform.');
    variants.set(key, {
      platform: key,
      descriptor: parseNode(raw.descriptor, `${label}.descriptor`),
      manifest: parseNode(raw.manifest, `${label}.manifest`),
      config: parseNode(raw.config, `${label}.config`)
    });
  });

  let selected;
  if (input.selectedPlatforms !== undefined) {
    if (!Array.isArray(input.selectedPlatforms) || input.selectedPlatforms.length === 0 ||
        input.selectedPlatforms.length > MAX_VARIANTS) {
      throw new FixtureInputError('selectedPlatforms must be a non-empty array of at most 16 platforms.');
    }
    selected = input.selectedPlatforms.map((p, i) => platformKey(p, `selectedPlatforms[${i}]`));
    if (new Set(selected).size !== selected.length) throw new FixtureInputError('selectedPlatforms must not repeat a platform.');
  } else {
    selected = [...variants.keys()];
  }
  if (selected.length === 0) throw new FixtureInputError('At least one variant or selected platform is required.');
  selected = [...selected].sort();

  const findings = [];
  const add = (code, path, message) => findings.push({ code, path, message });
  const expectedKeys = [...expected.keys()].sort();

  const checkNode = (scope, path, node) => {
    if (node.state === 'not_captured') return { state: 'not_captured', missingKeys: [], mismatchedKeys: [] };
    if (node.state === 'absent') return { state: 'absent', missingKeys: [], mismatchedKeys: [] };
    const missingKeys = [];
    const mismatchedKeys = [];
    for (const key of expectedKeys) {
      if (!node.annotations.has(key)) missingKeys.push(key);
      else if (node.annotations.get(key) !== expected.get(key)) {
        mismatchedKeys.push({
          key,
          expectedValueDigest: short(expected.get(key)),
          observedValueDigest: short(node.annotations.get(key))
        });
      }
    }
    return { state: missingKeys.length || mismatchedKeys.length ? 'fail' : 'ok', missingKeys, mismatchedKeys };
  };

  // Index scope.
  let indexResult = null;
  let artifact = 'present';
  if (scopes.includes('index')) {
    if (index.state === 'not_captured') {
      artifact = 'not_captured';
      add('ARTIFACT_NOT_CAPTURED', 'index', 'The OCI index was not captured, so index annotations are unknown.');
    } else if (index.state === 'absent') {
      artifact = 'absent';
      add('ARTIFACT_MISSING', 'index', 'The OCI index artifact is recorded as absent.');
    }
    indexResult = checkNode('index', 'index', index);
    for (const key of indexResult.missingKeys) {
      add('ANNOTATION_MISSING', `index.annotations.${key}`, `Expected annotation ${key} is missing from the index.`);
    }
    for (const m of indexResult.mismatchedKeys) {
      add('ANNOTATION_VALUE_MISMATCH', `index.annotations.${m.key}`, `Annotation ${m.key} on the index differs from the expected value.`);
    }
  }

  const presentKeys = (node) => (node.state === 'captured' ? node.annotations : new Map());
  const variantResults = [];
  const missingByVariant = [];
  const lostVariants = [];
  const variantScopes = scopes.filter((s) => s !== 'index');

  for (const platform of selected) {
    const variant = variants.get(platform);
    if (!variant) {
      lostVariants.push(platform);
      add('VARIANT_MISSING', `variants[${platform}]`, `Selected platform ${platform} has no captured variant, which is separate from missing annotations.`);
      variantResults.push({ platform, captured: false, scopes: [], missingScopes: [] });
      continue;
    }
    const scopeResults = [];
    const missingScopes = [];
    for (const scope of variantScopes) {
      const node = variant[scope];
      const path = `variants[${platform}].${scope}`;
      const result = checkNode(scope, path, node);
      if (result.state === 'not_captured') {
        add('SCOPE_NOT_CAPTURED', path, `The ${scope} for ${platform} was not captured, so its annotations are unknown.`);
      } else if (result.state === 'absent') {
        add('SCOPE_ABSENT', path, `The ${scope} for ${platform} is recorded as absent.`);
        missingScopes.push(scope);
      }
      const notInherited = [];
      for (const key of result.missingKeys) {
        const elsewhere = [];
        if (indexResult && presentKeys(index).has(key)) elsewhere.push('index');
        for (const other of ['descriptor', 'manifest', 'config']) {
          if (other !== scope && presentKeys(variant[other]).has(key)) elsewhere.push(other);
        }
        notInherited.push({ key, presentInOtherScopes: elsewhere });
        add('ANNOTATION_MISSING', `${path}.annotations.${key}`,
          `Expected annotation ${key} is missing from the ${scope} for ${platform}; other scopes do not count as inherited.`);
        if (!missingScopes.includes(scope)) missingScopes.push(scope);
      }
      for (const m of result.mismatchedKeys) {
        add('ANNOTATION_VALUE_MISMATCH', `${path}.annotations.${m.key}`,
          `Annotation ${m.key} on the ${scope} for ${platform} differs from the expected value.`);
        if (!missingScopes.includes(scope)) missingScopes.push(scope);
      }
      scopeResults.push({ scope, state: result.state, missingKeys: result.missingKeys, mismatchedKeys: result.mismatchedKeys, notInherited });
    }
    // The selected descriptor and the child manifest must be one observation: their digests must be
    // recorded and equal. A different manifest digest is a stale artifact whatever its annotations say.
    const link = { state: 'not_checked', descriptorDigest: variant.descriptor.digest, manifestDigest: variant.manifest.digest };
    if (variantScopes.includes('descriptor') && variantScopes.includes('manifest') &&
        variant.descriptor.state === 'captured' && variant.manifest.state === 'captured') {
      if (link.descriptorDigest === null || link.manifestDigest === null) {
        link.state = 'unproven';
        add('LINK_NOT_PROVEN', `variants[${platform}].manifest.digest`,
          `The descriptor and manifest digests for ${platform} are not both recorded, so annotation presence is not tied to one observation.`);
      } else if (link.descriptorDigest !== link.manifestDigest) {
        link.state = 'stale';
        add('STALE_ARTIFACT', `variants[${platform}].manifest.digest`,
          `The manifest digest for ${platform} differs from the selected descriptor digest, so the manifest is a different or stale artifact.`);
      } else {
        link.state = 'linked';
      }
    }
    if (missingScopes.length) missingByVariant.push({ platform, scopes: missingScopes });
    variantResults.push({ platform, captured: true, link, scopes: scopeResults, missingScopes });
  }

  // Variants supplied but not selected are reported, not judged.
  const unselected = [...variants.keys()].filter((p) => !selected.includes(p)).sort();

  const hasFail = findings.some((f) => !['ARTIFACT_NOT_CAPTURED', 'SCOPE_NOT_CAPTURED', 'LINK_NOT_PROVEN'].includes(f.code));
  const status = hasFail ? 'fail' : findings.length ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      expectedKeys,
      scopesChecked: scopes,
      inheritance: 'never counted',
      artifact: indexResult ? artifact : 'not_checked',
      index: indexResult,
      variants: variantResults,
      lostVariants,
      missingByVariant,
      unselectedVariants: unselected
    }
  };
}
