const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readdirSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { readConfiguration } = require('../dist/config.service');
const { parseStructured, StructuredService } = require('../dist/ingestion/structured.service');
const { readKimiResponse } = require('../dist/ingestion/kimi-response');
const pages = [{pageNumber:1,text:'Source document',tables:[],extractionMethod:'text'}];
const item = {itemNumber:'1',itemName:'MacBook Air',manufacturer:'Apple',quantity:10,requirementType:'required',pageNumber:1,evidence:'Source quote',requirements:[]};
const extraction = {items:[item],extensions:[]};

test('unreviewed extraction keeps conflicting, unsupported, duplicate and malformed entries', () => {
  const raw = {items:[{...item,quantity:-1,pageNumber:99,requirements:[{attribute:'RAM size',operator:'between',value:[16,32],unit:'gigabytes',pageNumber:'unknown',evidence:'Not a literal quote'}]}, {...item,itemNumber:'1',quantity:100},null],extensions:[{newDeadline:'next Friday'}]};
  const result = parseStructured(JSON.stringify(raw));
  assert.equal(result.items.length,3);
  assert.equal(result.items[0].quantity,-1);
  assert.equal(result.items[0].pageNumber,99);
  assert.equal(result.items[0].requirements[0].value,'[16,32]');
  assert.equal(result.items[0].requirements[0].unit,'gigabytes');
  assert.deepEqual(result.items[0].rawExtraction,raw.items[0]);
  assert.equal(result.items[2].itemName,null);
  assert.equal(result.items[2].rawExtraction,null);
  assert.equal(result.extensions[0].newDeadline,'next Friday');
  assert.deepEqual(JSON.parse(result.rawResponse),raw);
});

test('JSON parsing and envelope errors remain technical failures', () => {
  assert.throws(()=>parseStructured('broken JSON'));
  assert.throws(()=>parseStructured('{"items":null}'),/items array/);
});

test('Kimi caches raw extraction before parsing and retains complete responses without keys',async(t)=>{
  const root=mkdtempSync(join(tmpdir(),'tenderx-raw-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const service=new StructuredService({values:readConfiguration({DOCUMENT_STORAGE_PATH:join(root,'documents'),KIMI_API_KEY:'test-key'})});
  const document={sha256:'a'.repeat(64),document_type:'bidding_document'};
  const result=await service.extract(document,pages,async(_url,options)=>{
    assert.equal(JSON.parse(options.body).stream,true);
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(extraction)}}]}));
  });
  assert.deepEqual(result,parseStructured(JSON.stringify(extraction)));
  assert.deepEqual(await service.extract(document,pages,()=>assert.fail('No second paid request')),result);
  const files=readdirSync(join(root,'structured'));assert.ok(files.some(name=>name.endsWith('.raw.txt')));
  for(const name of files)assert.equal(readFileSync(join(root,'structured',name),'utf8').includes('test-key'),false);
});

test('incomplete or malformed replies fail but malformed raw output is retained',async(t)=>{
  const root=mkdtempSync(join(tmpdir(),'tenderx-raw-error-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const service=new StructuredService({values:readConfiguration({DOCUMENT_STORAGE_PATH:join(root,'documents'),KIMI_API_KEY:'test'})});
  const doc={sha256:'b'.repeat(64),document_type:'bidding_document'};
  await assert.rejects(service.extract(doc,pages,async()=>new Response('',{status:401})),/HTTP 401/);
  await assert.rejects(service.extract(doc,pages,async()=>new Response(JSON.stringify({choices:[{finish_reason:'length'}]}))),/complete/);
  await assert.rejects(service.extract(doc,pages,async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'broken JSON'}}]}))));
  assert.equal(readdirSync(join(root,'structured')).some(name=>readFileSync(join(root,'structured',name),'utf8')==='broken JSON'),true);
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
  assert.deepEqual(result, parseStructured(JSON.stringify(extraction)));
  assert.deepEqual(await service.extract(doc, pages, () => assert.fail('Completed extraction should be cached')), parseStructured(JSON.stringify(extraction)));
});
