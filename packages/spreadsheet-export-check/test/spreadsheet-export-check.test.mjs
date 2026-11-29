import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/spreadsheet-export-check.mjs';
import { InputError } from '../src/common.mjs';

test('lost leading zero, locale mismatch, bad date, and formula-like text are attributed to exact row and column', () => {
  const csv = [
    'member_id,joined_on,balance,note',
    '00412,2026-11-27,-15.25,Active account',
    '412,11/27/26,"15,25","=HYPERLINK(""https://example.test"",""click"")"',
  ].join('\n');

  const result = analyze({
    csv,
    decimalSeparator: '.',
    columns: [
      { name: 'member_id', kind: 'id', width: 5 },
      { name: 'joined_on', kind: 'date' },
      { name: 'balance', kind: 'decimal' },
      { name: 'note', kind: 'text' },
    ],
  });

  assert.equal(result.clean, false);
  assert.equal(result.evaluatedCells, false);
  assert.deepEqual(
    result.issues.map(i => ({ row: i.row, column: i.column, kind: i.kind })),
    [
      { row: 2, column: 'member_id', kind: 'lost-leading-zero' },
      { row: 2, column: 'joined_on', kind: 'invalid-date' },
      { row: 2, column: 'balance', kind: 'decimal-locale-mismatch' },
      { row: 2, column: 'note', kind: 'unexpected-formula' },
    ],
  );
});

test('comma decimal locale accepts comma decimals and preserves zero values cleanly', () => {
  const result = analyze({
    csv: 'code,amount\n0000,0\n0001,"12,75"\n',
    decimalSeparator: ',',
    columns: [
      { name: 'code', kind: 'id', width: 4 },
      { name: 'amount', kind: 'decimal' },
    ],
  });
  assert.equal(result.clean, true);
  assert.equal(result.issueCount, 0);
});

test('missing CSV header columns or unsupported separator throw InputError', () => {
  assert.throws(() => analyze({
    csv: 'a,b\n1,2',
    columns: [{ name: 'missing', kind: 'text' }],
  }), InputError);
  assert.throws(() => analyze({
    csv: 'a\n1',
    decimalSeparator: ';',
    columns: [{ name: 'a', kind: 'decimal' }],
  }), InputError);
});
