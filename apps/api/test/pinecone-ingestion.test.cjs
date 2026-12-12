const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { readConfiguration } = require('../dist/config.service');
const { migrateDatabase } = require('../dist/database/migrations');
const { PineconeService } = require('../dist/ingestion/pinecone.service');

const response = (body, headers = {}) => new Response(JSON.stringify(body), { headers });
const host = { host: 'tenderx.example.pinecone.io', dimension: 1024, metric: 'cosine', status: { ready: true } };
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateDatabase(db);
  return { db, service: new PineconeService({ values: readConfiguration({ PINECONE_API_KEY: 'test-key' }) }, { connection: db }) };
}

test('indexing batches embeddings, keeps approved metadata and waits for search visibility by sequence number', async (t) => {
  const { service } = fixture(t);
  let batches = 0;
  let queries = 0;
  const passages = Array.from({ length: 33 }, (_, i) => ({ id: `p-${i}`, text: `Evidence ${i}` }));
  const result = await service.indexDocument({ id: 'doc', tender_id: 'tender' }, passages, async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    assert.equal(options.headers['Api-Key'], 'test-key');
    if (url.includes('/indexes/')) return response(host);
    if (url.endsWith('/embed')) {
      assert.equal(body.parameters.input_type, 'passage');
      assert.equal(body.parameters.truncate, 'NONE');
      assert.ok(body.inputs.length <= 32);
      return response({ data: body.inputs.map(() => ({ values: Array(1024).fill(0.01) })) });
    }
    if (url.endsWith('/vectors/upsert')) {
      batches++;
      assert.equal(body.namespace, 'tenderx');
      for (const vector of body.vectors) assert.deepEqual(vector.metadata, { tender_id: 'tender', tender_document_id: 'doc' });
      return response({ upsertedCount: body.vectors.length }, { 'x-pinecone-request-lsn': String(9007199254740995n + BigInt(batches)) });
    }
    assert.ok(url.endsWith('/query'));
    queries++;
    assert.deepEqual(body.filter, { tender_document_id: { $eq: 'doc' } });
    return response({ matches: [{ id: 'p-32', metadata: { tender_document_id: 'doc' } }] },
      { 'x-pinecone-max-indexed-lsn': queries === 1 ? '9007199254740996' : '9007199254740997' });
  });
  assert.equal(batches, 2);
  assert.equal(queries, 2);
  assert.deepEqual(result, { vectors: 33, searchable: true });
});

test('invalid vectors and missing sequence headers cannot mark a document searchable', async (t) => {
  const { service } = fixture(t);
  await assert.rejects(service.embed(['Text'], 'passage', async () => response({ data: [{ values: [1, 2, 3] }] })), /invalid embeddings/);
  await assert.rejects(service.indexDocument({ id: 'd', tender_id: 't' }, [{ id: 'p', text: 'text' }], async (url) => {
    if (url.includes('/indexes/')) return response(host);
    if (url.endsWith('/embed')) return response({ data: [{ values: Array(1024).fill(0.1) }] });
    return response({ upsertedCount: 1 });
  }), /sequence number/);
});

test('retrieval restricts searches to ready current document versions and returns SQLite evidence', async (t) => {
  const { db, service } = fixture(t);
  db.exec("INSERT INTO tenders(id,title,issuing_authority,source_url) VALUES ('t','Tender','PITB','url')");
  for (const [id, status, url] of [['old', 'ready', 'url'], ['current', 'ready', 'url'], ['failed', 'failed', 'different-url']]) {
    db.prepare('INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,ingestion_status) VALUES (?,?,?,?,?,?)')
      .run(id, 't', 'Document', 'bidding_document', url, status);
  }
  db.exec("INSERT INTO document_pages VALUES ('page','current',48,'16 million and above','text'); INSERT INTO passages VALUES ('p','page',0,'16 million and above',NULL)");
  const found = await service.search('What experience?', 't', async (url, options) => {
    if (url.includes('/indexes/')) return response(host);
    if (url.endsWith('/embed')) {
      assert.equal(JSON.parse(options.body).parameters.input_type, 'query');
      return response({ data: [{ values: Array(1024).fill(0.1) }] });
    }
    assert.deepEqual(JSON.parse(options.body).filter, { tender_document_id: { $in: ['current'] } });
    return response({ matches: [{ id: 'p', score: 0.9 }, { id: 'missing', score: 0.8 }] });
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].pageNumber, 48);
  assert.equal(found[0].text, '16 million and above');
});

test('general retrieval spans ready tenders and propagates cancellation to upstream requests', async (t) => {
  const {db,service}=fixture(t);
  for(const id of ['one','two']){
    db.prepare('INSERT INTO tenders(id,title,issuing_authority,source_url) VALUES (?,?,?,?)').run(id,id,'PITB','url');
    db.prepare("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,ingestion_status) VALUES (?,?,?,'bidding_document',?,'ready')").run('d'+id,id,id,id);
    db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run('pg'+id,'d'+id,1,id,'text');
    db.prepare('INSERT INTO passages VALUES (?,?,?,?,?)').run('p'+id,'pg'+id,0,id,null);
  }
  const cancellation=new AbortController();
  const mock=async(url,options)=>{
    assert.ok(options.signal);
    if(url.includes('/indexes/'))return response(host);
    if(url.endsWith('/embed'))return response({data:[{values:Array(1024).fill(.1)}]});
    assert.deepEqual(JSON.parse(options.body).filter,{tender_document_id:{$in:['done','dtwo']}});
    return response({matches:[{id:'pone',score:.9},{id:'ptwo',score:.8}]});
  };
  const found=await service.search('Across tenders',null,mock,cancellation.signal);
  assert.deepEqual(found.map(p=>p.tenderId),['one','two']);
  assert.equal(found[0].pageId,'pgone');
  assert.deepEqual(await service.search('Unavailable',[],()=>assert.fail('No remote request')),[]);
  cancellation.abort();
  await assert.rejects(service.search('Cancelled',null,async(_url,options)=>{options.signal.throwIfAborted();},cancellation.signal),/failed|timed out/);
});
