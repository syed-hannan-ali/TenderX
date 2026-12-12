const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { migrateDatabase } = require('../dist/database/migrations');
const { extractDocumentNumber, matchDocument } = require('../dist/ingestion/document-matching');

const pages = (number) => [{ pageNumber: 1, text: `Tender Document No.: ${number}`, extractionMethod: 'text', tables: [] }];
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  t.after(() => db.close());
  const add = (id, type = 'bidding_document', title = 'Hardware (EGOV-26)', authority = 'PITB') => {
    db.prepare('INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url,start_date,submission_deadline) VALUES (?,?,?,?,?,?,?)')
      .run(id, title, 'EGOV-26', authority, 'https://pitb.gov.pk/tendernotices', type === 'bidding_document' ? '2026-11-26' : null,
        type === 'bidding_document' ? '2026-12-11' : null);
    db.prepare('INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,published_at) VALUES (?,?,?,?,?,?)')
      .run(`doc-${id}`, id, title, type, `https://pitb.gov.pk/system/files/${id}.pdf`, type === 'bidding_document' ? '2026-11-26' : '2026-12-09');
    return db.prepare('SELECT * FROM tender_documents WHERE id=?').get(`doc-${id}`);
  };
  return { db, add, match: (document, number) => matchDocument(db, document, pages(number)) };
}

test('cover numbers normalize whitespace/dashes and only recognized corrigendum suffixes', () => {
  assert.deepEqual(extractDocumentNumber(pages('126112026 – 1C-2'), 'amendment'),
    { documentNumber: '126112026-1C-2', procurementNumber: '126112026-1' });
  assert.equal(extractDocumentNumber(pages('126112026-1C'), 'bidding_document').procurementNumber, '126112026-1C');
  assert.equal(extractDocumentNumber(pages('126112026-1A'), 'amendment').procurementNumber, '126112026-1A');
  assert.throws(() => extractDocumentNumber(pages('not available'), 'amendment'), /missing/);
  assert.throws(() => extractDocumentNumber([{ ...pages('126112026-1')[0], text: 'Tender Document No.: 126112026-1\nTender Document No.: 212012026-1' }], 'amendment'), /Conflicting/);
});

test('PDF numbers join renamed amendments and separate identical titles with reused references', (t) => {
  const f = fixture(t);
  const original = f.match(f.add('original'), '126112026-1');
  const older = f.match(f.add('older'), '212012026-1');
  assert.notEqual(original.tender_id, older.tender_id);
  const amendment = f.match(f.add('amendment', 'amendment', 'Corrigendum: entirely different wording'), '126112026-1C');
  assert.equal(amendment.tender_id, original.tender_id);
  assert.equal(amendment.document_number, '126112026-1C');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM tenders').get().n, 2);
  assert.equal(f.match(amendment, '126112026-1C').tender_id, original.tender_id);
});

test('originals found after amendments complete the provisional tender and preserve indexed evidence/deadlines', (t) => {
  const f = fixture(t);
  const amendment = f.match(f.add('amendment', 'amendment'), '126112026-1C');
  f.db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run('evidence', amendment.id, 1, 'Existing amendment evidence', 'text');
  f.db.prepare("INSERT INTO tender_extensions(id,tender_id,tender_document_id,new_deadline,announced_at,reconciliation_status) VALUES (?,?,?,?,?,'reconciled')")
    .run('extension', amendment.tender_id, amendment.id, '2026-12-18', '2026-12-09');
  const original = f.match(f.add('original', 'bidding_document', 'Original procurement title'), '126112026-1');
  assert.equal(original.tender_id, amendment.tender_id);
  const tender = f.db.prepare('SELECT * FROM tenders WHERE id=?').get(original.tender_id);
  assert.equal(tender.title, 'Original procurement title');
  assert.equal(tender.start_date, '2026-11-26');
  assert.equal(tender.submission_deadline, '2026-12-18');
  assert.equal(f.db.prepare('SELECT tender_document_id FROM document_pages').get().tender_document_id, amendment.id);
});

test('issuer scope, missing numbers and unsupported suffixes cannot create false parent links', (t) => {
  const f = fixture(t);
  const original = f.match(f.add('original'), '126112026-1');
  const external = f.match(f.add('external', 'bidding_document', 'Other authority', 'OTHER'), '126112026-1');
  assert.notEqual(external.tender_id, original.tender_id);
  const unsupported = f.match(f.add('unsupported', 'amendment'), '126112026-1A');
  assert.notEqual(unsupported.tender_id, original.tender_id);
  const missing = f.add('missing', 'amendment');
  assert.throws(() => matchDocument(f.db, missing, [{ ...pages('')[0], text: 'EGOV-26 only' }]), /missing/);
  assert.equal(f.db.prepare('SELECT procurement_number FROM tender_documents WHERE id=?').get(missing.id).procurement_number, null);
});

test('legacy title-based groups split before persistence when document numbers differ', (t) => {
  const f = fixture(t);
  const original = f.match(f.add('original'), '126112026-1');
  const amendment = f.add('amendment', 'amendment');
  f.db.prepare('UPDATE tender_documents SET tender_id=? WHERE id=?').run(original.tender_id, amendment.id);
  const split = f.match({ ...amendment, tender_id: original.tender_id }, '212012026-1C');
  assert.notEqual(split.tender_id, original.tender_id);
  assert.equal(f.db.prepare('SELECT start_date FROM tenders WHERE id=?').get(split.tender_id).start_date, null);
});

test('ambiguous groups and corrections that would move existing evidence roll back', (t) => {
  const f = fixture(t);
  f.match(f.add('original'), '126112026-1');
  const amendment = f.add('amendment', 'amendment');
  f.db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run('evidence', amendment.id, 1, 'Indexed evidence', 'text');
  assert.throws(() => f.match(amendment, '126112026-1C'), /existing PDF evidence/);
  assert.equal(f.db.prepare('SELECT tender_id,procurement_number FROM tender_documents WHERE id=?').get(amendment.id).tender_id, amendment.tender_id);
  assert.equal(f.db.prepare('SELECT procurement_number FROM tender_documents WHERE id=?').get(amendment.id).procurement_number, null);
  const duplicate = f.add('duplicate');
  f.db.prepare('UPDATE tender_documents SET procurement_number=? WHERE id=?').run('126112026-1', duplicate.id);
  const another = f.add('another', 'amendment');
  assert.throws(() => f.match(another, '126112026-1C'), /multiple tenders/);
});
