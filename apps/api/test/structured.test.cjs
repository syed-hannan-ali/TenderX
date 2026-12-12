const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { readConfiguration } = require('../dist/config.service');
const { validateStructured, validDeadline, StructuredService } = require('../dist/ingestion/structured.service');

const pages = [{ pageNumber: 1, text: 'Item 1 | MacBook Air M1 | Qty: 10\nSubmission extended from 2026-12-20 to 2026-12-28.', tables: [], extractionMethod: 'text' }];
const item = { itemNumber: '1', itemName: 'MacBook Air', manufacturer: 'Apple', processor: 'M1', quantity: 10, requirementType: 'example', pageNumber: 1, evidence: 'Item 1 | MacBook Air M1 | Qty: 10' };
const extraction = { items: [item], extensions: [] };

test('structured validation accepts grounded items and collapses identical repeated lines', () => {
  const result = validateStructured({ items: [item, item], extensions: [] }, pages, 'bidding_document');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].quantity, 10);
});

test('item numbering can restart in separate lots without dropping either requirement', () => {
  const result = validateStructured({ items: [{ ...item, lotNumber: '1' }, { ...item, lotNumber: '2' }], extensions: [] }, pages, 'bidding_document');
  assert.equal(result.items.length, 2);
});

test('structured validation rejects invented evidence, quantity, pages, conflicting lines and invalid dates', () => {
  for (const bad of [{ pageNumber: 2 }, { evidence: 'Invented product quotation' }, { quantity: 99 },
    { quantity: -1 }, { requirementType: 'mandatory' }, { manufacturer: 42 }]) {
    assert.throws(() => validateStructured({ items: [{ ...item, ...bad }], extensions: [] }, pages, 'bidding_document'));
  }
  assert.throws(() => validateStructured({ items: [item, { ...item, itemName: 'Different product' }], extensions: [] }, pages, 'bidding_document'), /conflicting/);
  const extension = { previousDeadline: '2026-12-20', newDeadline: '2026-12-28', pageNumber: 1, evidence: 'Submission extended from 2026-12-20 to 2026-12-28.' };
  assert.equal(validateStructured({ items: [], extensions: [extension] }, pages, 'extension_notice').extensions.length, 1);
  assert.throws(() => validateStructured({ items: [], extensions: [extension] }, pages, 'bidding_document'), /original/);
  for (const value of ['2026-02-31', 'not-a-date', '2026-12-28T12:00:00', null]) assert.equal(validDeadline(value), false);
  assert.equal(validDeadline('2026-12-28T12:00:00+05:00'), true);
});

test('declared numbered item quantities cannot be silently omitted or confused with their item number', () => {
  const source = [{ ...pages[0], text: 'Item No. 01 | MacBook Air M1 | Qty: 10' }];
  const record = { ...item, evidence: source[0].text };
  assert.equal(validateStructured({ items: [record], extensions: [] }, source, 'bidding_document').items.length, 1);
  assert.throws(() => validateStructured({ items: [], extensions: [] }, source, 'bidding_document'), /omitted/);
  assert.throws(() => validateStructured({ items: [{ ...record, quantity: 1 }], extensions: [] }, source, 'bidding_document'), /omitted|quantity/);
});

test('Kimi requests JSON and caches validated results without storing keys', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tenderx-kimi-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = readConfiguration({ DOCUMENT_STORAGE_PATH: join(root, 'documents'), KIMI_API_KEY: 'test-kimi' });
  const service = new StructuredService({ values: config });
  const document = { sha256: 'f'.repeat(64), document_type: 'bidding_document' };
  const result = await service.extract(document, pages, async (url, options) => {
    assert.equal(url, 'https://api.moonshot.ai/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-kimi');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.equal(body.model, config.kimi.model);
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(extraction) } }] }));
  });
  assert.deepEqual(result, extraction);
  assert.deepEqual(await service.extract(document, pages, () => assert.fail('Cache must avoid a second paid call')), extraction);
});

test('Kimi missing credentials, HTTP errors and truncated replies fail explicitly', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tenderx-kimi-error-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const doc = { sha256: 'e'.repeat(64), document_type: 'bidding_document' };
  await assert.rejects(new StructuredService({ values: readConfiguration({}) }).extract(doc, pages), /KIMI_API_KEY/);
  const service = new StructuredService({ values: readConfiguration({ DOCUMENT_STORAGE_PATH: join(root, 'documents'), KIMI_API_KEY: 'test' }) });
  await assert.rejects(service.extract(doc, pages, async () => new Response('', { status: 401 })), /HTTP 401/);
  await assert.rejects(service.extract(doc, pages, async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length' }] }))), /complete/);
});
