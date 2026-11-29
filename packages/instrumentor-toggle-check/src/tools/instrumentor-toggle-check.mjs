import { FixtureInputError } from '../contract.mjs';
export const description = 'Verify synthetic instrumentor startup narratives across explicit enable, explicit disable and default discovery.';
export const usage = 'Supply instrumentor and startup narratives for enabled, disabled and default modes without telemetry endpoints.';

const ROOT_KEYS = new Set(['schemaVersion', 'instrumentor', 'narratives']);
const NARRATIVE_KEYS = new Set(['id', 'mode', 'discovery', 'startupObservations', 'finalState']);
const DISCOVERY_KEYS = new Set(['enabled', 'discovered']);
const OBSERVATION_KEYS = new Set(['seq', 'phase', 'action']);
const FINAL_STATE_KEYS = new Set(['active', 'exitCode']);
const MODES = new Set(['enabled', 'disabled', 'default']);
const PHASES = new Set(['config', 'discovery', 'init']);
const ACTIONS = new Set([
  'set_enabled',
  'set_disabled',
  'discovered',
  'not_discovered',
  'skipped_disabled',
  'reenabled',
  'initialized',
  'noop'
]);
const FORBIDDEN_ENDPOINT_KEYS = new Set([
  'endpoint',
  'otlpEndpoint',
  'collectorEndpoint',
  'exporterEndpoint',
  'telemetryEndpoint',
  'url'
]);
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_ENDPOINT_KEYS.has(key)) {
      throw new FixtureInputError(`${path}.${key}: telemetry endpoints are not permitted.`);
    }
    if (!allowed.has(key)) {
      throw new FixtureInputError(`${path}.${key}: unexpected field.`);
    }
  }
}

function requireSafeId(value, path) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    throw new FixtureInputError(`${path}: expected a non-empty safe identifier without URLs or paths.`);
  }
  return value;
}

function parseNarrative(raw, index, seenIds) {
  const path = `narratives[${index}]`;
  if (!isPlainObject(raw)) {
    throw new FixtureInputError(`${path}: expected an object.`);
  }
  assertAllowedKeys(raw, NARRATIVE_KEYS, path);
  const id = requireSafeId(raw.id, `${path}.id`);
  if (seenIds.has(id)) {
    throw new FixtureInputError(`${path}.id: duplicate narrative id "${id}".`);
  }
  seenIds.add(id);

  if (typeof raw.mode !== 'string' || !MODES.has(raw.mode)) {
    throw new FixtureInputError(`${path}.mode: expected enabled, disabled or default.`);
  }

  if (!isPlainObject(raw.discovery)) {
    throw new FixtureInputError(`${path}.discovery: expected an object.`);
  }
  assertAllowedKeys(raw.discovery, DISCOVERY_KEYS, `${path}.discovery`);
  if (typeof raw.discovery.enabled !== 'boolean') {
    throw new FixtureInputError(`${path}.discovery.enabled: expected a boolean.`);
  }
  if (typeof raw.discovery.discovered !== 'boolean') {
    throw new FixtureInputError(`${path}.discovery.discovered: expected a boolean.`);
  }
  if (!raw.discovery.enabled && raw.discovery.discovered) {
    throw new FixtureInputError(`${path}.discovery.discovered: cannot be true when discovery.enabled is false.`);
  }

  let startupObservations = null;
  if (raw.startupObservations !== null) {
    if (!Array.isArray(raw.startupObservations) || raw.startupObservations.length > 64) {
      throw new FixtureInputError(`${path}.startupObservations: expected null or an array of up to 64 observations.`);
    }
    startupObservations = raw.startupObservations.map((obs, obsIndex) => {
      const obsPath = `${path}.startupObservations[${obsIndex}]`;
      if (!isPlainObject(obs)) {
        throw new FixtureInputError(`${obsPath}: expected an object.`);
      }
      assertAllowedKeys(obs, OBSERVATION_KEYS, obsPath);
      if (!Number.isInteger(obs.seq) || obs.seq < 1) {
        throw new FixtureInputError(`${obsPath}.seq: expected a positive integer.`);
      }
      if (typeof obs.phase !== 'string' || !PHASES.has(obs.phase)) {
        throw new FixtureInputError(`${obsPath}.phase: expected config, discovery or init.`);
      }
      if (typeof obs.action !== 'string' || !ACTIONS.has(obs.action)) {
        throw new FixtureInputError(`${obsPath}.action: unsupported startup action.`);
      }
      return { seq: obs.seq, phase: obs.phase, action: obs.action };
    });
  }

  let finalState = null;
  if (raw.finalState !== null) {
    if (!isPlainObject(raw.finalState)) {
      throw new FixtureInputError(`${path}.finalState: expected null or an object.`);
    }
    assertAllowedKeys(raw.finalState, FINAL_STATE_KEYS, `${path}.finalState`);
    if (typeof raw.finalState.active !== 'boolean') {
      throw new FixtureInputError(`${path}.finalState.active: expected a boolean.`);
    }
    if (!Number.isInteger(raw.finalState.exitCode) || raw.finalState.exitCode < 0 || raw.finalState.exitCode > 255) {
      throw new FixtureInputError(`${path}.finalState.exitCode: expected an integer exit code between 0 and 255.`);
    }
    finalState = { active: raw.finalState.active, exitCode: raw.finalState.exitCode };
  }

  return {
    id,
    mode: raw.mode,
    discovery: { enabled: raw.discovery.enabled, discovered: raw.discovery.discovered },
    startupObservations,
    finalState
  };
}

export function evaluate(input) {
  if (!isPlainObject(input)) {
    throw new FixtureInputError('input: expected an object.');
  }
  if (input.schemaVersion !== 1) {
    throw new FixtureInputError('schemaVersion: expected 1.');
  }
  assertAllowedKeys(input, ROOT_KEYS, 'input');

  const instrumentor = requireSafeId(input.instrumentor, 'instrumentor');
  if (!Array.isArray(input.narratives) || input.narratives.length === 0 || input.narratives.length > 32) {
    throw new FixtureInputError('narratives: expected 1 to 32 startup narratives.');
  }

  const seenIds = new Set();
  const narratives = input.narratives.map((raw, index) => parseNarrative(raw, index, seenIds));

  const failFindings = [];
  const unknownFindings = [];
  const narrativeSummaries = [];
  const seenModes = new Set();
  let disableDiscoveryEvaluated = false;
  let disableOverridesDiscovery = null;
  let defaultDiscoveryEvaluated = false;

  for (let i = 0; i < narratives.length; i++) {
    const n = narratives[i];
    const basePath = `narratives[${i}]`;
    seenModes.add(n.mode);
    const localFails = [];
    const localUnknowns = [];

    const actions = new Set();
    if (Array.isArray(n.startupObservations)) {
      let prevSeq = 0;
      for (let j = 0; j < n.startupObservations.length; j++) {
        const obs = n.startupObservations[j];
        actions.add(obs.action);
        if (obs.seq <= prevSeq) {
          localFails.push({
            code: 'OBSERVATION_SEQUENCE_INVALID',
            path: `${basePath}.startupObservations[${j}].seq`,
            message: `Narrative "${n.id}" has non-increasing startup observation seq ${obs.seq}.`
          });
        }
        prevSeq = obs.seq;

        if (n.mode === 'disabled' && (obs.action === 'reenabled' || obs.action === 'initialized' || obs.action === 'set_enabled')) {
          localFails.push({
            code: 'INVALID_REENABLE',
            path: `${basePath}.startupObservations[${j}].action`,
            message: `Explicitly disabled instrumentor "${instrumentor}" emitted "${obs.action}" in narrative "${n.id}".`
          });
        }
        if (n.mode === 'enabled' && (obs.action === 'set_disabled' || obs.action === 'skipped_disabled')) {
          localFails.push({
            code: 'ENABLED_TOGGLE_CONFLICT',
            path: `${basePath}.startupObservations[${j}].action`,
            message: `Explicitly enabled narrative "${n.id}" emitted conflicting action "${obs.action}".`
          });
        }
        if (n.mode === 'default' && (obs.action === 'set_enabled' || obs.action === 'set_disabled')) {
          localFails.push({
            code: 'DEFAULT_EXPLICIT_TOGGLE_PRESENT',
            path: `${basePath}.startupObservations[${j}].action`,
            message: `Default narrative "${n.id}" cannot contain explicit toggle action "${obs.action}".`
          });
        }
      }

      if (n.discovery.discovered && actions.has('not_discovered')) {
        localFails.push({
          code: 'DISCOVERY_OBSERVATION_CONFLICT',
          path: `${basePath}.startupObservations`,
          message: `Narrative "${n.id}" recorded not_discovered while discovery.discovered is true.`
        });
      }
      if (!n.discovery.discovered && actions.has('discovered')) {
        localFails.push({
          code: 'DISCOVERY_OBSERVATION_CONFLICT',
          path: `${basePath}.startupObservations`,
          message: `Narrative "${n.id}" recorded discovered while discovery.discovered is false.`
        });
      }
    }

    if (n.finalState !== null) {
      if (n.finalState.exitCode !== 0) {
        localFails.push({
          code: 'STARTUP_EXIT_NONZERO',
          path: `${basePath}.finalState.exitCode`,
          message: `Narrative "${n.id}" exited with code ${n.finalState.exitCode}.`
        });
      }
      if (n.mode === 'disabled' && n.finalState.active) {
        localFails.push({
          code: 'INVALID_REENABLE',
          path: `${basePath}.finalState.active`,
          message: `Explicitly disabled instrumentor "${instrumentor}" ended active in narrative "${n.id}".`
        });
      }
      if (n.mode === 'enabled' && !n.finalState.active) {
        localFails.push({
          code: 'ENABLED_INACTIVE_STATE',
          path: `${basePath}.finalState.active`,
          message: `Explicitly enabled instrumentor "${instrumentor}" remained inactive in narrative "${n.id}".`
        });
      }
      if (n.mode === 'default') {
        const expectedActive = n.discovery.enabled && n.discovery.discovered;
        if (n.finalState.active !== expectedActive) {
          localFails.push({
            code: 'DEFAULT_DISCOVERY_MISMATCH',
            path: `${basePath}.finalState.active`,
            message: `Default narrative "${n.id}" active=${n.finalState.active} disagrees with discovery=${expectedActive}.`
          });
        }
      }
    }

    if (n.mode === 'default' && !(n.discovery.enabled && n.discovery.discovered) && (actions.has('initialized') || actions.has('reenabled'))) {
      localFails.push({
        code: 'DEFAULT_UNEXPECTED_INIT',
        path: `${basePath}.startupObservations`,
        message: `Default narrative "${n.id}" initialized without automatic discovery.`
      });
    }

    if (n.startupObservations === null || n.startupObservations.length === 0) {
      localUnknowns.push({
        code: 'MISSING_STARTUP_OBSERVATIONS',
        path: `${basePath}.startupObservations`,
        message: `Narrative "${n.id}" is missing startup observations.`
      });
    } else {
      let complete = true;
      if (n.mode === 'enabled') {
        complete = actions.has('set_enabled') && actions.has('initialized');
      } else if (n.mode === 'disabled') {
        complete = actions.has('set_disabled') && (!n.discovery.discovered || (actions.has('discovered') && actions.has('skipped_disabled')));
      } else if (n.mode === 'default') {
        if (n.discovery.enabled && n.discovery.discovered) {
          complete = actions.has('discovered') && actions.has('initialized');
        } else if (n.discovery.enabled && !n.discovery.discovered) {
          complete = actions.has('not_discovered');
        }
      }
      if (!complete && localFails.length === 0) {
        localUnknowns.push({
          code: 'MISSING_STARTUP_OBSERVATIONS',
          path: `${basePath}.startupObservations`,
          message: `Narrative "${n.id}" lacks complete startup phase observations for mode "${n.mode}".`
        });
      }
    }

    if (n.finalState === null) {
      localUnknowns.push({
        code: 'MISSING_FINAL_STATE',
        path: `${basePath}.finalState`,
        message: `Narrative "${n.id}" is missing finalState observations.`
      });
    }

    const verdict = localFails.length > 0 ? 'fail' : localUnknowns.length > 0 ? 'unknown' : 'pass';
    if (n.mode === 'disabled' && n.discovery.enabled && n.discovery.discovered) {
      disableDiscoveryEvaluated = true;
      if (verdict === 'fail') {
        disableOverridesDiscovery = false;
      } else if (verdict === 'pass' && disableOverridesDiscovery !== false) {
        disableOverridesDiscovery = true;
      }
    }
    if (n.mode === 'default' && n.discovery.enabled) {
      defaultDiscoveryEvaluated = true;
    }

    failFindings.push(...localFails);
    unknownFindings.push(...localUnknowns);
    narrativeSummaries.push({
      id: n.id,
      mode: n.mode,
      discoveryEnabled: n.discovery.enabled,
      discovered: n.discovery.discovered,
      observationCount: n.startupObservations ? n.startupObservations.length : 0,
      active: n.finalState ? n.finalState.active : null,
      exitCode: n.finalState ? n.finalState.exitCode : null,
      verdict
    });
  }

  for (const requiredMode of ['enabled', 'disabled', 'default']) {
    if (!seenModes.has(requiredMode)) {
      unknownFindings.push({
        code: 'MISSING_MODE_NARRATIVE',
        path: 'narratives',
        message: `No "${requiredMode}" startup narrative was supplied.`
      });
    }
  }

  if (seenModes.has('disabled') && !disableDiscoveryEvaluated) {
    unknownFindings.push({
      code: 'MISSING_DISCOVERY_OBSERVATION',
      path: 'narratives',
      message: 'Disabled mode lacked an automatic-discovery narrative to prove disable overrides discovery.'
    });
  }
  if (seenModes.has('default') && !defaultDiscoveryEvaluated) {
    unknownFindings.push({
      code: 'MISSING_DISCOVERY_OBSERVATION',
      path: 'narratives',
      message: 'Default mode lacked an automatic-discovery narrative.'
    });
  }

  const findings = [...failFindings, ...unknownFindings];
  const status = failFindings.length > 0 ? 'fail' : unknownFindings.length > 0 ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      instrumentor,
      modesPresent: ['enabled', 'disabled', 'default'].filter((m) => seenModes.has(m)),
      disableOverridesDiscovery,
      narratives: narrativeSummaries
    }
  };
}
