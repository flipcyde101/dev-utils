import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/folder-portability-check.mjs';
import { InputError } from '../src/common.mjs';

test('flags AUX.txt, case pairs, NFC/NFD pairs, and trailing-dot collisions while keeping distinct nested names separate', () => {
  const result = analyze({
    paths: [
      'AUX.txt',
      'docs/Readme.md',
      'docs/README.md',
      'i18n/caf\u00e9.json',
      'i18n/cafe\u0301.json',
      'out/summary.',
      'out/summary',
      'packages/alpha/index.mjs',
      'packages/beta/index.mjs',
    ],
  });

  assert.equal(result.portable, false);
  const kinds = new Set(result.issues.map(issue => issue.kind));
  assert.ok(kinds.has('windows-reserved-name'));
  assert.ok(kinds.has('case-collision'));
  assert.ok(kinds.has('unicode-normalization-collision'));
  assert.ok(kinds.has('trailing-dot-or-space'));
  assert.ok(kinds.has('trailing-dot-collision'));

  assert.deepEqual(result.cleanPaths, [
    'packages/alpha/index.mjs',
    'packages/beta/index.mjs',
  ]);
});

test('portable nested folder tree passes cleanly', () => {
  const result = analyze({
    paths: ['src/common.mjs', 'tools/check.mjs', 'test/check.test.mjs'],
  });
  assert.equal(result.portable, true);
  assert.equal(result.issues.length, 0);
  assert.equal(result.cleanPaths.length, 3);
});

test('malformed paths input throws InputError', () => {
  assert.throws(() => analyze({}), InputError);
  assert.throws(() => analyze({ paths: ['valid.txt', ''] }), InputError);
  assert.throws(() => analyze({ paths: [123] }), InputError);
});
