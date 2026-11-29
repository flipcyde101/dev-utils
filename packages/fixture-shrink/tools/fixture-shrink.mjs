import { isDeepStrictEqual } from 'node:util';
import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

function normalizeIdValue(value, label) {
  if (typeof value === 'string') {
    if (!value) throw new InputError(`${label} must not be an empty string.`);
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  throw new InputError(`${label} must be a non-empty string or finite number.`);
}

function collectAncestorClosure(seedIds, byId, parentField) {
  const kept = new Set();
  const missingParentIds = new Set();
  const queue = [...seedIds];

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (kept.has(currentId)) continue;
    const entry = byId.get(currentId);
    if (!entry) continue;
    kept.add(currentId);

    const rawParent = entry.row[parentField];
    if (rawParent === undefined || rawParent === null || rawParent === '') continue;
    const parentId = normalizeIdValue(rawParent, `rows[${entry.index}].${parentField}`);
    if (!byId.has(parentId)) {
      missingParentIds.add(parentId);
    } else if (!kept.has(parentId)) {
      queue.push(parentId);
    }
  }

  return { kept, missingParentIds: [...missingParentIds] };
}

export function analyze(input) {
  requireRecord(input);
  const rawRows = requireArray(input.rows, 'rows', 10_000);
  const target = requireRecord(input.target, 'target');
  const targetField = requireText(target.field, 'target.field', 256).trim();
  if (!targetField) throw new InputError('target.field must not be empty.');
  if (!Object.hasOwn(target, 'value') || target.value === undefined) {
    throw new InputError('target.value must be explicitly supplied.');
  }
  const targetValue = target.value;

  const idField = input.idField === undefined
    ? 'id'
    : requireText(input.idField, 'idField', 256).trim();
  const parentField = input.parentField === undefined
    ? 'parentId'
    : requireText(input.parentField, 'parentField', 256).trim();
  if (!idField || !parentField) {
    throw new InputError('idField and parentField must not be empty.');
  }

  const requiredIds = input.requiredIds === undefined
    ? []
    : requireArray(input.requiredIds, 'requiredIds', 2048).map((item, idx) =>
      normalizeIdValue(item, `requiredIds[${idx}]`));

  const byId = new Map();
  const indexedRows = rawRows.map((raw, index) => {
    const row = requireRecord(raw, `rows[${index}]`);
    if (!Object.hasOwn(row, idField)) {
      throw new InputError(`rows[${index}] is missing idField '${idField}'.`);
    }
    const id = normalizeIdValue(row[idField], `rows[${index}].${idField}`);
    if (byId.has(id)) {
      throw new InputError(`Duplicate row id '${id}' in rows.`);
    }
    if (Object.hasOwn(row, parentField) && row[parentField] !== undefined && row[parentField] !== null && row[parentField] !== '') {
      normalizeIdValue(row[parentField], `rows[${index}].${parentField}`);
    }
    const wrapped = { id, index, row };
    byId.set(id, wrapped);
    return wrapped;
  });

  const missingRequiredIds = [...new Set(requiredIds.filter(reqId => !byId.has(reqId)))];

  const matchingCandidates = indexedRows.filter(entry =>
    Object.hasOwn(entry.row, targetField) && isDeepStrictEqual(entry.row[targetField], targetValue));

  if (matchingCandidates.length === 0) {
    return {
      summary: `Inconclusive fixture shrink: target ${targetField}=${JSON.stringify(targetValue)} is absent across ${indexedRows.length} row(s); no proof claimed.`,
      verdict: 'inconclusive',
      status: 'inconclusive',
      targetFound: false,
      assertionPreserved: false,
      selectedTargetId: null,
      counts: {
        original: indexedRows.length,
        kept: 0,
        dropped: 0,
      },
      keptIds: [],
      droppedIds: [],
      keptRows: [],
      missingRequiredIds,
      missingParentIds: [],
    };
  }

  const presentRequiredIds = requiredIds.filter(reqId => byId.has(reqId));
  let bestChoice = null;

  for (const candidate of matchingCandidates) {
    const closure = collectAncestorClosure([candidate.id, ...presentRequiredIds], byId, parentField);
    if (
      bestChoice === null ||
      closure.missingParentIds.length < bestChoice.missingParentIds.length ||
      (closure.missingParentIds.length === bestChoice.missingParentIds.length && closure.kept.size < bestChoice.kept.size)
    ) {
      bestChoice = { candidate, ...closure };
    }
  }

  if (missingRequiredIds.length > 0 || bestChoice.missingParentIds.length > 0) {
    return {
      summary: `Inconclusive fixture shrink: missing required ID(s) or parent link(s) prevent a complete minimal fixture.`,
      verdict: 'inconclusive',
      status: 'inconclusive',
      targetFound: true,
      assertionPreserved: false,
      selectedTargetId: bestChoice.candidate.id,
      counts: {
        original: indexedRows.length,
        kept: 0,
        dropped: 0,
      },
      keptIds: [],
      droppedIds: [],
      keptRows: [],
      missingRequiredIds,
      missingParentIds: bestChoice.missingParentIds,
    };
  }

  const keptEntries = indexedRows.filter(entry => bestChoice.kept.has(entry.id));
  const droppedEntries = indexedRows.filter(entry => !bestChoice.kept.has(entry.id));
  const keptRows = keptEntries.map(entry => entry.row);
  const assertionPreserved = keptRows.some(row =>
    Object.hasOwn(row, targetField) && isDeepStrictEqual(row[targetField], targetValue));

  return {
    summary: `Shrank fixture from ${indexedRows.length} to ${keptRows.length} row(s) (dropped ${droppedEntries.length}), preserving ${targetField}=${JSON.stringify(targetValue)}, required controls, and parent chain.`,
    verdict: 'shrunk',
    status: 'shrunk',
    targetFound: true,
    assertionPreserved,
    selectedTargetId: bestChoice.candidate.id,
    counts: {
      original: indexedRows.length,
      kept: keptRows.length,
      dropped: droppedEntries.length,
    },
    keptIds: keptEntries.map(entry => entry.id),
    droppedIds: droppedEntries.map(entry => entry.id),
    keptRows,
    missingRequiredIds: [],
    missingParentIds: [],
  };
}
