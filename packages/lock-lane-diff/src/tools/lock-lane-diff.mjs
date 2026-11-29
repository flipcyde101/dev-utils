import { FixtureInputError } from '../contract.mjs';
// Tool 10: lock-lane-diff (dependency-closure extension)
// Compares two captured resolved dependency inventories (a base lane and a head lane) under
// explicit runtime and platform pins. Accepted capture shapes match the dependency-closure
// implementation in github-workflow-toolkit30-runtime (src/toolkit-lab.mjs): `npmLock`
// (lockfile v2 or v3 `packages` map) and the normalized `graph` ({ecosystem, roots, packages}).
// A third explicit adapter, `inventory`, takes a flat list of {name, version, ...}.
// Nothing is installed or resolved here: the evaluator only compares what was captured.

export const name = 'lock-lane-diff';
export const description =
  'Compare two captured resolved dependency inventories under explicit runtime and platform pins, keeping transitive version changes and off-platform optional packages distinct.';
export const usage =
  'Supply schemaVersion 1 JSON with target {runtime, platform} and lanes {base, head}, each with pins, coverage and one of npmLock, graph or inventory.';

const TOP_KEYS = ['schemaVersion', 'target', 'lanes'];
const LANE_KEYS = ['label', 'pins', 'coverage', 'npmLock', 'graph', 'inventory'];
const SHAPES = ['npmLock', 'graph', 'inventory'];
const MAX_PACKAGES = 5000;
const NAME_RE = /^[A-Za-z0-9@][A-Za-z0-9._@/-]{0,213}$/;
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LABEL_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const SELECTOR_RE = /^!?[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const PLATFORM_FIELDS = ['os', 'cpu', 'libc'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function allowKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new FixtureInputError(`${label} contains an unsupported field.`);
  }
}

function token(value, label, { nullable = false, re = TOKEN_RE } = {}) {
  if ((value === null || value === undefined) && nullable) return null;
  if (typeof value !== 'string' || !re.test(value)) throw new FixtureInputError(`${label} must be a short identifier string.`);
  return value;
}

function parseVersion(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new FixtureInputError(`${label} must be a short version string or null.`);
  }
  return value;
}

function parseSelector(value, label) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > 64 || !value.every((v) => typeof v === 'string' && SELECTOR_RE.test(v))) {
    throw new FixtureInputError(`${label} must be an array of platform selector strings or null.`);
  }
  return [...new Set(value)].sort();
}

function parsePlatform(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object or null.`);
  allowKeys(raw, PLATFORM_FIELDS, label);
  const out = {};
  for (const field of PLATFORM_FIELDS) out[field] = token(raw[field], `${label}.${field}`, { nullable: true });
  return out;
}

function parsePins(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) throw new FixtureInputError(`${label} must be an object or null.`);
  allowKeys(raw, ['runtime', 'platform'], label);
  let runtime = null;
  if (raw.runtime !== undefined && raw.runtime !== null) {
    if (!isObj(raw.runtime)) throw new FixtureInputError(`${label}.runtime must be an object or null.`);
    allowKeys(raw.runtime, ['name', 'version'], `${label}.runtime`);
    runtime = {
      name: token(raw.runtime.name, `${label}.runtime.name`),
      version: parseVersion(raw.runtime.version, `${label}.runtime.version`)
    };
  }
  return { runtime, platform: parsePlatform(raw.platform, `${label}.platform`) };
}

function record(key, name, version, selectors, optional, direct) {
  return { key, name, version, os: selectors.os, cpu: selectors.cpu, libc: selectors.libc, optional, direct };
}

function fromNpmLock(lock, label) {
  if (!isObj(lock)) throw new FixtureInputError(`${label} must be an object.`);
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) throw new FixtureInputError(`${label}.lockfileVersion must be 2 or 3.`);
  if (!isObj(lock.packages)) throw new FixtureInputError(`${label}.packages must be an object.`);
  const keys = Object.keys(lock.packages);
  if (keys.length > MAX_PACKAGES) throw new FixtureInputError(`${label}.packages has too many entries.`);
  const rootEntry = keys.includes('') && isObj(lock.packages['']) ? lock.packages[''] : null;
  const directNames = new Set();
  if (rootEntry) {
    for (const field of ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']) {
      if (isObj(rootEntry[field])) for (const n of Object.keys(rootEntry[field])) directNames.add(n);
    }
  }
  const records = [];
  let skipped = 0;
  for (const key of keys) {
    if (key === '') continue;
    const entry = lock.packages[key];
    if (!isObj(entry)) throw new FixtureInputError(`${label}.packages entries must be objects.`);
    const marker = 'node_modules/';
    const cut = key.lastIndexOf(marker);
    if (entry.link === true || cut === -1 || (cut > 0 && key[cut - 1] !== '/')) {
      skipped += 1;
      continue;
    }
    const pkgName = key.slice(cut + marker.length);
    if (!NAME_RE.test(pkgName)) throw new FixtureInputError(`${label}.packages has an invalid package key.`);
    const topLevel = key === `${marker}${pkgName}`;
    records.push(record(
      key, pkgName, parseVersion(entry.version, `${label}.packages version`),
      { os: parseSelector(entry.os, `${label}.packages os`), cpu: parseSelector(entry.cpu, `${label}.packages cpu`), libc: parseSelector(entry.libc, `${label}.packages libc`) },
      entry.optional === true,
      rootEntry ? topLevel && directNames.has(pkgName) : null
    ));
  }
  return { records, skipped };
}

function fromGraph(graph, label) {
  if (!isObj(graph)) throw new FixtureInputError(`${label} must be an object.`);
  allowKeys(graph, ['ecosystem', 'roots', 'packages'], label);
  if (!['npm', 'python'].includes(graph.ecosystem)) throw new FixtureInputError(`${label}.ecosystem must be npm or python.`);
  if (!Array.isArray(graph.packages) || graph.packages.length === 0 || graph.packages.length > MAX_PACKAGES) {
    throw new FixtureInputError(`${label}.packages must be a non-empty array within the size bound.`);
  }
  const ids = new Set();
  const byName = new Map();
  const parsed = graph.packages.map((raw, i) => {
    const f = `${label}.packages[${i}]`;
    if (!isObj(raw)) throw new FixtureInputError(`${f} must be an object.`);
    allowKeys(raw, ['id', 'name', 'version', 'dependencies', 'os', 'cpu', 'libc', 'optional', 'editable', 'buildRequires'], f);
    const id = token(raw.id, `${f}.id`, { re: NAME_RE });
    if (ids.has(id)) throw new FixtureInputError(`${label}.packages must not repeat an id.`);
    ids.add(id);
    const pkgName = token(raw.name, `${f}.name`, { re: NAME_RE });
    if (raw.optional !== undefined && typeof raw.optional !== 'boolean') throw new FixtureInputError(`${f}.optional must be a boolean.`);
    const deps = raw.dependencies === undefined ? [] : raw.dependencies;
    if (!Array.isArray(deps) || deps.length > 2000) throw new FixtureInputError(`${f}.dependencies must be an array.`);
    const edges = deps.map((edge, k) => {
      if (!isObj(edge)) throw new FixtureInputError(`${f}.dependencies[${k}] must be an object.`);
      allowKeys(edge, ['target', 'name', 'kind', 'range'], `${f}.dependencies[${k}]`);
      return { target: edge.target ?? null, name: edge.name ?? null };
    });
    byName.set(pkgName, [...(byName.get(pkgName) ?? []), id]);
    return { id, pkgName, raw, edges };
  });
  let directIds = null;
  if (graph.roots !== undefined) {
    if (!Array.isArray(graph.roots) || graph.roots.length > 64 || !graph.roots.every((r) => typeof r === 'string')) {
      throw new FixtureInputError(`${label}.roots must be an array of package ids.`);
    }
    const rootSet = new Set(graph.roots);
    directIds = new Set();
    for (const p of parsed) {
      if (!rootSet.has(p.id)) continue;
      for (const edge of p.edges) {
        if (typeof edge.target === 'string') directIds.add(edge.target);
        else if (typeof edge.name === 'string') for (const id of byName.get(edge.name) ?? []) directIds.add(id);
      }
    }
  }
  const rootIds = new Set(graph.roots ?? []);
  const records = [];
  for (const p of parsed) {
    if (rootIds.has(p.id)) continue;
    records.push(record(
      p.id, p.pkgName, parseVersion(p.raw.version, `${label}.packages version`),
      { os: parseSelector(p.raw.os, `${label}.packages os`), cpu: parseSelector(p.raw.cpu, `${label}.packages cpu`), libc: parseSelector(p.raw.libc, `${label}.packages libc`) },
      p.raw.optional === true,
      directIds ? directIds.has(p.id) : null
    ));
  }
  return { records, skipped: 0 };
}

function fromInventory(list, label) {
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PACKAGES) {
    throw new FixtureInputError(`${label} must be a non-empty array within the size bound.`);
  }
  const keys = new Set();
  const records = list.map((raw, i) => {
    const f = `${label}[${i}]`;
    if (!isObj(raw)) throw new FixtureInputError(`${f} must be an object.`);
    allowKeys(raw, ['name', 'version', 'path', 'os', 'cpu', 'libc', 'optional', 'direct'], f);
    const pkgName = token(raw.name, `${f}.name`, { re: NAME_RE });
    const path = raw.path === undefined || raw.path === null ? '' : token(raw.path, `${f}.path`, { re: NAME_RE });
    const key = `${pkgName}@${path}`;
    if (keys.has(key)) throw new FixtureInputError(`${label} must not repeat a package at the same location.`);
    keys.add(key);
    if (raw.optional !== undefined && typeof raw.optional !== 'boolean') throw new FixtureInputError(`${f}.optional must be a boolean.`);
    if (raw.direct !== undefined && raw.direct !== null && typeof raw.direct !== 'boolean') throw new FixtureInputError(`${f}.direct must be a boolean or null.`);
    return record(
      key, pkgName, parseVersion(raw.version, `${f}.version`),
      { os: parseSelector(raw.os, `${f}.os`), cpu: parseSelector(raw.cpu, `${f}.cpu`), libc: parseSelector(raw.libc, `${f}.libc`) },
      raw.optional === true,
      raw.direct ?? null
    );
  });
  return { records, skipped: 0 };
}

function parseLane(raw, fallbackLabel, path) {
  if (!isObj(raw)) throw new FixtureInputError(`${path} must be an object.`);
  allowKeys(raw, LANE_KEYS, path);
  const supplied = SHAPES.filter((s) => raw[s] !== undefined);
  if (supplied.length !== 1) throw new FixtureInputError(`${path} needs exactly one of npmLock, graph or inventory.`);
  const shape = supplied[0];
  const label = raw.label === undefined ? fallbackLabel : token(raw.label, `${path}.label`, { re: LABEL_RE });
  let coverage = { complete: false, packageCount: null };
  if (raw.coverage !== undefined && raw.coverage !== null) {
    if (!isObj(raw.coverage)) throw new FixtureInputError(`${path}.coverage must be an object.`);
    allowKeys(raw.coverage, ['complete', 'packageCount'], `${path}.coverage`);
    if (typeof raw.coverage.complete !== 'boolean') throw new FixtureInputError(`${path}.coverage.complete must be a boolean.`);
    if (raw.coverage.packageCount !== undefined && raw.coverage.packageCount !== null &&
        (!Number.isInteger(raw.coverage.packageCount) || raw.coverage.packageCount < 0 || raw.coverage.packageCount > MAX_PACKAGES)) {
      throw new FixtureInputError(`${path}.coverage.packageCount must be a bounded integer.`);
    }
    coverage = { complete: raw.coverage.complete, packageCount: raw.coverage.packageCount ?? null };
  }
  const capture = shape === 'npmLock' ? fromNpmLock(raw.npmLock, `${path}.npmLock`)
    : shape === 'graph' ? fromGraph(raw.graph, `${path}.graph`)
      : fromInventory(raw.inventory, `${path}.inventory`);
  return { label, shape, pins: parsePins(raw.pins, `${path}.pins`), coverage, ...capture };
}

// npm semantics: any non-negated entry means the target must be listed; a negated entry excludes it.
function selectorMatches(list, value) {
  const positive = list.filter((s) => !s.startsWith('!'));
  const negative = list.filter((s) => s.startsWith('!')).map((s) => s.slice(1));
  if (negative.includes(value)) return false;
  return positive.length === 0 || positive.includes(value);
}

function applicability(rec, platform) {
  const selectors = PLATFORM_FIELDS.filter((f) => rec[f] !== null && rec[f].length > 0);
  if (rec.optional && rec.os === null && rec.cpu === null && rec.libc === null) return 'unknown';
  if (selectors.length === 0) return 'applies';
  let unknown = false;
  for (const field of selectors) {
    const value = platform ? platform[field] : null;
    if (value === null) { unknown = true; continue; }
    if (!selectorMatches(rec[field], value)) return 'off_platform';
  }
  return unknown ? 'unknown' : 'applies';
}

function groupByName(records) {
  const map = new Map();
  for (const rec of records) {
    if (!map.has(rec.name)) map.set(rec.name, []);
    map.get(rec.name).push(rec);
  }
  return map;
}

// A missing version stays null; it is never normalized into a comparable string.
const versionList = (recs) => [...new Set(recs.map((r) => r.version))]
  .sort((x, y) => (x === null ? 1 : y === null ? -1 : x < y ? -1 : x > y ? 1 : 0));

export function evaluate(input) {
  if (!isObj(input)) throw new FixtureInputError('input must be an object.');
  allowKeys(input, TOP_KEYS, 'input');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1.');
  if (!isObj(input.target)) throw new FixtureInputError('target must be an object.');
  allowKeys(input.target, ['runtime', 'platform'], 'target');
  const target = parsePins(input.target, 'target');
  if (target.runtime === null) throw new FixtureInputError('target.runtime must name the pinned runtime.');
  if (!isObj(input.lanes)) throw new FixtureInputError('lanes must be an object with base and head.');
  allowKeys(input.lanes, ['base', 'head'], 'lanes');
  const base = parseLane(input.lanes.base, 'base', 'lanes.base');
  const head = parseLane(input.lanes.head, 'head', 'lanes.head');
  if (base.label === head.label) throw new FixtureInputError('lane labels must differ.');

  const findings = [];
  const add = (code, path, message) => findings.push({ code, path, message });
  const UNKNOWN_CODES = new Set(['LANE_PINS_MISSING', 'LANE_PIN_UNAVAILABLE', 'PLATFORM_PIN_UNAVAILABLE',
    'PLATFORM_APPLICABILITY_UNKNOWN', 'VERSION_UNAVAILABLE', 'COVERAGE_UNPROVEN', 'COVERAGE_MISMATCH']);

  const platformKnown = target.platform !== null && target.platform.os !== null && target.platform.cpu !== null;
  if (!platformKnown) {
    add('PLATFORM_PIN_UNAVAILABLE', 'target.platform', 'The target platform pin is missing os or cpu, so platform applicability stays unknown.');
  }

  for (const [lane, path] of [[base, 'lanes.base'], [head, 'lanes.head']]) {
    if (lane.pins === null) {
      add('LANE_PINS_MISSING', `${path}.pins`, `The ${lane.label} lane carries no runtime or platform pins.`);
    } else {
      if (lane.pins.runtime === null) {
        add('LANE_PINS_MISSING', `${path}.pins.runtime`, `The ${lane.label} lane carries no runtime pin.`);
      } else if (lane.pins.runtime.name !== target.runtime.name || lane.pins.runtime.version !== target.runtime.version) {
        add('LANE_PIN_MISMATCH', `${path}.pins.runtime`, `The ${lane.label} lane runtime pin differs from the target runtime.`);
      }
      for (const field of PLATFORM_FIELDS) {
        const want = target.platform ? target.platform[field] : null;
        const got = lane.pins.platform ? lane.pins.platform[field] : null;
        if (want !== null && got !== null && want !== got) {
          add('LANE_PIN_MISMATCH', `${path}.pins.platform.${field}`, `The ${lane.label} lane ${field} pin differs from the target.`);
        } else if (want !== got && (want === null || got === null)) {
          add('LANE_PIN_UNAVAILABLE', `${path}.pins.platform.${field}`, `The ${field} pin is unavailable on one side for the ${lane.label} lane.`);
        }
      }
    }
    if (lane.coverage.packageCount !== null && lane.coverage.packageCount !== lane.records.length) {
      add('COVERAGE_MISMATCH', `${path}.coverage.packageCount`, `The ${lane.label} lane captured a different package count than its coverage declares.`);
    }
  }

  const baseByName = groupByName(base.records);
  const headByName = groupByName(head.records);
  const names = [...new Set([...baseByName.keys(), ...headByName.keys()])].sort();
  const changes = [];
  let unchanged = 0;
  const requiredOffPlatform = new Set();

  for (const pkgName of names) {
    const b = baseByName.get(pkgName) ?? [];
    const h = headByName.get(pkgName) ?? [];
    const all = [...b, ...h];
    for (const rec of h) {
      if (!rec.optional && applicability(rec, target.platform) === 'off_platform') requiredOffPlatform.add(pkgName);
    }
    const baseVersions = versionList(b);
    const headVersions = versionList(h);
    const sameVersions = b.length > 0 && h.length > 0 && baseVersions.join('\n') === headVersions.join('\n');
    const versionMissing = [...b, ...h].some((r) => r.version === null);
    if (sameVersions && !versionMissing) { unchanged += 1; continue; }

    const change = b.length === 0 ? 'added' : h.length === 0 ? 'removed' : versionMissing ? 'unresolved' : 'version_changed';
    const directs = all.map((r) => r.direct);
    const relationship = directs.some((d) => d === true) ? 'direct'
      : directs.every((d) => d === false) ? 'transitive' : 'unknown';
    const perRecord = all.map((r) => applicability(r, target.platform));
    const applies = perRecord.includes('applies') ? 'applies' : perRecord.includes('unknown') ? 'unknown' : 'off_platform';
    const allOptional = all.every((r) => r.optional);
    const entry = {
      name: pkgName,
      change,
      relationship,
      applicability: applies,
      classification: applies === 'applies' ? (versionMissing ? 'version_unresolved' : 'target_drift')
        : applies === 'unknown' ? 'applicability_unknown'
          : allOptional ? 'off_platform_optional' : 'off_platform',
      baseVersions,
      headVersions
    };
    changes.push(entry);

    const path = `packages.${pkgName}`;
    if (versionMissing && applies !== 'off_platform') {
      add('VERSION_UNAVAILABLE', path, `A captured version for ${pkgName} is missing, so its change cannot be judged.`);
    } else if (versionMissing) {
      // Off platform: the unresolved version cannot affect the pinned target.
    } else if (applies === 'applies') {
      const code = change === 'added' ? 'LOCK_PACKAGE_ADDED' : change === 'removed' ? 'LOCK_PACKAGE_REMOVED' : 'LOCK_VERSION_CHANGED';
      add(code, path, `The ${relationship} package ${pkgName} differs between lanes on the pinned target.`);
    } else if (applies === 'unknown') {
      add('PLATFORM_APPLICABILITY_UNKNOWN', path, `Whether ${pkgName} applies to the pinned target cannot be determined from the capture.`);
    }
  }

  const hardFail = findings.some((f) => !UNKNOWN_CODES.has(f.code));
  const hasDrift = changes.some((c) => c.classification === 'target_drift');
  if (!hardFail && !hasDrift) {
    for (const lane of [base, head]) {
      if (!lane.coverage.complete) {
        add('COVERAGE_UNPROVEN', `lanes.${lane.label === head.label ? 'head' : 'base'}.coverage`,
          `The ${lane.label} lane does not declare complete coverage, so no drift cannot be assumed.`);
      }
    }
  }

  const failed = findings.some((f) => !UNKNOWN_CODES.has(f.code));
  const status = failed ? 'fail' : findings.length ? 'unknown' : 'pass';
  const count = (cls) => changes.filter((c) => c.classification === cls).length;
  return {
    status,
    findings,
    details: {
      target,
      lanes: [base, head].map((l) => ({
        label: l.label,
        shape: l.shape,
        packageCount: l.records.length,
        skippedEntries: l.skipped,
        coverage: l.coverage
      })),
      changes,
      counts: {
        names: names.length,
        unchanged,
        unresolved: count('version_unresolved'),
        targetDrift: count('target_drift'),
        offPlatformOptional: count('off_platform_optional'),
        offPlatform: count('off_platform'),
        applicabilityUnknown: count('applicability_unknown')
      },
      requiredOffPlatform: [...requiredOffPlatform].sort()
    }
  };
}
