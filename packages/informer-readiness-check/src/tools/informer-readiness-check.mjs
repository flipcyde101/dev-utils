import { FixtureInputError } from '../contract.mjs';
export const description = 'Compare informer registration, per-informer sync and collector readiness events for early readiness, reported timeout and normal startup.';
export const usage = 'Supply scopeId, expectedInformers and a bounded events list (registered, synced, ready, timeout) with integer timestampMs.';

// The event bound matches replaybound's per-scenario limit (64 events) so a
// capture window can be handed to its lifecycle replay without truncation.
const MAX_EVENTS = 64;
const MAX_INFORMERS = 16;
const ROOT_KEYS = new Set(['schemaVersion', 'scopeId', 'expectedInformers', 'events']);
const EVENT_KEYS = new Set(['id', 'scopeId', 'type', 'informerId', 'timestampMs']);
const EVENT_TYPES = new Set(['registered', 'synced', 'ready', 'timeout']);
const SAFE_TOKEN = /^[A-Za-z0-9._:-]{1,128}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new FixtureInputError(`${path}.${key}: unexpected field.`);
  }
}

function requireToken(value, path) {
  if (typeof value !== 'string' || !SAFE_TOKEN.test(value)) {
    throw new FixtureInputError(`${path}: expected a non-empty safe identifier token.`);
  }
  return value;
}

// Maps in-scope startup events onto replaybound's lifecycle vocabulary:
// first registration is START, reported readiness is COMPLETED and a
// reported timeout is STOP. Sync events are not lifecycle boundaries.
export function toReplayboundEvents(scopeId, orderedEvents) {
  const out = [];
  let started = false;
  for (const event of orderedEvents) {
    if (event.type === 'registered' && !started) {
      started = true;
      out.push({ name: 'START', runId: scopeId });
    } else if (started && event.type === 'ready') {
      out.push({ name: 'COMPLETED', runId: scopeId });
    } else if (started && event.type === 'timeout') {
      out.push({ name: 'STOP', runId: scopeId });
    }
  }
  return out;
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('input: expected an object.');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion: expected 1.');
  assertAllowedKeys(input, ROOT_KEYS, 'input');
  const scopeId = requireToken(input.scopeId, 'scopeId');

  if (!Array.isArray(input.expectedInformers) || input.expectedInformers.length === 0 ||
      input.expectedInformers.length > MAX_INFORMERS) {
    throw new FixtureInputError(`expectedInformers: expected 1 to ${MAX_INFORMERS} informer ids.`);
  }
  const expected = input.expectedInformers.map((id, i) => requireToken(id, `expectedInformers[${i}]`));
  if (new Set(expected).size !== expected.length) {
    throw new FixtureInputError('expectedInformers: duplicate informer id.');
  }
  const expectedSet = new Set(expected);

  if (!Array.isArray(input.events) || input.events.length === 0 || input.events.length > MAX_EVENTS) {
    throw new FixtureInputError(`events: expected 1 to ${MAX_EVENTS} events.`);
  }
  const seenIds = new Set();
  const events = input.events.map((event, index) => {
    const path = `events[${index}]`;
    if (!isPlainObject(event)) throw new FixtureInputError(`${path}: expected an object.`);
    assertAllowedKeys(event, EVENT_KEYS, path);
    const id = requireToken(event.id, `${path}.id`);
    if (seenIds.has(id)) throw new FixtureInputError(`${path}.id: duplicate event id.`);
    seenIds.add(id);
    const eventScope = requireToken(event.scopeId, `${path}.scopeId`);
    if (typeof event.type !== 'string' || !EVENT_TYPES.has(event.type)) {
      throw new FixtureInputError(`${path}.type: expected registered, synced, ready or timeout.`);
    }
    let informerId = null;
    if (event.type === 'registered' || event.type === 'synced') {
      informerId = requireToken(event.informerId, `${path}.informerId`);
    } else if (event.informerId !== undefined) {
      throw new FixtureInputError(`${path}.informerId: not allowed on ${event.type} events.`);
    }
    if (!Number.isSafeInteger(event.timestampMs) || event.timestampMs < 0) {
      throw new FixtureInputError(`${path}.timestampMs: expected a non-negative integer.`);
    }
    return { index, id, scopeId: eventScope, type: event.type, informerId, timestampMs: event.timestampMs };
  });

  const inScope = events.filter((event) => event.scopeId === scopeId);
  const ignoredForeignScopeEvents = events.length - inScope.length;
  const failFindings = [];
  const unknownFindings = [];

  let previous = null;
  for (const event of inScope) {
    if (previous && event.timestampMs < previous.timestampMs) {
      failFindings.push({
        code: 'EVENT_TIMESTAMP_ORDER',
        path: `events[${event.index}].timestampMs`,
        message: `Event "${event.id}" is captured after a later timestamp; evaluation uses timestamp order.`
      });
    }
    previous = event;
  }
  const ordered = inScope.slice().sort((a, b) => a.timestampMs - b.timestampMs || a.index - b.index);

  const state = new Map(expected.map((id) => [id, { registeredAtMs: null, syncedAtMs: null }]));
  let ready = null;
  let timeout = null;
  let readySnapshot = null;
  let timeoutSnapshot = null;

  const pendingNow = () => expected.filter((id) => state.get(id).syncedAtMs === null);

  for (const event of ordered) {
    if (event.type === 'registered' || event.type === 'synced') {
      if (!expectedSet.has(event.informerId)) {
        failFindings.push({
          code: 'UNEXPECTED_INFORMER',
          path: `events[${event.index}].informerId`,
          message: `Informer "${scopeId}/${event.informerId}" is not in expectedInformers.`
        });
        continue;
      }
      const entry = state.get(event.informerId);
      if (event.type === 'registered') {
        if (entry.registeredAtMs !== null) {
          failFindings.push({
            code: 'DUPLICATE_REGISTRATION',
            path: `events[${event.index}]`,
            message: `Informer "${scopeId}/${event.informerId}" registered more than once.`
          });
        } else {
          entry.registeredAtMs = event.timestampMs;
        }
      } else if (entry.registeredAtMs === null) {
        failFindings.push({
          code: 'SYNC_WITHOUT_REGISTRATION',
          path: `events[${event.index}]`,
          message: `Informer "${scopeId}/${event.informerId}" synced before any registration.`
        });
      } else if (entry.syncedAtMs === null) {
        entry.syncedAtMs = event.timestampMs;
      }
    } else if (event.type === 'ready') {
      if (ready) {
        failFindings.push({
          code: 'DUPLICATE_TERMINAL_EVENT',
          path: `events[${event.index}]`,
          message: 'More than one ready event was reported for this scope.'
        });
      } else {
        ready = event;
        readySnapshot = pendingNow();
      }
    } else if (timeout) {
      failFindings.push({
        code: 'DUPLICATE_TERMINAL_EVENT',
        path: `events[${event.index}]`,
        message: 'More than one timeout event was reported for this scope.'
      });
    } else {
      timeout = event;
      timeoutSnapshot = pendingNow();
    }
  }

  let outcome = 'unknown';
  if (inScope.length === 0) {
    unknownFindings.push({
      code: 'MISSING_SCOPE_EVENTS',
      path: 'events',
      message: `No events were captured for scope "${scopeId}".`
    });
  } else if (ready && timeout) {
    outcome = 'conflicting_terminal_events';
    failFindings.push({
      code: 'CONFLICTING_TERMINAL_EVENTS',
      path: `events[${timeout.index}]`,
      message: 'Both ready and timeout were reported for the same scope.'
    });
  } else if (ready) {
    if (readySnapshot.length > 0) {
      outcome = 'early_ready';
      for (const id of readySnapshot) {
        const entry = state.get(id);
        const reason = entry.registeredAtMs === null || entry.registeredAtMs > ready.timestampMs
          ? 'not registered'
          : 'not synced';
        failFindings.push({
          code: 'EARLY_READY',
          path: `events[${ready.index}]`,
          message: `Ready reported at ${ready.timestampMs}ms while "${scopeId}/${id}" was ${reason}.`
        });
      }
    } else {
      outcome = 'normal_startup';
    }
  } else if (timeout) {
    if (timeoutSnapshot.length > 0) {
      outcome = 'reported_timeout';
    } else {
      outcome = 'timeout_despite_sync';
      failFindings.push({
        code: 'TIMEOUT_DESPITE_SYNC',
        path: `events[${timeout.index}]`,
        message: 'Timeout was reported although every expected informer had already synced.'
      });
    }
  } else {
    unknownFindings.push({
      code: 'MISSING_TERMINAL_EVENT',
      path: 'events',
      message: 'Neither a ready nor a timeout event was captured.'
    });
  }

  const terminal = ready || timeout;
  const pendingAtTerminal = (ready ? readySnapshot : timeout ? timeoutSnapshot : []).map((id) => `${scopeId}/${id}`);
  const status = failFindings.length > 0 ? 'fail' : unknownFindings.length > 0 ? 'unknown' : 'pass';

  return {
    status,
    findings: [...failFindings, ...unknownFindings],
    details: {
      scopeId,
      outcome,
      informers: expected.map((id) => ({
        scopedId: `${scopeId}/${id}`,
        registeredAtMs: state.get(id).registeredAtMs,
        syncedAtMs: state.get(id).syncedAtMs
      })),
      terminal: terminal ? { type: terminal.type, eventId: terminal.id, timestampMs: terminal.timestampMs } : null,
      pendingAtTerminal,
      eventSummary: { total: events.length, inScope: inScope.length, ignoredForeignScopeEvents },
      replayboundLifecycle: toReplayboundEvents(scopeId, ordered)
    }
  };
}
