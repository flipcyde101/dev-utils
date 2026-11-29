import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyze } from '../tools/control-recipe-diff.mjs';

const base = (over = {}) => ({
  revision: 'r1',
  command: ['node', 'check.mjs'],
  runner: 'ubuntu-24.04',
  fixtures: [{ id: 'pages', digest: 'p1' }],
  ...over,
});

test('acceptance: revision change allowed, one-sided DNS fixture caught', () => {
  const r = analyze({
    parent: base(),
    candidate: base({
      revision: 'r2',
      fixtures: [{ id: 'pages', digest: 'p1' }, { id: 'dns-override', digest: 'd1' }],
    }),
    allowedDifferences: ['revision'],
  });
  assert.equal(r.state, 'uncontrolled');
  const dns = r.differences.find((d) => d.path === 'fixtures[dns-override]');
  assert.equal(dns.kind, 'candidate-only');
  assert.equal(dns.allowed, false);
  assert.equal(r.differences.find((d) => d.path === 'revision').allowed, true);
  assert.match(r.summary, /dns-override/);
});

test('shipped example is uncontrolled', () => {
  const ex = JSON.parse(readFileSync(new URL('../examples/control-recipe-diff.json', import.meta.url), 'utf8'));
  assert.equal(analyze(ex).state, 'uncontrolled');
});

test('revision-only change is controlled', () => {
  const r = analyze({ parent: base(), candidate: base({ revision: 'r2' }), allowedDifferences: ['revision'] });
  assert.equal(r.state, 'controlled');
  assert.deepEqual(r.unusedAllowances, []);
});

test('identical plans are identical and unused allowances are reported', () => {
  const r = analyze({ parent: base(), candidate: base(), allowedDifferences: ['revision'] });
  assert.equal(r.state, 'identical');
  assert.deepEqual(r.unusedAllowances, ['revision']);
});

test('command and runner changes are caught', () => {
  const r = analyze({
    parent: base(),
    candidate: base({ command: ['node', 'other.mjs'], runner: 'windows-2025' }),
    allowedDifferences: ['revision'],
  });
  assert.equal(r.state, 'uncontrolled');
  assert.deepEqual(r.differences.map((d) => d.path), ['command', 'runner']);
});

test('fixture digest change under an id is caught unless allowed', () => {
  const cand = base({ fixtures: [{ id: 'pages', digest: 'p2' }] });
  assert.equal(analyze({ parent: base(), candidate: cand, allowedDifferences: [] }).state, 'uncontrolled');
  assert.equal(analyze({ parent: base(), candidate: cand, allowedDifferences: ['fixtures[pages].digest'] }).state, 'controlled');
});

test('wildcard allowance covers descendants', () => {
  const cand = base({ env: { TZ: 'UTC' } });
  const r = analyze({ parent: base(), candidate: cand, allowedDifferences: ['env.*'] });
  assert.equal(r.state, 'controlled');
});

test('prefix lookalike path is not allowed', () => {
  const r = analyze({
    parent: base({ env: { TZ: 'UTC' } }),
    candidate: base({ env: { TZ: 'PST' } }),
    allowedDifferences: ['en'],
  });
  assert.equal(r.state, 'uncontrolled');
});

test('allowance overlapping mustMatch is invalid', () => {
  const r = analyze({
    parent: base(),
    candidate: base({ runner: 'x' }),
    allowedDifferences: ['runner'],
    mustMatch: ['runner'],
  });
  assert.equal(r.state, 'invalid');
  assert.deepEqual(r.conflicts, ['runner']);
});

test('mustMatch difference not allowed stays uncontrolled', () => {
  const r = analyze({
    parent: base(),
    candidate: base({ runner: 'x' }),
    allowedDifferences: ['revision'],
    mustMatch: ['runner'],
  });
  assert.equal(r.state, 'uncontrolled');
});

test('missing required plan fields give unknown', () => {
  const { runner, ...noRunner } = base();
  const r = analyze({ parent: noRunner, candidate: base(), allowedDifferences: [] });
  assert.equal(r.state, 'unknown');
  assert.deepEqual(r.missing, ['parent.runner']);
});

test('malformed input throws TypeError', () => {
  const bad = [
    null,
    [],
    {},
    { parent: base() },
    { parent: base(), candidate: base() },
    { parent: base(), candidate: base(), allowedDifferences: 'revision' },
    { parent: base(), candidate: base(), allowedDifferences: [''] },
    { parent: base(), candidate: base(), allowedDifferences: [1] },
    { parent: base(), candidate: base(), allowedDifferences: [], mustMatch: 'x' },
    { parent: 'x', candidate: base(), allowedDifferences: [] },
    { parent: base({ fixtures: [{ digest: 'a' }] }), candidate: base(), allowedDifferences: [] },
    { parent: base({ fixtures: [{ id: 'a' }, { id: 'a' }] }), candidate: base(), allowedDifferences: [] },
    { parent: base({ '': 1 }), candidate: base(), allowedDifferences: [] },
  ];
  for (const b of bad) assert.throws(() => analyze(b), TypeError);
});

test('fixture order does not matter', () => {
  const a = base({ fixtures: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] });
  const b = base({ fixtures: [{ id: 'b', v: 2 }, { id: 'a', v: 1 }] });
  assert.equal(analyze({ parent: a, candidate: b, allowedDifferences: [] }).state, 'identical');
});
