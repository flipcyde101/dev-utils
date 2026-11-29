import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const EXPLICIT_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|z|([+-])(\d{2}):?(\d{2}))$/;
const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?$/;

function validateCalendar(year, month, day, hour, minute, second) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

function parseMillisFraction(frac) {
  if (!frac) return 0;
  return Number(frac.slice(0, 3).padEnd(3, '0'));
}

function parseTimestamp(at, label) {
  const trimmed = at.trim();
  const explicitMatch = EXPLICIT_ISO_RE.exec(trimmed);
  if (explicitMatch) {
    const year = Number(explicitMatch[1]);
    const month = Number(explicitMatch[2]);
    const day = Number(explicitMatch[3]);
    const hour = Number(explicitMatch[4]);
    const minute = Number(explicitMatch[5]);
    const second = explicitMatch[6] === undefined ? 0 : Number(explicitMatch[6]);
    const ms = parseMillisFraction(explicitMatch[7]);
    const baseUtcMs = validateCalendar(year, month, day, hour, minute, second);
    if (baseUtcMs === null) {
      throw new InputError(`${label} '${at}' contains an invalid calendar date or time.`);
    }

    const zoneToken = explicitMatch[8];
    let zoneOffsetMinutes = 0;
    if (zoneToken !== 'Z' && zoneToken !== 'z') {
      const sign = explicitMatch[9] === '-' ? -1 : 1;
      const offHours = Number(explicitMatch[10]);
      const offMinutes = Number(explicitMatch[11]);
      if (offHours > 23 || offMinutes > 59) {
        throw new InputError(`${label} '${at}' contains an invalid UTC offset.`);
      }
      zoneOffsetMinutes = sign * (offHours * 60 + offMinutes);
    }

    const rawEpochMs = baseUtcMs + ms - zoneOffsetMinutes * 60_000;
    return { kind: 'explicit', rawEpochMs, zoneOffsetMinutes };
  }

  const localMatch = LOCAL_DATETIME_RE.exec(trimmed);
  if (localMatch) {
    const year = Number(localMatch[1]);
    const month = Number(localMatch[2]);
    const day = Number(localMatch[3]);
    const hour = localMatch[4] === undefined ? 0 : Number(localMatch[4]);
    const minute = localMatch[5] === undefined ? 0 : Number(localMatch[5]);
    const second = localMatch[6] === undefined ? 0 : Number(localMatch[6]);
    if (validateCalendar(year, month, day, hour, minute, second) === null) {
      throw new InputError(`${label} '${at}' contains an invalid local date or time.`);
    }
    return {
      kind: 'ambiguous',
      reason: localMatch[4] === undefined ? 'date-only-without-timezone' : 'local-time-without-timezone',
    };
  }

  throw new InputError(`${label} '${at}' is not a valid ISO-8601 timestamp.`);
}

export function analyze(input) {
  requireRecord(input);
  const rawEvents = requireArray(input.events, 'events', 10_000);
  const seenIds = new Set();

  const aligned = [];
  const ambiguous = [];

  for (let i = 0; i < rawEvents.length; i += 1) {
    const item = requireRecord(rawEvents[i], `events[${i}]`);
    const id = requireText(item.id, `events[${i}].id`, 256);
    if (!id.trim()) throw new InputError(`events[${i}].id must not be empty.`);
    if (seenIds.has(id)) throw new InputError(`Duplicate event id '${id}'.`);
    seenIds.add(id);

    const at = requireText(item.at, `events[${i}].at`, 128);
    const hasOffsetSeconds = item.offsetSeconds !== undefined;
    let offsetSeconds = 0;
    if (hasOffsetSeconds) {
      if (typeof item.offsetSeconds !== 'number' || !Number.isFinite(item.offsetSeconds)) {
        throw new InputError(`events[${i}].offsetSeconds must be a finite number when supplied.`);
      }
      offsetSeconds = item.offsetSeconds;
    }

    const parsed = parseTimestamp(at, `events[${i}].at`);
    if (parsed.kind === 'ambiguous') {
      ambiguous.push({
        id,
        at,
        offsetSeconds: hasOffsetSeconds ? offsetSeconds : null,
        clockCorrectionProvided: hasOffsetSeconds,
        reason: parsed.reason,
      });
      continue;
    }

    const alignedEpochMs = Math.round(parsed.rawEpochMs + offsetSeconds * 1000);
    aligned.push({
      id,
      at,
      offsetSeconds,
      clockCorrectionProvided: hasOffsetSeconds,
      alignedEpochMs,
      alignedUtc: new Date(alignedEpochMs).toISOString(),
      inputIndex: i,
    });
  }

  aligned.sort((a, b) => a.alignedEpochMs - b.alignedEpochMs || a.inputIndex - b.inputIndex);

  const timeline = aligned.map(({ inputIndex, ...rest }) => rest);

  return {
    summary: `Aligned ${timeline.length} timestamped event(s) in UTC order; ${ambiguous.length} local timestamp(s) kept separate as ambiguous.`,
    counts: {
      total: rawEvents.length,
      aligned: timeline.length,
      ambiguous: ambiguous.length,
    },
    timeline,
    ambiguous,
  };
}
