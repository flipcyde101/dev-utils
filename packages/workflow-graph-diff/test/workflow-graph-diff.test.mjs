import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate } from '../src/tools/workflow-graph-diff.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/workflow-graph-diff.json', import.meta.url));

const node = (id, type = 'n8n-nodes-base.set', extra = {}) => ({ id, type, typeVersion: 1, ...extra });
const link = (from, outputIndex, to, inputIndex = 0) => ({ from, outputIndex, to, inputIndex });
const graph = (nodes, connections, extra = {}) => ({ nodes, connections, ...extra });
const diff = (before, after, extra = {}) => evaluate({ schemaVersion: 1, before, after, ...extra });
const codes = (result) => result.findings.map((f) => f.code);

const baseNodes = () => [node('a'), node('b'), node('c')];
const baseLinks = () => [link('a', 0, 'b'), link('a', 1, 'c')];

test('saved fixture passes: label, position and runtime drift are separate from behavior', async () => {
  assert.equal(typeof description, 'string');
  assert.ok(!description.includes('\n'));
  assert.equal(typeof usage, 'string');
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.details.displayChanges, [
    { nodeId: 'n-check', field: 'name' },
    { nodeId: 'n-check', field: 'position' },
    { nodeId: 'n-notify', field: 'name' },
    { nodeId: 'n-notify', field: 'position' }
  ]);
  assert.deepEqual(result.details.metadataChanges, [
    { nodeId: 'n-notify', field: 'retryOnFail', before: false, after: true },
    { nodeId: 'n-notify', field: 'maxTries', before: null, after: 3 }
  ]);
  assert.deepEqual(result.details.behavior.nodesAdded, []);
  assert.deepEqual(result.details.behavior.routesRemoved, []);
  assert.equal(result.details.behavior.requiredRoutesChecked, 2);
  assert.equal(result.details.orderOnlyDrift, 1);
  assert.equal(result.details.counts.afterRoutes, 5);
  assert.ok(!JSON.stringify(result).includes('Is the payload valid'));

  const cli = spawnSync(process.execPath, ['cli.mjs', 'workflow-graph-diff', 'examples/workflow-graph-diff.json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true
  });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).status, 'pass');
});

test('a missing required route fails, including the removed connection itself', () => {
  const after = graph(baseNodes(), [link('a', 0, 'b')]);
  const result = diff(graph(baseNodes(), baseLinks()), after, {
    requiredRoutes: [{ from: 'a', outputIndex: 1, to: 'c' }]
  });
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result).sort(), ['MISSING_ROUTE', 'ROUTE_REMOVED']);
  const missing = result.findings.find((f) => f.code === 'MISSING_ROUTE');
  assert.equal(missing.path, 'requiredRoutes[0]');
  assert.deepEqual(result.details.behavior.routesRemoved, ['a|main|1|c|0']);

  const noneRequired = diff(graph(baseNodes(), baseLinks()), graph(baseNodes(), baseLinks()), {
    requiredRoutes: [{ from: 'b', outputIndex: 0, to: 'c' }]
  });
  assert.equal(noneRequired.status, 'fail');
  assert.deepEqual(codes(noneRequired), ['MISSING_ROUTE']);
});

test('output index changes are behavioral even when source and target are unchanged', () => {
  const swapped = graph(baseNodes(), [link('a', 1, 'b'), link('a', 0, 'c')]);
  const result = diff(graph(baseNodes(), baseLinks()), swapped);
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result), ['ROUTE_PORT_CHANGED', 'ROUTE_PORT_CHANGED']);
  assert.equal(result.details.behavior.routePortChanges.length, 2);

  const inputMove = diff(
    graph([node('a'), node('m'), node('c')], [link('a', 0, 'm', 0)]),
    graph([node('a'), node('m'), node('c')], [link('a', 0, 'm', 1)])
  );
  assert.deepEqual(codes(inputMove), ['ROUTE_PORT_CHANGED']);
});

test('node identity is the id: a renamed id is a removal plus an addition, a renamed label is not', () => {
  const renamedId = diff(
    graph(baseNodes(), baseLinks()),
    graph([node('a'), node('b'), node('c2')], [link('a', 0, 'b'), link('a', 1, 'c2')])
  );
  assert.equal(renamedId.status, 'fail');
  assert.deepEqual(codes(renamedId).sort(), ['NODE_ADDED', 'NODE_REMOVED']);
  assert.equal(renamedId.details.behavior.routesSubsumedByNodeChanges, 2);
  assert.deepEqual(renamedId.details.behavior.routesRemoved, []);

  const labelOnly = diff(
    graph([node('a', undefined, { name: 'One' }), node('b'), node('c')], baseLinks()),
    graph([node('a', undefined, { name: 'Two' }), node('b'), node('c')], baseLinks())
  );
  assert.equal(labelOnly.status, 'pass');
  assert.deepEqual(labelOnly.details.displayChanges, [{ nodeId: 'a', field: 'name' }]);
});

test('type, version and behavioral settings fail while runtime metadata does not', () => {
  const retyped = diff(
    graph([node('a', 'n8n-nodes-base.set')], []),
    graph([node('a', 'n8n-nodes-base.code')], [])
  );
  assert.deepEqual(codes(retyped), ['NODE_TYPE_CHANGED']);

  const versioned = diff(graph([node('a')], []), graph([{ ...node('a'), typeVersion: 2 }], []));
  assert.deepEqual(codes(versioned), ['NODE_TYPE_VERSION_CHANGED']);

  const disabled = diff(graph([node('a')], []), graph([node('a', undefined, { disabled: true })], []));
  assert.equal(disabled.status, 'fail');
  assert.equal(disabled.findings[0].path, 'nodes[a].disabled');

  const errorRoute = diff(
    graph([node('a', undefined, { onError: 'stopWorkflow' })], []),
    graph([node('a', undefined, { onError: 'continueErrorOutput' })], [])
  );
  assert.deepEqual(codes(errorRoute), ['NODE_BEHAVIOR_CHANGED']);

  const metadataOnly = diff(
    graph([node('a', undefined, { maxTries: 2, waitBetweenTries: 100 })], []),
    graph([node('a', undefined, { maxTries: 5, alwaysOutputData: true })], [])
  );
  assert.equal(metadataOnly.status, 'pass');
  assert.equal(metadataOnly.details.metadataChanges.length, 3);
});

test('connection order matters only inside a declared order-significant fan-out', () => {
  const nodes = (flag) => [node('a', undefined, flag ? { fanOutOrdered: true } : {}), node('b'), node('c')];
  const forward = [link('a', 0, 'b'), link('a', 0, 'c')];
  const reverse = [link('a', 0, 'c'), link('a', 0, 'b')];

  const unordered = diff(graph(nodes(false), forward), graph(nodes(false), reverse));
  assert.equal(unordered.status, 'pass');
  assert.equal(unordered.details.orderOnlyDrift, 1);

  const ordered = diff(graph(nodes(true), forward), graph(nodes(true), reverse));
  assert.equal(ordered.status, 'fail');
  assert.deepEqual(codes(ordered), ['FANOUT_ORDER_CHANGED']);
  assert.deepEqual(ordered.details.behavior.orderedFanOutChanges, ['a|main|0']);

  const same = diff(graph(nodes(true), forward), graph(nodes(true), [...forward]));
  assert.equal(same.status, 'pass');

  const declaredFlagChange = diff(graph(nodes(false), forward), graph(nodes(true), forward));
  assert.deepEqual(codes(declaredFlagChange), ['NODE_BEHAVIOR_CHANGED']);
});

test('a partial export cannot prove absence and stays unknown unless a failure is proven', () => {
  const partialAfter = diff(
    graph(baseNodes(), baseLinks()),
    graph([node('a'), node('b')], [link('a', 0, 'b')], { partial: true }),
    { requiredRoutes: [{ from: 'a', outputIndex: 1, to: 'c' }] }
  );
  assert.equal(partialAfter.status, 'unknown');
  assert.deepEqual(codes(partialAfter).sort(), ['MISSING_ROUTE_UNPROVEN', 'NODE_REMOVAL_UNPROVEN']);

  const proven = diff(
    graph(baseNodes(), baseLinks()),
    graph([node('a', 'n8n-nodes-base.code'), node('b')], [link('a', 0, 'b')], { partial: true })
  );
  assert.equal(proven.status, 'fail');
  assert.deepEqual(codes(proven)[0], 'NODE_TYPE_CHANGED');

  const partialBefore = diff(
    graph([node('a')], [], { partial: true }),
    graph([node('a'), node('b')], [link('a', 0, 'b')])
  );
  assert.equal(partialBefore.status, 'unknown');
});

test('results are deterministic and independent of node and connection list order', () => {
  const a = diff(graph(baseNodes(), baseLinks()), graph(baseNodes(), [link('a', 0, 'b')]));
  const b = diff(graph([...baseNodes()].reverse(), [...baseLinks()].reverse()), graph([...baseNodes()].reverse(), [link('a', 0, 'b')]));
  assert.deepEqual(a, b);
});

test('credentials, parameter values and other unsanitized fields are rejected with TypeError', () => {
  const ok = () => graph([node('a')], []);
  const withNode = (extra) => graph([{ ...node('a'), ...extra }], []);
  assert.throws(() => evaluate(null), TypeError);
  assert.throws(() => diff(ok(), ok(), { schemaVersion: 2 }), /schemaVersion|Input/);
  assert.throws(() => evaluate({ schemaVersion: 1, before: ok(), after: ok(), extra: 1 }), TypeError);
  assert.throws(() => diff(withNode({ credentials: { id: 'x' } }), ok()), /credentials or parameter values/);
  assert.throws(() => diff(ok(), withNode({ parameters: { url: 'x' } })), /credentials or parameter values/);
  assert.throws(() => diff(ok(), withNode({ webhookId: 'x' })), TypeError);
  assert.throws(() => diff(ok(), withNode({ notes: 'x' })), TypeError);
  assert.throws(() => diff(ok(), { ...ok(), credentials: {} }), /credentials or parameter values/);
  assert.throws(() => diff(ok(), withNode({ onError: 'ignore' })), TypeError);
  assert.throws(() => diff(ok(), withNode({ position: [1] })), TypeError);
  assert.throws(() => diff(ok(), withNode({ name: 'bad\u0007label' })), TypeError);
  assert.throws(() => diff(ok(), withNode({ id: 'https://host/x' })), TypeError);
  assert.throws(() => diff(ok(), withNode({ typeVersion: 'two' })), TypeError);
  assert.throws(() => diff(ok(), withNode({ maxTries: 99 })), TypeError);
  assert.throws(() => diff(ok(), graph([], [])), TypeError);
  assert.throws(() => diff(ok(), graph([node('a'), node('a')], [])), TypeError);
  assert.throws(() => diff(ok(), graph([node('a')], [link('a', 0, 'ghost')])), TypeError);
  assert.throws(() => diff(ok(), graph([node('a'), node('b')], [link('a', 0, 'b'), link('a', 0, 'b')])), TypeError);
  assert.throws(() => diff(ok(), graph([node('a'), node('b')], [link('a', 99, 'b')])), TypeError);
  assert.throws(() => diff(ok(), graph([node('a'), node('b')], [{ ...link('a', 0, 'b'), type: 'Main!' }])), TypeError);
  assert.throws(() => diff(ok(), ok(), { requiredRoutes: [{ from: 'a', outputIndex: -1, to: 'b' }] }), TypeError);
  assert.throws(() => diff(ok(), ok(), { requiredRoutes: 'a' }), TypeError);
});
