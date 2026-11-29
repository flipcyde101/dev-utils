import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const EXTENSION_MIME_MAP = new Map([
  ['.pdf', ['application/pdf']],
  ['.json', ['application/json']],
  ['.csv', ['text/csv', 'application/csv']],
  ['.txt', ['text/plain']],
  ['.md', ['text/markdown', 'text/plain']],
  ['.html', ['text/html']],
  ['.xml', ['application/xml', 'text/xml']],
  ['.png', ['image/png']],
  ['.jpg', ['image/jpeg']],
  ['.jpeg', ['image/jpeg']],
  ['.svg', ['image/svg+xml']],
  ['.zip', ['application/zip', 'application/x-zip-compressed']],
  ['.xlsx', ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']],
  ['.docx', ['application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
]);

function extractExtension(filename) {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot).toLowerCase();
}

function normalizeExtensionRule(ext, label) {
  const text = requireText(ext, label, 64).trim().toLowerCase();
  if (!text || text === '.') throw new InputError(`${label} must name a file extension.`);
  return text.startsWith('.') ? text : `.${text}`;
}

function normalizeOptionalNonNegativeInt(value, label) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new InputError(`${label} must be a non-negative integer when supplied.`);
  }
  return value;
}

function assessMime(extension, rawMediaType) {
  if (rawMediaType === undefined || rawMediaType === null || rawMediaType.trim() === '') {
    return {
      status: 'absent',
      verifiedFromBytes: false,
      mediaType: null,
      expectedMediaTypes: EXTENSION_MIME_MAP.get(extension) ?? [],
      detail: 'No mediaType metadata supplied; content bytes were not inspected.',
    };
  }

  const normalizedMime = rawMediaType.split(';')[0].trim().toLowerCase();
  const expected = EXTENSION_MIME_MAP.get(extension);

  if (normalizedMime === 'application/octet-stream') {
    return {
      status: 'generic-unverified',
      verifiedFromBytes: false,
      mediaType: normalizedMime,
      expectedMediaTypes: expected ?? [],
      detail: 'Generic application/octet-stream metadata does not confirm file format; content bytes were not inspected.',
    };
  }

  if (!expected) {
    return {
      status: 'unmapped-unverified',
      verifiedFromBytes: false,
      mediaType: normalizedMime,
      expectedMediaTypes: [],
      detail: `Declared mediaType '${normalizedMime}' cannot be cross-checked against extension '${extension || '(none)'}' from metadata alone.`,
    };
  }

  if (expected.includes(normalizedMime)) {
    return {
      status: 'plausible-unverified',
      verifiedFromBytes: false,
      mediaType: normalizedMime,
      expectedMediaTypes: expected,
      detail: `Declared mediaType '${normalizedMime}' is plausible for '${extension}', but unverified because file bytes were not inspected.`,
    };
  }

  return {
    status: 'mismatch',
    verifiedFromBytes: false,
    mediaType: normalizedMime,
    expectedMediaTypes: expected,
    detail: `Declared mediaType '${normalizedMime}' conflicts with extension '${extension}' (expected ${expected.join(' or ')}).`,
  };
}

export function analyze(input) {
  requireRecord(input);
  const rawRules = requireRecord(input.rules, 'rules');

  const exactCount = normalizeOptionalNonNegativeInt(rawRules.count, 'rules.count');
  const minCount = normalizeOptionalNonNegativeInt(rawRules.minCount, 'rules.minCount');
  const maxBytes = normalizeOptionalNonNegativeInt(rawRules.maxBytes, 'rules.maxBytes');

  const allowedExtensions = rawRules.extensions === undefined || rawRules.extensions === null
    ? null
    : requireArray(rawRules.extensions, 'rules.extensions', 256).map((e, i) => normalizeExtensionRule(e, `rules.extensions[${i}]`));

  const requiredNames = rawRules.requiredNames === undefined || rawRules.requiredNames === null
    ? []
    : requireArray(rawRules.requiredNames, 'rules.requiredNames', 512).map((n, i) => {
      const text = requireText(n, `rules.requiredNames[${i}]`, 512).trim();
      if (!text) throw new InputError(`rules.requiredNames[${i}] must not be empty.`);
      return text;
    });

  const rawAttachments = requireArray(input.attachments, 'attachments', 2048);
  const attachments = rawAttachments.map((item, idx) => {
    const rec = requireRecord(item, `attachments[${idx}]`);
    const name = requireText(rec.name, `attachments[${idx}].name`, 512).trim();
    if (!name) throw new InputError(`attachments[${idx}].name must not be empty.`);
    if (!Number.isInteger(rec.size) || rec.size < 0) {
      throw new InputError(`attachments[${idx}].size must be a non-negative integer.`);
    }
    const mediaType = rec.mediaType === undefined || rec.mediaType === null
      ? null
      : requireText(rec.mediaType, `attachments[${idx}].mediaType`, 256);
    const extension = extractExtension(name);
    const mimeEvidence = assessMime(extension, mediaType);
    return { name, size: rec.size, mediaType, extension, mimeEvidence };
  });

  const failures = [];

  if (exactCount !== null && attachments.length !== exactCount) {
    failures.push({
      kind: 'count-mismatch',
      expectedCount: exactCount,
      actualCount: attachments.length,
      detail: `Expected exactly ${exactCount} attachment(s), received ${attachments.length}.`,
    });
  }

  if (minCount !== null && attachments.length < minCount) {
    failures.push({
      kind: 'min-count-shortfall',
      minCount,
      actualCount: attachments.length,
      detail: `Expected at least ${minCount} attachment(s), received ${attachments.length}.`,
    });
  }

  const seenNames = new Map();
  for (const att of attachments) {
    seenNames.set(att.name, (seenNames.get(att.name) ?? 0) + 1);
  }
  for (const [name, count] of seenNames.entries()) {
    if (count > 1) {
      failures.push({
        kind: 'duplicate-attachment-name',
        name,
        occurrences: count,
        detail: `Attachment '${name}' appears ${count} times.`,
      });
    }
  }

  for (const requiredName of requiredNames) {
    if (!seenNames.has(requiredName)) {
      const caseMatch = attachments.find(att => att.name.toLowerCase() === requiredName.toLowerCase())?.name ?? null;
      failures.push({
        kind: 'missing-required-name',
        requiredName,
        caseVariantPresent: caseMatch,
        detail: caseMatch
          ? `Required attachment '${requiredName}' is missing (found case-different '${caseMatch}').`
          : `Required attachment '${requiredName}' is missing.`,
      });
    }
  }

  const allowedSet = allowedExtensions ? new Set(allowedExtensions) : null;
  for (const att of attachments) {
    if (maxBytes !== null && att.size > maxBytes) {
      failures.push({
        kind: 'oversized-file',
        name: att.name,
        size: att.size,
        maxBytes,
        excessBytes: att.size - maxBytes,
        detail: `Attachment '${att.name}' (${att.size} bytes) exceeds maxBytes (${maxBytes} bytes) by ${att.size - maxBytes} bytes.`,
      });
    }

    if (allowedSet && !allowedSet.has(att.extension)) {
      failures.push({
        kind: 'disallowed-extension',
        name: att.name,
        extension: att.extension || null,
        allowedExtensions,
        detail: `Attachment '${att.name}' has extension '${att.extension || '(none)'}', allowed: ${allowedExtensions.join(', ')}.`,
      });
    }

    if (att.mimeEvidence.status === 'mismatch') {
      failures.push({
        kind: 'media-type-mismatch',
        name: att.name,
        extension: att.extension,
        mediaType: att.mimeEvidence.mediaType,
        expectedMediaTypes: att.mimeEvidence.expectedMediaTypes,
        detail: att.mimeEvidence.detail,
      });
    }
  }

  const passed = failures.length === 0;

  return {
    summary: passed
      ? `Checked ${attachments.length} attachment(s): metadata rules satisfied (MIME evidence remains metadata-only and unverified from bytes).`
      : `Checked ${attachments.length} attachment(s): ${failures.length} metadata requirement failure(s) found.`,
    passed,
    counts: {
      attachments: attachments.length,
      failures: failures.length,
      plausibleUnverifiedMime: attachments.filter(a => a.mimeEvidence.status === 'plausible-unverified').length,
    },
    failures,
    attachments,
  };
}
