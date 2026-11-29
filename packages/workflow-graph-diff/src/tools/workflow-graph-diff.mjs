import { FixtureInputError } from '../contract.mjs';
export const description =
  'Diff two sanitized n8n graph records by node id, typed port, output index and connection, separating display and runtime metadata drift from behavior.';

export const usage =
  'Supply schemaVersion 1 JSON with before and after graphs {nodes, connections, partial?} and optional requiredRoutes; credentials and parameter values are rejected.';

// Stated rules:
// 1. Identity is the node id. Display fields (name, position) never decide the
//    status and are reported by node id and field only, without their values.
// 2. Runtime metadata (retryOnFail, maxTries, waitBetweenTries,
//    alwaysOutputData) is reported separately and never decides the status.
// 3. Behavior (type, typeVersion, disabled, onError, continueOnFail,
//    executeOnce, fanOutOrdered) and every route decide the status.
// 4. Connection list order is ignored. Order inside one fan-out (same source,
//    port type and output index) is compared only when the source node declares
//    fanOutOrdered, because only then does behavior depend on it.
// 5. A graph marked partial cannot prove an absence, so absences stay unknown.
const LABEL_RULE =
  'Display fields (name, position) and runtime metadata (retryOnFail, maxTries, waitBetweenTries, alwaysOutputData) are reported apart from behavior and never change the status; display values are not echoed.';

const TOP_KEYS = new Set(['schemaVersion', 'before', 'after', 'requiredRoutes']);
const GRAPH_KEYS = new Set(['partial', 'nodes', 'connections']);
const NODE_KEYS = new Set([
  'id', 'type', 'typeVersion',
  'disabled', 'onError', 'continueOnFail', 'executeOnce', 'fanOutOrdered',
  'name', 'position',
  'retryOnFail', 'maxTries', 'waitBetweenTries', 'alwaysOutputData'
]);
const VALUE_BEARING_KEYS = new Set([
  'credentials', 'parameters', 'webhookId', 'pinData', 'staticData', 'authentication', 'secrets', 'values'
]);
const CONNECTION_KEYS = new Set(['from', 'to', 'type', 'outputIndex', 'inputIndex']);
const ROUTE_KEYS = new Set(['from', 'to', 'type', 'outputIndex', 'inputIndex']);
const BEHAVIOR_FIELDS = ['disabled', 'onError', 'continueOnFail', 'executeOnce', 'fanOutOrdered'];
const DISPLAY_FIELDS = ['name', 'position'];
const METADATA_FIELDS = ['retryOnFail', 'maxTries', 'waitBetweenTries', 'alwaysOutputData'];
const ON_ERROR = new Set(['stopWorkflow', 'continueRegularOutput', 'continueErrorOutput']);

const MAX_NODES = 256;
const MAX_CONNECTIONS = 1024;
const MAX_ROUTES = 64;
const MAX_PORT_INDEX = 31;
const SAFE_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const TYPE_RE = /^[A-Za-z0-9_.-]{1,96}$/;
const PORT_TYPE_RE = /^[a-z][A-Za-z_]{0,31}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, label, valueBearing = false) {
  for (const key of Object.keys(obj)) {
    if (valueBearing && VALUE_BEARING_KEYS.has(key)) {
      throw new FixtureInputError(`${label} must not carry credentials or parameter values.`);
    }
    if (!allowed.has(key)) throw new FixtureInputError(`Unsupported field in ${label}.`);
  }
}

function safeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value) || value.includes('..') || value.includes('://')) {
    throw new FixtureInputError(`${label} must be a safe identifier string.`);
  }
  return value;
}

function portIndex(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_PORT_INDEX) {
    throw new FixtureInputError(`${label} must be an integer between 0 and ${MAX_PORT_INDEX}.`);
  }
  return value;
}

function portType(value, label) {
  if (value === undefined) return 'main';
  if (typeof value !== 'string' || !PORT_TYPE_RE.test(value)) throw new FixtureInputError(`${label} must be a port type name.`);
  return value;
}

function optionalBoolean(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new FixtureInputError(`${label} must be a boolean.`);
  return value;
}

function parseNode(raw, label) {
  if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
  assertAllowedKeys(raw, NODE_KEYS, label, true);
  const node = { id: safeId(raw.id, `${label}.id`) };
  if (typeof raw.type !== 'string' || !TYPE_RE.test(raw.type)) throw new FixtureInputError(`${label}.type must be a node type name.`);
  node.type = raw.type;
  if (typeof raw.typeVersion !== 'number' || !Number.isFinite(raw.typeVersion) || raw.typeVersion < 0 || raw.typeVersion > 1000) {
    throw new FixtureInputError(`${label}.typeVersion must be a number between 0 and 1000.`);
  }
  node.typeVersion = raw.typeVersion;
  for (const field of ['disabled', 'continueOnFail', 'executeOnce', 'fanOutOrdered', 'retryOnFail', 'alwaysOutputData']) {
    node[field] = optionalBoolean(raw[field], `${label}.${field}`);
  }
  if (raw.onError !== undefined) {
    if (!ON_ERROR.has(raw.onError)) throw new FixtureInputError(`${label}.onError must be stopWorkflow, continueRegularOutput or continueErrorOutput.`);
    node.onError = raw.onError;
  }
  if (raw.name !== undefined) {
    // eslint-disable-next-line no-control-regex
    if (typeof raw.name !== 'string' || raw.name.length > 64 || /[\u0000-\u001f\u007f]/.test(raw.name)) {
      throw new FixtureInputError(`${label}.name must be a printable label of at most 64 characters.`);
    }
    node.name = raw.name;
  }
  if (raw.position !== undefined) {
    if (
      !Array.isArray(raw.position) || raw.position.length !== 2 ||
      !raw.position.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6)
    ) {
      throw new FixtureInputError(`${label}.position must be two bounded numbers.`);
    }
    node.position = [raw.position[0], raw.position[1]];
  }
  if (raw.maxTries !== undefined) {
    if (!Number.isInteger(raw.maxTries) || raw.maxTries < 1 || raw.maxTries > 10) {
      throw new FixtureInputError(`${label}.maxTries must be an integer between 1 and 10.`);
    }
    node.maxTries = raw.maxTries;
  }
  if (raw.waitBetweenTries !== undefined) {
    if (!Number.isInteger(raw.waitBetweenTries) || raw.waitBetweenTries < 0 || raw.waitBetweenTries > 3600000) {
      throw new FixtureInputError(`${label}.waitBetweenTries must be an integer between 0 and 3600000.`);
    }
    node.waitBetweenTries = raw.waitBetweenTries;
  }
  return node;
}

function routeKey(c) {
  return `${c.from}|${c.type}|${c.outputIndex}|${c.to}|${c.inputIndex}`;
}

function parseGraph(raw, label) {
  if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
  assertAllowedKeys(raw, GRAPH_KEYS, label, true);
  let partial = false;
  if (raw.partial !== undefined) {
    if (typeof raw.partial !== 'boolean') throw new FixtureInputError(`${label}.partial must be a boolean.`);
    partial = raw.partial;
  }
  if (!Array.isArray(raw.nodes) || raw.nodes.length < 1 || raw.nodes.length > MAX_NODES) {
    throw new FixtureInputError(`${label}.nodes must contain between 1 and ${MAX_NODES} items.`);
  }
  const nodes = new Map();
  raw.nodes.forEach((entry, i) => {
    const node = parseNode(entry, `${label}.nodes[${i}]`);
    if (nodes.has(node.id)) throw new FixtureInputError(`${label}.nodes[${i}].id duplicates an earlier node.`);
    nodes.set(node.id, node);
  });
  if (!Array.isArray(raw.connections) || raw.connections.length > MAX_CONNECTIONS) {
    throw new FixtureInputError(`${label}.connections must be an array of at most ${MAX_CONNECTIONS} items.`);
  }
  const keys = new Set();
  const connections = raw.connections.map((entry, i) => {
    const at = `${label}.connections[${i}]`;
    if (!isPlainObject(entry)) throw new FixtureInputError(`${at} must be an object.`);
    assertAllowedKeys(entry, CONNECTION_KEYS, at, true);
    const connection = {
      from: safeId(entry.from, `${at}.from`),
      to: safeId(entry.to, `${at}.to`),
      type: portType(entry.type, `${at}.type`),
      outputIndex: portIndex(entry.outputIndex, `${at}.outputIndex`),
      inputIndex: portIndex(entry.inputIndex, `${at}.inputIndex`)
    };
    if (!nodes.has(connection.from) || !nodes.has(connection.to)) {
      throw new FixtureInputError(`${at} must reference node ids that exist in the same graph.`);
    }
    const key = routeKey(connection);
    if (keys.has(key)) throw new FixtureInputError(`${at} duplicates an earlier connection.`);
    keys.add(key);
    return connection;
  });
  return { partial, nodes, connections };
}

function parseRoutes(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ROUTES) {
    throw new FixtureInputError(`requiredRoutes must be an array of at most ${MAX_ROUTES} items.`);
  }
  return raw.map((entry, i) => {
    const at = `requiredRoutes[${i}]`;
    if (!isPlainObject(entry)) throw new FixtureInputError(`${at} must be an object.`);
    assertAllowedKeys(entry, ROUTE_KEYS, at, true);
    return {
      from: safeId(entry.from, `${at}.from`),
      to: safeId(entry.to, `${at}.to`),
      type: portType(entry.type, `${at}.type`),
      outputIndex: portIndex(entry.outputIndex, `${at}.outputIndex`),
      inputIndex: entry.inputIndex === undefined ? null : portIndex(entry.inputIndex, `${at}.inputIndex`)
    };
  });
}

function same(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function fanOutGroups(graph) {
  const groups = new Map();
  for (const connection of graph.connections) {
    const key = `${connection.from}|${connection.type}|${connection.outputIndex}`;
    const list = groups.get(key) ?? [];
    list.push(`${connection.to}|${connection.inputIndex}`);
    groups.set(key, list);
  }
  return groups;
}

export function evaluate(input) {
  if (!isPlainObject(input) || input.schemaVersion !== 1) {
    throw new FixtureInputError('Input must be an object with schemaVersion 1.');
  }
  assertAllowedKeys(input, TOP_KEYS, 'input');
  const before = parseGraph(input.before, 'before');
  const after = parseGraph(input.after, 'after');
  const requiredRoutes = parseRoutes(input.requiredRoutes);

  const failFindings = [];
  const unknownFindings = [];
  const addFail = (code, path, message) => failFindings.push({ code, path, message });
  const addUnknown = (code, path, message) => unknownFindings.push({ code, path, message });

  const added = [];
  const removed = [];
  const typeChanged = [];
  const behaviorChanged = [];
  const displayChanges = [];
  const metadataChanges = [];

  const ids = [...new Set([...before.nodes.keys(), ...after.nodes.keys()])].sort();
  for (const id of ids) {
    const b = before.nodes.get(id);
    const a = after.nodes.get(id);
    const path = `nodes[${id}]`;
    if (!b) {
      added.push(id);
      if (before.partial) addUnknown('NODE_ADDITION_UNPROVEN', path, 'The before graph is partial, so this node cannot be proven new.');
      else addFail('NODE_ADDED', path, 'A node id exists only in the after graph.');
      continue;
    }
    if (!a) {
      removed.push(id);
      if (after.partial) addUnknown('NODE_REMOVAL_UNPROVEN', path, 'The after graph is partial, so this node cannot be proven removed.');
      else addFail('NODE_REMOVED', path, 'A node id exists only in the before graph.');
      continue;
    }
    if (b.type !== a.type || b.typeVersion !== a.typeVersion) {
      typeChanged.push(id);
      addFail(
        b.type !== a.type ? 'NODE_TYPE_CHANGED' : 'NODE_TYPE_VERSION_CHANGED',
        path,
        b.type !== a.type ? 'The node type changed for the same node id.' : 'The node type version changed for the same node id.'
      );
    }
    for (const field of BEHAVIOR_FIELDS) {
      if (!same(b[field], a[field])) {
        behaviorChanged.push({ nodeId: id, field });
        addFail('NODE_BEHAVIOR_CHANGED', `${path}.${field}`, 'A behavioral node setting changed.');
      }
    }
    for (const field of DISPLAY_FIELDS) {
      if (!same(b[field], a[field])) displayChanges.push({ nodeId: id, field });
    }
    for (const field of METADATA_FIELDS) {
      if (!same(b[field], a[field])) {
        metadataChanges.push({ nodeId: id, field, before: b[field] ?? null, after: a[field] ?? null });
      }
    }
  }

  const addedSet = new Set(added);
  const removedSet = new Set(removed);
  const beforeRoutes = new Map(before.connections.map((c) => [routeKey(c), c]));
  const afterRoutes = new Map(after.connections.map((c) => [routeKey(c), c]));
  const touchesNodeChange = (c) => addedSet.has(c.from) || addedSet.has(c.to) || removedSet.has(c.from) || removedSet.has(c.to);

  let subsumed = 0;
  let removedRoutes = [...beforeRoutes.entries()].filter(([key]) => !afterRoutes.has(key)).map(([, c]) => c);
  let addedRoutes = [...afterRoutes.entries()].filter(([key]) => !beforeRoutes.has(key)).map(([, c]) => c);
  const ordered = (list) => list.sort((x, y) => (routeKey(x) < routeKey(y) ? -1 : 1));
  removedRoutes = ordered(removedRoutes);
  addedRoutes = ordered(addedRoutes);
  const keep = (c) => {
    if (touchesNodeChange(c)) {
      subsumed++;
      return false;
    }
    return true;
  };
  removedRoutes = removedRoutes.filter(keep);
  addedRoutes = addedRoutes.filter(keep);

  const portChanged = [];
  const pairedAdded = new Set();
  const lostRoutes = [];
  for (const gone of removedRoutes) {
    const match = addedRoutes.find(
      (c) => !pairedAdded.has(routeKey(c)) && c.from === gone.from && c.to === gone.to && c.type === gone.type
    );
    if (match) {
      pairedAdded.add(routeKey(match));
      portChanged.push({ route: routeKey(gone), movedTo: routeKey(match) });
      addFail('ROUTE_PORT_CHANGED', `connections[${routeKey(gone)}]`, 'The same source and target are now joined on a different output or input index.');
    } else {
      lostRoutes.push(gone);
    }
  }
  for (const gone of lostRoutes) {
    if (after.partial) addUnknown('ROUTE_REMOVAL_UNPROVEN', `connections[${routeKey(gone)}]`, 'The after graph is partial, so this route cannot be proven removed.');
    else addFail('ROUTE_REMOVED', `connections[${routeKey(gone)}]`, 'A route present before is missing after.');
  }
  const newRoutes = addedRoutes.filter((c) => !pairedAdded.has(routeKey(c)));
  for (const fresh of newRoutes) {
    if (before.partial) addUnknown('ROUTE_ADDITION_UNPROVEN', `connections[${routeKey(fresh)}]`, 'The before graph is partial, so this route cannot be proven new.');
    else addFail('ROUTE_ADDED', `connections[${routeKey(fresh)}]`, 'A route exists only in the after graph.');
  }

  // Fan-out order: only for sources that declare fanOutOrdered.
  const beforeGroups = fanOutGroups(before);
  const afterGroups = fanOutGroups(after);
  const orderedFanOutChanges = [];
  let orderOnlyDrift = 0;
  for (const groupKey of [...beforeGroups.keys()].sort()) {
    const aList = afterGroups.get(groupKey);
    if (!aList) continue;
    const bList = beforeGroups.get(groupKey);
    const commonInBefore = bList.filter((item) => aList.includes(item));
    const commonInAfter = aList.filter((item) => bList.includes(item));
    if (same(commonInBefore, commonInAfter)) continue;
    const source = groupKey.split('|')[0];
    const declared = before.nodes.get(source)?.fanOutOrdered === true || after.nodes.get(source)?.fanOutOrdered === true;
    if (declared) {
      orderedFanOutChanges.push(groupKey);
      addFail('FANOUT_ORDER_CHANGED', `connections[${groupKey}]`, 'The execution order inside an order-significant fan-out changed.');
    } else {
      orderOnlyDrift++;
    }
  }

  requiredRoutes.forEach((route, i) => {
    const present = after.connections.some(
      (c) =>
        c.from === route.from && c.to === route.to && c.type === route.type &&
        c.outputIndex === route.outputIndex && (route.inputIndex === null || c.inputIndex === route.inputIndex)
    );
    if (present) return;
    const path = `requiredRoutes[${i}]`;
    if (after.partial) addUnknown('MISSING_ROUTE_UNPROVEN', path, 'A required route is absent from a partial after graph, so its absence is unproven.');
    else addFail('MISSING_ROUTE', path, 'A required route is missing from the after graph.');
  });

  const sortFindings = (list) =>
    list.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : x.code < y.code ? -1 : x.code > y.code ? 1 : 0));
  const findings = [...sortFindings(failFindings), ...sortFindings(unknownFindings)];
  const status = failFindings.length ? 'fail' : unknownFindings.length ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      model: 'workflow-graph-diff-v1',
      labelRule: LABEL_RULE,
      partial: { before: before.partial, after: after.partial },
      counts: {
        beforeNodes: before.nodes.size,
        afterNodes: after.nodes.size,
        beforeRoutes: before.connections.length,
        afterRoutes: after.connections.length
      },
      behavior: {
        nodesAdded: added,
        nodesRemoved: removed,
        typeChanged,
        behaviorChanged,
        routesRemoved: lostRoutes.map(routeKey),
        routesAdded: newRoutes.map(routeKey),
        routePortChanges: portChanged,
        orderedFanOutChanges,
        routesSubsumedByNodeChanges: subsumed,
        requiredRoutesChecked: requiredRoutes.length
      },
      displayChanges,
      metadataChanges,
      orderOnlyDrift
    }
  };
}
