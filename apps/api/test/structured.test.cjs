const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { readConfiguration } = require('../dist/config.service');
const { validateStructured, validDeadline, StructuredService } = require('../dist/ingestion/structured.service');
const { readKimiResponse } = require('../dist/ingestion/kimi-response');

const pages = [{ pageNumber: 1, text: 'Item 1 | MacBook Air M1 | Qty: 10\nSubmission extended from 2026-12-20 to 2026-12-28.', tables: [], extractionMethod: 'text' }];
const item = { itemNumber: '1', itemName: 'MacBook Air', manufacturer: 'Apple', quantity: 10, requirementType: 'example', pageNumber: 1, evidence: 'Item 1 | MacBook Air M1 | Qty: 10', requirements: [] };
const extraction = { items: [item], extensions: [] };

test('structured validation accepts grounded items and collapses identical repeated lines', () => {
  const result = validateStructured({ items: [item, item], extensions: [] }, pages, 'bidding_document');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].quantity, 10);
});

test('processor is accepted only as a child requirement and unit labels are preserved', () => {
  const requirement = { attribute: 'processor', operator: '=', value: 'M1', unit: null,
    requirementType: 'example', pageNumber: 1, evidence: item.evidence };
  const result = validateStructured({ items: [{ ...item, requirements: [requirement] }], extensions: [] }, pages, 'bidding_document');
  assert.equal(Object.hasOwn(result.items[0], 'processor'), false);
  assert.equal(result.items[0].requirements[0].value, 'M1');
  assert.throws(() => validateStructured({ items: [{ ...item, processor: 'M1' }], extensions: [] }, pages, 'bidding_document'), /attributes/);
  const source = [{ ...pages[0], text: pages[0].text + '\nLength 1.2 metres.' }];
  const length = { ...requirement, attribute: 'length', value: 1.2, unit: 'metres', evidence: 'Length 1.2 metres.' };
  assert.equal(validateStructured({ items: [{ ...item, requirements: [length] }], extensions: [] }, source, 'bidding_document').items[0].requirements[0].unit, 'metres');
  assert.throws(() => validateStructured({ items: [{ ...item, requirements: [{ ...length, value: 120, unit: 'cm' }] }], extensions: [] }, source, 'bidding_document'), /value/);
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

test('different equipment specifications retain numeric/text types, individual classifications and source pages', () => {
  const source = [pages[0], { ...pages[0], pageNumber: 2,
    text: 'Minimum 16 GB RAM. Minimum three years warranty. Laser printer quantity 5. Print speed at least 30 ppm. Automatic duplex printing supported.' }];
  const ram = { attribute: 'RAM', operator: '>=', value: 16, unit: 'gigabytes', requirementType: 'required',
    pageNumber: 2, evidence: 'Minimum 16 GB RAM' };
  const warranty = { ...ram, attribute: 'warranty', value: 3, unit: 'year', requirementType: 'preferred', evidence: 'Minimum three years warranty' };
  const printer = { ...item, itemNumber: '2', itemName: 'Laser printer', manufacturer: null, quantity: 5,
    pageNumber: 2, evidence: 'Laser printer quantity 5', requirements: [
      { ...ram, attribute: 'print speed', value: 30, unit: 'ppm', evidence: 'Print speed at least 30 ppm' },
      { ...ram, attribute: 'duplex_printing', operator: '=', value: 'supported', unit: null, evidence: 'Automatic duplex printing supported' },
    ] };
  const result = validateStructured({ items: [{ ...item, requirements: [ram, warranty] }, printer], extensions: [] }, source, 'bidding_document');
  assert.equal(result.items[0].requirementType, 'example');
  assert.equal(result.items[0].requirements[0].requirementType, 'required');
  assert.equal(result.items[0].requirements[0].unit, 'gigabytes');
  assert.equal(result.items[0].requirements[1].unit, 'year');
  assert.equal(result.items[1].requirements[0].attribute, 'print_speed');
  assert.equal(result.items[1].requirements[1].value, 'supported');
  assert.equal(result.items[0].requirements[0].pageNumber, 2);
});

test('item requirements reject invented values, malformed types, unknown pages and unsupported quotes', () => {
  const source = [{ ...pages[0], text: pages[0].text + '\nMinimum 16 GB RAM' }];
  const requirement = { attribute: 'ram', operator: '>=', value: 16, unit: 'GB', requirementType: 'required',
    pageNumber: 1, evidence: 'Minimum 16 GB RAM' };
  for (const bad of [{ value: 32 }, { value: 'SSD' }, { value: true }, { value: null }, { value: Infinity },
    { value: '16' }, { unit: 42 }, { operator: 'approximately' }, { operator: 'contains' },
    { pageNumber: 99 }, { evidence: 'Unsupported specification' }, { requirementType: 'mandatory' },
    { attribute: '   ' }, { attribute: 'ram; DROP TABLE tenders' }]) {
    assert.throws(() => validateStructured({ items: [{ ...item, requirements: [{ ...requirement, ...bad }] }], extensions: [] }, source, 'bidding_document'));
  }
  assert.throws(() => validateStructured({ items: [{ ...item, requirements: undefined }], extensions: [] }, source, 'bidding_document'), /attributes/);
});

test('duplicate item lines combine distinct specifications without duplicating identical requirements', () => {
  const source = [{ ...pages[0], text: pages[0].text + '\nMinimum 16 GB RAM. SSD storage required.' }];
  const ram = { attribute: 'ram', operator: '>=', value: 16, unit: 'GB', requirementType: 'required', pageNumber: 1, evidence: 'Minimum 16 GB RAM' };
  const ssd = { ...ram, attribute: 'storage_type', operator: '=', value: 'SSD', unit: null, evidence: 'SSD storage required' };
  const result = validateStructured({ items: [{ ...item, requirements: [ram] }, { ...item, requirements: [ram, ssd] }], extensions: [] }, source, 'bidding_document');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].requirements.length, 2);
});

test('requirement numbers accept decimal equivalents and thousands separators without accepting changed values', () => {
  const source = [{ ...pages[0], text: pages[0].text + '\nMinimum 2.0 GHz. Minimum 1,024 GB storage.' }];
  const requirement = { attribute: 'clock_speed', operator: '>=', value: 2, unit: 'GHz', requirementType: 'required',
    pageNumber: 1, evidence: 'Minimum 2.0 GHz' };
  const storage = { ...requirement, attribute: 'storage_capacity', value: 1024, unit: 'GB', evidence: 'Minimum 1,024 GB storage' };
  assert.equal(validateStructured({ items: [{ ...item, requirements: [requirement, storage] }], extensions: [] }, source, 'bidding_document').items[0].requirements.length, 2);
  assert.throws(() => validateStructured({ items: [{ ...item, requirements: [{ ...requirement, value: 20 }] }], extensions: [] }, source, 'bidding_document'), /value/);
});

test('Kimi streaming handles fragmented UTF-8 events and requires a complete successful response', async () => {
  const delta = (content, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + '\r\n\r\n';
  const text = delta('{"name":"پرنٹر"}') + delta(null, 'stop') + 'data: [DONE]\r\n\r\n';
  const encoded = new TextEncoder().encode(text);
  const stream = new ReadableStream({ start(controller) {
    for (let i = 0; i < encoded.length; i += 3) controller.enqueue(encoded.slice(i, i + 3));
    controller.close();
  } });
  const headers = { 'content-type': 'text/event-stream' };
  assert.equal(await readKimiResponse(new Response(stream, { headers })), '{"name":"پرنٹر"}');
  for (const bad of [delta('{}', 'length') + 'data: [DONE]\n\n', delta('{}', 'stop'), 'data: {"error":{"message":"failed"}}\n\n']) {
    await assert.rejects(readKimiResponse(new Response(bad, { headers })), /complete|error/);
  }
});

test('structured extraction validates and caches completed streamed JSON', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tenderx-kimi-stream-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const service = new StructuredService({ values: readConfiguration({ DOCUMENT_STORAGE_PATH: join(root, 'documents'), KIMI_API_KEY: 'test' }) });
  const doc = { sha256: 'c'.repeat(64), document_type: 'bidding_document' };
  const result = await service.extract(doc, pages, async (_url, options) => {
    assert.equal(JSON.parse(options.body).stream, true);
    const events = [{ choices: [{ delta: { content: JSON.stringify(extraction) } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  assert.deepEqual(result, extraction);
  assert.deepEqual(await service.extract(doc, pages, () => assert.fail('Completed extraction should be cached')), extraction);
});
