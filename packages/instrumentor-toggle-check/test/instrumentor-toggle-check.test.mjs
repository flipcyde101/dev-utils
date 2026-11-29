import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadFixture } from '../src/contract.mjs';
import { description, evaluate, usage } from '../src/tools/instrumentor-toggle-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/instrumentor-toggle-check.json', import.meta.url));

test('instrumentor-toggle-check passes saved example fixture and CLI run', async () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  const saved = await loadFixture(examplePath);
  const result = evaluate(saved);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.disableOverridesDiscovery, true);
  assert.deepEqual(result.details.modesPresent, ['enabled', 'disabled', 'default']);

  const cliRun = spawnSync(process.execPath, ['cli.mjs', 'instrumentor-toggle-check', 'examples/instrumentor-toggle-check.json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true
  });
  assert.equal(cliRun.status, 0);
  assert.equal(JSON.parse(cliRun.stdout).status, 'pass');
});

test('instrumentor-toggle-check fails when automatic discovery re-enables an explicitly disabled instrumentor', async () => {
  const fixture = await loadFixture(examplePath);
  fixture.narratives[1].startupObservations[2] = { seq: 3, phase: 'discovery', action: 'reenabled' };
  fixture.narratives[1].startupObservations.push({ seq: 4, phase: 'init', action: 'initialized' });
  fixture.narratives[1].finalState.active = true;

  const result = evaluate(fixture);
  assert.equal(result.status, 'fail');
  assert.equal(result.details.disableOverridesDiscovery, false);
  assert.ok(result.findings.some((f) => f.code === 'INVALID_REENABLE'));
});

test('instrumentor-toggle-check fails on enabled inactive state, default mismatch and sequence violations', async () => {
  const fixture = await loadFixture(examplePath);
  fixture.narratives[0].finalState.active = false;
  fixture.narratives[2].finalState.active = false;
  fixture.narratives[2].startupObservations[1].seq = 1;

  const result = evaluate(fixture);
  assert.equal(result.status, 'fail');
  assert.ok(result.findings.some((f) => f.code === 'ENABLED_INACTIVE_STATE'));
  assert.ok(result.findings.some((f) => f.code === 'DEFAULT_DISCOVERY_MISMATCH'));
  assert.ok(result.findings.some((f) => f.code === 'OBSERVATION_SEQUENCE_INVALID'));
});

test('instrumentor-toggle-check reports unknown when startup observations, finalState or modes are missing', async () => {
  const missingObs = await loadFixture(examplePath);
  missingObs.narratives[1].startupObservations = [];
  const r1 = evaluate(missingObs);
  assert.equal(r1.status, 'unknown');
  assert.ok(r1.findings.some((f) => f.code === 'MISSING_STARTUP_OBSERVATIONS'));

  const missingFinal = await loadFixture(examplePath);
  missingFinal.narratives[0].finalState = null;
  const r2 = evaluate(missingFinal);
  assert.equal(r2.status, 'unknown');
  assert.ok(r2.findings.some((f) => f.code === 'MISSING_FINAL_STATE'));

  const missingDefault = await loadFixture(examplePath);
  missingDefault.narratives = missingDefault.narratives.slice(0, 2);
  const r3 = evaluate(missingDefault);
  assert.equal(r3.status, 'unknown');
  assert.ok(r3.findings.some((f) => f.code === 'MISSING_MODE_NARRATIVE'));
});

test('instrumentor-toggle-check rejects telemetry endpoints and structural errors with TypeError', async () => {
  const withEndpoint = await loadFixture(examplePath);
  withEndpoint.otlpEndpoint = 'http://localhost:4318';
  assert.throws(() => evaluate(withEndpoint), { name: 'TypeError', message: /otlpEndpoint/ });

  const badDiscovery = await loadFixture(examplePath);
  badDiscovery.narratives[0].discovery = { enabled: false, discovered: true };
  assert.throws(() => evaluate(badDiscovery), { name: 'TypeError', message: /discovery\.discovered/ });

  assert.throws(() => evaluate({ schemaVersion: 1, instrumentor: 'http://bad', narratives: [] }), {
    name: 'TypeError',
    message: /instrumentor/
  });
});
