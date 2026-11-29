import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyze } from '../tools/submit-envelope-check.mjs';

const example = () =>
  JSON.parse(readFileSync(new URL('../examples/submit-envelope-check.json', import.meta.url), 'utf8'));

test('acceptance: 22,942 char argument fails 10,000 limit with step and index', () => {
  const r = analyze({
    limits: { maxArgChars: 10000 },
    steps: [
      { id: 'build', args: ['build', '.'] },
      { id: 'test', args: ['node', '--test', 'x'.repeat(22942)] },
    ],
  });
  assert.equal(r.status, 'fail');
  assert.equal(r.violations.length, 1);
  assert.deepEqual(
    { step: r.violations[0].step, argIndex: r.violations[0].argIndex, size: r.violations[0].size, limit: r.violations[0].limit },
    { step: 'test', argIndex: 2, size: 22942, limit: 10000 },
  );
  assert.ok(r.summary.length > 0);
});

test('acceptance: within limits passes', () => {
  const r = analyze({ limits: { maxArgChars: 10, maxArgs: 3 }, steps: [{ id: 'a', args: ['x', 'y'] }] });
  assert.equal(r.status, 'pass');
  assert.deepEqual(r.violations, []);
});

test('example file fails on the oversized test argument', () => {
  const r = analyze(example());
  assert.equal(r.status, 'fail');
  assert.equal(r.violations[0].step, 'test');
  assert.equal(r.violations[0].argIndex, 2);
});

test('arg exactly at the limit passes, one over fails', () => {
  assert.equal(analyze({ limits: { maxArgChars: 5 }, steps: [{ id: 'a', args: ['12345'] }] }).status, 'pass');
  assert.equal(analyze({ limits: { maxArgChars: 5 }, steps: [{ id: 'a', args: ['123456'] }] }).status, 'fail');
});

test('env and request sizes are measured', () => {
  const r = analyze({
    limits: { maxEnvChars: 10, maxRequestChars: 5 },
    steps: [{ id: 's', args: [], env: { LONGNAME: 'value' } }],
    request: 'abcdefgh',
  });
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.violations.map((v) => v.kind).sort(), ['envChars', 'requestChars']);
});

test('negative: duplicate step ids are invalid', () => {
  const r = analyze({ limits: { maxArgChars: 5 }, steps: [{ id: 'a', args: [] }, { id: 'a', args: [] }] });
  assert.equal(r.status, 'invalid');
  assert.deepEqual(r.duplicateStepIds, ['a']);
});

test('negative: missing evidence yields unknown, not pass', () => {
  assert.equal(analyze({ limits: {}, steps: [] }).status, 'unknown');
  assert.equal(analyze({ limits: { maxEnvChars: 10 }, steps: [{ id: 'a', args: [] }] }).status, 'unknown');
  assert.equal(analyze({ limits: { maxRequestChars: 10 }, steps: [] }).status, 'unknown');
});

test('negative: zero measurements is unknown, not pass', () => {
  const a = analyze({ limits: { maxArgChars: 10 }, steps: [] });
  assert.equal(a.status, 'unknown');
  assert.equal(a.measurements.length, 0);
  assert.equal(analyze({ limits: { maxArgChars: 10 }, steps: [{ id: 'a', args: [] }] }).status, 'unknown');
  assert.equal(analyze({ limits: { maxEnvVarChars: 10 }, steps: [{ id: 'a', args: [], env: {} }] }).status, 'unknown');
});

test('request-only limit with a supplied request still passes', () => {
  const r = analyze({ limits: { maxRequestChars: 10 }, steps: [], request: 'abc' });
  assert.equal(r.status, 'pass');
  assert.equal(r.measurements.length, 1);
});

test('a violation outranks an unknown', () => {
  const r = analyze({ limits: { maxArgChars: 1, maxRequestChars: 10 }, steps: [{ id: 'a', args: ['xx'] }] });
  assert.equal(r.status, 'fail');
  assert.equal(r.unknowns.length, 1);
});

const SHA = 'a'.repeat(64);
const pkgInput = (supplied, extra = {}) => ({
  limits: { maxArgChars: 100 },
  steps: [{ id: 'install', args: ['install', './vendor/tool-1.2.3.tgz'] }],
  packages: [{
    step: 'install',
    expected: { tarball: './vendor/tool-1.2.3.tgz', name: 'tool', version: '1.2.3', integrity: 'sha512-AAAA', bytes: 10, sha256: SHA },
    supplied,
  }],
  ...extra,
});
const goodPkg = { tarball: './vendor/tool-1.2.3.tgz', name: 'tool', version: '1.2.3', integrity: 'sha512-AAAA', bytes: 10, sha256: SHA };

test('C15: correct package identity tied to the rendered step passes', () => {
  const r = analyze(pkgInput(goodPkg));
  assert.equal(r.status, 'pass');
  assert.equal(r.packageChecks[0].status, 'pass');
  assert.equal(r.packageChecks[0].argIndex, 1);
});

test('C15: same name but raw version mismatch is a visible violation', () => {
  const r = analyze(pkgInput({ ...goodPkg, version: '1.2.4' }));
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.violations.map((v) => [v.kind, v.field, v.step]), [['packageMismatch', 'version', 'install']]);
  assert.equal(r.packageChecks[0].status, 'fail');
});

test('C15: oversize argument and wrong package are independently visible', () => {
  const input = pkgInput({ ...goodPkg, version: '9.9.9' });
  input.limits = { maxArgChars: 5 };
  const r = analyze(input);
  assert.equal(r.status, 'fail');
  const kinds = r.violations.map((v) => v.kind);
  assert.ok(kinds.includes('argChars'));
  assert.ok(kinds.includes('packageMismatch'));
  // oversize alone, correct package
  const a = analyze({ ...pkgInput(goodPkg), limits: { maxArgChars: 5 } });
  assert.deepEqual([...new Set(a.violations.map((v) => v.kind))], ['argChars']);
  assert.equal(a.packageChecks[0].status, 'pass');
  // package alone, within size
  const b = analyze(pkgInput({ ...goodPkg, integrity: 'sha512-BBBB' }));
  assert.deepEqual(b.violations.map((v) => v.kind), ['packageMismatch']);
});

test('C15: wrong digest and bytes are mismatches', () => {
  const r = analyze(pkgInput({ ...goodPkg, sha256: 'b'.repeat(64), bytes: 11 }));
  assert.deepEqual(r.violations.map((v) => v.field).sort(), ['bytes', 'sha256']);
});

test('C15: tarball not present in the rendered step args fails', () => {
  const r = analyze(pkgInput({ ...goodPkg, tarball: 'other-1.2.3.tgz' }));
  assert.equal(r.status, 'fail');
  assert.ok(r.violations.some((v) => v.kind === 'packageNotInStep'));
});

test('C15: tarball only inside an option value is not the selected operand', () => {
  const run = (args) => {
    const i = pkgInput(goodPkg);
    i.steps[0].args = args;
    return analyze(i);
  };
  // equals form: --cache=<tarball path> must not be credited
  const eq = run(['install', './vendor/other.tgz', '--cache=/tmp/tool-1.2.3.tgz']);
  assert.equal(eq.status, 'fail');
  assert.ok(eq.violations.some((v) => v.kind === 'packageNotInStep'));
  // separate form: --cache VALUE where VALUE is the tarball
  const sep = run(['install', './vendor/other.tgz', '--cache', './vendor/tool-1.2.3.tgz']);
  assert.equal(sep.status, 'fail');
  assert.ok(sep.violations.some((v) => v.kind === 'packageNotInStep'));
  // option before the operand, value consumed, real operand credited
  const ok = run(['install', '--cache', '/tmp/c', './vendor/tool-1.2.3.tgz', '--no-audit']);
  assert.equal(ok.status, 'pass');
  assert.equal(ok.packageChecks[0].argIndex, 3);
  // direct install after `--`
  assert.equal(run(['install', '--', './vendor/tool-1.2.3.tgz']).status, 'pass');
  // bare name does not equal the intended path
  assert.equal(run(['install', 'vendor/other.tgz', 'tool-1.2.3.tgz']).status, 'fail');
  // ambiguous argv: unsupported flag, or value flag with no value
  assert.equal(run(['install', '--mystery', './vendor/tool-1.2.3.tgz']).status, 'unknown');
  assert.equal(run(['install', './vendor/tool-1.2.3.tgz', '--cache']).status, 'unknown');
  assert.equal(run(['--cache', 'x', './vendor/tool-1.2.3.tgz']).status, 'unknown');
  // duplicate operand is ambiguous
  assert.equal(run(['install', './vendor/tool-1.2.3.tgz', 'vendor/tool-1.2.3.tgz']).status, 'unknown');
});

test('C15: oversize still reported alongside option-value miscredit', () => {
  const i = pkgInput(goodPkg);
  i.limits = { maxArgChars: 10 };
  i.steps[0].args = ['install', './vendor/other.tgz', '--cache=/tmp/tool-1.2.3.tgz'];
  const kinds = analyze(i).violations.map((v) => v.kind);
  assert.ok(kinds.includes('argChars') && kinds.includes('packageNotInStep'));
});

test('C15: unknown evidence never passes', () => {
  assert.equal(analyze(pkgInput(undefined)).status, 'unknown');
  const { integrity, ...noIntegrity } = goodPkg;
  assert.equal(analyze(pkgInput(noIntegrity)).status, 'unknown');
  const { tarball, ...noTarball } = goodPkg;
  assert.equal(analyze(pkgInput(noTarball)).status, 'unknown');
  const missingStep = pkgInput(goodPkg);
  missingStep.packages[0].step = 'nope';
  assert.equal(analyze(missingStep).status, 'unknown');
});

test('C15: without packages the output is unchanged', () => {
  const r = analyze({ limits: { maxArgChars: 10 }, steps: [{ id: 'a', args: ['x'] }] });
  assert.equal('packageChecks' in r, false);
});

test('C15: malformed packages throw TypeError', () => {
  const base = { limits: {}, steps: [] };
  assert.throws(() => analyze({ ...base, packages: 'x' }), TypeError);
  assert.throws(() => analyze({ ...base, packages: [{ step: '', expected: { name: 'a', version: '1' } }] }), TypeError);
  assert.throws(() => analyze({ ...base, packages: [{ step: 's', expected: { name: 'a' } }] }), TypeError);
  assert.throws(() => analyze({ ...base, packages: [{ step: 's', expected: { name: 'a', version: '1', sha256: 'XYZ' } }] }), TypeError);
  assert.throws(() => analyze({ ...base, packages: [{ step: 's', expected: { name: 'a', version: '1' }, supplied: { bytes: -1 } }] }), TypeError);
});

test('malformed input throws TypeError', () => {
  assert.throws(() => analyze(null), TypeError);
  assert.throws(() => analyze({ steps: [] }), TypeError);
  assert.throws(() => analyze({ limits: { maxArgChars: 0 }, steps: [] }), TypeError);
  assert.throws(() => analyze({ limits: { bogus: 1 }, steps: [] }), TypeError);
  assert.throws(() => analyze({ limits: {}, steps: 'x' }), TypeError);
  assert.throws(() => analyze({ limits: {}, steps: [{ id: '', args: [] }] }), TypeError);
  assert.throws(() => analyze({ limits: {}, steps: [{ id: 'a', args: [1] }] }), TypeError);
  assert.throws(() => analyze({ limits: {}, steps: [{ id: 'a', args: [], env: { K: 1 } }] }), TypeError);
  assert.throws(() => analyze({ limits: {}, steps: [], request: 5 }), TypeError);
});
