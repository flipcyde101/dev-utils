import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/config-origin.mjs';
import { InputError } from '../src/common.mjs';

test('an empty string and zero override defaults and unrequested keys are excluded', () => {
  const layers = [
    { name: 'defaults', values: { prefix: '/api', retries: 3, unrequestedSecret: 'raw-other-secret' } },
    { name: 'env', values: { prefix: '', retries: 0 } },
  ];

  const emptyOverride = analyze({ key: 'prefix', layers });
  assert.equal(emptyOverride.found, true);
  assert.equal(emptyOverride.source, 'env');
  assert.equal(emptyOverride.value, '');
  assert.deepEqual(emptyOverride.overriddenSources, ['defaults']);
  assert.equal(JSON.stringify(emptyOverride).includes('raw-other-secret'), false);

  const zeroOverride = analyze({ key: 'retries', layers });
  assert.equal(zeroOverride.found, true);
  assert.equal(zeroOverride.source, 'env');
  assert.equal(zeroOverride.value, 0);
});

test('a marked secret value never appears anywhere in the result', () => {
  const dummyDefaultSecret = 'SYNTHETIC_DEFAULT_SECRET_4821';
  const dummyEnvSecret = 'SYNTHETIC_ENV_SECRET_9914';
  const result = analyze({
    key: 'serviceToken',
    sensitiveKeys: ['serviceToken'],
    layers: [
      { name: 'defaults', values: { serviceToken: dummyDefaultSecret } },
      { name: 'env', values: { serviceToken: dummyEnvSecret } },
    ],
  });

  assert.equal(result.found, true);
  assert.equal(result.masked, true);
  assert.equal(result.source, 'env');
  assert.equal(result.value, '[REDACTED]');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(dummyDefaultSecret), false);
  assert.equal(serialized.includes(dummyEnvSecret), false);
});

test('missing key stays distinct from null or empty value and bad inputs throw InputError', () => {
  const missing = analyze({
    key: 'absentKey',
    layers: [{ name: 'defaults', values: { other: null } }],
  });
  assert.equal(missing.found, false);
  assert.equal(missing.source, null);
  assert.equal(Object.hasOwn(missing, 'value'), false);

  assert.throws(() => analyze({ key: '', layers: [] }), InputError);
  assert.throws(() => analyze({ key: 'a', layers: [{ name: 'dup', values: {} }, { name: 'dup', values: {} }] }), InputError);
});
