import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function safeLiteralPlaceholder(literal) {
  const preferred = '[REDACTED:literal]';
  return preferred.includes(literal) ? '***' : preferred;
}

const TOKEN_RULES = [
  {
    kind: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED:private-key]',
  },
  {
    kind: 'url-password',
    re: /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/g,
    replace: m => `${m[1]}[REDACTED:url-password]${m[3]}`,
  },
  {
    kind: 'jwt',
    re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: () => '[REDACTED:jwt]',
  },
  {
    kind: 'github-token',
    re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replace: () => '[REDACTED:github-token]',
  },
  {
    kind: 'aws-access-key',
    re: /\bAKIA[0-9A-Z]{16}\b/g,
    replace: () => '[REDACTED:aws-access-key]',
  },
  {
    kind: 'slack-token',
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replace: () => '[REDACTED:slack-token]',
  },
  {
    kind: 'npm-token',
    re: /\bnpm_[A-Za-z0-9]{20,}\b/g,
    replace: () => '[REDACTED:npm-token]',
  },
  {
    kind: 'hf-token',
    re: /\bhf_[A-Za-z0-9]{20,}\b/g,
    replace: () => '[REDACTED:hf-token]',
  },
  {
    kind: 'api-key',
    re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b|\bpk_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replace: () => '[REDACTED:api-key]',
  },
  {
    kind: 'bearer',
    re: /(\bBearer\s+)([^\s"',;}\]]{8,})/gi,
    replace: m => (m[2].startsWith('[REDACTED') ? null : `${m[1]}[REDACTED:bearer]`),
  },
  {
    kind: 'basic',
    re: /(\bBasic\s+)([A-Za-z0-9+/=]{8,})/gi,
    replace: m => `${m[1]}[REDACTED:basic]`,
  },
  {
    kind: 'secret-assignment',
    re: /(\b(?:api[_-]?key|secret|token|password|passwd|client[_-]?secret|access[_-]?key|auth[_-]?token|private[_-]?key)\s*[:=]\s*["']?)([^\s"',;}\]]{6,})(["']?)/gi,
    replace: m => (m[2].startsWith('[REDACTED') ? null : `${m[1]}[REDACTED:secret]${m[3]}`),
  },
];

function collectNonOverlappingSpans(text, literals) {
  const accepted = [];

  const overlaps = (start, end) => accepted.some(span => start < span.end && end > span.start);

  const uniqueLiterals = [...new Set(literals)].sort((a, b) => b.length - a.length);
  for (const literal of uniqueLiterals) {
    const placeholder = safeLiteralPlaceholder(literal);
    const re = new RegExp(escapeRegex(literal), 'g');
    let match;
    while ((match = re.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (!overlaps(start, end)) {
        accepted.push({ start, end, replacement: placeholder, kind: 'literal', source: 'literal' });
      }
    }
  }

  for (const rule of TOKEN_RULES) {
    rule.re.lastIndex = 0;
    let match;
    while ((match = rule.re.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (overlaps(start, end)) continue;
      const replacement = rule.replace(match);
      if (replacement === null) continue;
      accepted.push({ start, end, replacement, kind: rule.kind, source: 'token' });
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

function applySpans(text, spans) {
  if (spans.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += text.slice(cursor, span.start);
    out += span.replacement;
    cursor = span.end;
  }
  out += text.slice(cursor);
  return out;
}

function collapseAdjacentRepeatedLines(text) {
  const eol = text.includes('\r\n') && !/(?<!\r)\n/.test(text) ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const output = [];
  let collapsedGroups = 0;
  let collapsedLines = 0;

  let i = 0;
  while (i < lines.length) {
    const current = lines[i];
    let run = 1;
    while (i + run < lines.length && lines[i + run] === current) {
      run += 1;
    }
    output.push(current);
    if (run > 1) {
      const extra = run - 1;
      collapsedGroups += 1;
      collapsedLines += extra;
      output.push(`[collapsed ${extra} repeated ${extra === 1 ? 'line' : 'lines'}]`);
    }
    i += run;
  }

  return {
    text: output.join(eol),
    collapsedGroups,
    collapsedLines,
  };
}

export function analyze(input) {
  requireRecord(input);
  const text = requireText(input.text, 'text', 1_048_576);

  let literals = [];
  if (input.literals !== undefined) {
    const rawLiterals = requireArray(input.literals, 'literals', 512);
    literals = rawLiterals.map((item, idx) => {
      const val = requireText(item, `literals[${idx}]`, 16_384);
      if (val.length === 0) {
        throw new InputError(`literals[${idx}] must not be empty.`);
      }
      return val;
    });
  }

  let collapseRepeatedLines = false;
  if (input.collapseRepeatedLines !== undefined) {
    if (typeof input.collapseRepeatedLines !== 'boolean') {
      throw new InputError('collapseRepeatedLines must be a boolean.');
    }
    collapseRepeatedLines = input.collapseRepeatedLines;
  }

  const beforeBytes = Buffer.byteLength(text, 'utf8');
  const beforeLines = text === '' ? 0 : text.split(/\r?\n/).length;

  let working = text;
  const multilineLiterals = literals.filter(l => /[\r\n]/.test(l));
  const byKind = {};
  let literalCount = 0;
  let tokenCount = 0;

  if (multilineLiterals.length > 0) {
    const multiSpans = collectNonOverlappingSpans(working, multilineLiterals);
    for (const span of multiSpans) {
      literalCount += 1;
      byKind[span.kind] = (byKind[span.kind] ?? 0) + 1;
    }
    working = applySpans(working, multiSpans);
  }

  let collapsedGroups = 0;
  let collapsedLines = 0;
  if (collapseRepeatedLines && working !== '') {
    const collapsed = collapseAdjacentRepeatedLines(working);
    working = collapsed.text;
    collapsedGroups = collapsed.collapsedGroups;
    collapsedLines = collapsed.collapsedLines;
  }

  const remainingLiterals = multilineLiterals.length > 0
    ? literals.filter(l => !/[\r\n]/.test(l))
    : literals;
  const spans = collectNonOverlappingSpans(working, remainingLiterals);
  for (const span of spans) {
    if (span.source === 'literal') literalCount += 1;
    else tokenCount += 1;
    byKind[span.kind] = (byKind[span.kind] ?? 0) + 1;
  }

  let preview = applySpans(working, spans);
  for (const literal of [...new Set(literals)].sort((a, b) => b.length - a.length)) {
    if (preview.includes(literal)) {
      const parts = preview.split(literal);
      literalCount += parts.length - 1;
      byKind.literal = (byKind.literal ?? 0) + (parts.length - 1);
      preview = parts.join(safeLiteralPlaceholder(literal));
    }
  }

  const withheld = literals.some(literal => preview.includes(literal));
  if (withheld) preview = '';

  const afterBytes = Buffer.byteLength(preview, 'utf8');
  const deltaBytes = afterBytes - beforeBytes;
  const savedBytes = beforeBytes - afterBytes;
  const afterLines = preview === '' ? 0 : preview.split(/\r?\n/).length;
  const totalRedactions = literalCount + tokenCount;

  return {
    summary: withheld ? 'Preview withheld because a supplied literal overlaps redaction markers.' : `Preview ready: ${totalRedactions} redaction(s), ${collapsedLines} repeated line(s) collapsed, UTF-8 size ${beforeBytes} -> ${afterBytes} bytes.`,
    preview,
    withheld,
    sizes: {
      beforeBytes,
      afterBytes,
      deltaBytes,
      savedBytes,
      beforeLines,
      afterLines,
    },
    redactions: {
      total: totalRedactions,
      literals: literalCount,
      tokens: tokenCount,
      byKind,
    },
    collapsing: {
      enabled: collapseRepeatedLines,
      collapsedGroups,
      collapsedLines,
    },
  };
}
