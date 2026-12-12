const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
require('@nestjs/common').Logger.overrideLogger(false);
const { readConfiguration } = require('../dist/config.service');
const { migrateDatabase } = require('../dist/database/migrations');
const { PassagesService } = require('../dist/ingestion/passages.service');
const { IngestionService } = require('../dist/ingestion/ingestion.service');
const { acquireWorkerLock } = require('../dist/ingestion/worker-lock');
const { IngestionWorker } = require('../dist/ingestion/ingestion-worker.service');
const { parseStructured } = require('../dist/ingestion/structured.service');

function fixture(t, index = async () => ({ searchable: true })) {
  const root = mkdtempSync(join(tmpdir(), 'tenderx-pipeline-'));
  const db = new DatabaseSync(join(root, 'app.sqlite'));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  migrateDatabase(db);
  db.exec("INSERT INTO tenders(id,title,issuing_authority,source_url) VALUES ('t','Tender','PITB','https://pitb.gov.pk/tendernotices')");
  db.exec("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url) VALUES ('d','t','Doc','bidding_document','https://pitb.gov.pk/system/files/doc.pdf')");
  const config = { values: readConfiguration({ SQLITE_PATH: join(root, 'app.sqlite'), DOCUMENT_STORAGE_PATH: join(root, 'documents'),
    KIMI_API_KEY: 'test-kimi', PINECONE_API_KEY: 'test-pinecone', OLOSTEP_API_KEY: 'test-olostep', INGESTION_MAX_DOCUMENTS: '1' }) };
  const pages = [{ pageNumber: 1, text: 'Tender Document No.: 126112026-1\nMacBook Air M1 quantity 10', extractionMethod: 'text', tables: [] }];
  const chunks = [{ pageNumber: 1, chunks: ['MacBook Air M1 quantity 10'] }];
  const items = [{ itemNumber: '1', itemName: 'MacBook Air', manufacturer: 'Apple', quantity: 10,
    requirementType: 'required', pageNumber: 1, evidence: pages[0].text, requirements: [] }];
  const passages = new PassagesService(config, { connection: db });
  const dependencies = {
    discovery: { discover: async () => ({ noticesFound: 0 }) },
    downloads: { download: async (document) => ({ document, changed: document.ingestion_status !== 'ready' }) },
    extraction: { extract: async () => pages }, structured: { extract: async () => ({ items, extensions: [] }) },
    passages: { chunk: async () => chunks, persist: passages.persist.bind(passages) },
    pinecone: { indexDocument: index },
  };
  const make = () => new IngestionService(config, { connection: db }, dependencies.discovery, dependencies.downloads,
    dependencies.extraction, dependencies.structured, dependencies.passages, dependencies.pinecone);
  return { root, db, config, pages, chunks, items, passages, dependencies, make, document: () => db.prepare("SELECT * FROM tender_documents WHERE id='d'").get() };
}

test('pipeline reaches ready only after indexing and repeated runs keep stable pages, passages and items', async (t) => {
  let indexes = 0;
  const f = fixture(t, async (document, passages) => {
    indexes++;
    assert.equal(f.document().ingestion_status, 'processing');
    assert.equal(passages.length, 1);
  });
  const first = await f.make().run('d');
  assert.equal(first.processed, 1);
  assert.equal(f.document().ingestion_status, 'ready');
  const before = f.db.prepare('SELECT * FROM passages').all();
  const repeated = await f.make().run('d');
  assert.equal(repeated.unchanged, 1);
  assert.equal(indexes, 1);
  assert.deepEqual(f.db.prepare('SELECT * FROM passages').all(), before);
  f.db.exec("UPDATE tender_documents SET ingestion_status='failed' WHERE id='d'");
  await f.make().run('d');
  assert.deepEqual(f.db.prepare('SELECT id,text FROM passages').all().map(row => ({ ...row })), before.map(({ id, text }) => ({ id, text })));
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_items').get().n, 1);
});

test('an index failure stays unready, records a redacted retry error, and can recover without duplicates', async (t) => {
  const f = fixture(t, async () => { throw new Error('Remote failure test-pinecone'); });
  const failed = await f.make().run('d');
  assert.equal(failed.failed.length, 1);
  assert.equal(f.document().ingestion_status, 'failed');
  assert.ok(f.document().next_retry_at);
  assert.equal(f.document().ingestion_error.includes('test-pinecone'), false);
  f.dependencies.pinecone.indexDocument = async () => ({ searchable: true });
  const recovered = await f.make().run('d');
  assert.equal(recovered.processed, 1);
  assert.equal(f.document().ingestion_status, 'ready');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM passages').get().n, 1);
});

test('download recheck failures preserve a previously ready version', async (t) => {
  const f = fixture(t);
  f.db.exec("UPDATE tender_documents SET ingestion_status='ready' WHERE id='d'");
  f.dependencies.downloads.download = async () => { throw new Error('Source offline'); };
  await f.make().run('d');
  assert.equal(f.document().ingestion_status, 'ready');
  assert.equal(f.document().ingestion_error, 'Source offline');
});

test('interrupted processing recovers and another worker cannot enter concurrently', async (t) => {
  const f = fixture(t);
  const release = acquireWorkerLock(f.db);
  assert.equal((await f.make().run()).skipped, true);
  release();
  f.db.exec("UPDATE tender_documents SET ingestion_status='processing' WHERE id='d'");
  const result = await f.make().run('d');
  assert.equal(result.processed, 1);
  assert.equal(f.document().ingestion_status, 'ready');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM ingestion_worker_lock').get().n, 0);
});

test('dead worker ownership is reclaimed transactionally and an old release cannot unlock its successor', (t) => {
  const f = fixture(t);
  f.db.exec("INSERT INTO ingestion_worker_lock VALUES ('ingestion',2147483647,'dead-owner')");
  const release = acquireWorkerLock(f.db);
  assert.equal(typeof release, 'function');
  f.db.exec("UPDATE ingestion_worker_lock SET token='successor'");
  release();
  assert.equal(f.db.prepare('SELECT token FROM ingestion_worker_lock').get().token, 'successor');
});

test('passage persistence rolls back invalid item provenance and deadline replays do not rewind newer extensions', (t) => {
  const f = fixture(t);
  f.passages.persist(f.document(), f.pages, f.chunks, { items: [{ ...f.items[0], pageNumber: 99 }], extensions: [] });
  assert.equal(f.db.prepare('SELECT document_page_id FROM tender_items').get().document_page_id, null);
  const newer = { ...f.document(), published_at: '2026-12-10' };
  const extension = { previousDeadline: '2026-12-20', newDeadline: '2026-12-30' };
  f.passages.persist(newer, f.pages, f.chunks, { items: f.items, extensions: [extension] });
  f.db.exec("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,published_at) VALUES ('old','t','Old','amendment','https://pitb.gov.pk/system/files/old.pdf','2026-12-01')");
  f.passages.persist(f.db.prepare("SELECT * FROM tender_documents WHERE id='old'").get(), f.pages, f.chunks,
    { items: [], extensions: [{ previousDeadline: null, newDeadline: '2026-12-25' }] });
  assert.equal(f.db.prepare("SELECT submission_deadline FROM tenders WHERE id='t'").get().submission_deadline, null);
});

test('scheduler runs at startup, waits for completion before scheduling again, and stops cleanly', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  let calls = 0;
  const worker = new IngestionWorker({ values: { ingestion: { enabled: true, intervalMs: 1000 } } }, {
    run: async () => { calls++; if (calls === 1) await new Promise(resolve => { finish = resolve; }); },
  });
  worker.onApplicationBootstrap();
  t.mock.timers.tick(0);
  assert.equal(calls, 1);
  t.mock.timers.tick(5000);
  assert.equal(calls, 1);
  finish();
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(1000);
  assert.equal(calls, 2);
  await worker.beforeApplicationShutdown();
  t.mock.timers.tick(5000);
  assert.equal(calls, 2);
});

test('cancellation leaves interrupted work pending and releases worker ownership', async (t) => {
  const f = fixture(t);
  const cancellation = new AbortController();
  f.dependencies.extraction.extract = async () => { cancellation.abort(); throw new Error('Cancelled conversion'); };
  await f.make().run('d', cancellation.signal);
  assert.equal(f.document().ingestion_status, 'pending');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM ingestion_worker_lock').get().n, 0);
});

test('a failed discovery still processes queued documents and retry timers defer failed work', async (t) => {
  const f = fixture(t);
  f.dependencies.discovery.discover = async () => { throw new Error('Listing unavailable'); };
  f.db.prepare("UPDATE tender_documents SET ingestion_status='failed',next_retry_at=? WHERE id='d'")
    .run(new Date(Date.now() + 3600000).toISOString());
  const deferred = await f.make().run();
  assert.equal(deferred.processed, 0);
  assert.equal(deferred.discovery.error, 'Listing unavailable');
  f.db.exec("UPDATE tender_documents SET next_retry_at=NULL WHERE id='d'");
  const recovered = await f.make().run();
  assert.equal(recovered.processed, 1);
  assert.equal(f.document().ingestion_status, 'ready');
});

test('item requirements persist across pages with stable IDs, typed SQL filters and transactional replacement', (t) => {
  const f = fixture(t);
  const page = { ...f.pages[0], pageNumber: 2, text: 'Minimum 16 GB RAM. Minimum 512 GB storage.' };
  const pages = [...f.pages, page];
  const chunks = [...f.chunks, { pageNumber: 2, chunks: [page.text] }];
  const ram = { attribute: 'ram', operator: '>=', value: 16, unit: 'GB', requirementType: 'required', pageNumber: 2, evidence: 'Minimum 16 GB RAM' };
  const storage = { ...ram, attribute: 'storage_capacity', value: 512, evidence: 'Minimum 512 GB storage' };
  const structured = { items: [{ ...f.items[0], requirements: [ram, storage] }], extensions: [] };
  f.passages.persist(f.document(), pages, chunks, structured);
  const before = f.db.prepare('SELECT * FROM tender_item_requirements ORDER BY id').all();
  const searchBefore = f.db.prepare('SELECT * FROM item_search').all();
  assert.equal(f.db.prepare('SELECT item_id FROM item_search WHERE item_search MATCH ?').get('MacBook AND RAM').item_id,
    f.db.prepare('SELECT id FROM tender_items').get().id);
  assert.equal(before.length, 2);
  assert.equal(typeof before[0].value, 'number');
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM tender_item_requirements WHERE attribute='RAM' AND value>=16 AND unit='gb'").get().n, 1);
  assert.equal(f.document().structured_version, 2);
  f.passages.persist(f.document(), pages, chunks, structured);
  assert.deepEqual(f.db.prepare('SELECT * FROM tender_item_requirements ORDER BY id').all(), before);
  assert.deepEqual(f.db.prepare('SELECT * FROM item_search').all(), searchBefore);
  assert.throws(() => f.passages.persist(f.document(), pages, chunks,
    { items: [{ ...f.items[0], requirements: [{ ...ram, value: {} }] }], extensions: [] }));
  assert.deepEqual(f.db.prepare('SELECT * FROM tender_item_requirements ORDER BY id').all(), before);
  assert.deepEqual(f.db.prepare('SELECT * FROM item_search').all(), searchBefore);
  f.passages.persist(f.document(), pages, chunks, { items: [{ ...f.items[0], requirements: [ram] }], extensions: [] });
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 1);
  assert.equal(f.db.prepare('SELECT item_id FROM item_search WHERE item_search MATCH ?').get('storage'), undefined);
});

test('old ready documents receive requirements on reprocessing and failures preserve their ready state', async (t) => {
  const f = fixture(t);
  f.db.exec("UPDATE tender_documents SET ingestion_status='ready',procurement_number='126112026-1' WHERE id='d'");
  const requirement = { attribute: 'processor', operator: '=', value: 'M1', unit: null, requirementType: 'required',
    pageNumber: 1, evidence: 'MacBook Air M1 quantity 10' };
  f.items[0].requirements = [requirement];
  assert.equal((await f.make().run('d')).processed, 1);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 1);
  assert.equal((await f.make().run('d')).unchanged, 1);
  f.db.exec("UPDATE tender_documents SET structured_version=0 WHERE id='d'");
  f.dependencies.structured.extract = async () => { throw new Error('Temporary Kimi failure'); };
  const failure = await f.make().run('d');
  assert.equal(failure.failed.length, 1);
  assert.equal(f.document().ingestion_status, 'ready');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 1);
});

test('every returned extraction entry persists for reconciliation without fabricated page links', (t) => {
  const f = fixture(t);
  const raw = { items: [
    { ...f.items[0], quantity: -5, pageNumber: 999, requirements: [{attribute:'RAM',operator:'between',value:[16,32],pageNumber:'unknown',evidence:'Different wording',requirementType:'mandatory'}] },
    { ...f.items[0], quantity: 'ten' }, null,
  ], extensions:[{newDeadline:'next Friday',previousDeadline:'yesterday'}] };
  const parsed = parseStructured(JSON.stringify(raw));
  f.passages.persist(f.document(), f.pages, f.chunks, parsed);
  const items = f.db.prepare('SELECT * FROM tender_items ORDER BY rowid').all();
  assert.equal(items.length,3);
  assert.equal(items[0].quantity,-5);
  assert.equal(items[0].document_page_id,null);
  assert.equal(items[0].source_page_number,999);
  assert.equal(items[1].quantity,'ten');
  assert.equal(items[2].item_name,null);
  assert.equal(items[2].raw_extraction,'null');
  assert.equal(items.every(item=>item.reconciliation_status==='unreviewed'),true);
  const requirement = f.db.prepare('SELECT * FROM tender_item_requirements').get();
  assert.equal(requirement.value,'[16,32]');
  assert.equal(requirement.operator,'between');
  assert.equal(requirement.document_page_id,null);
  assert.deepEqual(JSON.parse(requirement.raw_extraction),raw.items[0].requirements[0]);
  assert.deepEqual(JSON.parse(f.document().structured_extraction),raw);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM item_search').get().n,3);
  f.passages.persist(f.document(), f.pages, f.chunks, parsed);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_items').get().n,3);
  assert.equal(f.db.prepare('PRAGMA foreign_key_check').all().length,0);
});
