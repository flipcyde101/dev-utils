import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/attachment-check.mjs';
import { InputError } from '../src/common.mjs';

test('oversized file and missing named attachment are separate failures while plausible MIME stays explicitly unverified', () => {
  const result = analyze({
    rules: {
      count: 2,
      minCount: 1,
      maxBytes: 50_000,
      extensions: ['.pdf', '.csv'],
      requiredNames: ['signed-manifest.pdf', 'items.csv'],
    },
    attachments: [
      { name: 'signed-manifest.pdf', size: 75_000, mediaType: 'application/pdf' },
      { name: 'extra.pdf', size: 12_000, mediaType: 'application/pdf' },
    ],
  });

  assert.equal(result.passed, false);
  assert.deepEqual(
    result.failures.map(f => f.kind),
    ['missing-required-name', 'oversized-file'],
  );
  assert.equal(result.failures[0].requiredName, 'items.csv');
  assert.equal(result.failures[1].name, 'signed-manifest.pdf');
  assert.equal(result.failures[1].excessBytes, 25_000);

  for (const att of result.attachments) {
    assert.equal(att.mimeEvidence.status, 'plausible-unverified');
    assert.equal(att.mimeEvidence.verifiedFromBytes, false);
    assert.match(att.mimeEvidence.detail, /unverified/i);
  }
});

test('conflicting MIME and disallowed extension are caught and zero-byte limits are respected', () => {
  const result = analyze({
    rules: {
      count: 1,
      minCount: 1,
      maxBytes: 0,
      extensions: ['txt'],
      requiredNames: ['empty.txt'],
    },
    attachments: [
      { name: 'empty.txt', size: 0, mediaType: 'image/png' },
    ],
  });

  assert.equal(result.passed, false);
  assert.deepEqual(result.failures.map(f => f.kind), ['media-type-mismatch']);
});

test('negative sizes or invalid rules throw InputError', () => {
  assert.throws(() => analyze({ rules: {}, attachments: [{ name: 'a.pdf', size: -1, mediaType: 'application/pdf' }] }), InputError);
  assert.throws(() => analyze({ rules: { maxBytes: -10 }, attachments: [] }), InputError);
});
