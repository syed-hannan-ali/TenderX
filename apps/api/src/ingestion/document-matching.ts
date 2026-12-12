import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DocumentRecord } from './download.service';
import type { ExtractedPage } from './extraction.service';

export function extractDocumentNumber(pages: ExtractedPage[], documentType: string) {
  const numbers = new Set<string>();
  for (const page of pages.filter((page) => page.pageNumber <= 3)) {
    const text = page.text.normalize('NFKC').replace(/[–—−]/g, '-').replace(/\*\*|__/g, '');
    for (const match of text.matchAll(/Tender\s+Document\s+No\.?\s*[:：]\s*([A-Z0-9]+(?:\s*[-/]\s*[A-Z0-9]+)*)/gi)) {
      const number = match[1].replace(/\s/g, '').toUpperCase();
      if (/\d/.test(number) && number.length <= 80) numbers.add(number);
    }
  }
  if (numbers.size !== 1) throw new Error(numbers.size ? 'Conflicting PDF Tender Document numbers; review parent matching'
    : 'PDF Tender Document No. is missing or unreadable; parent matching needs review');
  const documentNumber = [...numbers][0];
  // shortcut: only PITB's observed numeric C/C-2 corrigendum suffix is inferred; review other naming conventions.
  const corrigendum = /^(\d+(?:-\d+)+)-?C(?:-?\d+)?$/.exec(documentNumber);
  const procurementNumber = documentType === 'bidding_document' ? documentNumber : corrigendum?.[1] ?? documentNumber;
  return { documentNumber, procurementNumber };
}

export function matchDocument(db: DatabaseSync, document: DocumentRecord, pages: ExtractedPage[]): DocumentRecord {
  const { documentNumber, procurementNumber } = extractDocumentNumber(pages, document.document_type);
  db.exec('BEGIN IMMEDIATE;');
  try {
    const source = db.prepare('SELECT * FROM tenders WHERE id=?').get(document.tender_id) as {
      id: string; title: string; reference_number: string | null; issuing_authority: string; source_url: string;
      start_date: string | null; submission_deadline: string | null;
    };
    const candidates = db.prepare(`SELECT DISTINCT d.tender_id FROM tender_documents d JOIN tenders t ON t.id=d.tender_id
      WHERE t.issuing_authority=? AND d.procurement_number=? AND d.id<>?`)
      .all(source.issuing_authority, procurementNumber, document.id) as { tender_id: string }[];
    if (candidates.length > 1) throw new Error('PDF document number matches multiple tenders; review parent matching');
    let targetId = candidates[0]?.tender_id ?? source.id;
    const otherDocuments = db.prepare('SELECT id FROM tender_documents WHERE tender_id=? AND id<>? LIMIT 1')
      .get(source.id, document.id);
    if (!candidates.length && otherDocuments) targetId = randomUUID();
    if (targetId !== source.id) {
      // Moving indexed evidence would also require updating Pinecone metadata and existing citations.
      if (db.prepare('SELECT id FROM document_pages WHERE tender_document_id=? LIMIT 1').get(document.id)) {
        throw new Error('Parent correction would move existing PDF evidence; review and reindex it explicitly');
      }
      if (!candidates.length) {
        const original = document.document_type === 'bidding_document';
        db.prepare(`INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url,start_date,submission_deadline)
          VALUES (?,?,?,?,?,?,?)`).run(targetId, source.title, source.reference_number, source.issuing_authority,
          source.source_url, original ? document.published_at : null, original ? source.submission_deadline : null);
      }
      db.prepare('UPDATE tender_documents SET tender_id=? WHERE id=?').run(targetId, document.id);
      if (document.document_type === 'bidding_document') {
        db.prepare(`UPDATE tenders SET title=?,reference_number=?,source_url=?,start_date=?,
          submission_deadline=COALESCE((SELECT new_deadline FROM tender_extensions WHERE tender_id=?
            AND announced_at IS NOT NULL AND reconciliation_status='reconciled' ORDER BY announced_at DESC,new_deadline DESC LIMIT 1),?),
          updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND start_date IS NULL`)
          .run(source.title, source.reference_number, source.source_url, document.published_at,
            targetId, source.submission_deadline, targetId);
      }
      db.prepare('DELETE FROM tenders WHERE id=? AND NOT EXISTS (SELECT 1 FROM tender_documents WHERE tender_id=?)')
        .run(source.id, source.id);
    }
    db.prepare('UPDATE tender_documents SET document_number=?,procurement_number=? WHERE id=?')
      .run(documentNumber, procurementNumber, document.id);
    db.exec('COMMIT;');
    return db.prepare('SELECT * FROM tender_documents WHERE id=?').get(document.id) as unknown as DocumentRecord;
  } catch (error) { db.exec('ROLLBACK;'); throw error; }
}
