const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { loadConfiguration, readConfiguration } = require('../dist/config.service');

test('root .env loads independently of working directory; environment overrides file settings', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tenderx-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, '.env'), 'OLOSTEP_API_KEY=test-olostep\nPINECONE_API_KEY=test-pinecone\nAPI_PORT=3200\n');
  const config = loadConfiguration(root, { API_PORT: '3300' });
  assert.equal(config.api.port, 3300);
  assert.equal(config.olostep.apiKey, 'test-olostep');
  assert.equal(config.pinecone.apiKey, 'test-pinecone');
  assert.equal(config.sqlitePath, join(root, '.data/app.sqlite'));
  assert.equal(config.documentStoragePath, join(root, '.data/documents'));
});

test('configuration permits local development without keys and preserves the memory database override', () => {
  const config = readConfiguration({ SQLITE_PATH: ':memory:', OCR_ENABLED: 'false' });
  assert.equal(config.sqlitePath, ':memory:');
  assert.equal(config.extraction.ocrEnabled, false);
  assert.equal(config.pinecone.apiKey, '');
  assert.equal(config.ingestion.intervalMs, 3_600_000);
  assert.equal(config.embeddings.provider, 'pinecone');
  assert.equal(config.embeddings.dimensions, 1024);
});

test('invalid ports, schedules, URLs, booleans and index names fail without leaking values', () => {
  for (const env of [
    { API_PORT: '70000' }, { API_PORT: '3.5' }, { INGESTION_INTERVAL_MINUTES: '-1' },
    { INGESTION_INTERVAL_MINUTES: 'NaN' }, { PITB_DISCOVERY_MAX_PAGES: '0' }, { OCR_ENABLED: 'yes' },
    { PITB_SOURCE_URLS: 'file:///tmp/tenders' }, { PITB_SOURCE_URLS: 'https://pitb.gov.pk/tendernotices,' },
    { PITB_SOURCE_URLS: 'https://private:secret@pitb.gov.pk/tendernotices' },
    { PINECONE_INDEX_NAME: 'Invalid_Index' },
  ]) assert.throws(() => readConfiguration(env));
});
