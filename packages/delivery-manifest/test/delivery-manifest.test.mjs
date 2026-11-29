import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/delivery-manifest.mjs';
import { InputError } from '../src/common.mjs';

const H1 = '1'.repeat(64);
const H2 = '2'.repeat(64);
const H3 = '3'.repeat(64);
const H4 = '4'.repeat(64);
const H5 = '5'.repeat(64);

test('distinguishes one renamed, one changed, and one unchanged artifact plus missing and extra', () => {
  const result = analyze({
    expected: [
      { path: 'docs/readme.md', sha256: H1 },
      { path: 'bin/app.mjs', sha256: H2 },
      { path: 'media/chart-v1.png', sha256: H3 },
      { path: 'docs/missing.md', sha256: H5 },
    ],
    received: [
      { path: 'docs\\readme.md', sha256: H1 },
      { path: 'bin/app.mjs', sha256: H4 },
      { path: 'media/chart-v2.png', sha256: H3 },
      { path: 'docs/unexpected.md', sha256: '6'.repeat(64) },
    ],
  });

  assert.equal(result.matches, false);
  assert.deepEqual(result.unchanged, [{ path: 'docs/readme.md', sha256: H1 }]);
  assert.deepEqual(result.changed, [{ path: 'bin/app.mjs', expectedSha256: H2, receivedSha256: H4 }]);
  assert.deepEqual(result.renamed, [{ from: 'media/chart-v1.png', to: 'media/chart-v2.png', sha256: H3 }]);
  assert.deepEqual(result.missing, [{ path: 'docs/missing.md', sha256: H5 }]);
  assert.deepEqual(result.extra, [{ path: 'docs/unexpected.md', sha256: '6'.repeat(64) }]);
});

test('paths outside the declared root and invalid digests are rejected', () => {
  for (const badPath of ['../outside.txt', 'sub/../../outside.txt', '/etc/hosts', 'D:\\outside.txt', '\\\\host\\share\\file.txt']) {
    assert.throws(
      () => analyze({ expected: [{ path: badPath, sha256: H1 }], received: [] }),
      InputError,
    );
  }
  assert.throws(
    () => analyze({ expected: [{ path: 'ok.txt', sha256: 'short' }], received: [] }),
    InputError,
  );
});

test('exact matching catalog reports matches true', () => {
  const result = analyze({
    expected: [{ path: 'pkg/index.js', sha256: H1 }],
    received: [{ path: 'pkg/index.js', sha256: H1.toUpperCase() }],
  });
  assert.equal(result.matches, true);
  assert.equal(result.counts.unchanged, 1);
});
