import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const MASK = '[REDACTED]';

export function analyze(input) {
  requireRecord(input);
  const key = requireText(input.key, 'key', 512);
  if (!key) throw new InputError('key must be a non-empty string.');

  const rawLayers = requireArray(input.layers, 'layers', 512);
  const layers = rawLayers.map((layer, idx) => {
    requireRecord(layer, `layers[${idx}]`);
    const name = requireText(layer.name, `layers[${idx}].name`, 256);
    if (!name.trim()) throw new InputError(`layers[${idx}].name must not be empty.`);
    const values = requireRecord(layer.values, `layers[${idx}].values`);
    return { name, values };
  });

  const seenLayerNames = new Set();
  for (const layer of layers) {
    if (seenLayerNames.has(layer.name)) {
      throw new InputError(`Duplicate layer name '${layer.name}' is ambiguous.`);
    }
    seenLayerNames.add(layer.name);
  }

  const sensitiveKeys = input.sensitiveKeys === undefined
    ? []
    : requireArray(input.sensitiveKeys, 'sensitiveKeys', 512).map((item, idx) => {
      const k = requireText(item, `sensitiveKeys[${idx}]`, 512);
      if (!k) throw new InputError(`sensitiveKeys[${idx}] must not be empty.`);
      return k;
    });

  const sensitive = sensitiveKeys.some(item => item === key || item.toLowerCase() === key.toLowerCase());

  let found = false;
  let winningValue;
  let winningSource = null;
  let winningIndex = null;
  const matchedSources = [];

  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i];
    if (Object.hasOwn(layer.values, key) && layer.values[key] !== undefined) {
      found = true;
      winningValue = layer.values[key];
      winningSource = layer.name;
      winningIndex = i;
      matchedSources.push({ name: layer.name, index: i });
    }
  }

  const overriddenSources = matchedSources.slice(0, -1).map(entry => entry.name);
  const layerTrace = layers.map((layer, index) => ({
    name: layer.name,
    index,
    defined: Object.hasOwn(layer.values, key) && layer.values[key] !== undefined,
    selected: index === winningIndex,
  }));

  if (!found) {
    return {
      summary: `Key '${key}' is not defined in any of the ${layers.length} configuration layer(s).`,
      key,
      found: false,
      masked: sensitive,
      source: null,
      sourceIndex: null,
      overriddenSources: [],
      layerTrace,
    };
  }

  const reportedValue = sensitive ? MASK : winningValue;
  const displayValue = sensitive ? MASK : JSON.stringify(winningValue);

  return {
    summary: `Key '${key}' resolves from layer '${winningSource}' to ${displayValue}${overriddenSources.length ? ` (overriding ${overriddenSources.join(', ')})` : ''}.`,
    key,
    found: true,
    masked: sensitive,
    source: winningSource,
    sourceIndex: winningIndex,
    value: reportedValue,
    overriddenSources,
    layerTrace,
  };
}
