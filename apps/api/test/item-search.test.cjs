const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { migrateDatabase } = require('../dist/database/migrations');

function fixture(t, legacy = false) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  if (legacy) db.exec(readFileSync(join(__dirname,'fixtures/schema-v6.sql'),'utf8')); else migrateDatabase(db);
  db.exec("INSERT INTO tenders(id,title,issuing_authority,source_url,start_date) VALUES ('t','Hardware','PITB','https://pitb.gov.pk/tendernotices','2026-12-01')");
  db.exec("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url) VALUES ('d','t','Hardware','bidding_document','https://pitb.gov.pk/hardware.pdf')");
  for (const page of [1, 2]) db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run(`page-${page}`, 'd', page, 'Source text', 'text');
  const item = (id, name) => legacy ? db.prepare('INSERT INTO tender_items VALUES (?,?,?,?,?,?,?)').run(id,'t','page-1',name,null,1,'required') : db.prepare('INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,manufacturer,quantity,requirement_type) VALUES (?,?,?,?,?,?,?,?)').run(id,'t','d','page-1',name,null,1,'required');
  const requirement = (id, itemId, evidence, page = 1) => db.prepare('INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,operator,value,unit,requirement_type,evidence) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, itemId, `page-${page}`, 'feature', '=', evidence, null, 'required', evidence);
  const search = (query) => db.prepare('SELECT item_id FROM item_search WHERE item_search MATCH ? ORDER BY item_id').all(query).map(row => row.item_id);
  return { db, item, requirement, search };
}

test('version 5 backfill indexes existing items and distinct quotations without changing canonical records', (t) => {
  const { db, item, requirement } = fixture(t,true);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'item_search_%'").all()) db.exec(`DROP TRIGGER ${name}`);
  db.exec('DROP TABLE item_search; DROP VIEW item_search_source; PRAGMA user_version=5;');
  item('a','MacBook Air'); item('b','Printer');
  requirement('first','a','Processor M1 or equivalent'); requirement('duplicate','a','Processor M1 or equivalent');
  migrateDatabase(db);
  assert.equal(db.prepare('SELECT count(*) AS n FROM item_search').get().n, 2);
  assert.equal(db.prepare("SELECT evidence_text FROM item_search WHERE item_id='a'").get().evidence_text, 'Processor M1 or equivalent');
  assert.equal(db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 2);
  assert.equal(db.prepare('SELECT item_id FROM item_search WHERE item_search MATCH ?').get('MacBook AND M1').item_id, 'a');
  const before = db.prepare('SELECT * FROM item_search ORDER BY item_id').all();
  migrateDatabase(db);
  assert.deepEqual(db.prepare('SELECT * FROM item_search ORDER BY item_id').all(), before);
});

test('matches span an item name and its evidence pages while remaining scoped to the same item', (t) => {
  const f = fixture(t);
  f.item('laptop', 'MacBook Air');
  f.item('printer', 'Laser printer');
  f.requirement('processor', 'laptop', 'Processor M1 or equivalent');
  f.requirement('memory', 'laptop', 'Minimum 16 GB RAM', 2);
  f.requirement('duplex', 'printer', 'Automatic duplex printing supported');
  assert.deepEqual(f.search('macbook AND "M1" AND RAM'), ['laptop']);
  assert.deepEqual(f.search('MacBook AND duplex'), []);
  assert.deepEqual(f.search('printer'), ['printer']);
  assert.deepEqual(f.search('item_id:laptop'), []);
  const joined = f.db.prepare(`SELECT i.id,t.title FROM item_search JOIN tender_items i ON i.id=item_search.item_id
    JOIN tenders t ON t.id=i.tender_id WHERE item_search MATCH ? AND t.start_date>=?`);
  assert.equal(joined.get('MacBook AND M1', '2026-11-01').id, 'laptop');
  assert.equal(joined.get('MacBook AND M1', '2027-01-01'), undefined);
});

test('requirement edits, reassignment and deletion update old and new item postings', (t) => {
  const f = fixture(t);
  f.item('a', 'Laptop');
  f.item('b', 'Tablet');
  f.requirement('feature', 'a', 'Processor M1 or equivalent');
  assert.deepEqual(f.search('M1'), ['a']);
  f.db.prepare('UPDATE tender_item_requirements SET evidence=? WHERE id=?').run('Processor M2 or equivalent', 'feature');
  assert.deepEqual(f.search('M1'), []);
  assert.deepEqual(f.search('M2'), ['a']);
  f.db.exec("UPDATE tender_item_requirements SET tender_item_id='b' WHERE id='feature'");
  assert.deepEqual(f.search('M2'), ['b']);
  f.db.exec("DELETE FROM tender_item_requirements WHERE id='feature'");
  assert.deepEqual(f.search('M2'), []);
  assert.deepEqual(f.search('Tablet'), ['b']);
});

test('item renames, row identifiers and cascading deletion cannot leave stale search entries', (t) => {
  const f = fixture(t);
  f.item('a', 'Laptop');
  f.requirement('feature', 'a', 'Processor M1 or equivalent');
  f.db.exec("UPDATE tender_items SET item_name='MacBook Air',rowid=100 WHERE id='a'");
  assert.deepEqual(f.search('Laptop'), []);
  assert.deepEqual(f.search('MacBook AND M1'), ['a']);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM item_search').get().n, 1);
  f.db.exec("DELETE FROM tender_items WHERE id='a'");
  assert.deepEqual(f.search('MacBook OR M1'), []);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM item_search').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 0);
});

test('FTS postings roll back with canonical writes and satisfy the FTS integrity check', (t) => {
  const f = fixture(t);
  f.item('a', 'Laptop');
  f.db.exec('BEGIN IMMEDIATE');
  f.requirement('feature', 'a', 'Processor M1 or equivalent');
  assert.deepEqual(f.search('M1'), ['a']);
  f.db.exec('ROLLBACK');
  assert.deepEqual(f.search('M1'), []);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tender_item_requirements').get().n, 0);
  f.db.exec("INSERT INTO item_search(item_search) VALUES ('integrity-check')");
  assert.equal(f.db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('a failed FTS migration preserves the old schema and existing records', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE tender_items(id TEXT PRIMARY KEY,item_name TEXT NOT NULL);
    CREATE TABLE tender_item_requirements(tender_item_id TEXT,evidence TEXT);
    CREATE TABLE item_search(note TEXT);
    INSERT INTO tender_items VALUES ('a','MacBook Air');
    INSERT INTO item_search VALUES ('keep existing data');
    PRAGMA user_version=5;`);
  assert.throws(() => migrateDatabase(db), /already exists/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5);
  assert.equal(db.prepare('SELECT item_name FROM tender_items').get().item_name, 'MacBook Air');
  assert.equal(db.prepare('SELECT note FROM item_search').get().note, 'keep existing data');
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='item_search_source'").get().n, 0);
});
