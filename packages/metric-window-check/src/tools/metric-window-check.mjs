import { FixtureInputError } from '../contract.mjs';
// Tool 13: metric-window-check
// Normalizes explicit seconds ('s') and milliseconds ('ms') measurements to ms,
// keeps outer request/setup bounds separate from independent instrumented start/end
// bounds, validates finite ordered boundaries and nonnegative tolerance, and compares
// actual reported metric duration against the instrumented window.
//
// Schema (schemaVersion: 1):
//   metricName?: string               Optional synthetic metric identifier.
//   outerWindow: {                    Outer test/harness bounds (includes setup/teardown) or null.
//     start: {value: number, unit: 's' | 'ms'},
//     end:   {value: number, unit: 's' | 'ms'}
//   } | null
//   instrumentedWindow: {             Independent middleware start/end bounds or null.
//     start: {value: number, unit: 's' | 'ms'},
//     end:   {value: number, unit: 's' | 'ms'}
//   } | null
//   reportedDuration: {               Captured metric duration value or null if missing.
//     value: number,
//     unit: 's' | 'ms'
//   } | null
//   tolerance: {                      Nonnegative allowed absolute delta.
//     value: number,
//     unit: 's' | 'ms'
//   }

export const id = '13';
export const name = 'metric-window-check';
export const description = 'Normalize explicit s and ms bounds and compare reported metric duration against independent instrumented window.';

const FLOAT_EPSILON_MS = 1e-9;
const UNITS = new Set(['s', 'ms']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_RAW_KEYS = new Set([
  'rawlog', 'rawlogs', 'stdout', 'stderr', 'transcript', 'secret', 'secrets',
  'token', 'password', 'credentials', 'apikey', 'privatekey', 'cookie'
]);
const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
];
const LIVE_TARGET_RE = /^(?:https?|wss?|grpc):\/\//i;
const ABS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|etc|var|opt|root|tmp)\b)/;
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanObjectTree(value, path, depth = 0) {
  if (depth > 8) throw new FixtureInputError(`${path} exceeds maximum nesting depth`);
  if (typeof value === 'string') {
    if (value.length > 512 || CONTROL_RE.test(value)) {
      throw new FixtureInputError(`${path} must be a bounded printable string`);
    }
    if (SECRET_PATTERNS.some((re) => re.test(value)) || LIVE_TARGET_RE.test(value) || ABS_PATH_RE.test(value)) {
      throw new FixtureInputError(`${path} contains forbidden credential, live target, or path`);
    }
    return;
  }
  if (Array.isArray(value)) {
    throw new FixtureInputError(`${path} must not be an array`);
  }
  if (value !== null && typeof value === 'object') {
    if (!isPlainObject(value)) throw new FixtureInputError(`${path} must be a plain object`);
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 24) throw new FixtureInputError(`${path} has too many fields`);
    for (const key of keys) {
      if (DANGEROUS_KEYS.has(key)) throw new FixtureInputError(`${path}.${key} is not permitted`);
      if (FORBIDDEN_RAW_KEYS.has(key.toLowerCase())) {
        throw new FixtureInputError(`${path}.${key} contains forbidden raw or credential field`);
      }
      scanObjectTree(value[key], `${path}.${key}`, depth + 1);
    }
  }
}

/**
 * Convert an explicit {value, unit: 's' | 'ms'} measurement to finite milliseconds.
 */
export function toMilliseconds(measurement, path, { requireNonNegative = false } = {}) {
  if (!isPlainObject(measurement)) {
    throw new FixtureInputError(`${path} must be an object with explicit value and unit`);
  }
  if (typeof measurement.value !== 'number' || !Number.isFinite(measurement.value)) {
    throw new FixtureInputError(`${path}.value must be a finite number`);
  }
  if (typeof measurement.unit !== 'string' || !UNITS.has(measurement.unit)) {
    throw new FixtureInputError(`${path}.unit must be explicitly 's' or 'ms'`);
  }
  const ms = measurement.unit === 's' ? measurement.value * 1000 : measurement.value;
  if (!Number.isFinite(ms)) {
    throw new FixtureInputError(`${path} overflows finite milliseconds`);
  }
  if (requireNonNegative && ms < 0) {
    throw new FixtureInputError(`${path}.value must be nonnegative`);
  }
  return ms;
}

function parseWindow(windowObj, path) {
  if (windowObj === undefined) {
    throw new FixtureInputError(`${path} must be explicitly provided (object or null)`);
  }
  if (windowObj === null) return null;
  if (!isPlainObject(windowObj)) {
    throw new FixtureInputError(`${path} must be a window object or null`);
  }
  const startMs = toMilliseconds(windowObj.start, `${path}.start`, { requireNonNegative: true });
  const endMs = toMilliseconds(windowObj.end, `${path}.end`, { requireNonNegative: true });
  if (endMs < startMs) {
    throw new FixtureInputError(`${path} requires ordered bounds with start <= end`);
  }
  return {
    startMs,
    endMs,
    durationMs: endMs - startMs
  };
}

function roundMetric(value) {
  return Math.round(value * 1e6) / 1e6;
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('input must be a plain object');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1');
  scanObjectTree(input, 'input');

  let metricName = 'http.server.request.duration';
  if (input.metricName !== undefined) {
    if (typeof input.metricName !== 'string' || input.metricName.trim().length === 0 || input.metricName.length > 128) {
      throw new FixtureInputError('metricName must be a non-empty string');
    }
    metricName = input.metricName;
  }

  const outerWindow = parseWindow(input.outerWindow, 'outerWindow');
  const instrumentedWindow = parseWindow(input.instrumentedWindow, 'instrumentedWindow');

  if (input.reportedDuration === undefined) {
    throw new FixtureInputError('reportedDuration must be explicitly provided (object or null)');
  }
  const reportedDurationMs = input.reportedDuration === null
    ? null
    : toMilliseconds(input.reportedDuration, 'reportedDuration', { requireNonNegative: true });

  const toleranceMs = toMilliseconds(input.tolerance, 'tolerance', { requireNonNegative: true });

  const findings = [];
  let hasDefiniteFailure = false;
  let hasUnknown = false;

  let setupOverheadMs = null;
  let teardownOverheadMs = null;
  let uninstrumentedOverheadMs = null;

  if (outerWindow === null) {
    hasUnknown = true;
    findings.push({
      code: 'MISSING_OUTER_WINDOW',
      path: 'outerWindow',
      message: 'Outer request timing boundaries were not supplied.'
    });
  }

  if (instrumentedWindow === null) {
    hasUnknown = true;
    findings.push({
      code: 'MISSING_INSTRUMENTED_WINDOW',
      path: 'instrumentedWindow',
      message: 'Independent instrumented start/end boundaries were not supplied; outer bounds cannot substitute.'
    });
  }

  if (reportedDurationMs === null) {
    hasUnknown = true;
    findings.push({
      code: 'MISSING_REPORTED_DURATION',
      path: 'reportedDuration',
      message: 'Reported metric duration was not captured.'
    });
  }

  if (outerWindow !== null && instrumentedWindow !== null) {
    if (instrumentedWindow.startMs < outerWindow.startMs - FLOAT_EPSILON_MS ||
        instrumentedWindow.endMs > outerWindow.endMs + FLOAT_EPSILON_MS) {
      hasDefiniteFailure = true;
      findings.push({
        code: 'INSTRUMENTED_OUTSIDE_OUTER_BOUNDS',
        path: 'instrumentedWindow',
        message: 'Instrumented start/end boundaries fall outside outerWindow boundaries.'
      });
    } else {
      setupOverheadMs = roundMetric(Math.max(0, instrumentedWindow.startMs - outerWindow.startMs));
      teardownOverheadMs = roundMetric(Math.max(0, outerWindow.endMs - instrumentedWindow.endMs));
      uninstrumentedOverheadMs = roundMetric(Math.max(0, outerWindow.durationMs - instrumentedWindow.durationMs));
    }
  }

  let deltaMs = null;
  if (instrumentedWindow !== null && reportedDurationMs !== null) {
    deltaMs = roundMetric(Math.abs(reportedDurationMs - instrumentedWindow.durationMs));
    if (Math.abs(reportedDurationMs - instrumentedWindow.durationMs) > toleranceMs + FLOAT_EPSILON_MS) {
      hasDefiniteFailure = true;
      findings.push({
        code: 'METRIC_DURATION_MISMATCH',
        path: 'reportedDuration',
        message: `Reported duration (${roundMetric(reportedDurationMs)} ms) differs from instrumented window (${roundMetric(instrumentedWindow.durationMs)} ms) by ${deltaMs} ms, exceeding tolerance ${roundMetric(toleranceMs)} ms.`
      });
    }
  }

  const status = hasDefiniteFailure ? 'fail' : hasUnknown ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      metricName,
      outerDurationMs: outerWindow !== null ? roundMetric(outerWindow.durationMs) : null,
      instrumentedDurationMs: instrumentedWindow !== null ? roundMetric(instrumentedWindow.durationMs) : null,
      reportedDurationMs: reportedDurationMs !== null ? roundMetric(reportedDurationMs) : null,
      toleranceMs: roundMetric(toleranceMs),
      deltaMs,
      setupOverheadMs,
      teardownOverheadMs,
      uninstrumentedOverheadMs,
      setupIgnoredInMetricWindow: true
    }
  };
}
