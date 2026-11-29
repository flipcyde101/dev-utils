// argv-roundtrip: compare expected and captured argv arrays by stage.
// Pure, synchronous, never executes anything.

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function classify(expected, captured, i) {
  const e = expected[i];
  const c = captured[i];
  if (e === undefined) {
    return { kind: 'extra', detail: `captured has unexpected argument at index ${i}` };
  }
  if (c === undefined) {
    return { kind: 'missing', detail: `captured ends before expected index ${i}` };
  }
  // Split: expected[i] is spread over several captured args joined by a space.
  for (let n = 2; i + n <= captured.length; n += 1) {
    const joined = captured.slice(i, i + n).join(' ');
    if (joined === e) {
      return { kind: 'split', parts: n, detail: `expected argument split into ${n} arguments` };
    }
    if (joined.length > e.length) break;
  }
  // Merged: several expected args collapsed into one captured arg.
  for (let n = 2; i + n <= expected.length; n += 1) {
    if (expected.slice(i, i + n).join(' ') === c) {
      return { kind: 'merged', parts: n, detail: `${n} expected arguments merged into one` };
    }
  }
  return { kind: 'changed', detail: 'argument text differs' };
}

export function analyze(input) {
  if (!isObj(input)) throw new TypeError('input must be an object');
  if (!Array.isArray(input.stages)) throw new TypeError('stages must be an array');
  const names = new Set();
  const dupes = new Set();
  for (const [i, s] of input.stages.entries()) {
    if (!isObj(s)) throw new TypeError(`stages[${i}] must be an object`);
    if (typeof s.stage !== 'string' || s.stage.trim() === '') {
      throw new TypeError(`stages[${i}].stage must be a non-empty string`);
    }
    if (!Array.isArray(s.expected) || s.expected.some((a) => typeof a !== 'string')) {
      throw new TypeError(`stages[${i}].expected must be an array of strings`);
    }
    if (s.captured !== undefined && s.captured !== null) {
      if (!Array.isArray(s.captured) || s.captured.some((a) => typeof a !== 'string')) {
        throw new TypeError(`stages[${i}].captured must be an array of strings or absent`);
      }
    }
    if (names.has(s.stage)) dupes.add(s.stage);
    names.add(s.stage);
  }

  if (dupes.size > 0) {
    return {
      status: 'invalid',
      summary: `Invalid: duplicate stage names (${[...dupes].join(', ')}) make comparison ambiguous.`,
      duplicateStages: [...dupes],
      stages: [],
    };
  }

  const stages = input.stages.map((s) => {
    if (s.captured === undefined || s.captured === null) {
      return { stage: s.stage, status: 'unknown', reason: 'no captured argv supplied' };
    }
    const max = Math.max(s.expected.length, s.captured.length);
    for (let i = 0; i < max; i += 1) {
      if (s.expected[i] !== s.captured[i]) {
        const c = classify(s.expected, s.captured, i);
        return {
          stage: s.stage,
          status: 'mismatch',
          firstChangedIndex: i,
          kind: c.kind,
          ...(c.parts !== undefined ? { parts: c.parts } : {}),
          detail: c.detail,
          expected: s.expected[i] ?? null,
          captured: s.captured[i] ?? null,
          expectedLength: s.expected.length,
          capturedLength: s.captured.length,
        };
      }
    }
    return { stage: s.stage, status: 'match', length: s.expected.length };
  });

  const mism = stages.filter((s) => s.status === 'mismatch');
  const unk = stages.filter((s) => s.status === 'unknown');
  let status = 'match';
  if (mism.length > 0) status = 'mismatch';
  else if (unk.length > 0) status = 'unknown';
  else if (stages.length === 0) status = 'unknown';

  let summary;
  if (status === 'mismatch') {
    const f = mism[0];
    summary = `Mismatch: stage ${f.stage} first changes at index ${f.firstChangedIndex} (${f.kind}).`;
  } else if (status === 'unknown') {
    summary = stages.length === 0
      ? 'Unknown: no stages supplied.'
      : `Unknown: ${unk.length} stage(s) have no captured argv.`;
  } else {
    summary = `Match: ${stages.length} stage(s) have identical argv.`;
  }
  return { status, summary, stages };
}
