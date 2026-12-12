const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { readConfiguration } = require('../dist/config.service');
const { migrateDatabase } = require('../dist/database/migrations');
const { DownloadService, storedFile } = require('../dist/ingestion/download.service');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'tenderx-download-'));
  const db = new DatabaseSync(':memory:');
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  migrateDatabase(db);
  db.exec("INSERT INTO tenders(id,title,issuing_authority,source_url) VALUES ('t','Tender','PITB','https://pitb.gov.pk/tendernotices')");
  db.exec("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url) VALUES ('d','t','Document','bidding_document','https://pitb.gov.pk/system/files/test.pdf')");
  const config = readConfiguration({ DOCUMENT_STORAGE_PATH: root, MAX_PDF_SIZE_MB: '1' });
  return { root, db, service: new DownloadService({ values: config }, { connection: db }), document: () => db.prepare('SELECT * FROM tender_documents ORDER BY rowid DESC LIMIT 1').get() };
}

test('downloads atomically, skips identical content, repairs a corrupt file and preserves changed versions', async (t) => {
  const f = fixture(t);
  const original = Buffer.from('%PDF-1.7\nfirst\n%%EOF');
  const first = await f.service.download(f.document(), async () => new Response(original));
  assert.equal(first.changed, true);
  assert.deepEqual(readFileSync(first.path), original);
  assert.equal(f.document().ingestion_status, 'pending');
  const repeated = await f.service.download(f.document(), async () => new Response(original));
  assert.equal(repeated.changed, false);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_documents').get().n, 1);
  writeFileSync(first.path, 'corrupt');
  await f.service.download(f.document(), async () => new Response(original));
  assert.deepEqual(readFileSync(first.path), original);
  const changed = await f.service.download(f.document(), async () => new Response('%PDF-1.7\nsecond\n%%EOF'));
  assert.notEqual(changed.document.id, first.document.id);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_documents').get().n, 2);
  assert.deepEqual(readFileSync(first.path), original);
  assert.equal(readdirSync(join(f.root, 'tenders/t')).some(name => name.endsWith('.tmp')), false);
});

test('rejects HTML, excessive sizes, non-source redirects and path traversal without changing records', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.service.download(f.document(), async () => new Response('<html>blocked</html>')), /not a PDF/);
  await assert.rejects(f.service.download(f.document(), async () => new Response('x', { headers: { 'content-length': '2000000' } })), /size limit/);
  await assert.rejects(f.service.download(f.document(), async () => new Response('%PDF-' + 'a'.repeat(1024 * 1024))), /size limit/);
  await assert.rejects(f.service.download(f.document(), async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/private' } })), /outside/);
  await assert.rejects(f.service.download(f.document(), async () => new Response('', { status: 403 })), /HTTP 403/);
  assert.throws(() => storedFile(f.root, '../outside.pdf'), /leaves/);
  assert.equal(f.document().sha256, null);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_documents').get().n, 1);
});

test('follows source redirects without accepting an unbounded redirect loop', async (t) => {
  const f = fixture(t);
  let calls = 0;
  await f.service.download(f.document(), async (url) => {
    calls++;
    if (calls === 1) return new Response(null, { status: 302, headers: { location: '/system/files/canonical.pdf' } });
    assert.equal(url.href, 'https://pitb.gov.pk/system/files/canonical.pdf');
    return new Response('%PDF-1.7\n%%EOF');
  });
  assert.equal(calls, 2);
  await assert.rejects(f.service.download(f.document(), async () => new Response(null, { status: 302, headers: { location: '/loop' } })), /redirect chain/);
});
