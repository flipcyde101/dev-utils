import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze } from '../tools/delivery-manifest.mjs';
import { InputError } from '../src/common.mjs';

const SHA = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const DEST = 'D:/Deliveries/report.pdf';

function custody(observation, extra = {}) {
  return {
    custody: {
      destination: DEST,
      expected: { sha256: SHA, bytes: 1024 },
      now: '2026-11-28T12:00:00Z',
      maxAgeSeconds: 600,
      observation,
      ...extra,
    },
  };
}
const good = { destination: DEST, sha256: SHA, bytes: 1024, verified: true, observedAt: '2026-11-28T11:58:00Z', method: 'local-byte-read-sha256', provenance: { reader: 'fixture-reader', destination: DEST, bytesRead: 1024 } };

test('fresh verified readback of the exact destination is certified', () => {
  const { custody: c } = analyze(custody(good));
  assert.equal(c.status, 'certified');
  assert.equal(c.certified, true);
  assert.deepEqual(c.reasons, []);
});

test('copied UI status alone, missing or unverified observation is unknown', () => {
  assert.equal(analyze(custody({ method: 'ui-status', verified: true, destination: DEST })).custody.status, 'unknown');
  assert.equal(analyze(custody(undefined)).custody.status, 'unknown');
  assert.equal(analyze(custody({ ...good, verified: false })).custody.status, 'unknown');
  assert.equal(analyze(custody({ destination: DEST, verified: true, observedAt: good.observedAt })).custody.certified, false);
});

test('regression: echoed digest and bytes without a supported read method and exact provenance stay unknown', () => {
  const reasonFor = observation => {
    const c = analyze(custody(observation)).custody;
    assert.equal(c.status, 'unknown');
    assert.equal(c.certified, false);
    return c.reasons[0];
  };
  const { method, ...noMethod } = good;
  assert.equal(reasonFor(noMethod), 'method-missing');
  for (const ui of ['copied-ui-status', 'Copied-UI-Status', 'UI-STATUS', 'ui_status', 'Status Display']) {
    assert.equal(reasonFor({ ...good, method: ui }), 'ui-status-is-not-verification');
  }
  assert.equal(reasonFor({ ...good, method: 'LOCAL-BYTE-READ-SHA256' }), 'method-unsupported');
  assert.equal(reasonFor({ ...good, method: 'readback' }), 'method-unsupported');
  assert.equal(reasonFor({ ...good, method: 42 }), 'method-unsupported');
  const { provenance, ...noProvenance } = good;
  assert.equal(reasonFor(noProvenance), 'provenance-missing');
  assert.equal(reasonFor({ ...good, provenance: { destination: DEST, bytesRead: 1024 } }), 'provenance-missing');
  assert.equal(reasonFor({ ...good, provenance: { ...provenance, destination: 'D:/Other/report.pdf' } }), 'provenance-mismatch');
  assert.equal(reasonFor({ ...good, provenance: { ...provenance, bytesRead: 1 } }), 'provenance-mismatch');
  assert.equal(analyze(custody({ ...good, method: 'remote-byte-readback-sha256' })).custody.certified, true);
});

test('foreign path, mismatched digest or bytes, and stale observation cannot certify', () => {
  const other = 'D:/Other/report.pdf';
  assert.equal(
    analyze(custody({ ...good, destination: other, provenance: { ...good.provenance, destination: other } })).custody.status,
    'foreign',
  );
  const sha = analyze(custody({ ...good, sha256: OTHER })).custody;
  assert.equal(sha.status, 'mismatch');
  assert.deepEqual(sha.reasons, ['sha256-mismatch']);
  assert.deepEqual(analyze(custody({ ...good, bytes: 1023, provenance: { ...good.provenance, bytesRead: 1023 } })).custody.reasons, ['bytes-mismatch']);
  const stale = analyze(custody({ ...good, observedAt: '2026-11-28T11:00:00Z' })).custody;
  assert.equal(stale.status, 'stale');
  assert.equal(stale.certified, false);
});

test('bad inputs are rejected and legacy manifest output has no custody key', () => {
  assert.throws(() => analyze(custody({ ...good, sha256: 'xyz' })), InputError);
  assert.throws(() => analyze(custody(good, { now: 'yesterday' })), InputError);
  const legacy = analyze({ expected: [], received: [] });
  assert.equal('custody' in legacy, false);
  assert.equal(analyze({ expected: [], received: [], ...custody(good) }).custody.certified, true);
});
