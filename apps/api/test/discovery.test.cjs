const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { readConfiguration } = require('../dist/config.service');
const { migrateDatabase } = require('../dist/database/migrations');
const { parsePitbListing } = require('../dist/discovery/pitb-parser');
const { OlostepService } = require('../dist/discovery/olostep.service');
const { DiscoveryService } = require('../dist/discovery/discovery.service');

const source = 'https://pitb.gov.pk/tendernotices';
const html = readFileSync(join(__dirname, 'fixtures/pitb-tendernotices.html'), 'utf8');
const fixture = () => parsePitbListing(html, source);
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const successfulScrape = { object: 'scrape', result: { html_content: html, size_exceeded: false, page_metadata: { status_code: 200 } } };

function service(t, scraper = { scrapeListing: async () => html }, env = {}) {
  const connection = new DatabaseSync(':memory:');
  t.after(() => connection.close());
  migrateDatabase(connection);
  return { connection, discovery: new DiscoveryService({ values: readConfiguration(env) }, { connection }, scraper) };
}

function notice(overrides = {}) {
  return {
    title: 'Procurement of laptops (ITOPS-18)', baseTitle: 'Procurement of laptops (ITOPS-18)',
    referenceNumber: 'ITOPS-18', sourceUrl: source, resourceUrl: 'https://pitb.gov.pk/system/files?file=laptops.pdf',
    publishedAt: '2026-12-01', closingDate: '2026-12-20', documentType: 'bidding_document', ...overrides,
  };
}

test('real PITB fixture preserves title, document links, dates, amendments and pagination', () => {
  const listing = fixture();
  assert.equal(listing.notices.length, 10);
  assert.equal(listing.nextPageUrl, source + '?page=1');
  const tender = listing.notices[0];
  assert.equal(tender.referenceNumber, 'ITOPS-18');
  assert.equal(tender.publishedAt, '2026-12-11');
  assert.equal(tender.closingDate, '2026-12-28');
  assert.equal(tender.resourceUrl, 'https://pitb.gov.pk/system/files?file=BD_ITOPS_18_Published_1.pdf');
  assert.equal(listing.notices[2].documentType, 'amendment');
  assert.equal(listing.notices[4].baseTitle, 'Establishment of Disaster Recovery Data Center at PITB Multan (DC-07)');
  assert.equal(listing.notices[6].referenceNumber, 'EGOV-25R');
});

test('blocked pages, changed columns, invalid dates and unsafe links fail explicitly', () => {
  for (const broken of [
    '<html>Access denied</html>',
    html.replace('Release Date', 'Unknown Date'),
    html.replace('2026-12-11T12:00:00Z', '2026-02-31T12:00:00Z'),
    html.replace('https://pitb.gov.pk/system/files?file=BD_ITOPS_18_Published_1.pdf', 'https://outside.example/file.pdf'),
    html.replace('https://pitb.gov.pk/system/files?file=BD_ITOPS_18_Published_1.pdf', 'javascript:alert(1)'),
    html.replace('BD_ITOPS_18_Published_1.pdf', 'unsupported.exe'),
    html.replace('href="?page=1" title="Go to next page"', 'href="https://outside.example/?page=1" title="Go to next page"'),
  ]) assert.throws(() => parsePitbListing(broken, source));
});

test('visible dates are supported when datetime attributes are absent; extension notices are identified', () => {
  const listing = parsePitbListing(html.replace(/ datetime="[^"]*"/g, '').replace('Corrigendum -', 'Extension notice -'), source);
  assert.equal(listing.notices[0].publishedAt, '2026-12-11');
  assert.equal(listing.notices[2].documentType, 'extension_notice');
});

test('Olostep requests retain navigation and keep credentials on the API request', async () => {
  const olostep = new OlostepService({ values: readConfiguration({ OLOSTEP_API_KEY: 'test-key' }) });
  const result = await olostep.scrapeListing(source, async (url, options) => {
    assert.equal(url, 'https://api.olostep.com/v1/scrapes');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    assert.equal(body.remove_css_selectors, 'none');
    assert.equal(body.transformer, 'none');
    assert.equal(body.url_to_scrape, source);
    assert.deepEqual(body.formats, ['html']);
    return response(successfulScrape);
  });
  assert.equal(result, html);
});

test('Olostep failures, truncated output and unsuccessful source pages cannot enter discovery', async () => {
  const olostep = new OlostepService({ values: readConfiguration({ OLOSTEP_API_KEY: 'test-key' }) });
  await assert.rejects(new OlostepService({ values: readConfiguration({}) }).scrapeListing(source, () => assert.fail()), /OLOSTEP_API_KEY/);
  await assert.rejects(olostep.scrapeListing(source, async () => response({}, 429)), /HTTP 429/);
  for (const body of [null, {}, { object: 'error' },
    { ...successfulScrape, result: { ...successfulScrape.result, size_exceeded: true } },
    { ...successfulScrape, result: { ...successfulScrape.result, page_metadata: { status_code: 403 } } },
    { ...successfulScrape, result: { ...successfulScrape.result, html_content: '' } },
  ]) await assert.rejects(olostep.scrapeListing(source, async () => response(body)), /complete, successful/);
});

test('replaying discovery preserves IDs, timestamps and completed ingestion states', (t) => {
  const { connection, discovery } = service(t);
  const first = discovery.registerNotices(fixture().notices);
  assert.equal(first.documentsCreated, 10);
  assert.equal(first.provisionalTenders.length, 2);
  const before = connection.prepare('SELECT * FROM tenders ORDER BY id').all();
  connection.exec("UPDATE tender_documents SET ingestion_status='ready',local_file_path='existing.pdf' WHERE id=(SELECT id FROM tender_documents LIMIT 1)");
  const second = discovery.registerNotices(fixture().notices);
  assert.equal(second.documentsCreated, 0);
  assert.equal(second.tendersCreated, 0);
  assert.equal(second.documentsExisting, 10);
  assert.deepEqual(connection.prepare('SELECT * FROM tenders ORDER BY id').all(), before);
  assert.equal(connection.prepare("SELECT count(*) AS count FROM tender_documents WHERE ingestion_status='ready'").get().count, 1);
});

test('an amendment discovered first joins its original tender later without inventing its issue date', (t) => {
  const { connection, discovery } = service(t);
  const amendment = notice({ title: 'Addendum-02 - Procurement of laptops (ITOPS-18)', documentType: 'amendment', publishedAt: '2026-12-10', resourceUrl: 'https://pitb.gov.pk/system/files?file=addendum.pdf' });
  const first = discovery.registerNotices([amendment]);
  assert.equal(first.provisionalTenders.length, 1);
  const provisional = connection.prepare('SELECT * FROM tenders').get();
  assert.equal(provisional.start_date, null);
  assert.equal(provisional.submission_deadline, null);
  const second = discovery.registerNotices([notice()]);
  assert.equal(second.tendersCreated, 0);
  assert.equal(second.provisionalTenders.length, 0);
  const tender = connection.prepare('SELECT * FROM tenders').get();
  assert.equal(tender.id, provisional.id);
  assert.equal(tender.start_date, '2026-12-01');
  assert.equal(connection.prepare('SELECT count(*) AS count FROM tender_documents WHERE tender_id=?').get(tender.id).count, 2);
});

test('reused reference numbers in different procurement cycles remain separate', (t) => {
  const { connection, discovery } = service(t);
  discovery.registerNotices([
    notice({ publishedAt: '2025-12-01', resourceUrl: 'https://pitb.gov.pk/system/files?file=old.pdf' }),
    notice(),
    notice({ title: 'Corrigendum - Procurement of laptops (ITOPS-18)', documentType: 'amendment', publishedAt: '2025-12-10', resourceUrl: 'https://pitb.gov.pk/system/files?file=old-amendment.pdf' }),
  ]);
  assert.equal(connection.prepare('SELECT count(*) AS count FROM tenders').get().count, 2);
  const amendment = connection.prepare("SELECT t.start_date FROM tender_documents d JOIN tenders t ON t.id=d.tender_id WHERE d.document_type='amendment'").get();
  assert.equal(amendment.start_date, '2025-12-01');
});

test('ambiguous matches roll back the whole registration transaction', (t) => {
  const { connection, discovery } = service(t);
  for (const id of ['one', 'two']) {
    connection.prepare('INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url,start_date) VALUES (?,?,?,?,?,?)')
      .run(id, 'Procurement of laptops (ITOPS-18)', 'ITOPS-18', 'PITB', source, '2026-12-01');
  }
  assert.throws(() => discovery.registerNotices([
    notice({ baseTitle: 'Another tender', referenceNumber: 'DC-99', publishedAt: '2026-01-01' }), notice(),
  ]), /Ambiguous/);
  assert.equal(connection.prepare('SELECT count(*) AS count FROM tenders').get().count, 2);
  assert.equal(connection.prepare('SELECT count(*) AS count FROM tender_documents').get().count, 0);
});

test('a new procurement cycle does not absorb an older provisional amendment', (t) => {
  const { connection, discovery } = service(t);
  discovery.registerNotices([notice({
    title: 'Corrigendum - Procurement of laptops (ITOPS-18)', documentType: 'amendment',
    publishedAt: '2025-12-10', resourceUrl: 'https://pitb.gov.pk/system/files?file=unmatched-old.pdf',
  })]);
  discovery.registerNotices([notice()]);
  assert.equal(connection.prepare('SELECT count(*) AS count FROM tenders').get().count, 2);
  const original = connection.prepare("SELECT start_date FROM tenders WHERE start_date IS NOT NULL").get();
  assert.equal(original.start_date, '2026-12-01');
});

test('discovery follows pagination up to its explicit budget and reports the continuation URL', async (t) => {
  const calls = [];
  const scraper = { scrapeListing: async (url) => {
    calls.push(url);
    return html.replaceAll('?page=1', '?page=' + calls.length);
  } };
  const { discovery } = service(t, scraper, { PITB_DISCOVERY_MAX_PAGES: '2' });
  const result = await discovery.discover();
  assert.deepEqual(calls, [source, source + '?page=1']);
  assert.equal(result.pagesScanned, 2);
  assert.equal(result.documentsCreated, 10);
  assert.equal(result.documentsExisting, 10);
  assert.deepEqual(result.remainingPages, [source + '?page=2']);
});

test('pagination cycles and failed later pages do not persist a partial discovery batch', async (t) => {
  let calls = 0;
  const { connection, discovery } = service(t, { scrapeListing: async () => {
    if (++calls === 2) throw new Error('Source unavailable');
    return html;
  } });
  await assert.rejects(discovery.discover(), /Source unavailable/);
  assert.equal(connection.prepare('SELECT count(*) AS count FROM tenders').get().count, 0);
  const { discovery: cyclic } = service(t, { scrapeListing: async () => html });
  await assert.rejects(cyclic.discover(), /cycle/);
});
