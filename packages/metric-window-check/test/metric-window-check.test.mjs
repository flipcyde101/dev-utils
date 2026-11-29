import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../src/tools/metric-window-check.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../examples/metric-window-check.json', import.meta.url), 'utf8'));
const has = (result, code) => result.findings.some(finding => finding.code === code);
test('millisecond and second observations agree with a larger outer setup interval', () => {
  const output = evaluate(fixture());
  assert.equal(output.status, 'pass');
  assert.equal(output.details.instrumentedDurationMs, 48);
  assert.equal(output.details.reportedDurationMs, 49);
  assert.equal(output.details.outerDurationMs, 1850);
  assert.equal(output.details.setupOverheadMs, 1720);
});
test('using the outer request duration for the instrumented sample fails', () => {
  const input = fixture();
  input.reportedDuration = { value: 1.85, unit: 's' };
  const output = evaluate(input);
  assert.equal(output.status, 'fail');
  assert.ok(has(output, 'METRIC_DURATION_MISMATCH'));
});
test('missing independent bounds remain unknown', () => {
  const input = fixture();
  input.instrumentedWindow = null;
  const output = evaluate(input);
  assert.equal(output.status, 'unknown');
  assert.ok(has(output, 'MISSING_INSTRUMENTED_WINDOW'));
});
test('reversed time and negative tolerance are invalid', () => {
  const reversed = fixture();
  reversed.instrumentedWindow.end.value = 1800;
  assert.throws(() => evaluate(reversed), TypeError);
  const negative = fixture();
  negative.tolerance.value = -1;
  assert.throws(() => evaluate(negative), TypeError);
});
