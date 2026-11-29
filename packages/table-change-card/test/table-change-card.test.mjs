import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/table-change-card.mjs';
import { InputError } from '../src/common.mjs';

test('quoted comma parses accurately, duplicate keys are reported, and edited cell is attributed to its row', () => {
  const beforeCsv = [
    'id,label,amount',
    'R1,"Bolt, M6",10',
    'R2,"Nut, Hex",0',
    'R3,"Clip, Spring",5',
    'DUP,"Old, One",1',
    'DUP,"Old, Two",2',
  ].join('\n');

  const afterCsv = [
    'id,label,amount',
    'R1,"Bolt, M6",10',
    'R2,"Nut, Hex",4',
    'R4,"Pin, Cotter",7',
    'DUP,"New, One",1',
  ].join('\n');

  const result = analyze({ beforeCsv, afterCsv, key: 'id' });

  assert.equal(result.status, 'duplicates-detected');
  assert.equal(result.counts.unchanged, 1);
  assert.deepEqual(result.unchangedKeys, ['R1']);

  assert.equal(result.changed.length, 1);
  assert.equal(result.changed[0].key, 'R2');
  assert.equal(result.changed[0].beforeRow, 2);
  assert.equal(result.changed[0].afterRow, 2);
  assert.deepEqual(result.changed[0].changes, [
    { column: 'amount', before: '0', after: '4', presentBefore: true, presentAfter: true },
  ]);

  assert.equal(result.added.length, 1);
  assert.equal(result.added[0].key, 'R4');
  assert.equal(result.added[0].values.label, 'Pin, Cotter');

  assert.equal(result.removed.length, 1);
  assert.equal(result.removed[0].key, 'R3');

  assert.equal(result.duplicates.length, 1);
  assert.equal(result.duplicates[0].key, 'DUP');
  assert.deepEqual(result.duplicates[0].beforeRows, [4, 5]);
  assert.deepEqual(result.duplicates[0].afterRows, [4]);
});

test('escaped quotes and empty string vs zero values stay distinct', () => {
  const result = analyze({
    key: 'id',
    beforeCsv: 'id,note,qty\n1,"Said ""ok""",0\n',
    afterCsv: 'id,note,qty\n1,"Said ""ok""",\n',
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.changed.length, 1);
  assert.deepEqual(result.changed[0].changes, [
    { column: 'qty', before: '0', after: '', presentBefore: true, presentAfter: true },
  ]);
});

test('malformed CSV or missing key column throws InputError', () => {
  assert.throws(() => analyze({ beforeCsv: 'id,a\n1,"unclosed', afterCsv: 'id,a\n1,x', key: 'id' }), InputError);
  assert.throws(() => analyze({ beforeCsv: 'id,a\n1,x,extra', afterCsv: 'id,a\n1,x', key: 'id' }), InputError);
  assert.throws(() => analyze({ beforeCsv: 'id,a\n1,x', afterCsv: 'id,a\n1,x', key: 'missing' }), InputError);
});
