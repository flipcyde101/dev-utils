import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const SHA256_RE = /^[0-9a-f]{64}$/i;

function normalizeRelativeRootPath(rawPath, label) {
  const text = requireText(rawPath, label, 4096);
  if (!text || text.includes('\0')) {
    throw new InputError(`${label} must be a non-empty relative path.`);
  }
  if (/^[A-Za-z]:/.test(text) || text.startsWith('/') || text.startsWith('\\')) {
    throw new InputError(`${label} '${text}' must stay inside the declared root.`);
  }

  const stack = [];
  for (const part of text.split(/[\\/]/)) {
    if (!part) {
      throw new InputError(`${label} '${text}' contains an empty path segment.`);
    }
    if (part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) {
        throw new InputError(`${label} '${text}' escapes the declared root.`);
      }
      stack.pop();
      continue;
    }
    stack.push(part);
  }

  if (stack.length === 0) {
    throw new InputError(`${label} '${text}' must name a file inside the declared root.`);
  }
  return stack.join('/');
}

function parseManifestSide(entries, sideName) {
  const raw = requireArray(entries, sideName, 10_000);
  const byPath = new Map();
  for (let i = 0; i < raw.length; i += 1) {
    const item = requireRecord(raw[i], `${sideName}[${i}]`);
    const path = normalizeRelativeRootPath(item.path, `${sideName}[${i}].path`);
    const shaText = requireText(item.sha256, `${sideName}[${i}].sha256`, 128).trim().toLowerCase();
    if (!SHA256_RE.test(shaText)) {
      throw new InputError(`${sideName}[${i}].sha256 must be a 64-character hex digest.`);
    }
    if (byPath.has(path)) {
      throw new InputError(`${sideName} contains duplicate normalized path '${path}'.`);
    }
    byPath.set(path, shaText);
  }
  return byPath;
}

const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i;

// Only methods that read the destination bytes and hash them. Matched exactly (case-sensitive).
// Provenance must name the reader, repeat the exact destination, and report bytesRead equal to observed bytes.
const SUPPORTED_READ_METHODS = new Set(['local-byte-read-sha256', 'remote-byte-readback-sha256']);

function parseInstant(value, label) {
  const text = requireText(value, label, 128).trim();
  const epochMs = ISO_INSTANT_RE.test(text) ? Date.parse(text) : Number.NaN;
  if (!Number.isFinite(epochMs)) throw new InputError(`${label} must be an ISO-8601 timestamp with explicit UTC or offset.`);
  return epochMs;
}

function requireIdentity(value, label) {
  const text = requireText(value, label, 4096);
  if (!text.trim() || text.includes('\0')) throw new InputError(`${label} must be non-empty text.`);
  return text;
}

function requireByteCount(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new InputError(`${label} must be a non-negative integer.`);
  return value;
}

// Local-only custody decision. Certifies only a fresh, verified read-back of the exact destination.
function evaluateCustody(raw) {
  const custody = requireRecord(raw, 'custody');
  const destination = requireIdentity(custody.destination, 'custody.destination');
  const expected = requireRecord(custody.expected, 'custody.expected');
  const expectedSha256 = requireText(expected.sha256, 'custody.expected.sha256', 128).trim().toLowerCase();
  if (!SHA256_RE.test(expectedSha256)) throw new InputError('custody.expected.sha256 must be a 64-character hex digest.');
  const expectedBytes = requireByteCount(expected.bytes, 'custody.expected.bytes');
  const nowMs = parseInstant(custody.now, 'custody.now');
  if (typeof custody.maxAgeSeconds !== 'number' || !Number.isFinite(custody.maxAgeSeconds) || custody.maxAgeSeconds < 0) {
    throw new InputError('custody.maxAgeSeconds must be a non-negative finite number.');
  }

  const base = { destination, expected: { sha256: expectedSha256, bytes: expectedBytes } };
  const observation = custody.observation;
  const unknown = reason => ({ ...base, status: 'unknown', certified: false, reasons: [reason], observed: null });

  if (observation === undefined || observation === null) return unknown('no-observation');
  const obs = requireRecord(observation, 'custody.observation');
  if (obs.method === undefined || obs.method === null || obs.method === '') return unknown('method-missing');
  if (typeof obs.method !== 'string') return unknown('method-unsupported');
  if (/ui|status|display|screen|clipboard|copied/i.test(obs.method) && !SUPPORTED_READ_METHODS.has(obs.method)) {
    return unknown('ui-status-is-not-verification');
  }
  if (!SUPPORTED_READ_METHODS.has(obs.method)) return unknown('method-unsupported');
  if (obs.verified !== true) return unknown('observation-not-verified');
  if (obs.sha256 === undefined || obs.sha256 === null || obs.bytes === undefined || obs.bytes === null) {
    return unknown('observation-missing-digest-or-bytes');
  }
  const observedIdentity = requireIdentity(obs.destination, 'custody.observation.destination');
  const provenance = obs.provenance;
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return unknown('provenance-missing');
  if (typeof provenance.reader !== 'string' || !provenance.reader.trim()) return unknown('provenance-missing');
  if (provenance.destination !== observedIdentity || provenance.bytesRead !== obs.bytes) {
    return unknown('provenance-mismatch');
  }
  const observedSha256 = requireText(obs.sha256, 'custody.observation.sha256', 128).trim().toLowerCase();
  if (!SHA256_RE.test(observedSha256)) throw new InputError('custody.observation.sha256 must be a 64-character hex digest.');
  const observedBytes = requireByteCount(obs.bytes, 'custody.observation.bytes');
  const observedMs = parseInstant(obs.observedAt, 'custody.observation.observedAt');
  const ageSeconds = (nowMs - observedMs) / 1000;

  const reasons = [];
  if (observedIdentity !== destination) reasons.push('foreign-destination');
  if (observedSha256 !== expectedSha256) reasons.push('sha256-mismatch');
  if (observedBytes !== expectedBytes) reasons.push('bytes-mismatch');
  if (ageSeconds < 0) reasons.push('observation-from-future');
  else if (ageSeconds > custody.maxAgeSeconds) reasons.push('stale-observation');

  let status = 'certified';
  if (reasons.includes('foreign-destination')) status = 'foreign';
  else if (reasons.includes('sha256-mismatch') || reasons.includes('bytes-mismatch')) status = 'mismatch';
  else if (reasons.length > 0) status = 'stale';
  return {
    ...base,
    status,
    certified: status === 'certified',
    reasons,
    observed: { destination: observedIdentity, sha256: observedSha256, bytes: observedBytes, ageSeconds },
  };
}

export function analyze(input) {
  requireRecord(input);
  if (input.custody !== undefined && input.expected === undefined && input.received === undefined) {
    const custody = evaluateCustody(input.custody);
    return {
      summary: custody.certified
        ? 'Custody certified: verified read-back matches the exact destination, SHA-256 and byte count.'
        : `Custody not certified (${custody.status}): ${custody.reasons.join(', ')}.`,
      custody,
    };
  }
  const custodyResult = input.custody === undefined ? undefined : evaluateCustody(input.custody);
  const expectedMap = parseManifestSide(input.expected, 'expected');
  const receivedMap = parseManifestSide(input.received, 'received');

  const unchanged = [];
  const changed = [];
  const onlyExpected = [];
  const onlyReceived = [];

  const allPaths = [...new Set([...expectedMap.keys(), ...receivedMap.keys()])].sort();

  for (const path of allPaths) {
    const expSha = expectedMap.get(path);
    const recSha = receivedMap.get(path);
    if (expSha !== undefined && recSha !== undefined) {
      if (expSha === recSha) {
        unchanged.push({ path, sha256: expSha });
      } else {
        changed.push({ path, expectedSha256: expSha, receivedSha256: recSha });
      }
    } else if (expSha !== undefined) {
      onlyExpected.push({ path, sha256: expSha });
    } else if (recSha !== undefined) {
      onlyReceived.push({ path, sha256: recSha });
    }
  }

  const expectedByDigest = new Map();
  for (const item of onlyExpected) {
    const list = expectedByDigest.get(item.sha256) ?? [];
    list.push(item);
    expectedByDigest.set(item.sha256, list);
  }
  const receivedByDigest = new Map();
  for (const item of onlyReceived) {
    const list = receivedByDigest.get(item.sha256) ?? [];
    list.push(item);
    receivedByDigest.set(item.sha256, list);
  }

  const renamed = [];
  const ambiguousDigestMatches = [];
  const renamedExpectedPaths = new Set();
  const renamedReceivedPaths = new Set();

  for (const [digest, expItems] of expectedByDigest.entries()) {
    const recItems = receivedByDigest.get(digest);
    if (!recItems) continue;
    if (expItems.length === 1 && recItems.length === 1) {
      renamed.push({
        from: expItems[0].path,
        to: recItems[0].path,
        sha256: digest,
      });
      renamedExpectedPaths.add(expItems[0].path);
      renamedReceivedPaths.add(recItems[0].path);
    } else {
      ambiguousDigestMatches.push({
        sha256: digest,
        expectedPaths: expItems.map(x => x.path),
        receivedPaths: recItems.map(x => x.path),
      });
    }
  }

  renamed.sort((a, b) => a.from.localeCompare(b.from));
  const missing = onlyExpected.filter(item => !renamedExpectedPaths.has(item.path));
  const extra = onlyReceived.filter(item => !renamedReceivedPaths.has(item.path));

  const matches = changed.length === 0 && renamed.length === 0 && missing.length === 0 && extra.length === 0;

  return {
    ...(custodyResult ? { custody: custodyResult } : {}),
    summary: matches
      ? `Delivery manifest verified: all ${unchanged.length} file(s) match expected paths and SHA-256 digests.`
      : `Delivery manifest mismatch: ${unchanged.length} unchanged, ${changed.length} changed, ${renamed.length} renamed, ${missing.length} missing, ${extra.length} extra.`,
    matches,
    counts: {
      expected: expectedMap.size,
      received: receivedMap.size,
      unchanged: unchanged.length,
      changed: changed.length,
      renamed: renamed.length,
      missing: missing.length,
      extra: extra.length,
    },
    unchanged,
    changed,
    renamed,
    missing,
    extra,
    ambiguousDigestMatches,
  };
}
