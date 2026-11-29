import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/restore-sample.mjs';
import { InputError } from '../src/common.mjs';

const H = ch => ch.repeat(64);

test('deterministic seed chooses identical paths while missing restore stays unverified and mismatch fails', () => {
  const expected = [
    { path: 'a.bin', sha256: H('a'), size: 100 },
    { path: 'b.bin', sha256: H('b'), size: 200 },
    { path: 'c.bin', sha256: H('c'), size: 0 },
    { path: 'd.bin', sha256: H('d'), size: 300 },
    { path: 'e.bin', sha256: H('e'), size: 400 },
  ];

  const firstRun = analyze({
    expected,
    restored: expected.map(({ path, sha256 }) => ({ path, sha256 })),
    count: 3,
    seed: 0,
  });
  const secondRun = analyze({
    expected,
    restored: expected.map(({ path, sha256 }) => ({ path, sha256 })),
    count: 3,
    seed: 0,
  });

  assert.deepEqual(firstRun.selectedIndices, secondRun.selectedIndices);
  assert.deepEqual(firstRun.sample.map(s => s.path), secondRun.sample.map(s => s.path));
  assert.equal(firstRun.status, 'verified');
  assert.equal(firstRun.fractionTested, 0.6);

  // Drop one selected restore: status must become unverified, not verified or failed
  const droppedPath = firstRun.sample[0].path;
  const missingResult = analyze({
    expected,
    restored: expected.filter(x => x.path !== droppedPath).map(({ path, sha256 }) => ({ path, sha256 })),
    count: 3,
    seed: 0,
  });
  assert.equal(missingResult.status, 'unverified');
  assert.equal(missingResult.counts.unverified, 1);
  assert.equal(missingResult.counts.verified, 2);
  assert.equal(missingResult.fractionTested, 0.4);

  // Corrupt one selected restore: status must fail
  const mismatchResult = analyze({
    expected,
    restored: expected.map(({ path, sha256 }) => ({
      path,
      sha256: path === droppedPath ? H('f') : sha256,
    })),
    count: 3,
    seed: 0,
  });
  assert.equal(mismatchResult.status, 'failed');
  assert.equal(mismatchResult.counts.failed, 1);
});

test('zero count sample stays unverified without claiming restoration proof', () => {
  const result = analyze({
    expected: [{ path: 'only.bin', sha256: H('1'), size: 10 }],
    restored: [{ path: 'only.bin', sha256: H('1') }],
    count: 0,
    seed: 'zero-sample',
  });
  assert.equal(result.status, 'unverified');
  assert.equal(result.fractionTested, 0);
});

test('invalid count, seed, size, or digest throws InputError', () => {
  assert.throws(() => analyze({ expected: [], restored: [], count: -1, seed: 1 }), InputError);
  assert.throws(() => analyze({ expected: [], restored: [], count: 1, seed: null }), InputError);
  assert.throws(() => analyze({
    expected: [{ path: 'a', sha256: H('1'), size: -5 }],
    restored: [],
    count: 1,
    seed: 1,
  }), InputError);
});
