import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyze } from '../tools/argv-roundtrip.mjs';

const example = () =>
  JSON.parse(readFileSync(new URL('../examples/argv-roundtrip.json', import.meta.url), 'utf8'));

test('acceptance: path with spaces split in two is pinpointed', () => {
  const r = analyze({
    stages: [{ stage: 'container', expected: ['node', '--test', 'my tests/a.mjs'], captured: ['node', '--test', 'my', 'tests/a.mjs'] }],
  });
  const s = r.stages[0];
  assert.equal(r.status, 'mismatch');
  assert.equal(s.firstChangedIndex, 2);
  assert.equal(s.kind, 'split');
  assert.equal(s.parts, 2);
});

test('acceptance: identical argv matches', () => {
  const r = analyze({ stages: [{ stage: 'a', expected: ['x', 'y z'], captured: ['x', 'y z'] }] });
  assert.equal(r.status, 'match');
  assert.equal(r.stages[0].status, 'match');
});

test('example: submitter matches, container splits, runner unknown', () => {
  const r = analyze(example());
  assert.deepEqual(r.stages.map((s) => s.status), ['match', 'mismatch', 'unknown']);
  assert.equal(r.stages[1].firstChangedIndex, 2);
  assert.equal(r.stages[1].kind, 'split');
});

test('merged, missing, extra and changed are classified', () => {
  const k = (e, c) => analyze({ stages: [{ stage: 's', expected: e, captured: c }] }).stages[0];
  assert.equal(k(['a', 'b'], ['a b']).kind, 'merged');
  assert.equal(k(['a', 'b'], ['a']).kind, 'missing');
  assert.equal(k(['a'], ['a', 'b']).kind, 'extra');
  assert.equal(k(['a', 'b'], ['a', 'c']).kind, 'changed');
  assert.equal(k(['a', 'b'], ['a', 'c']).firstChangedIndex, 1);
});

test('negative: first changed boundary wins when later args also differ', () => {
  const s = analyze({ stages: [{ stage: 's', expected: ['a', 'b', 'c'], captured: ['a', 'x', 'y'] }] }).stages[0];
  assert.equal(s.firstChangedIndex, 1);
});

test('negative: duplicate stage names are invalid', () => {
  const r = analyze({ stages: [{ stage: 'a', expected: [] }, { stage: 'a', expected: [] }] });
  assert.equal(r.status, 'invalid');
  assert.deepEqual(r.duplicateStages, ['a']);
});

test('negative: mismatch outranks unknown; missing capture alone is unknown', () => {
  const r = analyze({ stages: [{ stage: 'a', expected: ['x'] }, { stage: 'b', expected: ['x'], captured: ['y'] }] });
  assert.equal(r.status, 'mismatch');
  assert.equal(analyze({ stages: [{ stage: 'a', expected: ['x'], captured: null }] }).status, 'unknown');
});

test('boundary: empty stages is unknown; empty argv arrays match', () => {
  assert.equal(analyze({ stages: [] }).status, 'unknown');
  assert.equal(analyze({ stages: [{ stage: 'a', expected: [], captured: [] }] }).status, 'match');
});

test('malformed input throws TypeError', () => {
  assert.throws(() => analyze(undefined), TypeError);
  assert.throws(() => analyze({}), TypeError);
  assert.throws(() => analyze({ stages: [1] }), TypeError);
  assert.throws(() => analyze({ stages: [{ stage: '', expected: [] }] }), TypeError);
  assert.throws(() => analyze({ stages: [{ stage: 'a', expected: 'x' }] }), TypeError);
  assert.throws(() => analyze({ stages: [{ stage: 'a', expected: [1] }] }), TypeError);
  assert.throws(() => analyze({ stages: [{ stage: 'a', expected: [], captured: ['x', 2] }] }), TypeError);
});
