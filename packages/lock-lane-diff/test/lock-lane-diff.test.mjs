import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FixtureInputError, loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate } from '../src/tools/lock-lane-diff.mjs';

const examplePath = fileURLToPath(new URL('../examples/lock-lane-diff.json', import.meta.url));

const platform = { os: 'linux', cpu: 'x64', libc: 'glibc' };
const pins = { runtime: { name: 'node', version: '24.19.0' }, platform };

function lock(packages) {
  return {
    lockfileVersion: 3,
    packages: {
      '': { name: 'widget', dependencies: { app: '^1.0.0' } },
      ...Object.fromEntries(Object.entries(packages).map(([name, entry]) => [`node_modules/${name}`, entry]))
    }
  };
}

function lane(label, packages, extra = {}) {
  return { label, pins, coverage: { complete: true, packageCount: Object.keys(packages).length }, npmLock: lock(packages), ...extra };
}

function input(baseP, headP, overrides = {}) {
  return {
    schemaVersion: 1,
    target: { runtime: pins.runtime, platform },
    lanes: { base: lane('base', baseP), head: lane('head', headP) },
    ...overrides
  };
}

const steady = { app: { version: '1.0.0' }, dep: { version: '2.0.0' } };
const codes = (r) => r.findings.map((f) => f.code);

test('module exports a single-line description and usage', () => {
  assert.equal(typeof description, 'string');
  assert.ok(!description.includes('\n'));
  assert.equal(typeof usage, 'string');
  assert.ok(!usage.includes('\n'));
});

test('saved fixture loads: transitive change fails while off-platform optional is retained', async () => {
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result), ['LOCK_VERSION_CHANGED']);
  const drift = result.details.changes.find((c) => c.name === 'detect-libc');
  assert.equal(drift.relationship, 'transitive');
  assert.deepEqual(drift.baseVersions, ['2.0.3']);
  assert.deepEqual(drift.headVersions, ['2.0.4']);
  assert.equal(drift.classification, 'target_drift');
  const off = result.details.changes.find((c) => c.name === 'lightningcss-win32-x64-msvc');
  assert.equal(off.classification, 'off_platform_optional');
  assert.equal(result.details.counts.targetDrift, 1);
  assert.equal(result.details.counts.offPlatformOptional, 1);
  assert.equal(result.details.counts.unchanged, 2);
});

test('same target with identical inventories and complete coverage passes', () => {
  const result = validateResult(evaluate(input(steady, steady)));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.counts.targetDrift, 0);
});

test('direct and transitive changes are labelled and added or removed packages fail', () => {
  const result = evaluate(input(
    { app: { version: '1.0.0' }, dep: { version: '2.0.0' }, gone: { version: '1.0.0' } },
    { app: { version: '1.1.0' }, dep: { version: '2.0.0' }, fresh: { version: '0.1.0' } }
  ));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result).sort(), ['LOCK_PACKAGE_ADDED', 'LOCK_PACKAGE_REMOVED', 'LOCK_VERSION_CHANGED']);
  assert.equal(result.details.changes.find((c) => c.name === 'app').relationship, 'direct');
  assert.equal(result.details.changes.find((c) => c.name === 'fresh').relationship, 'transitive');
});

test('off-platform optional change alone passes and is retained in details', () => {
  const win = (version) => ({ version, optional: true, os: ['win32'], cpu: ['x64'] });
  const result = evaluate(input({ ...steady, 'bin-win': win('1.0.0') }, { ...steady, 'bin-win': win('1.0.1') }));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.changes[0].classification, 'off_platform_optional');
});

test('same-target optional package change is real drift', () => {
  const linux = (version) => ({ version, optional: true, os: ['linux'], cpu: ['x64'], libc: ['glibc'] });
  const result = evaluate(input({ ...steady, bin: linux('1.0.0') }, { ...steady, bin: linux('1.0.1') }));
  assert.equal(result.status, 'fail');
  assert.equal(result.details.changes[0].classification, 'target_drift');
});

test('negated selectors and musl libc exclusions are evaluated', () => {
  const musl = (version) => ({ version, optional: true, os: ['linux'], libc: ['musl'] });
  const notWin = (version) => ({ version, optional: true, os: ['!win32'], cpu: ['x64'] });
  const result = evaluate(input({ ...steady, m: musl('1.0.0'), n: notWin('1.0.0') }, { ...steady, m: musl('1.0.1'), n: notWin('1.0.1') }));
  assert.equal(result.details.changes.find((c) => c.name === 'm').classification, 'off_platform_optional');
  assert.equal(result.details.changes.find((c) => c.name === 'n').classification, 'target_drift');
  assert.equal(result.status, 'fail');
});

test('missing platform metadata and unavailable platform pins stay unknown', () => {
  const optionalNoMeta = (version) => ({ version, optional: true });
  const meta = evaluate(input({ ...steady, opt: optionalNoMeta('1.0.0') }, { ...steady, opt: optionalNoMeta('1.0.1') }));
  assert.equal(meta.status, 'unknown');
  assert.deepEqual(codes(meta), ['PLATFORM_APPLICABILITY_UNKNOWN']);

  const linux = (version) => ({ version, optional: true, os: ['linux'], cpu: ['x64'] });
  const noPlatform = evaluate(input({ ...steady, bin: linux('1.0.0') }, { ...steady, bin: linux('1.0.1') }, {
    target: { runtime: pins.runtime, platform: null }
  }));
  assert.equal(noPlatform.status, 'unknown');
  assert.ok(codes(noPlatform).includes('PLATFORM_PIN_UNAVAILABLE'));
  assert.ok(codes(noPlatform).includes('PLATFORM_APPLICABILITY_UNKNOWN'));
});

test('lane pins that differ from the target fail and absent lane pins are unknown', () => {
  const other = { runtime: pins.runtime, platform: { os: 'win32', cpu: 'x64', libc: null } };
  const mismatch = evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady), head: lane('head', steady, { pins: other }) }
  }));
  assert.equal(mismatch.status, 'fail');
  assert.ok(codes(mismatch).includes('LANE_PIN_MISMATCH'));

  const runtimeMismatch = evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady), head: lane('head', steady, { pins: { ...pins, runtime: { name: 'node', version: '22.1.0' } } }) }
  }));
  assert.equal(runtimeMismatch.status, 'fail');

  const absent = evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady), head: lane('head', steady, { pins: undefined }) }
  }));
  assert.equal(absent.status, 'unknown');
  assert.deepEqual(codes(absent), ['LANE_PINS_MISSING']);
});

test('no-drift is not assumed without declared coverage, but real drift still fails', () => {
  const incomplete = evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady), head: lane('head', steady, { coverage: { complete: false } }) }
  }));
  assert.equal(incomplete.status, 'unknown');
  assert.deepEqual(codes(incomplete), ['COVERAGE_UNPROVEN']);

  const noCoverage = evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady, { coverage: undefined }), head: lane('head', steady) }
  }));
  assert.equal(noCoverage.status, 'unknown');

  const count = evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady), head: lane('head', steady, { coverage: { complete: true, packageCount: 9 } }) }
  }));
  assert.equal(count.status, 'unknown');
  assert.ok(codes(count).includes('COVERAGE_MISMATCH'));

  const drift = evaluate(input(steady, { ...steady, dep: { version: '2.0.1' } }, {
    lanes: { base: lane('base', steady, { coverage: undefined }), head: lane('head', { ...steady, dep: { version: '2.0.1' } }) }
  }));
  assert.equal(drift.status, 'fail');
});

test('missing versions are unknown rather than drift', () => {
  const result = evaluate(input({ ...steady, dep: {} }, { ...steady, dep: { version: '2.0.0' } }));
  assert.equal(result.status, 'unknown');
  assert.deepEqual(codes(result), ['VERSION_UNAVAILABLE']);
});

test('nested multi-version installs compare as version sets', () => {
  const nestedBase = lock({ app: { version: '1.0.0' } });
  nestedBase.packages['node_modules/app/node_modules/dep'] = { version: '1.0.0' };
  nestedBase.packages['node_modules/dep'] = { version: '2.0.0' };
  const nestedHead = structuredClone(nestedBase);
  nestedHead.packages['node_modules/app/node_modules/dep'] = { version: '1.0.1' };
  const result = evaluate({
    schemaVersion: 1,
    target: { runtime: pins.runtime, platform },
    lanes: {
      base: { label: 'base', pins, coverage: { complete: true, packageCount: 3 }, npmLock: nestedBase },
      head: { label: 'head', pins, coverage: { complete: true, packageCount: 3 }, npmLock: nestedHead }
    }
  });
  assert.equal(result.status, 'fail');
  const dep = result.details.changes.find((c) => c.name === 'dep');
  assert.deepEqual(dep.baseVersions, ['1.0.0', '2.0.0']);
  assert.deepEqual(dep.headVersions, ['1.0.1', '2.0.0']);
});

test('graph and inventory adapters agree with npmLock on the same change', () => {
  const graph = (ver) => ({
    ecosystem: 'npm',
    roots: ['root'],
    packages: [
      { id: 'root', name: 'widget', dependencies: [{ target: 'app', kind: 'required' }] },
      { id: 'app', name: 'app', version: '1.0.0', dependencies: [{ target: 'dep' }] },
      { id: 'dep', name: 'dep', version: ver }
    ]
  });
  const g = evaluate({
    schemaVersion: 1,
    target: { runtime: pins.runtime, platform },
    lanes: {
      base: { label: 'base', pins, coverage: { complete: true, packageCount: 2 }, graph: graph('2.0.0') },
      head: { label: 'head', pins, coverage: { complete: true, packageCount: 2 }, graph: graph('2.0.1') }
    }
  });
  assert.equal(g.status, 'fail');
  assert.equal(g.details.changes[0].relationship, 'transitive');

  const inv = (ver) => [{ name: 'app', version: '1.0.0', direct: true }, { name: 'dep', version: ver, direct: false }];
  const i = evaluate({
    schemaVersion: 1,
    target: { runtime: pins.runtime, platform },
    lanes: {
      base: { label: 'base', pins, coverage: { complete: true, packageCount: 2 }, inventory: inv('2.0.0') },
      head: { label: 'head', pins, coverage: { complete: true, packageCount: 2 }, inventory: inv('2.0.1') }
    }
  });
  assert.equal(i.status, 'fail');
  assert.deepEqual(codes(i), codes(g));
});

test('duplicate entries and structural violations throw TypeError', () => {
  assert.throws(() => evaluate(null), FixtureInputError);
  assert.throws(() => evaluate({ ...input(steady, steady), schemaVersion: 2 }), FixtureInputError);
  assert.throws(() => evaluate({ ...input(steady, steady), extra: 1 }), FixtureInputError);
  assert.throws(() => evaluate({ ...input(steady, steady), target: { platform } }), /target.runtime/);
  assert.throws(() => evaluate({ ...input(steady, steady), lanes: { base: lane('base', steady) } }), FixtureInputError);
  assert.throws(() => evaluate(input(steady, steady, { lanes: { base: lane('same', steady), head: lane('same', steady) } })), /labels must differ/);
  assert.throws(() => evaluate(input(steady, steady, {
    lanes: { base: { ...lane('base', steady), inventory: [] }, head: lane('head', steady) }
  })), /exactly one/);
  assert.throws(() => evaluate(input(steady, steady, {
    lanes: { base: { label: 'base', pins, inventory: [{ name: 'a', version: '1' }, { name: 'a', version: '2' }] }, head: lane('head', steady) }
  })), /repeat a package/);
  assert.throws(() => evaluate(input(steady, steady, {
    lanes: {
      base: { label: 'base', pins, graph: { ecosystem: 'npm', packages: [{ id: 'a', name: 'a' }, { id: 'a', name: 'b' }] } },
      head: lane('head', steady)
    }
  })), /repeat an id/);
  assert.throws(() => evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady, { npmLock: { lockfileVersion: 1, packages: {} } }), head: lane('head', steady) }
  })), /lockfileVersion/);
  assert.throws(() => evaluate(input(steady, steady, {
    lanes: { base: lane('base', steady, { coverage: { complete: 'yes' } }), head: lane('head', steady) }
  })), FixtureInputError);
  assert.throws(() => evaluate(input({ bad: { version: '1', os: 'linux' } }, steady)), FixtureInputError);
});

test('result is deterministic regardless of package order', () => {
  const a = evaluate(input({ b: { version: '1' }, a: { version: '1' } }, { a: { version: '2' }, b: { version: '2' } }));
  const b = evaluate(input({ a: { version: '1' }, b: { version: '1' } }, { b: { version: '2' }, a: { version: '2' } }));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('versions absent on both sides stay unresolved and are not counted as unchanged', () => {
  const noVersion = { dep: {} };
  const result = validateResult(evaluate(input({ app: { version: '1.0.0' }, ...noVersion }, { app: { version: '1.0.0' }, ...noVersion })));
  assert.equal(result.status, 'unknown');
  assert.deepEqual(codes(result), ['VERSION_UNAVAILABLE']);
  assert.equal(result.findings[0].path, 'packages.dep');
  assert.equal(result.details.counts.unchanged, 1);
  assert.equal(result.details.counts.unresolved, 1);
  assert.equal(result.details.counts.targetDrift, 0);
  const dep = result.details.changes.find((c) => c.name === 'dep');
  assert.equal(dep.change, 'unresolved');
  assert.equal(dep.classification, 'version_unresolved');
  assert.deepEqual(dep.baseVersions, [null]);
  assert.deepEqual(dep.headVersions, [null]);
});

test('a literal placeholder string is not equal to an absent version', () => {
  const result = evaluate(input({ app: { version: '1.0.0' }, dep: { version: '(unknown)' } }, { app: { version: '1.0.0' }, dep: {} }));
  assert.equal(result.status, 'unknown');
  assert.deepEqual(codes(result), ['VERSION_UNAVAILABLE']);
  assert.equal(result.details.counts.unchanged, 1);
});

test('actual drift with known identities still fails beside an unresolved package', () => {
  const result = evaluate(input(
    { app: { version: '1.0.0' }, dep: {}, other: { version: '3.0.0' } },
    { app: { version: '1.0.1' }, dep: {}, other: { version: '3.0.0' } }
  ));
  assert.equal(result.status, 'fail');
  assert.deepEqual(codes(result).sort(), ['LOCK_VERSION_CHANGED', 'VERSION_UNAVAILABLE']);
  assert.equal(result.details.counts.targetDrift, 1);
  assert.equal(result.details.counts.unresolved, 1);
  assert.equal(result.details.counts.unchanged, 1);
});

test('off-platform optional packages with absent versions do not block a pass', () => {
  const win = (extra = {}) => ({ optional: true, os: ['win32'], cpu: ['x64'], ...extra });
  const result = evaluate(input({ ...steady, 'bin-win': win() }, { ...steady, 'bin-win': win() }));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.counts.unchanged, 2);
  assert.equal(result.details.counts.offPlatformOptional, 1);
  assert.equal(result.details.counts.unresolved, 0);
});
