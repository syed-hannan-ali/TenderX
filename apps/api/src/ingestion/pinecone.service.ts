import { Injectable } from '@nestjs/common';
import { setTimeout } from 'node:timers/promises';
import { ConfigService } from '../config.service';
import { DatabaseService } from '../database.service';
import { fetchWithRetry } from './http';
import type { DocumentRecord } from './download.service';

@Injectable()
export class PineconeService {
  constructor(private readonly config: ConfigService, private readonly database: DatabaseService) {}

  private async request(url: string, body: unknown, fetcher: typeof fetch) {
    if (!this.config.values.pinecone.apiKey) throw new Error('PINECONE_API_KEY is required');
    const response = await fetchWithRetry(url, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { 'Api-Key': this.config.values.pinecone.apiKey, 'X-Pinecone-Api-Version': '2026-07', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, fetcher);
    if (!response.ok) throw new Error(`Pinecone request failed (HTTP ${response.status})`);
    return response;
  }

  async indexHost(fetcher: typeof fetch = fetch): Promise<string> {
    const response = await this.request(`https://api.pinecone.io/indexes/${encodeURIComponent(this.config.values.pinecone.indexName)}`, undefined, fetcher);
    const index = await response.json() as {
      host: string; dimension?: number; metric?: string; status?: { ready?: boolean };
      schema?: { fields?: { _values?: { dimension?: number; metric?: string } } };
    };
    if (!/^[a-z0-9.-]+\.pinecone\.io$/.test(index.host) || !index.status?.ready
      || (index.dimension ?? index.schema?.fields?._values?.dimension) !== this.config.values.embeddings.dimensions
      || (index.metric ?? index.schema?.fields?._values?.metric) !== 'cosine') {
      throw new Error('Pinecone index is unavailable or incompatible; run setup:pinecone');
    }
    return `https://${index.host}`;
  }

  async embed(texts: string[], inputType: 'passage' | 'query', fetcher: typeof fetch = fetch): Promise<number[][]> {
    if (!texts.length || texts.length > 96) throw new Error('Pinecone embedding batches must contain 1-96 inputs');
    const response = await this.request('https://api.pinecone.io/embed', {
      model: this.config.values.embeddings.model, inputs: texts.map((text) => ({ text })),
      parameters: { input_type: inputType, truncate: 'NONE' },
    }, fetcher);
    const result = await response.json() as { data?: { values: number[] }[] };
    if (!Array.isArray(result.data) || result.data.length !== texts.length || result.data.some((entry) =>
      !Array.isArray(entry.values) || entry.values.length !== this.config.values.embeddings.dimensions
      || entry.values.some((value) => !Number.isFinite(value)))) {
      throw new Error('Pinecone returned incomplete or invalid embeddings');
    }
    return result.data.map((entry) => entry.values);
  }

  async indexDocument(document: DocumentRecord, passages: { id: string; text: string }[], fetcher: typeof fetch = fetch) {
    if (!passages.length) throw new Error('Cannot index a document without passages');
    const host = await this.indexHost(fetcher);
    const namespace = this.config.values.pinecone.namespace;
    let lastLsn: bigint | null = null;
    let probe: number[] = [];
    for (let offset = 0; offset < passages.length; offset += 32) {
      const batch = passages.slice(offset, offset + 32);
      const embeddings = await this.embed(batch.map((passage) => passage.text), 'passage', fetcher);
      probe = embeddings[0];
      const response = await this.request(`${host}/vectors/upsert`, {
        namespace, vectors: batch.map((passage, index) => ({ id: passage.id, values: embeddings[index],
          metadata: { tender_id: document.tender_id, tender_document_id: document.id } })),
      }, fetcher);
      const lsn = response.headers.get('x-pinecone-request-lsn');
      if (!lsn || !/^\d+$/.test(lsn)) throw new Error('Pinecone did not provide a write sequence number; document remains unready');
      const upsert = await response.json() as { upsertedCount?: number };
      if (upsert.upsertedCount !== batch.length) throw new Error('Pinecone did not accept every passage in the batch');
      lastLsn = BigInt(lsn);
      this.database.connection.prepare(`UPDATE passages SET embedding_model=? WHERE id IN (${batch.map(() => '?').join(',')})`)
        .run(this.config.values.embeddings.model, ...batch.map((passage) => passage.id));
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      const response = await this.request(`${host}/query`, {
        namespace, vector: probe, topK: 1, includeMetadata: true,
        filter: { tender_document_id: { $eq: document.id } },
      }, fetcher);
      const lsn = response.headers.get('x-pinecone-max-indexed-lsn');
      const result = await response.json() as { matches?: { metadata?: { tender_document_id?: string } }[] };
      if (lsn && /^\d+$/.test(lsn) && lastLsn !== null && BigInt(lsn) >= lastLsn
        && result.matches?.some((match) => match.metadata?.tender_document_id === document.id)) {
        return { vectors: passages.length, searchable: true };
      }
      await setTimeout(2000);
    }
    throw new Error('Pinecone writes are not yet searchable; retry ingestion later');
  }

  async search(query: string, tenderId: string, fetcher: typeof fetch = fetch) {
    const db = this.database.connection;
    const documents = db.prepare(`SELECT d.id FROM tender_documents d WHERE d.tender_id=? AND d.ingestion_status='ready'
      AND NOT EXISTS (SELECT 1 FROM tender_documents newer WHERE newer.tender_id=d.tender_id
        AND newer.resource_url=d.resource_url AND newer.rowid>d.rowid AND newer.ingestion_status='ready')`)
      .all(tenderId) as { id: string }[];
    if (!documents.length) return [];
    const host = await this.indexHost(fetcher);
    const [vector] = await this.embed([query], 'query', fetcher);
    const response = await this.request(`${host}/query`, {
      namespace: this.config.values.pinecone.namespace, vector, topK: 12,
      filter: { tender_document_id: { $in: documents.map((document) => document.id) } },
    }, fetcher);
    const result = await response.json() as { matches?: { id: string; score: number }[] };
    return (result.matches ?? []).flatMap((match) => {
      const page = db.prepare(`SELECT p.text,pg.page_number AS pageNumber,d.id AS documentId FROM passages p
        JOIN document_pages pg ON pg.id=p.document_page_id JOIN tender_documents d ON d.id=pg.tender_document_id
        WHERE p.id=? AND d.tender_id=? AND d.ingestion_status='ready'`).get(match.id, tenderId) as {
          text: string; pageNumber: number; documentId: string } | undefined;
      return page && documents.some((document) => document.id === page.documentId) ? [{ ...page, score: match.score }] : [];
    });
  }
}
