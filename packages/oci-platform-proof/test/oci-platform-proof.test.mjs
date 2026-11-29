import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../src/tools/oci-platform-proof.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../examples/oci-platform-proof.json', import.meta.url), 'utf8'));
const has = (result, code) => result.findings.some(finding => finding.code === code);
test('matching scratch and conventional captures both pass the artifact check', () => {
  const input = fixture();
  let output = evaluate(input);
  assert.equal(output.status, 'pass');
  assert.equal(output.details.artifact.architecture, 'arm64');
  assert.equal(output.details.baseStage, 'scratch');

  input.imageConfig.baseStage = 'non-scratch';
  output = evaluate(input);
  assert.equal(output.status, 'pass');
  assert.equal(output.details.baseStage, 'non-scratch');
});
test('an x86-64 artifact fails even when index and config say arm64', () => {
  const input = fixture();
  input.artifact.elfHeaderHex = input.artifact.elfHeaderHex.replace('b700', '3e00');
  const output = evaluate(input);
  assert.equal(output.status, 'fail');
  assert.equal(output.details.artifact.architecture, 'amd64');
  assert.ok(has(output, 'ARTIFACT_PLATFORM_MISMATCH'));
});
test('missing artifact evidence stays unknown and invalid ELF bytes fail', () => {
  const input = fixture();
  const evidence = input.artifact;
  input.artifact = null;
  assert.equal(evaluate(input).status, 'unknown');
  input.artifact = { ...evidence, elfHeaderHex: '00000000' + evidence.elfHeaderHex.slice(8) };
  const broken = evaluate(input);
  assert.equal(broken.status, 'fail');
  assert.ok(has(broken, 'INVALID_ELF_HEADER'));
});
