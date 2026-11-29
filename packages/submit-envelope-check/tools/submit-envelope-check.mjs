// submit-envelope-check: measure rendered argument, environment and request
// sizes against a supplied provider limit file. Pure, synchronous, no I/O.

const LIMIT_KEYS = ['maxArgChars', 'maxArgs', 'maxEnvChars', 'maxEnvVarChars', 'maxRequestChars'];

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function chars(s) {
  return [...s].length;
}

const PKG_STRING_FIELDS = ['tarball', 'name', 'version', 'integrity'];
// Compared in this order when the reviewed expectation defines them.
const PKG_COMPARE = ['tarball', 'name', 'version', 'integrity', 'bytes', 'sha256'];

function validatePackages(packages) {
  if (!Array.isArray(packages)) throw new TypeError('packages must be an array when present');
  packages.forEach((p, i) => {
    if (!isObj(p)) throw new TypeError(`packages[${i}] must be an object`);
    if (typeof p.step !== 'string' || p.step.trim() === '') {
      throw new TypeError(`packages[${i}].step must be a non-empty string`);
    }
    for (const side of ['expected', 'supplied']) {
      const m = p[side];
      if (m === undefined && side === 'supplied') continue;
      if (!isObj(m)) throw new TypeError(`packages[${i}].${side} must be an object`);
      for (const f of PKG_STRING_FIELDS) {
        if (m[f] !== undefined && (typeof m[f] !== 'string' || m[f] === '')) {
          throw new TypeError(`packages[${i}].${side}.${f} must be a non-empty string`);
        }
      }
      if (m.bytes !== undefined && !(Number.isInteger(m.bytes) && m.bytes >= 0)) {
        throw new TypeError(`packages[${i}].${side}.bytes must be a non-negative integer`);
      }
      if (m.sha256 !== undefined && !(typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256))) {
        throw new TypeError(`packages[${i}].${side}.sha256 must be 64 lowercase hex chars`);
      }
    }
    if (typeof p.expected.name !== 'string' || typeof p.expected.version !== 'string') {
      throw new TypeError(`packages[${i}].expected needs name and version`);
    }
  });
}

// Supported argument grammar: args[0] is a command word, then flags and
// positional operands. Only the flags below are understood; `--opt=value` is
// self-contained, listed VALUE_FLAGS consume the next token, BOOL_FLAGS take
// none, and `--` ends flag parsing. Anything else is ambiguous.
const VALUE_FLAGS = new Set([
  '--cache', '--prefix', '--registry', '--userconfig', '--globalconfig', '--tag',
  '--loglevel', '--workspace', '-w', '--omit', '--include', '--install-strategy',
]);
const BOOL_FLAGS = new Set([
  '--save', '--no-save', '--save-dev', '-D', '--save-exact', '-E', '--global', '-g',
  '--ignore-scripts', '--no-audit', '--no-fund', '--offline', '--prefer-offline',
  '--force', '--legacy-peer-deps', '--silent', '--dry-run', '--no-progress',
]);

function operandsOf(args) {
  if (args.length === 0 || args[0].startsWith('-')) {
    return { ambiguous: 'first argument is not a command word' };
  }
  const operands = [];
  let endOfFlags = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (endOfFlags || !a.startsWith('-') || a === '-') {
      operands.push({ index: i, value: a });
    } else if (a === '--') {
      endOfFlags = true;
    } else if (a.startsWith('--') && a.includes('=')) {
      const name = a.slice(0, a.indexOf('='));
      if (!VALUE_FLAGS.has(name)) return { ambiguous: `unsupported option ${name}` };
    } else if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= args.length || args[i + 1].startsWith('-')) {
        return { ambiguous: `option ${a} has no value` };
      }
      i += 1;
    } else if (!BOOL_FLAGS.has(a)) {
      return { ambiguous: `unsupported option ${a}` };
    }
  }
  return { operands };
}

const normPath = (a) => {
  const parts = a.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  return (a.replace(/\\/g, '/').startsWith('/') ? '/' : '') + parts.join('/');
};

// Compare supplied raw package metadata with the reviewed expected identity and
// tie it to the exact rendered step. Never passes on missing evidence.
function checkPackages(packages, steps, violations, unknowns) {
  const results = [];
  for (const p of packages) {
    const step = steps.find((s) => s.id === p.step);
    const r = { step: p.step, status: 'pass', mismatches: [], unknowns: [] };
    const addUnknown = (check, reason) => {
      r.unknowns.push({ check, reason });
      unknowns.push({ step: p.step, check: `package.${check}`, reason });
    };
    if (step === undefined) {
      addUnknown('step', 'package refers to a step that is not in the rendered steps');
    }
    if (p.supplied === undefined) {
      addUnknown('supplied', 'raw package metadata not supplied');
    } else {
      for (const f of PKG_COMPARE) {
        if (p.expected[f] === undefined) continue;
        if (p.supplied[f] === undefined) {
          addUnknown(f, `supplied ${f} missing, cannot compare with reviewed value`);
        } else if (p.supplied[f] !== p.expected[f]) {
          const mm = { field: f, expected: p.expected[f], actual: p.supplied[f] };
          r.mismatches.push(mm);
          violations.push({ step: p.step, kind: 'packageMismatch', ...mm });
        }
      }
      if (step !== undefined) {
        if (p.supplied.tarball === undefined) {
          addUnknown('tarball', 'selected tarball name not supplied, cannot tie package to rendered step');
        } else {
          const parsed = operandsOf(step.args);
          if (parsed.ambiguous !== undefined) {
            addUnknown('args', `ambiguous rendered arguments: ${parsed.ambiguous}`);
          } else {
            const want = normPath(p.supplied.tarball);
            const hits = parsed.operands.filter((o) => normPath(o.value) === want);
            if (hits.length === 0) {
              const mm = { field: 'stepArgs', expected: p.supplied.tarball, actual: parsed.operands.map((o) => o.value) };
              r.mismatches.push(mm);
              violations.push({ step: p.step, kind: 'packageNotInStep', ...mm });
            } else if (hits.length > 1) {
              addUnknown('args', 'selected tarball appears as more than one positional operand');
            } else {
              r.argIndex = hits[0].index;
            }
          }
        }
      }
    }
    r.status = r.mismatches.length > 0 ? 'fail' : r.unknowns.length > 0 ? 'unknown' : 'pass';
    results.push(r);
  }
  return results;
}

export function analyze(input) {
  if (!isObj(input)) throw new TypeError('input must be an object');
  const { limits, steps, request, packages } = input;
  if (packages !== undefined) validatePackages(packages);
  if (!isObj(limits)) throw new TypeError('limits must be an object');
  for (const k of Object.keys(limits)) {
    if (!LIMIT_KEYS.includes(k)) throw new TypeError(`unknown limit key: ${k}`);
    if (!Number.isInteger(limits[k]) || limits[k] < 1) {
      throw new TypeError(`limit ${k} must be a positive integer`);
    }
  }
  if (!Array.isArray(steps)) throw new TypeError('steps must be an array');
  if (request !== undefined && typeof request !== 'string' && !isObj(request)) {
    throw new TypeError('request must be a string or object when present');
  }

  const seen = new Set();
  const stepIds = [];
  const duplicateIds = [];
  for (const [i, s] of steps.entries()) {
    if (!isObj(s)) throw new TypeError(`steps[${i}] must be an object`);
    if (typeof s.id !== 'string' || s.id.trim() === '') {
      throw new TypeError(`steps[${i}].id must be a non-empty string`);
    }
    if (!Array.isArray(s.args) || s.args.some((a) => typeof a !== 'string')) {
      throw new TypeError(`steps[${i}].args must be an array of strings`);
    }
    if (s.env !== undefined) {
      if (!isObj(s.env) || Object.values(s.env).some((v) => typeof v !== 'string')) {
        throw new TypeError(`steps[${i}].env must be an object of strings`);
      }
    }
    if (seen.has(s.id)) duplicateIds.push(s.id);
    seen.add(s.id);
    stepIds.push(s.id);
  }

  const violations = [];
  const unknowns = [];
  const measurements = [];
  const hasLimit = (k) => limits[k] !== undefined;

  if (Object.keys(limits).length === 0) {
    unknowns.push({ check: 'limits', reason: 'no limits supplied' });
  }

  if (duplicateIds.length > 0) {
    const ids = [...new Set(duplicateIds)];
    return {
      status: 'invalid',
      summary: `Invalid: duplicate step ids make step attribution ambiguous (${ids.join(', ')}).`,
      duplicateStepIds: ids,
      violations,
      unknowns,
      measurements,
    };
  }

  for (const s of steps) {
    if (hasLimit('maxArgs')) {
      measurements.push({ step: s.id, kind: 'argCount', size: s.args.length, limit: limits.maxArgs });
      if (s.args.length > limits.maxArgs) {
        violations.push({ step: s.id, kind: 'argCount', size: s.args.length, limit: limits.maxArgs });
      }
    }
    if (hasLimit('maxArgChars')) {
      s.args.forEach((a, argIndex) => {
        const size = chars(a);
        measurements.push({ step: s.id, kind: 'argChars', argIndex, size, limit: limits.maxArgChars });
        if (size > limits.maxArgChars) {
          violations.push({ step: s.id, kind: 'argChars', argIndex, size, limit: limits.maxArgChars });
        }
      });
    }
    if (hasLimit('maxEnvChars') || hasLimit('maxEnvVarChars')) {
      if (s.env === undefined) {
        unknowns.push({ step: s.id, check: 'env', reason: 'env not supplied for this step' });
      } else {
        let total = 0;
        for (const [name, value] of Object.entries(s.env)) {
          const entry = chars(name) + 1 + chars(value);
          total += entry + 1;
          if (hasLimit('maxEnvVarChars')) {
            measurements.push({ step: s.id, kind: 'envVarChars', name, size: entry, limit: limits.maxEnvVarChars });
          }
          if (hasLimit('maxEnvVarChars') && entry > limits.maxEnvVarChars) {
            violations.push({ step: s.id, kind: 'envVarChars', name, size: entry, limit: limits.maxEnvVarChars });
          }
        }
        if (hasLimit('maxEnvChars')) {
          measurements.push({ step: s.id, kind: 'envChars', size: total, limit: limits.maxEnvChars });
          if (total > limits.maxEnvChars) {
            violations.push({ step: s.id, kind: 'envChars', size: total, limit: limits.maxEnvChars });
          }
        }
      }
    }
  }

  if (hasLimit('maxRequestChars')) {
    if (request === undefined) {
      unknowns.push({ check: 'request', reason: 'request not supplied but maxRequestChars is set' });
    } else {
      const text = typeof request === 'string' ? request : JSON.stringify(request);
      const size = chars(text);
      measurements.push({ kind: 'requestChars', size, limit: limits.maxRequestChars });
      if (size > limits.maxRequestChars) {
        violations.push({ kind: 'requestChars', size, limit: limits.maxRequestChars });
      }
    }
  }

  const packageChecks = packages === undefined ? undefined : checkPackages(packages, steps, violations, unknowns);

  if (violations.length === 0 && measurements.length === 0 && Object.keys(limits).length > 0) {
    unknowns.push({ check: 'measurements', reason: 'no item could be measured against the supplied limits' });
  }

  let status = 'pass';
  if (violations.length > 0) status = 'fail';
  else if (unknowns.length > 0) status = 'unknown';

  let summary;
  if (status === 'fail') {
    const v = violations[0];
    const where = v.step !== undefined ? ` in step ${v.step}` : '';
    const idx = v.argIndex !== undefined ? ` argument index ${v.argIndex}` : '';
    const first = v.size !== undefined
      ? `at ${v.size} against limit ${v.limit}`
      : `(${v.field}: expected ${JSON.stringify(v.expected)}, got ${JSON.stringify(v.actual)})`;
    summary = `Fail: ${violations.length} violation(s); first is ${v.kind}${where}${idx} ${first}.`;
    if (packageChecks !== undefined) {
      const sizeN = violations.filter((x) => x.size !== undefined).length;
      summary += ` Size violations: ${sizeN}; package violations: ${violations.length - sizeN}.`;
    }
  } else if (status === 'unknown') {
    summary = `Unknown: ${unknowns.length} check(s) could not be measured; no violations among measured items.`;
  } else {
    summary = `Pass: ${measurements.length} measurement(s) within supplied limits across ${stepIds.length} step(s).`;
  }

  const out = { status, summary, steps: stepIds, violations, unknowns, measurements };
  if (packageChecks !== undefined) out.packageChecks = packageChecks;
  return out;
}
