import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { ConfigService, PROJECT_ROOT } from '../config.service';
import { DatabaseService } from '../database.service';
import type { DocumentRecord } from './download.service';
import type { ExtractedPage } from './extraction.service';
import type { StructuredTender } from './structured.service';

export function stableId(...parts: (string | number)[]): string {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export interface PageChunks { pageNumber: number; chunks: string[] }

@Injectable()
export class PassagesService {
  constructor(private readonly config: ConfigService, private readonly database: DatabaseService) {}

  async chunk(pages: ExtractedPage[], signal?: AbortSignal): Promise<PageChunks[]> {
    const signature = createHash('sha256').update(JSON.stringify(pages)).digest('hex');
    const directory = resolve(this.config.values.documentStoragePath, '../chunks', signature + '-e5-v1');
    const source = resolve(directory, 'source.json');
    const output = resolve(directory, 'passages.json');
    await mkdir(directory, { recursive: true });
    try { await readFile(output); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await writeFile(source, JSON.stringify(pages));
      try {
        await promisify(execFile)(this.config.values.extraction.python,
          [resolve(PROJECT_ROOT, 'apps/api/scripts/chunk_pages.py'), source, output], {
            timeout: 300_000, maxBuffer: 1024 * 1024, signal,
            env: { ...process.env, HF_HOME: resolve(PROJECT_ROOT, '.data/models') },
          });
      } catch { throw new Error('Embedding tokenizer failed; check the Docling Python environment and model cache'); }
    }
    const chunks = JSON.parse(await readFile(output, 'utf8')) as PageChunks[];
    if (!Array.isArray(chunks) || chunks.length !== pages.length || chunks.some((page, index) =>
      page.pageNumber !== pages[index].pageNumber || !Array.isArray(page.chunks)
      || page.chunks.some((text) => typeof text !== 'string' || !text.trim()))) {
      throw new Error('Tokenizer returned invalid page passages');
    }
    return chunks;
  }

  persist(document: DocumentRecord, pages: ExtractedPage[], chunks: PageChunks[], structured: StructuredTender) {
    if (pages.length !== chunks.length || pages.some((page, index) => page.pageNumber !== chunks[index].pageNumber)) {
      throw new Error('Page and passage coordinates do not match');
    }
    const db = this.database.connection;
    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const [index, page] of pages.entries()) {
        const id = stableId(document.id, 'page', page.pageNumber);
        db.prepare(`INSERT INTO document_pages(id,tender_document_id,page_number,extracted_text,extraction_method)
          VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET extracted_text=excluded.extracted_text,extraction_method=excluded.extraction_method`)
          .run(id, document.id, page.pageNumber, page.text, page.extractionMethod);
        for (const [chunkIndex, text] of chunks[index].chunks.entries()) {
          const passageId = stableId(id, 'chunk', chunkIndex);
          db.prepare(`INSERT INTO passages(id,document_page_id,chunk_index,text) VALUES (?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET text=excluded.text,embedding_model=CASE WHEN passages.text=excluded.text THEN passages.embedding_model ELSE NULL END`)
            .run(passageId, id, chunkIndex, text);
        }
        db.prepare('DELETE FROM passages WHERE document_page_id=? AND chunk_index>=?').run(id, chunks[index].chunks.length);
      }
      db.prepare('DELETE FROM tender_items WHERE document_page_id IN (SELECT id FROM document_pages WHERE tender_document_id=?)').run(document.id);
      for (const item of structured.items) {
        const pageId = stableId(document.id, 'page', item.pageNumber);
        const itemId = stableId(document.id, 'item', item.lotNumber ?? '', item.itemNumber ?? item.itemName);
        db.prepare(`INSERT INTO tender_items(id,tender_id,document_page_id,item_name,manufacturer,processor,quantity,requirement_type)
          VALUES (?,?,?,?,?,?,?,?)`).run(itemId, document.tender_id,
            pageId, item.itemName, item.manufacturer, item.processor, item.quantity, item.requirementType);
        for (const requirement of item.requirements) {
          db.prepare(`INSERT INTO tender_item_requirements
            (id,tender_item_id,document_page_id,attribute,operator,value,unit,requirement_type,evidence)
            VALUES (?,?,?,?,?,?,?,?,?)`).run(stableId(itemId, 'requirement', requirement.attribute, requirement.operator, JSON.stringify(requirement.value),
              requirement.unit ?? '', requirement.requirementType, requirement.pageNumber, requirement.evidence), itemId,
              stableId(document.id, 'page', requirement.pageNumber), requirement.attribute, requirement.operator,
              requirement.value, requirement.unit, requirement.requirementType, requirement.evidence);
        }
      }
      for (const extension of structured.extensions) {
        db.prepare(`INSERT INTO tender_extensions(id,tender_id,tender_document_id,previous_deadline,new_deadline,announced_at)
          VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET previous_deadline=excluded.previous_deadline,
          new_deadline=excluded.new_deadline,announced_at=excluded.announced_at`)
          .run(stableId(document.id, 'extension', extension.newDeadline), document.tender_id, document.id,
            extension.previousDeadline, extension.newDeadline, document.published_at);
      }
      // Only the newest dated announcement may replace the current deadline; replays of older notices cannot rewind it.
      const latest = db.prepare(`SELECT new_deadline FROM tender_extensions WHERE tender_id=? AND announced_at IS NOT NULL
        ORDER BY announced_at DESC, new_deadline DESC LIMIT 1`).get(document.tender_id) as { new_deadline: string } | undefined;
      if (latest) db.prepare(`UPDATE tenders SET submission_deadline=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`)
        .run(latest.new_deadline, document.tender_id);
      db.prepare('UPDATE tender_documents SET structured_version=1 WHERE id=?').run(document.id);
      db.exec('COMMIT;');
      return db.prepare(`SELECT p.id,p.text FROM passages p JOIN document_pages pg ON pg.id=p.document_page_id
        WHERE pg.tender_document_id=? ORDER BY pg.page_number,p.chunk_index`).all(document.id) as { id: string; text: string }[];
    } catch (error) { db.exec('ROLLBACK;'); throw error; }
  }
}
