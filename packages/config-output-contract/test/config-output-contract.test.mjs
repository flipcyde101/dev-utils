import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadFixture } from '../src/contract.mjs';
import { description, evaluate, usage } from '../src/tools/config-output-contract.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/config-output-contract.json', import.meta.url));

const contract = () => ({
  format: 'nextest-config-output',
  version: '1',
  keys: [
    { name: 'profile', type: 'string', default: 'default' },
    { name: 'retries', type: 'integer', default: 0 },
    { name: 'test-threads', type: 'integer', optional: true },
    { name: 'fail-fast', type: 'boolean', default: true }
  ]
});

const provenance = () => [
  { key: 'profile', source: 'override', origin: 'cli:--profile' },
  { key: 'retries', source: 'override', origin: 'config:profile.ci' },
  { key: 'test-threads', source: 'override', origin: 'config:profile.ci' },
  { key: 'fail-fast', source: 'default' }
];

function fixture({ text, prov } = {}) {
  return {
    schemaVersion: 1,
    contract: contract(),
    capture: { text: text ?? '{"profile":"ci","retries":2,"test-threads":4,"fail-fast":true}' },
    provenance: prov ?? provenance()
  };
}

const codes = (result) => result.findings.map((f) => f.code);

test('config-output-contract exports metadata and passes the saved fixture', async () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  assert.ok(!description.includes('\n') && !usage.includes('\n'));
  const saved = await loadFixture(examplePath);
  const result = evaluate(saved);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.captureState, 'populated');
  assert.deepEqual(result.details.contract, { format: 'nextest-config-output', version: '1' });
  assert.deepEqual(result.details.keys.map((k) => k.key), ['profile', 'retries', 'test-threads', 'fail-fast', 'slow-timeout']);
  assert.deepEqual(result.details.keys[3].provenance, { source: 'default', origin: null });
  assert.deepEqual(result.details.keys[0].provenance, { source: 'override', origin: 'cli:--profile' });

  const cli = spawnSync(process.execPath, ['cli.mjs', 'config-output-contract', 'examples/config-output-contract.json'], {
    cwd: root, encoding: 'utf8', timeout: 8000, windowsHide: true
  });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).status, 'pass');
});

test('config-output-contract passes when an optional key is absent and records no values', () => {
  const result = evaluate(fixture({ text: '{"profile":"ci","retries":2,"fail-fast":true}' }));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.details.keys.map((k) => k.key), ['profile', 'retries', 'fail-fast']);
  assert.ok(!JSON.stringify(result).includes('"ci"'));
});

test('config-output-contract fails unexpected keys, ordering, missing keys and wrong types', () => {
  const extra = evaluate(fixture({ text: '{"profile":"ci","retries":2,"test-threads":4,"fail-fast":true,"surprise":1}' }));
  assert.equal(extra.status, 'fail');
  assert.deepEqual(codes(extra), ['UNEXPECTED_KEY']);
  assert.equal(extra.findings[0].path, 'capture.keys[4]');

  const unsafeName = evaluate(fixture({ text: '{"profile":"ci","retries":2,"fail-fast":true,"a b c":1}' }));
  assert.ok(!unsafeName.findings[0].message.includes('a b c'));

  const reordered = evaluate(fixture({ text: '{"retries":2,"profile":"ci","test-threads":4,"fail-fast":true}' }));
  assert.equal(reordered.status, 'fail');
  assert.deepEqual(codes(reordered), ['KEY_ORDER_MISMATCH']);
  assert.equal(reordered.findings[0].path, 'capture.keys[0]');
  assert.match(reordered.findings[0].message, /"profile" is expected/);

  const missing = evaluate(fixture({ text: '{"profile":"ci","test-threads":4,"fail-fast":true}' }));
  assert.equal(missing.status, 'fail');
  assert.deepEqual(codes(missing), ['MISSING_KEY']);
  assert.equal(missing.findings[0].path, 'contract.keys[1]');

  const wrongType = evaluate(fixture({ text: '{"profile":"ci","retries":"2","test-threads":4,"fail-fast":true}' }));
  assert.equal(wrongType.status, 'fail');
  assert.deepEqual(codes(wrongType), ['TYPE_MISMATCH']);

  const fractional = evaluate(fixture({ text: '{"profile":"ci","retries":2.5,"test-threads":4,"fail-fast":true}' }));
  assert.deepEqual(codes(fractional), ['TYPE_MISMATCH']);
});

test('config-output-contract fails conflicting or contradictory provenance', () => {
  const conflicting = evaluate(fixture({
    prov: [...provenance(), { key: 'retries', source: 'default' }]
  }));
  assert.equal(conflicting.status, 'fail');
  assert.deepEqual(codes(conflicting), ['CONFLICTING_PROVENANCE']);
  assert.equal(conflicting.findings[0].path, 'provenance[4]');

  const duplicateSame = evaluate(fixture({ prov: [...provenance(), provenance()[0]] }));
  assert.equal(duplicateSame.status, 'pass');

  const contradictory = evaluate(fixture({
    prov: provenance().map((p) => (p.key === 'retries' ? { key: 'retries', source: 'default' } : p))
  }));
  assert.equal(contradictory.status, 'fail');
  assert.deepEqual(codes(contradictory), ['DEFAULT_PROVENANCE_VALUE_CONFLICT']);

  const unknownKey = evaluate(fixture({ prov: [...provenance(), { key: 'ghost', source: 'default' }] }));
  assert.equal(unknownKey.status, 'fail');
  assert.deepEqual(codes(unknownKey), ['UNKNOWN_PROVENANCE_KEY']);
});

test('config-output-contract distinguishes malformed, empty and populated captures', () => {
  const malformed = evaluate(fixture({ text: '{"profile":"ci",' }));
  assert.equal(malformed.status, 'fail');
  assert.equal(malformed.details.captureState, 'malformed');
  assert.deepEqual(codes(malformed), ['MALFORMED_CAPTURE']);
  assert.ok(!JSON.stringify(malformed).includes('"profile":"ci"'));

  const array = evaluate(fixture({ text: '[1,2]' }));
  assert.equal(array.status, 'fail');
  assert.equal(array.details.captureState, 'malformed');

  const blank = evaluate(fixture({ text: '  \n' }));
  assert.equal(blank.status, 'unknown');
  assert.equal(blank.details.captureState, 'empty');
  assert.deepEqual(codes(blank), ['EMPTY_CAPTURE']);

  const emptyObject = evaluate(fixture({ text: '{}' }));
  assert.equal(emptyObject.status, 'unknown');
  assert.equal(emptyObject.details.captureState, 'empty');

  assert.equal(evaluate(fixture()).details.captureState, 'populated');
});

test('config-output-contract returns unknown for missing provenance unless a failure exists', () => {
  const missingProv = evaluate(fixture({ prov: provenance().filter((p) => p.key !== 'profile') }));
  assert.equal(missingProv.status, 'unknown');
  assert.deepEqual(codes(missingProv), ['MISSING_PROVENANCE']);
  assert.equal(missingProv.details.keys[0].provenance, null);

  const failWins = evaluate(fixture({
    text: '{"retries":2,"profile":"ci","test-threads":4,"fail-fast":true}',
    prov: provenance().filter((p) => p.key !== 'profile')
  }));
  assert.equal(failWins.status, 'fail');
  assert.ok(codes(failWins).includes('MISSING_PROVENANCE'));
});

test('config-output-contract throws field-specific TypeError on structural violations', () => {
  assert.throws(() => evaluate(null), { name: 'TypeError', message: /input/ });
  assert.throws(() => evaluate({ schemaVersion: 2 }), { name: 'TypeError', message: /schemaVersion/ });
  assert.throws(() => evaluate({ ...fixture(), extra: 1 }), { name: 'TypeError', message: /input\.extra/ });

  const badType = fixture();
  badType.contract.keys[1].type = 'bigint';
  assert.throws(() => evaluate(badType), { name: 'TypeError', message: /contract\.keys\[1\]\.type/ });

  const badDefault = fixture();
  badDefault.contract.keys[1].default = 'zero';
  assert.throws(() => evaluate(badDefault), { name: 'TypeError', message: /contract\.keys\[1\]\.default/ });

  const dupName = fixture();
  dupName.contract.keys[2].name = 'profile';
  assert.throws(() => evaluate(dupName), { name: 'TypeError', message: /contract\.keys\[2\]\.name/ });

  const badVersion = fixture();
  badVersion.contract.version = '';
  assert.throws(() => evaluate(badVersion), { name: 'TypeError', message: /contract\.version/ });

  const badCapture = fixture();
  badCapture.capture.text = 7;
  assert.throws(() => evaluate(badCapture), { name: 'TypeError', message: /capture\.text/ });

  const noOrigin = fixture({ prov: [{ key: 'profile', source: 'override' }] });
  assert.throws(() => evaluate(noOrigin), { name: 'TypeError', message: /provenance\[0\]\.origin/ });

  const badSource = fixture({ prov: [{ key: 'profile', source: 'env', origin: 'x' }] });
  assert.throws(() => evaluate(badSource), { name: 'TypeError', message: /provenance\[0\]\.source/ });
});
