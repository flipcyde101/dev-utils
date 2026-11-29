import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/command-preview.mjs';
import { InputError } from '../src/common.mjs';

test('quoted PowerShell path and literal glob resolve lexically without execution', () => {
  const result = analyze({
    command: 'Copy-Item "D:\\Projects\\Demo App\\docs\\guide.md" logs/*.log -Force',
    shell: 'powershell',
    cwd: 'D:\\Projects\\Demo App',
    candidatePaths: ['docs/guide.md', 'logs/run-1.log', 'logs/run-2.log', 'logs/nested/run-3.log'],
  });

  assert.equal(result.status, 'previewed');
  assert.equal(result.executed, false);
  assert.equal(result.executable.value, 'Copy-Item');
  assert.equal(result.arguments.length, 3);

  assert.equal(result.arguments[0].kind, 'literal');
  assert.equal(result.arguments[0].resolvedPath, 'D:/Projects/Demo App/docs/guide.md');
  assert.deepEqual(result.arguments[0].matchedCandidates, ['docs/guide.md']);

  assert.equal(result.arguments[1].kind, 'glob');
  assert.equal(result.arguments[1].resolvedPath, 'D:/Projects/Demo App/logs/*.log');
  assert.deepEqual(result.arguments[1].matchedCandidates, ['logs/run-1.log', 'logs/run-2.log']);

  assert.equal(result.arguments[2].kind, 'flag');
  assert.deepEqual(result.resolvedPaths, [
    'D:/Projects/Demo App/docs/guide.md',
    'D:/Projects/Demo App/logs/run-1.log',
    'D:/Projects/Demo App/logs/run-2.log',
  ]);
});

test('shell substitutions, pipes, and redirections produce unknown with zero effects', () => {
  for (const command of [
    'Remove-Item "$(Get-Location)\\build"',
    'Get-Content logs/app.log | Select-Object -First 5',
    'Write-Output hello > out.txt',
    'sh -c "$HOME/bin/run"',
  ]) {
    const result = analyze({
      command,
      shell: 'powershell',
      cwd: 'D:\\Projects\\Demo App',
      candidatePaths: ['logs/app.log', 'out.txt'],
    });
    assert.equal(result.status, 'unknown');
    assert.equal(result.executed, false);
    assert.ok(result.unsupportedConstructs.length >= 1);
    assert.deepEqual(result.resolvedPaths, []);
  }
});

test('single-quoted PowerShell literals preserve dollar signs without substitution', () => {
  const result = analyze({
    command: "Get-Item 'archive\\$literal-report.txt'",
    shell: 'pwsh',
    cwd: 'D:\\Projects\\Demo App',
    candidatePaths: ['archive/$literal-report.txt'],
  });
  assert.equal(result.status, 'previewed');
  assert.equal(result.arguments[0].resolvedPath, 'D:/Projects/Demo App/archive/$literal-report.txt');
  assert.deepEqual(result.arguments[0].matchedCandidates, ['archive/$literal-report.txt']);
});

test('malformed command preview inputs throw InputError', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ command: '', shell: 'sh', cwd: '/app', candidatePaths: [] }), InputError);
  assert.throws(() => analyze({ command: 'ls', shell: 'sh', cwd: '/app', candidatePaths: 'not-array' }), InputError);
});
