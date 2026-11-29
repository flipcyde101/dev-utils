import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadFixture } from '../src/contract.mjs';
import { description, evaluate, usage } from '../src/tools/pty-reflow-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/pty-reflow-check.json', import.meta.url));

const wrapped = (text) => ({ text, wrapped: true });

function reflowOnly(overrides = {}) {
  return {
    schemaVersion: 1,
    widthBefore: 10,
    widthAfter: 5,
    before: { text: 'abcdefghij\r\nxyz\r\n' },
    additionalRunnerBytes: { text: '' },
    afterRows: ['abcde', wrapped('fghij'), 'xyz'],
    ...overrides
  };
}

function withRunnerBytes(overrides = {}) {
  return {
    schemaVersion: 1,
    widthBefore: 10,
    widthAfter: 10,
    before: { text: 'hello\r\n' },
    additionalRunnerBytes: { text: 'world\r\nline three is long\r\n' },
    afterRows: ['hello', 'world', 'line three', wrapped(' is long')],
    ...overrides
  };
}

test('pty-reflow-check exports metadata and passes the saved reflow fixture', async () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  assert.ok(!description.includes('\n') && !usage.includes('\n'));
  const saved = await loadFixture(examplePath);
  const result = evaluate(saved);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.reflowOnly, true);
  assert.equal(result.details.newRunnerBytes, false);
  assert.deepEqual(result.details.firstChange, { row: 0, column: 5, kind: 'cell' });
  assert.deepEqual(result.details.stripped, { sgr: 2, bel: 0 });

  const cli = spawnSync(process.execPath, ['cli.mjs', 'pty-reflow-check', 'examples/pty-reflow-check.json'], {
    cwd: root, encoding: 'utf8', timeout: 8000, windowsHide: true
  });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).details.reflowOnly, true);
});

test('pty-reflow-check passes with new runner bytes, hex byte fixtures and documented harmless codes', () => {
  const result = evaluate(withRunnerBytes());
  assert.equal(result.status, 'pass');
  assert.equal(result.details.newRunnerBytes, true);
  assert.equal(result.details.reflowOnly, false);

  const hexFixture = evaluate({
    schemaVersion: 1,
    widthBefore: 4,
    widthAfter: 4,
    before: { hex: Buffer.from('\u001b[1mab\u001b[0m\u0007\r\ncd\r\n', 'utf8').toString('hex') },
    additionalRunnerBytes: { hex: '' },
    afterRows: ['ab', 'cd']
  });
  assert.equal(hexFixture.status, 'pass');
  assert.deepEqual(hexFixture.details.stripped, { sgr: 2, bel: 1 });

  const cursorModel = evaluate({
    schemaVersion: 1,
    widthBefore: 5,
    widthAfter: 5,
    before: { text: 'abc\rX\r\nabc\b\bZ\r\nabcde\rY\r\na\tb\r\n' },
    additionalRunnerBytes: { text: '' },
    afterRows: ['Xbc', 'aZc', 'Ybcde', 'a', wrapped('   b')]
  });
  assert.equal(cursorModel.status, 'pass');
});

test('pty-reflow-check fails and reports the first changed cell or wrapped line', () => {
  const changed = evaluate(reflowOnly({ afterRows: ['abcde', wrapped('fghiX'), 'xyz'] }));
  assert.equal(changed.status, 'fail');
  assert.equal(changed.findings[0].code, 'OUTPUT_CHANGED_WITHOUT_RUNNER_BYTES');
  assert.equal(changed.findings[0].path, 'afterRows[1]');
  assert.deepEqual(changed.details.firstChange, { row: 1, column: 4, kind: 'cell' });

  const hardBreak = evaluate(reflowOnly({ afterRows: ['abcde', 'fghij', 'xyz'] }));
  assert.equal(hardBreak.status, 'fail');
  assert.deepEqual(hardBreak.details.firstChange, { row: 1, column: 0, kind: 'wrap' });

  const wrongBreak = evaluate(reflowOnly({
    widthAfter: 4,
    afterRows: ['abcd', wrapped('efg'), wrapped('hij'), 'xyz']
  }));
  assert.equal(wrongBreak.status, 'fail');
  assert.equal(wrongBreak.findings[0].code, 'REFLOW_WRAP_MISMATCH');
  assert.deepEqual(wrongBreak.details.firstChange, { row: 1, column: 3, kind: 'cell' });

  const extraRow = evaluate(reflowOnly({ afterRows: ['abcde', wrapped('fghij'), 'xyz', 'extra'] }));
  assert.equal(extraRow.status, 'fail');
  assert.deepEqual(extraRow.details.firstChange, { row: 3, column: 0, kind: 'row_count' });

  const withBytes = evaluate(withRunnerBytes({ afterRows: ['hello', 'wurld', 'line three', wrapped(' is long')] }));
  assert.equal(withBytes.status, 'fail');
  assert.equal(withBytes.findings[0].code, 'AFTER_CAPTURE_MISMATCH');
  assert.deepEqual(withBytes.details.firstChange, { row: 1, column: 1, kind: 'cell' });
  assert.ok(!JSON.stringify(withBytes).includes('wurld'));
});

test('pty-reflow-check returns unknown for unsupported interpretation and missing evidence', () => {
  const clear = evaluate(reflowOnly({ before: { text: 'abc\u001b[2Jdef' } }));
  assert.equal(clear.status, 'unknown');
  assert.equal(clear.findings[0].code, 'UNSUPPORTED_CONTROL_SEQUENCE');
  assert.equal(clear.findings[0].path, 'before.text');

  const control = evaluate(reflowOnly({ additionalRunnerBytes: { text: '\u0001' } }));
  assert.equal(control.status, 'unknown');
  assert.equal(control.findings[0].path, 'additionalRunnerBytes.text');

  const wide = evaluate(reflowOnly({ before: { text: 'ab\u4e2dcd' } }));
  assert.equal(wide.status, 'unknown');
  assert.equal(wide.findings[0].code, 'UNKNOWN_DISPLAY_WIDTH');
  assert.match(wide.findings[0].message, /U\+4E2D/);

  const observedWide = evaluate(reflowOnly({ afterRows: ['abc\u4e2d'] }));
  assert.equal(observedWide.status, 'unknown');
  assert.equal(observedWide.findings[0].path, 'afterRows[0].text');

  const badBytes = evaluate(reflowOnly({ before: { hex: 'ff' } }));
  assert.equal(badBytes.status, 'unknown');
  assert.equal(badBytes.findings[0].code, 'UNDECODABLE_BYTES');

  const noRunner = reflowOnly();
  delete noRunner.additionalRunnerBytes;
  const missingRunner = evaluate(noRunner);
  assert.equal(missingRunner.status, 'unknown');
  assert.equal(missingRunner.findings[0].code, 'MISSING_RUNNER_BYTES');
  const missingRunnerMismatch = evaluate({ ...noRunner, afterRows: ['zzz'] });
  assert.equal(missingRunnerMismatch.status, 'unknown');

  const noAfter = reflowOnly();
  delete noAfter.afterRows;
  const missingAfter = evaluate(noAfter);
  assert.equal(missingAfter.status, 'unknown');
  assert.equal(missingAfter.findings[0].code, 'MISSING_AFTER_CAPTURE');
});

test('pty-reflow-check throws field-specific TypeError on structural violations', () => {
  assert.throws(() => evaluate(null), { name: 'TypeError', message: /input/ });
  assert.throws(() => evaluate({ schemaVersion: 2 }), { name: 'TypeError', message: /schemaVersion/ });
  assert.throws(() => evaluate(reflowOnly({ widthAfter: 0 })), { name: 'TypeError', message: /widthAfter/ });
  assert.throws(() => evaluate(reflowOnly({ widthBefore: 2.5 })), { name: 'TypeError', message: /widthBefore/ });
  assert.throws(() => evaluate(reflowOnly({ before: { text: 'a', hex: '61' } })), { name: 'TypeError', message: /before/ });
  assert.throws(() => evaluate(reflowOnly({ before: { hex: 'abc' } })), { name: 'TypeError', message: /before\.hex/ });
  assert.throws(() => evaluate(reflowOnly({ afterRows: ['abcdef'] })), { name: 'TypeError', message: /afterRows\[0\]\.text/ });
  assert.throws(() => evaluate(reflowOnly({ afterRows: ['a\u001bb'] })), { name: 'TypeError', message: /afterRows\[0\]\.text/ });
  assert.throws(() => evaluate(reflowOnly({ afterRows: 'abc' })), { name: 'TypeError', message: /afterRows/ });
  assert.throws(() => evaluate({ ...reflowOnly(), rawLog: 'x' }), { name: 'TypeError', message: /input\.rawLog/ });
});
