import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '../config.service';
import { DatabaseService } from '../database.service';
import { OlostepService } from './olostep.service';
import { parsePitbListing, type TenderNotice } from './pitb-parser';

@Injectable()
export class DiscoveryService {
  constructor(
    private readonly config: ConfigService,
    private readonly database: DatabaseService,
    private readonly olostep: OlostepService,
  ) {}

  async discover(signal?: AbortSignal) {
    const notices: TenderNotice[] = [];
    const visited = new Set<string>();
    const remainingPages: string[] = [];
    for (const source of this.config.values.ingestion.sourceUrls) {
      let url: string | null = source;
      for (let page = 0; url && page < this.config.values.ingestion.maxPagesPerSource; page++) {
        signal?.throwIfAborted();
        if (visited.has(url)) throw new Error('PITB pagination repeated a listing URL');
        visited.add(url);
        const listing = parsePitbListing(await this.olostep.scrapeListing(url, undefined, signal), url);
        notices.push(...listing.notices);
        if (listing.nextPageUrl && visited.has(listing.nextPageUrl)) throw new Error('PITB pagination contains a cycle');
        url = listing.nextPageUrl;
      }
      if (url) remainingPages.push(url);
    }
    return { pagesScanned: visited.size, ...this.registerNotices(notices), remainingPages };
  }

  registerNotices(notices: TenderNotice[]) {
    const connection = this.database.connection;
    const stats = { noticesFound: notices.length, tendersCreated: 0, documentsCreated: 0, documentsExisting: 0, provisionalTenders: [] as string[] };
    const ordered = [...notices].sort((a, b) =>
      (a.publishedAt ?? '').localeCompare(b.publishedAt ?? '')
      || Number(a.documentType !== 'bidding_document') - Number(b.documentType !== 'bidding_document'));
    connection.exec('BEGIN IMMEDIATE;');
    try {
      for (const notice of ordered) {
        const existing = connection.prepare(`
          SELECT d.id FROM tender_documents d JOIN tenders t ON t.id = d.tender_id
          WHERE d.resource_url = ? AND d.published_at IS ? AND t.issuing_authority = 'PITB'
          LIMIT 1
        `).get(notice.resourceUrl, notice.publishedAt);
        if (existing) { stats.documentsExisting++; continue; }

        // The listing has no document number; defer joining notices until their PDFs are extracted.
        const isOriginal = notice.documentType === 'bidding_document';
        const tender = { id: randomUUID() };
        connection.prepare(`
          INSERT INTO tenders(id, title, reference_number, issuing_authority, source_url, start_date, submission_deadline)
          VALUES (?, ?, ?, 'PITB', ?, ?, ?)
        `).run(tender.id, notice.baseTitle, notice.referenceNumber, notice.sourceUrl,
          isOriginal ? notice.publishedAt : null, isOriginal ? notice.closingDate : null);
        stats.tendersCreated++;
        connection.prepare(`
          INSERT INTO tender_documents(id, tender_id, title, document_type, resource_url, published_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(randomUUID(), tender.id, notice.title, notice.documentType, notice.resourceUrl, notice.publishedAt);
        stats.documentsCreated++;
      }
      stats.provisionalTenders = (connection.prepare(`
        SELECT id FROM tenders WHERE issuing_authority = 'PITB' AND start_date IS NULL
      `).all() as { id: string }[]).map((tender) => tender.id);
      connection.exec('COMMIT;');
      return stats;
    } catch (error) {
      connection.exec('ROLLBACK;');
      throw error;
    }
  }
}
