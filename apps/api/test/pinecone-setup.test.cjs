const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readConfiguration } = require('../dist/config.service');
const { setupPinecone } = require('../dist/setup-pinecone');

const config = readConfiguration({ PINECONE_API_KEY: 'test-key' });
const model = { default_dimension: 1024, supported_dimensions: [1024], supported_metrics: ['cosine'] };
const index = {
  name: 'tenderx', host: 'tenderx.example.pinecone.io', status: { ready: true },
  schema: { fields: { _values: { dimension: 1024, metric: 'cosine' } } },
};
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('setup creates an absent index matching the model without uploading any data', async () => {
  const calls = [];
  const result = await setupPinecone(config, async (url, options) => {
    calls.push({ url, options });
    assert.equal(new URL(url).origin, 'https://api.pinecone.io');
    assert.equal(options.headers['Api-Key'], 'test-key');
    if (url.endsWith('/models/multilingual-e5-large')) return response(model);
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.equal(body.name, 'tenderx');
      assert.deepEqual(body.schema.fields._values, { type: 'dense_vector', dimension: 1024, metric: 'cosine' });
      return response(index, 201);
    }
    return response({}, 404);
  });
  assert.equal(calls.filter(({ options }) => options.method === 'POST').length, 1);
  assert.equal(result.ready, true);
  assert.equal(result.namespace, 'tenderx');
});

test('setup is read-only when a compatible index already exists', async () => {
  const result = await setupPinecone(config, async (url, options) => {
    assert.equal(options.method, undefined);
    return response(url.includes('/models/') ? model : index);
  });
  assert.equal(result.index, 'tenderx');
});

test('missing credentials, API errors and incompatible indexes fail without disclosing credentials', async () => {
  await assert.rejects(setupPinecone(readConfiguration({}), () => assert.fail('No request expected')), /PINECONE_API_KEY is required/);
  await assert.rejects(setupPinecone(config, async () => response({}, 401)), /HTTP 401/);
  await assert.rejects(setupPinecone(config, async (url, options) => {
    assert.equal(options.method, undefined);
    return response(url.includes('/models/') ? model : { ...index, dimension: 1536, metric: 'cosine' });
  }), /incompatible/);
  await assert.rejects(setupPinecone(config, async () => response({ ...model, supported_dimensions: [1536] })), /model does not match/);
});

test('setup checks an index again while it is initializing', async () => {
  let checks = 0;
  const result = await setupPinecone(config, async (url) => {
    if (url.includes('/models/')) return response(model);
    checks++;
    return response({ ...index, status: { ready: checks > 1 } });
  });
  assert.equal(checks, 2);
  assert.equal(result.ready, true);
});
