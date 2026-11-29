import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FixtureInputError, loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate } from '../src/tools/oci-annotation-scope.mjs';

const examplePath = fileURLToPath(new URL('../examples/oci-annotation-scope.json', import.meta.url));
const SRC = 'org.opencontainers.image.source';
const REV = 'org.opencontainers.image.revision';
const full = { [SRC]: 'synthetic-source', [REV]: 'synthetic-rev' };

const digestOf = (arch) => 'sha256:' + (arch === 'amd64' ? '1' : '2').repeat(64);

function variant(arch, overrides = {}) {
  return {
    platform: { os: 'linux', architecture: arch },
    descriptor: { digest: digestOf(arch), annotations: { ...full } },
    manifest: { digest: digestOf(arch), annotations: { ...full } },
    config: { annotations: { ...full } },
    ...overrides
  };
}

function base(overrides = {}) {
  return {
    schemaVersion: 1,
    expected: { ...full },
    index: { annotations: { ...full } },
    variants: [variant('amd64'), variant('arm64')],
    ...overrides
  };
}

test('module exports a single-line description and usage', () => {
  assert.equal(typeof description, 'string');
  assert.ok(!description.includes('\n'));
  assert.equal(typeof usage, 'string');
  assert.ok(!usage.includes('\n'));
});

test('saved fixture loads and names the arm64 manifest as the scope that lost an annotation', async () => {
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'fail');
  assert.deepEqual(result.details.missingByVariant, [{ platform: 'linux/arm64/v8', scopes: ['manifest'] }]);
  const missing = result.findings.filter((f) => f.code === 'ANNOTATION_MISSING');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].path, `variants[linux/arm64/v8].manifest.annotations.${REV}`);
  const arm = result.details.variants.find((v) => v.platform === 'linux/arm64/v8');
  const manifest = arm.scopes.find((s) => s.scope === 'manifest');
  // The index, descriptor and config carry the key but that is not inheritance.
  assert.deepEqual(manifest.notInherited[0].presentInOtherScopes, ['index', 'descriptor', 'config']);
  const amd = result.details.variants.find((v) => v.platform === 'linux/amd64');
  assert.deepEqual(amd.missingScopes, []);
});

test('all scopes carrying every expected annotation pass', () => {
  const result = validateResult(evaluate(base()));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.details.missingByVariant, []);
  assert.equal(result.details.artifact, 'present');
});

test('index-only annotation is not inherited by child scopes', () => {
  const input = base({
    variants: [
      { platform: 'linux/amd64', descriptor: { annotations: {} }, manifest: { annotations: {} }, config: { annotations: {} } }
    ]
  });
  const result = evaluate(input);
  assert.equal(result.status, 'fail');
  const paths = result.findings.filter((f) => f.code === 'ANNOTATION_MISSING').map((f) => f.path);
  assert.equal(paths.length, 6);
  assert.deepEqual(result.details.missingByVariant, [{ platform: 'linux/amd64', scopes: ['descriptor', 'manifest', 'config'] }]);
});

test('config scope loss and descriptor scope loss are attributed to separate variants', () => {
  const input = base({
    variants: [
      variant('amd64', { config: { annotations: { [SRC]: 'synthetic-source' } } }),
      variant('arm64', { descriptor: { annotations: { [REV]: 'synthetic-rev' } } })
    ]
  });
  const result = evaluate(input);
  assert.equal(result.status, 'fail');
  assert.deepEqual(result.details.missingByVariant, [
    { platform: 'linux/amd64', scopes: ['config'] },
    { platform: 'linux/arm64', scopes: ['descriptor'] }
  ]);
});

test('a differing value fails with digests but never echoes the values', () => {
  const input = base({ variants: [variant('amd64', { manifest: { annotations: { ...full, [REV]: 'other-secret-like-value' } } })] });
  const result = evaluate(input);
  assert.equal(result.status, 'fail');
  const mismatch = result.findings.find((f) => f.code === 'ANNOTATION_VALUE_MISMATCH');
  assert.ok(mismatch);
  const text = JSON.stringify(result);
  assert.ok(!text.includes('other-secret-like-value'));
  assert.ok(!text.includes('synthetic-rev'));
});

test('selected platform with no captured variant is a variant failure, distinct from annotation loss', () => {
  const result = evaluate(base({ selectedPlatforms: ['linux/amd64', 'linux/s390x'] }));
  assert.equal(result.status, 'fail');
  assert.deepEqual(result.details.lostVariants, ['linux/s390x']);
  assert.ok(result.findings.some((f) => f.code === 'VARIANT_MISSING'));
  assert.ok(!result.findings.some((f) => f.code === 'ANNOTATION_MISSING'));
  assert.deepEqual(result.details.unselectedVariants, ['linux/arm64']);
});

test('index recorded absent fails as a missing artifact while captured null stays unknown', () => {
  const absent = evaluate(base({ index: { present: false } }));
  assert.equal(absent.status, 'fail');
  assert.ok(absent.findings.some((f) => f.code === 'ARTIFACT_MISSING'));
  assert.equal(absent.details.artifact, 'absent');

  const unknown = evaluate(base({ index: null }));
  assert.equal(unknown.status, 'unknown');
  assert.deepEqual(unknown.findings.map((f) => f.code), ['ARTIFACT_NOT_CAPTURED']);
});

test('uncaptured child scopes are unknown and a known failure still wins', () => {
  const unknown = evaluate(base({ variants: [variant('amd64', { config: null })] }));
  assert.equal(unknown.status, 'unknown');
  assert.deepEqual(unknown.findings.map((f) => f.code), ['SCOPE_NOT_CAPTURED']);

  const mixed = evaluate(base({
    variants: [variant('amd64', { config: null, manifest: { annotations: {} } })]
  }));
  assert.equal(mixed.status, 'fail');
  assert.ok(mixed.findings.some((f) => f.code === 'SCOPE_NOT_CAPTURED'));
});

test('verified absent child scope fails distinctly', () => {
  const result = evaluate(base({ variants: [variant('amd64', { manifest: { present: false } })] }));
  assert.equal(result.status, 'fail');
  assert.ok(result.findings.some((f) => f.code === 'SCOPE_ABSENT'));
});

test('scopes option limits what is judged', () => {
  const input = base({
    scopes: ['index', 'manifest'],
    variants: [variant('amd64', { config: { annotations: {} }, descriptor: { annotations: {} } })]
  });
  const result = evaluate(input);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.details.scopesChecked, ['index', 'manifest']);
});

test('structural violations throw TypeError', () => {
  assert.throws(() => evaluate(null), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), schemaVersion: 2 }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), extra: 1 }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), expected: {} }), /at least one/);
  assert.throws(() => evaluate({ ...base(), expected: { 'bad key': 'x' } }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), expected: { [SRC]: 5 } }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), variants: [variant('amd64'), variant('amd64')] }), /repeat a platform/);
  assert.throws(() => evaluate({ ...base(), selectedPlatforms: ['linux/amd64', 'linux/amd64'] }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), selectedPlatforms: ['bad'] }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), scopes: ['index', 'index'] }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), scopes: ['registry'] }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), variants: [] }), /At least one/);
  assert.throws(() => evaluate({ ...base(), variants: [variant('amd64', { manifest: { annotations: 'x' } })] }), FixtureInputError);
  assert.throws(() => evaluate({ ...base(), variants: [variant('amd64', { manifest: { digest: 'nope' } })] }), FixtureInputError);
  const polluted = JSON.parse('{"__proto__": "x"}');
  assert.throws(() => evaluate({ ...base(), expected: polluted }), FixtureInputError);
});

test('result is deterministic', () => {
  const a = JSON.stringify(evaluate(base({ variants: [variant('arm64', { manifest: { annotations: {} } }), variant('amd64')] })));
  const b = JSON.stringify(evaluate(base({ variants: [variant('arm64', { manifest: { annotations: {} } }), variant('amd64')] })));
  assert.equal(a, b);
});

const codes = (r) => r.findings.map((f) => f.code);

test('descriptor and manifest digests are preserved per variant and linked', () => {
  const result = evaluate(base());
  assert.equal(result.status, 'pass');
  const amd = result.details.variants.find((v) => v.platform === 'linux/amd64');
  const arm = result.details.variants.find((v) => v.platform === 'linux/arm64');
  assert.deepEqual(amd.link, { state: 'linked', descriptorDigest: digestOf('amd64'), manifestDigest: digestOf('amd64') });
  assert.deepEqual(arm.link, { state: 'linked', descriptorDigest: digestOf('arm64'), manifestDigest: digestOf('arm64') });
  assert.notEqual(amd.link.manifestDigest, arm.link.manifestDigest);
});

test('a different manifest digest with correct annotations is a definite stale artifact failure', () => {
  const stale = variant('arm64', {
    manifest: { digest: 'sha256:' + '9'.repeat(64), annotations: { ...full } }
  });
  const result = evaluate(base({ variants: [variant('amd64'), stale] }));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result), ['STALE_ARTIFACT']);
  assert.equal(result.findings[0].path, 'variants[linux/arm64].manifest.digest');
  assert.equal(result.details.variants.find((v) => v.platform === 'linux/arm64').link.state, 'stale');
  assert.equal(result.details.variants.find((v) => v.platform === 'linux/amd64').link.state, 'linked');
  assert.deepEqual(result.details.missingByVariant, []);
});

test('a missing link digest cannot prove same-observation presence and stays unknown', () => {
  const noManifestDigest = evaluate(base({
    variants: [variant('amd64', { manifest: { annotations: { ...full } } }), variant('arm64')]
  }));
  assert.equal(noManifestDigest.status, 'unknown');
  assert.deepEqual(codes(noManifestDigest), ['LINK_NOT_PROVEN']);
  assert.equal(noManifestDigest.details.variants[0].link.state, 'unproven');

  const noDescriptorDigest = evaluate(base({
    variants: [variant('amd64', { descriptor: { annotations: { ...full } } })]
  }));
  assert.equal(noDescriptorDigest.status, 'unknown');
  assert.deepEqual(codes(noDescriptorDigest), ['LINK_NOT_PROVEN']);

  const neither = evaluate(base({
    variants: [variant('amd64', { descriptor: { annotations: { ...full } }, manifest: { annotations: { ...full } } })]
  }));
  assert.equal(neither.status, 'unknown');
});

test('mismatched linkage and a lost annotation keep their separate findings and fail', () => {
  const result = evaluate(base({
    variants: [
      variant('amd64'),
      variant('arm64', { manifest: { digest: 'sha256:' + '8'.repeat(64), annotations: { [SRC]: 'synthetic-source' } } })
    ]
  }));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result).sort(), ['ANNOTATION_MISSING', 'STALE_ARTIFACT']);
  assert.deepEqual(result.details.missingByVariant, [{ platform: 'linux/arm64', scopes: ['manifest'] }]);
});

test('link is not judged when descriptor or manifest scope is not selected', () => {
  const result = evaluate(base({
    scopes: ['index', 'manifest', 'config'],
    variants: [variant('amd64', { manifest: { annotations: { ...full } } })]
  }));
  assert.equal(result.status, 'pass');
  assert.equal(result.details.variants[0].link.state, 'not_checked');
});
