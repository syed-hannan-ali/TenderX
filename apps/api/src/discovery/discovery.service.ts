import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '../config.service';
import { DatabaseService } from '../database.service';
import { OlostepService } from './olostep.service';
import { canonicalTitle, parsePitbListing, type TenderNotice } from './pitb-parser';

interface TenderRecord {
  id: string;
  title: string;
  start_date: string | null;
  first_notice_date: string | null;
}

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

        const candidates = (connection.prepare(`
          SELECT id, title, start_date,
            (SELECT MIN(published_at) FROM tender_documents WHERE tender_id = tenders.id) AS first_notice_date
          FROM tenders WHERE issuing_authority = 'PITB' AND reference_number IS ?
        `).all(notice.referenceNumber) as unknown as TenderRecord[])
          .filter((tender) => canonicalTitle(tender.title) === canonicalTitle(notice.baseTitle));
        const isOriginal = notice.documentType === 'bidding_document';
        let matches = candidates.filter((tender) => {
          if (tender.start_date === null) {
            return !isOriginal || notice.publishedAt === null || tender.first_notice_date === null
              || tender.first_notice_date >= notice.publishedAt;
          }
          return isOriginal ? tender.start_date === notice.publishedAt
            : notice.publishedAt !== null && tender.start_date <= notice.publishedAt;
        });
        if (isOriginal) {
          const originals = matches.filter((tender) => tender.start_date !== null);
          if (originals.length) matches = originals;
        } else {
          const originals = matches.filter((tender) => tender.start_date !== null)
            .sort((a, b) => b.start_date!.localeCompare(a.start_date!));
          if (originals.length) matches = originals.filter((tender) => tender.start_date === originals[0].start_date);
        }
        if (matches.length > 1) throw new Error('Ambiguous PITB tender match; discovery was rolled back');
        let tender = matches[0];
        if (!tender) {
          tender = { id: randomUUID(), title: notice.baseTitle, start_date: isOriginal ? notice.publishedAt : null, first_notice_date: notice.publishedAt };
          connection.prepare(`
            INSERT INTO tenders(id, title, reference_number, issuing_authority, source_url, start_date, submission_deadline)
            VALUES (?, ?, ?, 'PITB', ?, ?, ?)
          `).run(tender.id, notice.baseTitle, notice.referenceNumber, notice.sourceUrl, tender.start_date, isOriginal ? notice.closingDate : null);
          stats.tendersCreated++;
        } else if (isOriginal && tender.start_date === null) {
          connection.prepare(`
            UPDATE tenders SET title = ?, source_url = ?, start_date = ?, submission_deadline = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?
          `).run(notice.baseTitle, notice.sourceUrl, notice.publishedAt, notice.closingDate, tender.id);
        }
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
