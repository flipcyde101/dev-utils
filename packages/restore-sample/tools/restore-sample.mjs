import { createHash } from 'node:crypto';
import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const SHA256_RE = /^[0-9a-f]{64}$/i;

function deterministicUnitUint32(seedText, step) {
  const digest = createHash('sha256').update(`${seedText}\0${step}`).digest();
  return digest.readUInt32BE(0);
}

function selectSampleIndices(total, sampleCount, seedText) {
  const indices = Array.from({ length: total }, (_, i) => i);
  let cursor = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const remaining = total - i;
    const limit = Math.floor(0x1_0000_0000 / remaining) * remaining;
    let rand = deterministicUnitUint32(seedText, cursor++);
    while (rand >= limit) {
      rand = deterministicUnitUint32(seedText, cursor++);
    }
    const pick = i + (rand % remaining);
    const tmp = indices[i];
    indices[i] = indices[pick];
    indices[pick] = tmp;
  }
  return indices.slice(0, sampleCount).sort((a, b) => a - b);
}

function roundRatio(numerator, denominator) {
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 1_000_000) / 1_000_000;
}

export function analyze(input) {
  requireRecord(input);
  const rawExpected = requireArray(input.expected, 'expected', 10_000);
  const rawRestored = requireArray(input.restored, 'restored', 10_000);

  if (!Number.isInteger(input.count) || input.count < 0) {
    throw new InputError('count must be a non-negative integer.');
  }
  const { seed } = input;
  if (
    seed === undefined ||
    seed === null ||
    typeof seed === 'boolean' ||
    typeof seed === 'object' ||
    (typeof seed === 'number' && !Number.isFinite(seed)) ||
    (typeof seed === 'string' && (!seed.length || seed.length > 256))
  ) {
    throw new InputError('seed must be a finite number or non-empty string within 256 characters.');
  }
  const seedKey = `${typeof seed}:${String(seed)}`;

  const seenExpected = new Set();
  const expected = rawExpected.map((item, idx) => {
    const rec = requireRecord(item, `expected[${idx}]`);
    const path = requireText(rec.path, `expected[${idx}].path`, 4096);
    if (!path.trim()) throw new InputError(`expected[${idx}].path must not be empty.`);
    if (seenExpected.has(path)) throw new InputError(`Duplicate expected path '${path}'.`);
    seenExpected.add(path);

    const sha256 = requireText(rec.sha256, `expected[${idx}].sha256`, 128).trim().toLowerCase();
    if (!SHA256_RE.test(sha256)) throw new InputError(`expected[${idx}].sha256 must be a 64-character hex digest.`);
    if (!Number.isInteger(rec.size) || rec.size < 0) {
      throw new InputError(`expected[${idx}].size must be a non-negative integer.`);
    }
    return { path, sha256, size: rec.size };
  });

  const restoredMap = new Map();
  for (let i = 0; i < rawRestored.length; i += 1) {
    const rec = requireRecord(rawRestored[i], `restored[${i}]`);
    const path = requireText(rec.path, `restored[${i}].path`, 4096);
    if (!path.trim()) throw new InputError(`restored[${i}].path must not be empty.`);
    if (restoredMap.has(path)) throw new InputError(`Duplicate restored path '${path}'.`);
    const sha256 = requireText(rec.sha256, `restored[${i}].sha256`, 128).trim().toLowerCase();
    if (!SHA256_RE.test(sha256)) throw new InputError(`restored[${i}].sha256 must be a 64-character hex digest.`);
    restoredMap.set(path, sha256);
  }

  const selectedCount = Math.min(input.count, expected.length);
  const sampleIndices = selectSampleIndices(expected.length, selectedCount, seedKey);

  const sample = sampleIndices.map(index => {
    const exp = expected[index];
    const actualSha256 = restoredMap.get(exp.path);
    if (actualSha256 === undefined) {
      return {
        index,
        path: exp.path,
        size: exp.size,
        expectedSha256: exp.sha256,
        restoredSha256: null,
        status: 'unverified',
      };
    }
    return {
      index,
      path: exp.path,
      size: exp.size,
      expectedSha256: exp.sha256,
      restoredSha256: actualSha256,
      status: actualSha256 === exp.sha256 ? 'verified' : 'failed',
    };
  });

  const verifiedCount = sample.filter(item => item.status === 'verified').length;
  const failedCount = sample.filter(item => item.status === 'failed').length;
  const unverifiedCount = sample.filter(item => item.status === 'unverified').length;
  const testedCount = verifiedCount + failedCount;

  const totalBytes = expected.reduce((sum, item) => sum + item.size, 0);
  const testedBytes = sample
    .filter(item => item.status !== 'unverified')
    .reduce((sum, item) => sum + item.size, 0);

  let status = 'verified';
  if (failedCount > 0) status = 'failed';
  else if (unverifiedCount > 0 || selectedCount === 0) status = 'unverified';

  return {
    summary: `Sampled ${selectedCount}/${expected.length} expected file(s) with seed ${JSON.stringify(seed)}: ${verifiedCount} verified, ${failedCount} failed, ${unverifiedCount} unverified (tested fraction ${roundRatio(testedCount, expected.length)}).`,
    status,
    seed,
    requestedCount: input.count,
    selectedIndices: sampleIndices,
    counts: {
      expected: expected.length,
      selected: selectedCount,
      tested: testedCount,
      verified: verifiedCount,
      failed: failedCount,
      unverified: unverifiedCount,
    },
    fractionSelected: roundRatio(selectedCount, expected.length),
    fractionTested: roundRatio(testedCount, expected.length),
    fractionVerified: roundRatio(verifiedCount, expected.length),
    bytes: {
      expectedTotal: totalBytes,
      tested: testedBytes,
      fractionTested: roundRatio(testedBytes, totalBytes),
    },
    sample,
  };
}
