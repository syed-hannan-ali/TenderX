const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { migrateDatabase } = require('../dist/database/migrations');
const { DatabaseService } = require('../dist/database.service');
const { readConfiguration } = require('../dist/config.service');

function fixture(t, legacy = false) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  if (legacy) db.exec(readFileSync(join(__dirname,'fixtures/schema-v6.sql'),'utf8'));
  else migrateDatabase(db);
  for (const id of ['a', 'b']) {
    db.prepare('INSERT INTO tenders(id,title,issuing_authority,source_url) VALUES (?,?,?,?)')
      .run(id, `Tender ${id}`, 'PITB', `https://pitb.gov.pk/${id}`);
    db.prepare('INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url) VALUES (?,?,?,?,?)')
      .run(`doc-${id}`, id, 'Bidding document', 'bidding_document', `https://pitb.gov.pk/${id}.pdf`);
    db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)')
      .run(`page-${id}`, `doc-${id}`, 47, 'Comparable-project requirements', 'text');
  }
  return db;
}

test('migrations are repeatable and persisted data survives database reopening', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tenderx-db-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { values: readConfiguration({ SQLITE_PATH: join(root, 'nested/app.sqlite') }) };
  let service = new DatabaseService(config);
  service.connection.prepare('INSERT INTO tenders(id,title,issuing_authority,source_url) VALUES (?,?,?,?)')
    .run('persisted', 'Persisted tender', 'PITB', 'https://pitb.gov.pk/tendernotices');
  service.onApplicationShutdown();
  service = new DatabaseService(config);
  try {
    assert.equal(service.connection.prepare('SELECT count(*) AS count FROM tenders').get().count, 1);
    assert.equal(service.connection.prepare('PRAGMA user_version').get().user_version, 8);
    assert.equal(service.connection.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(service.connection.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(service.connection.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name NOT LIKE 'item_search%'").get().count, 11);
    assert.equal(service.connection.prepare("SELECT count(*) AS count FROM pragma_table_info('passages') WHERE name='embedding'").get().count, 0);
  } finally { service.onApplicationShutdown(); }
});

test('document versions can share a resource URL while source records remain protected', (t) => {
  const db = fixture(t);
  db.exec("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url) SELECT 'doc-a-v2',tender_id,title,document_type,resource_url FROM tender_documents WHERE id='doc-a'");
  assert.equal(db.prepare('SELECT count(*) AS count FROM tender_documents WHERE tender_id=?').get('a').count, 2);
  assert.throws(() => db.prepare('DELETE FROM tenders WHERE id=?').run('a'), /FOREIGN KEY/);
  assert.throws(() => db.prepare('DELETE FROM tender_documents WHERE id=?').run('doc-a'), /FOREIGN KEY/);
});

test('version 2 upgrades preserve document identity, existing pages and readiness', (t) => {
  const db = fixture(t, true);
  dropItemSearch(db);
  db.exec(`ALTER TABLE tender_items ADD COLUMN processor TEXT;
    DROP TABLE tender_item_requirements;
    DROP TRIGGER item_requirements_parent_update;
    DROP TRIGGER item_requirements_page_update;
    ALTER TABLE tender_documents DROP COLUMN structured_version;
    DROP INDEX tender_documents_procurement;
    ALTER TABLE tender_documents DROP COLUMN document_number;
    ALTER TABLE tender_documents DROP COLUMN procurement_number;
    UPDATE tender_documents SET ingestion_status='ready' WHERE id='doc-a';
    PRAGMA user_version=2;`);
  migrateDatabase(db);
  assert.equal(db.prepare("SELECT ingestion_status,document_number FROM tender_documents WHERE id='doc-a'").get().ingestion_status, 'ready');
  assert.equal(db.prepare("SELECT document_number FROM tender_documents WHERE id='doc-a'").get().document_number, null);
  assert.equal(db.prepare("SELECT structured_version FROM tender_documents WHERE id='doc-a'").get().structured_version, 0);
  assert.equal(db.prepare("SELECT tender_document_id FROM document_pages WHERE id='page-a'").get().tender_document_id, 'doc-a');
});

test('page and passage coordinates are unique and valid; foreign keys and enum values are enforced', (t) => {
  const db = fixture(t);
  assert.throws(() => db.exec("INSERT INTO document_pages VALUES ('duplicate','doc-a',47,'','text')"), /UNIQUE/);
  assert.throws(() => db.exec("INSERT INTO document_pages VALUES ('zero','doc-a',0,'','text')"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO document_pages VALUES ('missing','unknown',1,'','text')"), /FOREIGN KEY/);
  assert.throws(() => db.exec("UPDATE document_pages SET extraction_method='unknown' WHERE id='page-a'"), /CHECK/);
  assert.throws(() => db.exec("UPDATE tender_documents SET ingestion_status='complete' WHERE id='doc-a'"), /CHECK/);
  assert.throws(() => db.exec("UPDATE tender_documents SET document_type='unknown' WHERE id='doc-a'"), /CHECK/);
  db.exec("INSERT INTO passages VALUES ('chunk','page-a',0,'Comparable projects',NULL)");
  assert.throws(() => db.exec("INSERT INTO passages VALUES ('duplicate-chunk','page-a',0,'Duplicate',NULL)"), /UNIQUE/);
  assert.throws(() => db.exec("INSERT INTO passages VALUES ('negative','page-a',-1,'Invalid',NULL)"), /CHECK/);
});

test('extensions and items cannot cite another tender; parent changes cannot invalidate provenance', (t) => {
  const db = fixture(t);
  assert.throws(() => db.exec("INSERT INTO tender_extensions(id,tender_id,tender_document_id,new_deadline) VALUES ('ext','a','doc-b','2026-12-30')"), /FOREIGN KEY/);
  db.exec("INSERT INTO tender_extensions(id,tender_id,tender_document_id,new_deadline) VALUES ('ext','a','doc-a','2026-12-30')");
  const insertItem = db.prepare('INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,manufacturer,quantity,requirement_type) VALUES (?,?,?,?,?,?,?,?)');
  assert.throws(() => insertItem.run('wrong', 'a', 'doc-a', 'page-b', 'MacBook Air', 'Apple', 10, 'required'), /same tender/);
  insertItem.run('item', 'a', 'doc-a', 'page-a', 'MacBook Air', 'Apple', 10, 'required');
  assert.throws(() => db.exec("UPDATE tender_items SET document_page_id='page-b' WHERE id='item'"), /same tender/);
  assert.throws(() => db.exec("UPDATE document_pages SET tender_document_id='doc-b' WHERE id='page-a'"), /provenance/);
  assert.throws(() => db.exec("UPDATE tender_documents SET tender_id='b' WHERE id='doc-a'"), /provenance|FOREIGN KEY/);
  db.exec("UPDATE tender_items SET quantity=0 WHERE id='item'");
  db.exec("UPDATE tender_items SET requirement_type='mandatory' WHERE id='item'");
  db.exec("UPDATE tender_items SET quantity=NULL WHERE id='item'");
  assert.equal(db.prepare("SELECT count(*) AS count FROM tender_items WHERE manufacturer='apple'").get().count, 1);
});

test('a failed migration rolls back its partial work without deleting pre-existing records', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE tender_extensions(id TEXT); INSERT INTO tender_extensions VALUES ('keep-me');");
  assert.throws(() => migrateDatabase(db), /already exists/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(db.prepare('SELECT id FROM tender_extensions').get().id, 'keep-me');
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name='tenders'").get().count, 0);
  db.exec('PRAGMA user_version=9');
  assert.throws(() => migrateDatabase(db), /newer/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 9);
});

test('child requirements enforce typed comparisons, same-document evidence and provenance after parent edits', (t) => {
  const db = fixture(t);
  db.exec("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url) VALUES ('same-tender-doc','a','Other PDF','amendment','https://pitb.gov.pk/other.pdf')");
  db.exec("INSERT INTO document_pages VALUES ('other-page','same-tender-doc',1,'Other PDF text','text')");
  db.exec("INSERT INTO document_pages VALUES ('spec-page','doc-a',48,'Minimum 16 GB RAM','text')");
  db.exec("INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,manufacturer,quantity,requirement_type) VALUES ('item','a','doc-a','page-a','Laptop',NULL,10,'required')");
  const insert = db.prepare('INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,operator,value,unit,requirement_type,evidence) VALUES (?,?,?,?,?,?,?,?,?)');
  insert.run('ram', 'item', 'spec-page', 'ram', '>=', 16, 'GB', 'required', 'Minimum 16 GB RAM');
  assert.throws(() => insert.run('wrong-doc', 'item', 'other-page', 'ram', '>=', 16, 'GB', 'required', 'Minimum 16 GB RAM'), /item document/);
  assert.throws(() => insert.run('wrong-tender', 'item', 'page-b', 'ram', '>=', 16, 'GB', 'required', 'Minimum 16 GB RAM'), /item document/);
  insert.run('string-bound', 'item', 'spec-page', 'ram', '>=', '16', 'GB', 'required', 'Minimum 16 GB RAM');
  insert.run('bad-operator', 'item', 'spec-page', 'ram', 'approx', 16, 'GB', 'required', 'Minimum 16 GB RAM');
  assert.throws(() => db.exec("UPDATE tender_item_requirements SET document_page_id='other-page' WHERE id='ram'"), /item document/);
  assert.throws(() => db.exec("UPDATE tender_items SET document_page_id='other-page' WHERE id='item'"), /same tender document|requirement provenance/);
  assert.throws(() => db.exec("UPDATE document_pages SET tender_document_id='same-tender-doc' WHERE id='spec-page'"), /requirement provenance/);
  assert.throws(() => db.exec("UPDATE document_pages SET tender_document_id='same-tender-doc' WHERE id='page-a'"), /requirement provenance/);
  assert.throws(() => db.exec("DELETE FROM document_pages WHERE id='spec-page'"), /FOREIGN KEY/);
  db.exec("DELETE FROM tender_items WHERE id='item'");
  assert.equal(db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 0);
});

function dropItemSearch(db) {
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'item_search_%'").all()) {
    db.exec(`DROP TRIGGER ${name}`);
  }
  db.exec('DROP TABLE item_search; DROP VIEW item_search_source;');
}

function legacyProcessorSchema(db) {
  dropItemSearch(db);
  db.exec(`ALTER TABLE tender_items ADD COLUMN processor TEXT;
    DROP INDEX tender_items_product;
    CREATE INDEX tender_items_product ON tender_items(manufacturer,processor,item_name,requirement_type);
    PRAGMA user_version=4;`);
}

test('processor migration preserves items, locates later-page evidence and avoids duplicate child specifications', (t) => {
  const db = fixture(t, true);
  legacyProcessorSchema(db);
  db.exec("UPDATE document_pages SET extracted_text='Laptop quantity 10. Processor specifications follow.' WHERE id='page-a'");
  db.exec("INSERT INTO document_pages VALUES ('processor-page','doc-a',48,'Processor: Apple M1 or equivalent. Minimum 16 GB RAM.','text')");
  db.exec("INSERT INTO tender_items(id,tender_id,document_page_id,item_name,manufacturer,quantity,requirement_type,processor) VALUES ('item','a','page-a','Laptop','Apple',10,'example','M1')");
  db.exec("INSERT INTO tender_items(id,tender_id,document_page_id,item_name,quantity,requirement_type,processor) VALUES ('existing','a','processor-page','Other laptop',1,'example','M1')");
  db.exec("INSERT INTO tender_item_requirements VALUES ('original','existing','processor-page','processor','=','Apple M1',NULL,'example','Processor: Apple M1 or equivalent.')");
  migrateDatabase(db);
  const migrated = db.prepare("SELECT * FROM tender_item_requirements WHERE tender_item_id='item'").get();
  assert.equal(migrated.value, 'M1');
  assert.equal(migrated.document_page_id, 'processor-page');
  assert.equal(migrated.requirement_type, 'example');
  assert.ok(migrated.evidence.includes('Apple M1'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('tender_items') WHERE name='processor'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM tender_items WHERE manufacturer='Apple'").get().n, 1);
  const before = db.prepare('SELECT * FROM tender_item_requirements ORDER BY id').all();
  migrateDatabase(db);
  assert.deepEqual(db.prepare('SELECT * FROM tender_item_requirements ORDER BY id').all(), before);
  assert.equal(before.length, 2);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('processor migration rolls back ungrounded values and refuses to break an active worker', (t) => {
  const db = fixture(t, true);
  legacyProcessorSchema(db);
  db.exec("INSERT INTO tender_items(id,tender_id,document_page_id,item_name,quantity,requirement_type,processor) VALUES ('item','a','page-a','Laptop',1,'required','M1')");
  db.exec("UPDATE document_pages SET extracted_text='Processor M1 specifications' WHERE id='page-b'");
  assert.throws(() => migrateDatabase(db), /no matching source quotation/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  assert.equal(db.prepare("SELECT processor FROM tender_items WHERE id='item'").get().processor, 'M1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 0);
  db.exec("UPDATE document_pages SET extracted_text='Processor M1 specifications' WHERE id='page-a'");
  db.prepare("INSERT INTO ingestion_worker_lock VALUES ('ingestion',?,'test-owner')").run(process.pid);
  assert.throws(() => migrateDatabase(db), /Stop the active ingestion worker/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  db.exec('DELETE FROM ingestion_worker_lock');
  migrateDatabase(db);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
});

test('processor migration does not treat M10 as an existing M1 requirement', (t) => {
  const db = fixture(t, true);
  legacyProcessorSchema(db);
  db.exec("UPDATE document_pages SET extracted_text='Processor M1 required. Alternative M10 illustrative.' WHERE id='page-a'");
  db.exec("INSERT INTO tender_items(id,tender_id,document_page_id,item_name,quantity,requirement_type,processor) VALUES ('item','a','page-a','Laptop',1,'required','M1')");
  db.exec("INSERT INTO tender_item_requirements VALUES ('alternative','item','page-a','processor','=','M10',NULL,'example','Alternative M10 illustrative.')");
  migrateDatabase(db);
  assert.equal(db.prepare("SELECT count(*) AS n FROM tender_item_requirements WHERE tender_item_id='item' AND value='M1'").get().n, 1);
});
