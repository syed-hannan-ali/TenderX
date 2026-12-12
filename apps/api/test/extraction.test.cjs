const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validatePages, ExtractionService } = require('../dist/ingestion/extraction.service');
const { readConfiguration } = require('../dist/config.service');

test('extraction requires complete physical PDF page positions while allowing individual blank pages', () => {
  const page = { pageNumber: 1, text: 'Evidence', extractionMethod: 'mixed', tables: ['|Item|Quantity|'] };
  assert.equal(validatePages({ pageCount: 2, pages: [page, { ...page, pageNumber: 2, text: '' }] }).length, 2);
  for (const value of [null, {}, { pageCount: 0, pages: [] }, { pageCount: 2, pages: [page] },
    { pageCount: 1, pages: [{ ...page, pageNumber: 47 }] },
    { pageCount: 1, pages: [{ ...page, text: '' }] },
    { pageCount: 1, pages: [{ ...page, tables: [1] }] },
  ]) assert.throws(() => validatePages(value));
});

test('extraction refuses records without a saved document and valid content hash', async () => {
  const service = new ExtractionService({ values: readConfiguration({}) });
  await assert.rejects(service.extract({ sha256: null, local_file_path: null }), /Download/);
  await assert.rejects(service.extract({ sha256: '../../outside', local_file_path: 'file.pdf' }), /Download/);
});
