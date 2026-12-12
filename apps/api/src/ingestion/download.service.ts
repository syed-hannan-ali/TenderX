import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { ConfigService } from '../config.service';
import { DatabaseService } from '../database.service';
import { fetchWithRetry } from './http';

export interface DocumentRecord {
  id: string;
  tender_id: string;
  title: string;
  document_type: string;
  resource_url: string;
  published_at: string | null;
  local_file_path: string | null;
  sha256: string | null;
  ingestion_status: string;
  document_number: string | null;
  procurement_number: string | null;
  structured_version: number;
}

export function storedFile(root: string, relativePath: string): string {
  const path = resolve(root, relativePath);
  if (!path.startsWith(resolve(root) + '/')) throw new Error('Document path leaves the configured storage directory');
  return path;
}

@Injectable()
export class DownloadService {
  constructor(private readonly config: ConfigService, private readonly database: DatabaseService) {}

  async download(document: DocumentRecord, fetcher: typeof fetch = fetch, cancellation?: AbortSignal) {
    const allowedOrigins = this.config.values.ingestion.sourceUrls.map((source) => new URL(source).origin);
    let url = new URL(document.resource_url);
    const signal = AbortSignal.any([AbortSignal.timeout(120_000), ...(cancellation ? [cancellation] : [])]);
    let response: Response | undefined;
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (url.protocol !== 'https:' || url.username || url.password || !allowedOrigins.includes(url.origin)) {
        throw new Error('Document URL is outside the configured HTTPS source origins');
      }
      response = await fetchWithRetry(url, { redirect: 'manual', signal }, fetcher);
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects === 5) throw new Error('Invalid document redirect chain');
      url = new URL(location, url);
    }
    if (!response?.ok || !response.body) throw new Error(`PDF download failed (HTTP ${response?.status ?? 'unknown'})`);
    const maximum = this.config.values.ingestion.maxPdfBytes;
    const length = Number(response.headers.get('content-length'));
    if (length > maximum) { await response.body.cancel(); throw new Error('PDF exceeds configured download size limit'); }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maximum) throw new Error('PDF exceeds configured download size limit');
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    const content = Buffer.concat(chunks);
    if (!content.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('Downloaded resource is not a PDF');
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (!/^[a-zA-Z0-9_-]+$/.test(document.tender_id)) throw new Error('Invalid tender storage identifier');
    const relativePath = `tenders/${document.tender_id}/${sha256}.pdf`;
    const path = storedFile(this.config.values.documentStoragePath, relativePath);
    await mkdir(dirname(path), { recursive: true });
    let storedHash: string | null = null;
    try { storedHash = createHash('sha256').update(await readFile(path)).digest('hex'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (storedHash !== sha256) {
      const temporary = `${path}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, content, { flag: 'wx' }); await rename(temporary, path); }
      finally { await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; }); }
    }

    const connection = this.database.connection;
    let id = document.id;
    if (document.sha256 && document.sha256 !== sha256) {
      id = randomUUID();
      connection.prepare(`INSERT INTO tender_documents
        (id, tender_id, title, document_type, resource_url, published_at, local_file_path, sha256)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, document.tender_id, document.title, document.document_type, document.resource_url, document.published_at, relativePath, sha256);
    } else {
      connection.prepare('UPDATE tender_documents SET local_file_path = ?, sha256 = ? WHERE id = ?')
        .run(relativePath, sha256, id);
    }
    return { document: connection.prepare('SELECT * FROM tender_documents WHERE id = ?').get(id) as unknown as DocumentRecord,
      changed: document.sha256 !== sha256, path };
  }
}
