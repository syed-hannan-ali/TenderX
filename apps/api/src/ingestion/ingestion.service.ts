import { Injectable, Logger } from '@nestjs/common';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { ConfigService } from '../config.service';
import { DatabaseService } from '../database.service';
import { DiscoveryService } from '../discovery/discovery.service';
import { DownloadService, type DocumentRecord } from './download.service';
import { ExtractionService } from './extraction.service';
import { StructuredService } from './structured.service';
import { PassagesService } from './passages.service';
import { PineconeService } from './pinecone.service';
import { acquireWorkerLock } from './worker-lock';
import { matchDocument } from './document-matching';

@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);
  constructor(private readonly config: ConfigService, private readonly database: DatabaseService,
    private readonly discovery: DiscoveryService, private readonly downloads: DownloadService,
    private readonly extraction: ExtractionService, private readonly structured: StructuredService,
    private readonly passages: PassagesService, private readonly pinecone: PineconeService) {}

  async run(documentId?: string, signal?: AbortSignal) {
    const settings = this.config.values;
    if (!settings.kimi.apiKey || !settings.pinecone.apiKey || !documentId && !settings.olostep.apiKey) {
      throw new Error('Ingestion needs KIMI_API_KEY, PINECONE_API_KEY and OLOSTEP_API_KEY for discovery');
    }
    const runtime = dirname(settings.sqlitePath === ':memory:' ? resolve(settings.documentStoragePath, '../app.sqlite') : settings.sqlitePath);
    const release = acquireWorkerLock(this.database.connection);
    if (!release) return { skipped: true, reason: 'Another local ingestion worker owns the lock' };
    const summary = { startedAt: new Date().toISOString(), completedAt: '', discovery: null as unknown,
      processed: 0, unchanged: 0, failed: [] as { documentId: string; error: string }[] };
    try {
      const db = this.database.connection;
      db.prepare("UPDATE tender_documents SET ingestion_status='pending',ingestion_error='Recovered interrupted ingestion',next_retry_at=NULL WHERE ingestion_status='processing'").run();
      if (!documentId) {
        try { summary.discovery = await this.discovery.discover(signal); }
        catch (error) { summary.discovery = { error: this.safeError(error) }; }
      }
      const documents = documentId
        ? db.prepare('SELECT * FROM tender_documents WHERE id=?').all(documentId) as unknown as DocumentRecord[]
        : db.prepare(`SELECT d.* FROM tender_documents d
          WHERE NOT EXISTS (SELECT 1 FROM tender_documents newer WHERE newer.tender_id=d.tender_id
            AND newer.resource_url=d.resource_url AND newer.rowid>d.rowid)
          AND (d.next_retry_at IS NULL OR d.next_retry_at<=?)
          ORDER BY d.last_checked_at IS NOT NULL, d.last_checked_at, d.published_at,
            CASE d.document_type WHEN 'bidding_document' THEN 0 ELSE 1 END, d.rowid LIMIT ?`)
          .all(new Date().toISOString(), settings.ingestion.maxDocumentsPerRun) as unknown as DocumentRecord[];
      if (documentId && !documents.length) throw new Error('Document not found');
      for (let document of documents) {
        if (signal?.aborted) break;
        let preserveReady = false;
        try {
          db.prepare('UPDATE tender_documents SET ingestion_attempts=ingestion_attempts+1 WHERE id=?').run(document.id);
          const downloaded = await this.downloads.download(document, undefined, signal);
          document = downloaded.document;
          preserveReady = !downloaded.changed && document.ingestion_status === 'ready';
          if (!downloaded.changed && document.ingestion_status === 'ready' && document.procurement_number && document.structured_version >= 1) {
            db.prepare('UPDATE tender_documents SET last_checked_at=?,next_retry_at=NULL,ingestion_error=NULL,ingestion_attempts=0 WHERE id=?')
              .run(new Date().toISOString(), document.id);
            summary.unchanged++;
            continue;
          }
          db.prepare("UPDATE tender_documents SET ingestion_status='processing',ingestion_error=NULL WHERE id=?").run(document.id);
          const pages = await this.extraction.extract(document, signal);
          signal?.throwIfAborted();
          document = matchDocument(db, document, pages);
          const structured = await this.structured.extract(document, pages, undefined, signal);
          signal?.throwIfAborted();
          const chunks = await this.passages.chunk(pages, signal);
          const passages = this.passages.persist(document, pages, chunks, structured);
          signal?.throwIfAborted();
          await this.pinecone.indexDocument(document, passages);
          db.prepare(`UPDATE tender_documents SET ingestion_status='ready',ingestion_error=NULL,last_checked_at=?,
            next_retry_at=NULL,ingestion_attempts=0 WHERE id=?`).run(new Date().toISOString(), document.id);
          summary.processed++;
          this.logger.log(`Document ${document.id} ready: ${pages.length} pages, ${passages.length} passages, ${structured.items.length} items`);
        } catch (error) {
          if (signal?.aborted) {
            db.prepare("UPDATE tender_documents SET ingestion_status=CASE WHEN ingestion_status='ready' OR ? THEN 'ready' ELSE 'pending' END,next_retry_at=NULL WHERE id=?")
              .run(Number(preserveReady), document.id);
            break;
          }
          const message = this.safeError(error);
          // Recheck failures must not invalidate a previously indexed, immutable version.
          db.prepare(`UPDATE tender_documents SET ingestion_status=CASE WHEN ingestion_status='ready' OR ? THEN 'ready' ELSE 'failed' END,
            ingestion_error=?,last_checked_at=?,next_retry_at=? WHERE id=?`)
            .run(Number(preserveReady), message, new Date().toISOString(), new Date(Date.now() + settings.ingestion.retryMinutes * 60_000).toISOString(), document.id);
          summary.failed.push({ documentId: document.id, error: message });
          this.logger.warn(`Document ${document.id}: ${message}`);
        }
      }
      return summary;
    } finally {
      summary.completedAt = new Date().toISOString();
      try { await mkdir(runtime, { recursive: true }); await appendFile(resolve(runtime, 'ingestion-runs.jsonl'), JSON.stringify(summary) + '\n'); }
      finally { release(); }
    }
  }

  private safeError(error: unknown): string {
    let message = error instanceof Error ? error.message : 'Ingestion failed';
    for (const key of [this.config.values.kimi.apiKey, this.config.values.pinecone.apiKey, this.config.values.olostep.apiKey]) {
      if (key) message = message.replaceAll(key, '[redacted]');
    }
    return message.slice(0, 500);
  }
}
