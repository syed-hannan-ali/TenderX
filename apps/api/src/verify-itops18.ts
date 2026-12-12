import 'reflect-metadata';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ConfigService } from './config.service';
import { DatabaseService } from './database.service';
import { PineconeService } from './ingestion/pinecone.service';
import { storedFile, type DocumentRecord } from './ingestion/download.service';
import { validatePages } from './ingestion/extraction.service';

const expectedQuantities = [10, 4, 1, 1, 2, 1, 1, 1, 1, 2, 2, 4, 2, 1, 2, 1, 3, 2, 3, 3, 4, 1, 1, 1, 1, 1, 1, 1];
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const config = app.get(ConfigService).values;
    const db = app.get(DatabaseService).connection;
    const document = db.prepare(`SELECT d.* FROM tender_documents d JOIN tenders t ON t.id=d.tender_id
      WHERE t.reference_number='ITOPS-18' AND d.ingestion_status='ready' ORDER BY d.rowid DESC LIMIT 1`)
      .get() as unknown as DocumentRecord | undefined;
    assert.ok(document?.sha256 && document.local_file_path, 'Ingest ITOPS-18 before running this verification');
    await access(storedFile(config.documentStoragePath, document.local_file_path));
    const pages = validatePages(JSON.parse(await readFile(resolve(config.documentStoragePath, '../extraction',
      `${document.sha256}-docling-v2-${config.extraction.ocrEnabled}`, 'pages.json'), 'utf8')));
    assert.equal(pages.length, 90);
    const items = db.prepare(`SELECT i.item_name,i.quantity,pg.page_number FROM tender_items i
      JOIN document_pages pg ON pg.id=i.document_page_id WHERE pg.tender_document_id=?`).all(document.id) as unknown as {
        item_name: string; quantity: number; page_number: number }[];
    assert.equal(items.length, 28);
    const declared = new Map<number, number>();
    for (const page of pages.slice(33, 43)) {
      const text = page.text.split('### Native PDF text (source fallback)')[1]?.replace(/\s+/g, ' ') ?? '';
      for (const match of text.matchAll(/Item\s+No\.\s*(\d+)\s*\|\s*([^|]+)\|\s*Qty:\s*(\d+)/gi)) {
        const number = Number(match[1]);
        declared.set(number, Number(match[3]));
        assert.ok(items.some((item) => normalize(item.item_name) === normalize(match[2])
          && item.quantity === Number(match[3]) && item.page_number === page.pageNumber), `Missing source-backed item ${number}`);
      }
    }
    assert.deepEqual([...declared].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]), expectedQuantities);
    const price = new Map<number, number>();
    for (const page of pages.slice(81, 83)) {
      for (const line of page.text.split('\n')) {
        if (!/^\|\s*\d+\s*\|/.test(line)) continue;
        const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
        price.set(Number(cells[0]), Number(cells[6]));
      }
    }
    assert.deepEqual([...price].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]), expectedQuantities);
    for (const brand of ['Lenovo', 'HP', 'Dell', 'Apple', 'ASUS']) assert.ok(pages[86].text.includes(brand), `Annex A is missing ${brand}`);
    assert.match(pages[46].text, /similar in nature/i);
    assert.match(pages[47].text, /16 million and above/i);
    const retrieved = await app.get(PineconeService).search('What prior experience is required?', document.tender_id);
    assert.ok(retrieved.some((passage) => passage.pageNumber === 47 && /similar in nature/i.test(String(passage.text))));
    assert.ok(retrieved.some((passage) => passage.pageNumber === 48 && /16 million/i.test(String(passage.text))));
    assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    const passages = db.prepare(`SELECT count(*) AS n FROM passages p JOIN document_pages pg ON pg.id=p.document_page_id
      WHERE pg.tender_document_id=? AND p.embedding_model IS NOT NULL`).get(document.id) as { n: number };
    console.log(JSON.stringify({ documentId: document.id, pages: pages.length, items: items.length,
      technicalQuantities: '28/28', priceScheduleQuantities: '28/28', annexBrands: '5/5', searchablePassages: passages.n,
      experienceEvidencePages: [47, 48], integrity: 'ok' }, null, 2));
  } finally { await app.close(); }
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Ingestion verification failed'); process.exitCode = 1; });
