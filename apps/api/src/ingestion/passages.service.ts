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
      db.prepare('DELETE FROM tender_items WHERE tender_document_id=?').run(document.id);
      const pageId = (number: unknown) => pages.some((page) => page.pageNumber === number)
        ? stableId(document.id, 'page', number as number) : null;
      for (const [index, item] of structured.items.entries()) {
        const itemId = stableId(document.id, 'item-entry', index);
        db.prepare(`INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,manufacturer,quantity,requirement_type,source_page_number,raw_extraction)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(itemId, document.tender_id, document.id, pageId(item.pageNumber),
            item.itemName, item.manufacturer, item.quantity, item.requirementType, item.pageNumber,
            JSON.stringify(item.rawExtraction === undefined ? item : item.rawExtraction));
        for (const [requirementIndex, requirement] of item.requirements.entries()) {
          db.prepare(`INSERT INTO tender_item_requirements
            (id,tender_item_id,document_page_id,attribute,operator,value,unit,requirement_type,evidence,source_page_number,raw_extraction)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(stableId(itemId, 'requirement-entry', requirementIndex), itemId,
              pageId(requirement.pageNumber), requirement.attribute, requirement.operator, requirement.value,
              requirement.unit, requirement.requirementType, requirement.evidence, requirement.pageNumber,
              JSON.stringify(requirement.rawExtraction === undefined ? requirement : requirement.rawExtraction));
        }
      }
      db.prepare('DELETE FROM tender_extensions WHERE tender_document_id=?').run(document.id);
      for (const [index, extension] of structured.extensions.entries()) {
        db.prepare(`INSERT INTO tender_extensions(id,tender_id,tender_document_id,previous_deadline,new_deadline,announced_at,raw_extraction)
          VALUES (?,?,?,?,?,?,?)`).run(stableId(document.id, 'extension-entry', index), document.tender_id, document.id,
            extension.previousDeadline, extension.newDeadline, document.published_at,
            JSON.stringify(extension.rawExtraction === undefined ? extension : extension.rawExtraction));
      }
      // Unreviewed model deadline changes are retained without overwriting the source listing's current deadline.
      db.prepare('UPDATE tender_documents SET structured_version=2,structured_extraction=? WHERE id=?')
        .run(structured.rawResponse ?? JSON.stringify(structured), document.id);
      db.exec('COMMIT;');
      return db.prepare(`SELECT p.id,p.text FROM passages p JOIN document_pages pg ON pg.id=p.document_page_id
        WHERE pg.tender_document_id=? ORDER BY pg.page_number,p.chunk_index`).all(document.id) as { id: string; text: string }[];
    } catch (error) { db.exec('ROLLBACK;'); throw error; }
  }
}
