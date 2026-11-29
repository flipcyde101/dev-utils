import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/fixture-shrink.mjs';
import { InputError } from '../src/common.mjs';

test('target row keeps its parent chain and required controls while dropping unrelated rows', () => {
  const rows = [
    { id: 'root-a', parentId: null, code: 10 },
    { id: 'mid-a', parentId: 'root-a', code: 20 },
    { id: 'leaf-target', parentId: 'mid-a', code: 0 },
    { id: 'ctrl-parent', parentId: null, code: 1 },
    { id: 'ctrl-leaf', parentId: 'ctrl-parent', code: 2 },
    { id: 'unrelated-1', parentId: 'root-a', code: 99 },
    { id: 'unrelated-2', parentId: null, code: 100 },
  ];

  const result = analyze({
    rows,
    target: { field: 'code', value: 0 },
    requiredIds: ['ctrl-leaf'],
  });

  assert.equal(result.verdict, 'shrunk');
  assert.equal(result.targetFound, true);
  assert.equal(result.assertionPreserved, true);
  assert.deepEqual(result.keptIds, ['root-a', 'mid-a', 'leaf-target', 'ctrl-parent', 'ctrl-leaf']);
  assert.deepEqual(result.droppedIds, ['unrelated-1', 'unrelated-2']);
});

test('absent target produces an inconclusive verdict without claiming proof', () => {
  const result = analyze({
    rows: [
      { id: 'r1', parentId: null, state: 'green' },
      { id: 'r2', parentId: 'r1', state: 'green' },
    ],
    target: { field: 'state', value: 'red' },
    requiredIds: ['r1'],
  });

  assert.equal(result.verdict, 'inconclusive');
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.targetFound, false);
  assert.equal(result.assertionPreserved, false);
  assert.deepEqual(result.keptRows, []);
});

test('missing parent link or malformed target throws or marks inconclusive accurately', () => {
  const brokenParent = analyze({
    rows: [{ id: 'orphan', parentId: 'missing-parent', flag: true }],
    target: { field: 'flag', value: true },
  });
  assert.equal(brokenParent.verdict, 'inconclusive');
  assert.deepEqual(brokenParent.missingParentIds, ['missing-parent']);

  assert.throws(() => analyze({ rows: [], target: { field: 'x' } }), InputError);
  assert.throws(() => analyze({
    rows: [{ id: 'dup' }, { id: 'dup' }],
    target: { field: 'id', value: 'dup' },
  }), InputError);
});
