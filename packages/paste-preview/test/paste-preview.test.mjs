import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/paste-preview.mjs';
import { InputError } from '../src/common.mjs';

test('masks supplied dummy secrets and supported token shapes while preserving order and exact UTF-8 sizes', () => {
  const dummySecret = 'dummy-secret-alpha-9988';
  const dummyJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.dummysignature1234';
  const dummyKey = 'sk-test-abcdefghijklmnopqrstuvwxyz1234';
  const text = [
    'Step 1: starting check',
    `Header: Authorization: Bearer ${dummySecret}`,
    `Token: ${dummyJwt}`,
    `Key=${dummyKey}`,
    'Step 2: finished with café',
  ].join('\n');

  const result = analyze({
    text,
    literals: [dummySecret],
  });

  assert.equal(result.preview.includes(dummySecret), false);
  assert.equal(result.preview.includes(dummyJwt), false);
  assert.equal(result.preview.includes(dummyKey), false);
  assert.equal(result.sizes.beforeBytes, Buffer.byteLength(text, 'utf8'));
  assert.equal(result.sizes.afterBytes, Buffer.byteLength(result.preview, 'utf8'));
  assert.equal(result.sizes.deltaBytes, result.sizes.afterBytes - result.sizes.beforeBytes);
  assert.equal(result.sizes.savedBytes, result.sizes.beforeBytes - result.sizes.afterBytes);
  assert.ok(result.redactions.total >= 3);

  const step1Idx = result.preview.indexOf('Step 1: starting check');
  const headerIdx = result.preview.indexOf('Header: Authorization: Bearer');
  const tokenIdx = result.preview.indexOf('Token: [REDACTED:jwt]');
  const step2Idx = result.preview.indexOf('Step 2: finished with café');
  assert.ok(step1Idx >= 0 && step1Idx < headerIdx && headerIdx < tokenIdx && tokenIdx < step2Idx);
});

test('collapses exact adjacent repeated lines without merging non-adjacent or distinct lines', () => {
  const text = [
    'retry: timeout on node-1',
    'retry: timeout on node-1',
    'retry: timeout on node-1',
    'info: switching host',
    'retry: timeout on node-1',
    'Authorization: Bearer dummyTokenFirst99',
    'Authorization: Bearer dummyTokenSecond88',
  ].join('\n');

  const result = analyze({
    text,
    collapseRepeatedLines: true,
  });

  assert.equal(result.collapsing.enabled, true);
  assert.equal(result.collapsing.collapsedGroups, 1);
  assert.equal(result.collapsing.collapsedLines, 2);
  assert.equal(result.sizes.beforeBytes, Buffer.byteLength(text, 'utf8'));
  assert.equal(result.sizes.afterBytes, Buffer.byteLength(result.preview, 'utf8'));
  assert.equal(result.preview.includes('dummyTokenFirst99'), false);
  assert.equal(result.preview.includes('dummyTokenSecond88'), false);

  const lines = result.preview.split('\n');
  assert.equal(lines[0], 'retry: timeout on node-1');
  assert.match(lines[1], /collapsed 2 repeated lines/);
  assert.equal(lines[2], 'info: switching host');
  assert.equal(lines[3], 'retry: timeout on node-1');
  assert.equal(lines[4], 'Authorization: Bearer [REDACTED:bearer]');
  assert.equal(lines[5], 'Authorization: Bearer [REDACTED:bearer]');
});

test('rejects invalid literals and non-boolean collapseRepeatedLines', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ text: 'ok', literals: [''] }), InputError);
  assert.throws(() => analyze({ text: 'ok', collapseRepeatedLines: 'yes' }), InputError);
});

test('overlapping literal and marker text cannot escape in the rendered preview', () => {
  const result = analyze({text:'literal *',literals:['literal','*']});
  assert.equal(result.preview,'');
  assert.equal(result.withheld,true);
});
