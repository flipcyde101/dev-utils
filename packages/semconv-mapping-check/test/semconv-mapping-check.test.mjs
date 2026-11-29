import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadFixture } from '../src/contract.mjs';
import { computeTruthTableDigest, description, evaluate, usage } from '../src/tools/semconv-mapping-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/semconv-mapping-check.json', import.meta.url));

function buildValidFixture() {
  const mappingSource = {
    format: 'otel-genai-semconv-table-v1',
    version: '1.30.0',
    sourceDigest: ''
  };
  const truthTable = [
    { inputKind: 'provider.wrapper', category: 'generic_provider', expectedOperation: null },
    { inputKind: 'agent.invoke', category: 'agent', expectedOperation: 'invoke_agent' },
    { inputKind: 'llm.chat', category: 'inference', expectedOperation: 'chat' }
  ];
  mappingSource.sourceDigest = computeTruthTableDigest(mappingSource, truthTable);
  return {
    schemaVersion: 1,
    mappingSource,
    truthTable,
    events: [
      { id: 'evt-provider-1', inputKind: 'provider.wrapper', category: 'generic_provider', observedOperation: null },
      { id: 'evt-agent-1', inputKind: 'agent.invoke', category: 'agent', observedOperation: 'invoke_agent' },
      { id: 'evt-infer-1', inputKind: 'llm.chat', category: 'inference', observedOperation: 'chat' }
    ]
  };
}

test('semconv-mapping-check exports metadata and passes saved example fixture', async () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  const saved = await loadFixture(examplePath);
  const result = evaluate(saved);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.mappingSource.format, 'otel-genai-semconv-table-v1');
  assert.equal(result.details.mappingSource.version, '1.30.0');
  assert.equal(result.details.mappingSource.digestVerified, true);
  assert.equal(result.details.eventSummary.matched, 4);

  const cliRun = spawnSync(process.execPath, ['cli.mjs', 'semconv-mapping-check', 'examples/semconv-mapping-check.json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true
  });
  assert.equal(cliRun.status, 0);
  assert.equal(JSON.parse(cliRun.stdout).status, 'pass');
});

test('semconv-mapping-check fails on generic provider conflation, wrong digest and operation mismatch', () => {
  const providerMapped = buildValidFixture();
  providerMapped.events[0].observedOperation = 'chat';
  const r1 = evaluate(providerMapped);
  assert.equal(r1.status, 'fail');
  assert.ok(r1.findings.some((f) => f.code === 'GENERIC_PROVIDER_MAPPED'));

  const badDigest = buildValidFixture();
  badDigest.mappingSource.sourceDigest = 'sha256:' + '0'.repeat(64);
  const r2 = evaluate(badDigest);
  assert.equal(r2.status, 'fail');
  assert.equal(r2.details.mappingSource.digestVerified, false);
  assert.ok(r2.findings.some((f) => f.code === 'SOURCE_DIGEST_MISMATCH'));

  const tableConflation = buildValidFixture();
  tableConflation.truthTable[0].expectedOperation = 'chat';
  tableConflation.truthTable[1].expectedOperation = 'chat';
  tableConflation.mappingSource.sourceDigest = computeTruthTableDigest(tableConflation.mappingSource, tableConflation.truthTable);
  const r3 = evaluate(tableConflation);
  assert.equal(r3.status, 'fail');
  assert.ok(r3.findings.some((f) => f.code === 'PROVIDER_TRUTH_CONFLATION'));
  assert.ok(r3.findings.some((f) => f.code === 'AGENT_INFERENCE_CONFLATION'));

  const categoryMismatch = buildValidFixture();
  categoryMismatch.events[2].category = 'agent';
  categoryMismatch.events.push({ id: 'evt-infer-2', inputKind: 'llm.chat', category: 'inference', observedOperation: 'embeddings' });
  const r4 = evaluate(categoryMismatch);
  assert.equal(r4.status, 'fail');
  assert.ok(r4.findings.some((f) => f.code === 'EVENT_CATEGORY_MISMATCH'));
  assert.ok(r4.findings.some((f) => f.code === 'OPERATION_MAPPING_MISMATCH'));
});

test('semconv-mapping-check reports unknown for missing mappings or missing category controls unless a failure occurs', () => {
  const missingRule = buildValidFixture();
  missingRule.events.push({
    id: 'evt-unlisted',
    inputKind: 'custom.span',
    category: 'inference',
    observedOperation: 'chat'
  });
  const r1 = evaluate(missingRule);
  assert.equal(r1.status, 'unknown');
  assert.ok(r1.findings.some((f) => f.code === 'MISSING_TRUTH_MAPPING'));

  const missingObserved = buildValidFixture();
  delete missingObserved.events[1].observedOperation;
  const r2 = evaluate(missingObserved);
  assert.equal(r2.status, 'unknown');
  assert.ok(r2.findings.some((f) => f.code === 'MISSING_OBSERVED_MAPPING'));

  const missingProviderControl = buildValidFixture();
  missingProviderControl.events = missingProviderControl.events.slice(1);
  const r3 = evaluate(missingProviderControl);
  assert.equal(r3.status, 'unknown');
  assert.ok(r3.findings.some((f) => f.code === 'MISSING_CATEGORY_EVIDENCE'));

  const failOverridesUnknown = buildValidFixture();
  failOverridesUnknown.events[0].observedOperation = 'invoke_agent';
  delete failOverridesUnknown.events[1].observedOperation;
  const r4 = evaluate(failOverridesUnknown);
  assert.equal(r4.status, 'fail');
});

test('semconv-mapping-check throws field-specific TypeError on structural violations and raw capture fields', () => {
  assert.throws(() => evaluate(null), { name: 'TypeError', message: /input/ });
  assert.throws(() => evaluate({ schemaVersion: 2 }), { name: 'TypeError', message: /schemaVersion/ });

  const withRawCapture = buildValidFixture();
  withRawCapture.events[0].rawSpan = '{"secret":"value"}';
  assert.throws(() => evaluate(withRawCapture), { name: 'TypeError', message: /events\[0\]\.rawSpan/ });

  const badDigestFormat = buildValidFixture();
  badDigestFormat.mappingSource.sourceDigest = 'md5:1234';
  assert.throws(() => evaluate(badDigestFormat), { name: 'TypeError', message: /mappingSource\.sourceDigest/ });

  const dupRule = buildValidFixture();
  dupRule.truthTable.push({ inputKind: 'llm.chat', category: 'inference', expectedOperation: 'chat' });
  assert.throws(() => evaluate(dupRule), { name: 'TypeError', message: /truthTable\[3\]\.inputKind/ });
});
