import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { FixtureInputError, loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate, validateRepoPath } from '../src/tools/checkout-bytes.mjs';

const examplePath = fileURLToPath(new URL('../examples/checkout-bytes.json', import.meta.url));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const oidOf = (bytes) =>
  createHash('sha1').update(`blob ${bytes.length}\0`, 'latin1').update(bytes).digest('hex');
const utf8 = (data, extra = {}) => ({ encoding: 'utf8', data, ...extra });
const textBlob = (data) => utf8(data, { oid: oidOf(Buffer.from(data)) });
const attrs = (text, eol, provenance = 'captured git check-attr text eol') => ({ text, eol, provenance });
const one = (file) => ({ schemaVersion: 1, files: [{ path: 'src/a.txt', ...file }] });
const codes = (result) => result.findings.map((f) => f.code);

test('module exports a single-line description and usage', () => {
  assert.equal(typeof description, 'string');
  assert.ok(!description.includes('\n'));
  assert.equal(typeof usage, 'string');
  assert.ok(!usage.includes('\n'));
});

test('saved fixture loads: CRLF explained by attributes and identical binary pass with digests', async () => {
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  const [text, binary] = result.details.files;
  assert.equal(text.classification, 'eol_conversion_explained');
  assert.equal(text.blob.sha256, sha256('line one\nline two\n'));
  assert.equal(text.checkout.sha256, sha256('line one\r\nline two\r\n'));
  assert.equal(text.blob.pinVerified, true);
  assert.equal(binary.classification, 'identical');
  assert.equal(binary.blob.containsNul, true);
  assert.equal(result.details.counts.eolExplained, 1);
});

test('CRLF checkout with lf attributes and an unrelated edit trigger different findings', () => {
  const crlf = evaluate(one({ blob: textBlob('a\nb\n'), checkout: utf8('a\r\nb\r\n'), attributes: attrs('set', 'lf') }));
  assert.equal(crlf.status, 'fail');
  assert.deepEqual(codes(crlf), ['CHECKOUT_EOL_UNEXPECTED']);

  const edit = evaluate(one({ blob: textBlob('a\nb\n'), checkout: utf8('a\nc\n'), attributes: attrs('set', 'lf') }));
  assert.equal(edit.status, 'fail');
  assert.deepEqual(codes(edit), ['CONTENT_CHANGED']);
  assert.notDeepEqual(codes(crlf), codes(edit));
});

test('an edit hidden under CRLF conversion is still content change', () => {
  const result = evaluate(one({ blob: textBlob('a\nb\n'), checkout: utf8('a\r\nc\r\n'), attributes: attrs('set', 'crlf') }));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result), ['CONTENT_CHANGED']);
  assert.equal(result.details.files[0].normalizedDigestsEqual, false);
});

test('binary or text-unset CRLF differences never normalize or pass', () => {
  const nul = evaluate(one({
    blob: { encoding: 'base64', data: Buffer.from([0, 0x0a, 1]).toString('base64'), oid: oidOf(Buffer.from([0, 0x0a, 1])) },
    checkout: { encoding: 'base64', data: Buffer.from([0, 0x0d, 0x0a, 1]).toString('base64') },
    attributes: attrs('auto', 'crlf')
  }));
  assert.equal(nul.status, 'fail');
  assert.deepEqual(codes(nul), ['BINARY_BYTES_CHANGED']);

  const unset = evaluate(one({ blob: textBlob('a\nb\n'), checkout: utf8('a\r\nb\r\n'), attributes: attrs('unset', 'crlf') }));
  assert.equal(unset.status, 'fail');
  assert.deepEqual(codes(unset), ['BINARY_BYTES_CHANGED']);
});

test('absent or unspecified attributes leave a CRLF-only difference unknown', () => {
  const absent = evaluate(one({ blob: textBlob('a\nb\n'), checkout: utf8('a\r\nb\r\n') }));
  assert.equal(absent.status, 'unknown');
  assert.deepEqual(codes(absent), ['EOL_ATTRIBUTES_ABSENT']);

  const unspecified = evaluate(one({ blob: textBlob('a\nb\n'), checkout: utf8('a\r\nb\r\n'), attributes: attrs('unspecified', 'unspecified') }));
  assert.equal(unspecified.status, 'unknown');
  assert.deepEqual(codes(unspecified), ['EOL_POLICY_UNDETERMINED']);

  const noProvenance = evaluate(one({
    blob: textBlob('a\nb\n'), checkout: utf8('a\r\nb\r\n'),
    attributes: { text: 'set', eol: 'crlf' }
  }));
  assert.equal(noProvenance.status, 'unknown');
});

test('blob that already holds carriage returns is not explained by conversion', () => {
  const result = evaluate(one({ blob: textBlob('a\r\nb\r\n'), checkout: utf8('a\nb\n'), attributes: attrs('set', 'crlf') }));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result), ['CHECKOUT_EOL_UNEXPECTED']);
});

test('pinned object id must match the supplied blob bytes', () => {
  const wrong = evaluate(one({ blob: utf8('a\n', { oid: '0'.repeat(40) }), checkout: utf8('a\n') }));
  assert.equal(wrong.status, 'fail');
  assert.deepEqual(codes(wrong), ['BLOB_PIN_MISMATCH']);
  const known = evaluate(one({ blob: utf8('', { oid: 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391' }), checkout: utf8('') }));
  assert.equal(known.status, 'pass');
});

test('identical bytes without a pinned oid cannot pass', () => {
  const result = evaluate(one({ blob: utf8('a\n'), checkout: utf8('a\n') }));
  assert.equal(result.status, 'unknown');
  assert.deepEqual(codes(result), ['BLOB_PIN_ABSENT']);
});

test('uncaptured sides are unknown and verified-absent sides fail', () => {
  const missingCheckout = evaluate(one({ blob: textBlob('a\n') }));
  assert.equal(missingCheckout.status, 'unknown');
  assert.deepEqual(codes(missingCheckout), ['CHECKOUT_NOT_CAPTURED']);

  const bothMissing = evaluate(one({}));
  assert.deepEqual(codes(bothMissing), ['BLOB_NOT_CAPTURED', 'CHECKOUT_NOT_CAPTURED']);

  const deleted = evaluate(one({ blob: textBlob('a\n'), checkout: { present: false } }));
  assert.equal(deleted.status, 'fail');
  assert.deepEqual(codes(deleted), ['CHECKOUT_ABSENT']);

  const noBlob = evaluate(one({ blob: { present: false }, checkout: utf8('a\n') }));
  assert.equal(noBlob.status, 'fail');
  assert.deepEqual(codes(noBlob), ['BLOB_ABSENT']);
});

test('results never echo content bytes', () => {
  const secret = 'SYNTHETIC-CONTENT-MARKER';
  const result = evaluate(one({ blob: textBlob(secret + '\n'), checkout: utf8(secret + ' changed\n') }));
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('path contract accepts only normalized repo-relative paths', () => {
  assert.equal(validateRepoPath('src/a b.txt', 'p'), 'src/a b.txt');
  for (const bad of ['', '/abs', 'C:/x', 'a\\b', '../x', 'a/../b', './a', 'a//b', 'a/', '.git/config', 'a/.GIT/x',
    'a/b.', 'a /b', 'a:b', 'x\u0000y', 5, null]) {
    assert.throws(() => validateRepoPath(bad, 'p'), FixtureInputError, String(bad));
  }
});

test('structural violations throw TypeError', () => {
  assert.throws(() => evaluate(null), FixtureInputError);
  assert.throws(() => evaluate({ schemaVersion: 2, files: [] }), FixtureInputError);
  assert.throws(() => evaluate({ schemaVersion: 1, files: [] }), FixtureInputError);
  assert.throws(() => evaluate({ schemaVersion: 1, files: [{ path: 'a', extra: 1 }] }), FixtureInputError);
  assert.throws(() => evaluate({ schemaVersion: 1, files: [{ path: 'a' }, { path: 'A' }] }), /repeat a path/);
  assert.throws(() => evaluate(one({ blob: { encoding: 'hex', data: 'aa' } })), FixtureInputError);
  assert.throws(() => evaluate(one({ blob: { encoding: 'base64', data: 'not base64!' } })), FixtureInputError);
  assert.throws(() => evaluate(one({ blob: utf8('\ud800') })), FixtureInputError);
  assert.throws(() => evaluate(one({ blob: utf8('x', { oid: 'ABC' }) })), FixtureInputError);
  assert.throws(() => evaluate(one({ attributes: { text: 'maybe', eol: 'lf' } })), FixtureInputError);
  assert.throws(() => evaluate(one({ attributes: { text: 'set', eol: 'cr' } })), FixtureInputError);
  assert.throws(() => evaluate({ ...one({}), maxBytes: 0 }), FixtureInputError);
  assert.throws(() => evaluate({ ...one({ blob: utf8('abcdef') }), maxBytes: 3 }), /maxBytes bound/);
  assert.throws(() => evaluate(one({ checkout: { encoding: 'base64', data: 'AAAA'.repeat(400000) } })), FixtureInputError);
});

test('result is deterministic', () => {
  const input = one({ blob: textBlob('a\nb\n'), checkout: utf8('a\r\nb\r\n'), attributes: attrs('set', 'crlf') });
  assert.equal(JSON.stringify(evaluate(input)), JSON.stringify(evaluate(input)));
});

test('saved CRLF case without its blob pin cannot pass', async () => {
  const fixture = structuredClone(await loadFixture(examplePath));
  delete fixture.files[0].blob.oid;
  const result = validateResult(evaluate(fixture));
  assert.notEqual(result.status, 'pass');
  assert.equal(result.status, 'unknown');
  assert.deepEqual(codes(result), ['BLOB_PIN_ABSENT']);
  assert.equal(result.findings[0].path, 'files[0].blob');
  assert.equal(result.details.files[0].classification, 'eol_conversion_explained');
  assert.equal(result.details.files[0].blob.pinVerified, false);
  assert.equal(result.details.counts.eolExplained, 0);
});

test('an explained CRLF conversion with a wrong pin fails and with a correct pin passes', () => {
  const wrong = evaluate(one({
    blob: utf8('a\nb\n', { oid: '1'.repeat(40) }),
    checkout: utf8('a\r\nb\r\n'),
    attributes: attrs('set', 'crlf')
  }));
  assert.equal(wrong.status, 'fail');
  assert.ok(codes(wrong).includes('BLOB_PIN_MISMATCH'));

  const right = evaluate(one({ blob: textBlob('a\nb\n'), checkout: utf8('a\r\nb\r\n'), attributes: attrs('set', 'crlf') }));
  assert.equal(right.status, 'pass');
  assert.equal(right.details.counts.eolExplained, 1);
});

test('a definite unrelated edit stays a failure even with a missing pin', () => {
  const edit = evaluate(one({ blob: utf8('a\nb\n'), checkout: utf8('a\nc\n'), attributes: attrs('set', 'lf') }));
  assert.equal(edit.status, 'fail');
  assert.deepEqual(codes(edit), ['CONTENT_CHANGED']);

  const editUnderCrlf = evaluate(one({ blob: utf8('a\nb\n'), checkout: utf8('a\r\nc\r\n'), attributes: attrs('set', 'crlf') }));
  assert.equal(editUnderCrlf.status, 'fail');
  assert.deepEqual(codes(editUnderCrlf), ['CONTENT_CHANGED']);
});

test('an unexplained CRLF difference without a pin is still a definite failure', () => {
  const result = evaluate(one({ blob: utf8('a\nb\n'), checkout: utf8('a\r\nb\r\n'), attributes: attrs('set', 'lf') }));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result), ['CHECKOUT_EOL_UNEXPECTED']);
});
