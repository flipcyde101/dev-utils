import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/timeline-align.mjs';
import { InputError } from '../src/common.mjs';

test('UTC and explicit offset times with signed clock corrections order accurately while local time stays ambiguous', () => {
  const result = analyze({
    events: [
      { id: 'utc-later', at: '2026-11-27T16:00:10Z', offsetSeconds: 0 },
      { id: 'offset-middle', at: '2026-11-27T09:00:05-07:00' },
      { id: 'corrected-first', at: '2026-11-27T16:00:20Z', offsetSeconds: -18 },
      { id: 'local-no-zone', at: '2026-11-27T09:00:00' },
      { id: 'date-only', at: '2026-11-27' },
    ],
  });

  assert.deepEqual(
    result.timeline.map(item => item.id),
    ['corrected-first', 'offset-middle', 'utc-later'],
  );
  assert.equal(result.timeline[0].alignedUtc, '2026-11-27T16:00:02.000Z');
  assert.equal(result.timeline[1].clockCorrectionProvided, false);
  assert.equal(result.timeline[2].clockCorrectionProvided, true);
  assert.equal(result.timeline[2].offsetSeconds, 0);

  assert.deepEqual(
    result.ambiguous.map(item => item.id),
    ['local-no-zone', 'date-only'],
  );
});

test('positive clock corrections shift events forward and ties preserve input order', () => {
  const result = analyze({
    events: [
      { id: 'first-tie', at: '2026-11-27T12:00:00Z', offsetSeconds: 10 },
      { id: 'second-tie', at: '2026-11-27T12:00:10Z' },
    ],
  });
  assert.deepEqual(result.timeline.map(e => e.id), ['first-tie', 'second-tie']);
});

test('invalid calendar dates, non-finite corrections, and duplicate ids throw InputError', () => {
  assert.throws(() => analyze({ events: [{ id: 'a', at: '2026-02-30T10:00:00Z' }] }), InputError);
  assert.throws(() => analyze({ events: [{ id: 'a', at: 'not-a-timestamp' }] }), InputError);
  assert.throws(() => analyze({ events: [{ id: 'a', at: '2026-11-27T10:00:00Z', offsetSeconds: Number.NaN }] }), InputError);
  assert.throws(() => analyze({
    events: [
      { id: 'dup', at: '2026-11-27T10:00:00Z' },
      { id: 'dup', at: '2026-11-27T10:00:01Z' },
    ],
  }), InputError);
});
