// control-recipe-diff: compare parent and candidate run plans against an explicit allowed-difference list.
// Pure analysis of supplied saved JSON. No commands, no network.

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Flatten a plan into path -> JSON string. Arrays of objects must carry unique string ids and
// become path[id].field. Arrays of primitives are ordered leaves.
function flatten(value, path, out, name) {
  if (isObj(value)) {
    for (const k of Object.keys(value)) {
      if (k === '') throw new TypeError(`${name} has an empty key`);
      flatten(value[k], path ? `${path}.${k}` : k, out, name);
    }
  } else if (Array.isArray(value) && value.length > 0 && value.every(isObj)) {
    const seen = new Set();
    for (const el of value) {
      if (typeof el.id !== 'string' || el.id === '') {
        throw new TypeError(`${name} entry under ${path} needs a string id`);
      }
      if (seen.has(el.id)) throw new TypeError(`${name} has ambiguous duplicate id ${el.id} under ${path}`);
      seen.add(el.id);
      const base = `${path}[${el.id}]`;
      out.set(base, JSON.stringify(true));
      for (const k of Object.keys(el)) {
        if (k !== 'id') flatten(el[k], `${base}.${k}`, out, name);
      }
    }
  } else {
    out.set(path, JSON.stringify(value));
  }
}

function plan(p, name) {
  if (!isObj(p)) throw new TypeError(`${name} must be an object`);
  const out = new Map();
  flatten(p, '', out, name);
  return out;
}

function pathList(v, name, required) {
  if (v === undefined || v === null) {
    if (required) throw new TypeError(`${name} must be an array`);
    return [];
  }
  if (!Array.isArray(v) || v.some((s) => typeof s !== 'string' || s === '')) {
    throw new TypeError(`${name} must be an array of non-empty strings`);
  }
  return v;
}

function covers(rule, path) {
  if (rule === path) return true;
  if (rule.endsWith('.*')) return path.startsWith(rule.slice(0, -1)) || path === rule.slice(0, -2);
  // a bare entry path such as fixtures[dns] also covers its fields
  return path.startsWith(`${rule}.`);
}

const REQUIRED = ['revision', 'command', 'runner'];

export function analyze(input) {
  if (!isObj(input)) throw new TypeError('input must be an object');
  const parent = plan(input.parent, 'parent');
  const candidate = plan(input.candidate, 'candidate');
  const allowed = pathList(input.allowedDifferences, 'allowedDifferences', true);
  const mustMatch = pathList(input.mustMatch, 'mustMatch', false);

  const conflicts = allowed.filter((a) => mustMatch.some((m) => covers(a, m) || covers(m, a)));
  if (conflicts.length > 0) {
    return {
      state: 'invalid',
      differences: [],
      conflicts,
      summary: `Allowed differences contradict mustMatch for: ${conflicts.join(', ')}.`,
    };
  }

  const missing = [];
  for (const [side, map] of [['parent', parent], ['candidate', candidate]]) {
    for (const r of REQUIRED) if (!map.has(r)) missing.push(`${side}.${r}`);
  }
  if (missing.length > 0) {
    return {
      state: 'unknown',
      differences: [],
      missing,
      summary: `Cannot compare run plans: missing ${missing.join(', ')}.`,
    };
  }

  const differences = [];
  for (const path of [...new Set([...parent.keys(), ...candidate.keys()])].sort()) {
    const p = parent.get(path);
    const c = candidate.get(path);
    if (p === c) continue;
    differences.push({
      path,
      kind: p === undefined ? 'candidate-only' : c === undefined ? 'parent-only' : 'changed',
      parent: p === undefined ? null : JSON.parse(p),
      candidate: c === undefined ? null : JSON.parse(c),
      allowed: allowed.some((a) => covers(a, path)),
    });
  }
  const bad = differences.filter((d) => !d.allowed);
  const unused = allowed.filter((a) => !differences.some((d) => covers(a, d.path)));
  if (differences.length === 0) {
    return { state: 'identical', differences, unusedAllowances: unused, summary: 'Parent and candidate run plans are identical.' };
  }
  if (bad.length === 0) {
    return {
      state: 'controlled',
      differences,
      unusedAllowances: unused,
      summary: `Only allowed differences found (${differences.length}): ${differences.map((d) => d.path).join(', ')}.`,
    };
  }
  return {
    state: 'uncontrolled',
    differences,
    unusedAllowances: unused,
    summary: `Uncontrolled difference(s) outside the allowed list: ${bad.map((d) => d.path).join(', ')}.`,
  };
}
