import { Injectable } from '@nestjs/common';
import type { SQLInputValue } from 'node:sqlite';
import { DatabaseService } from '../database.service';
import { PineconeService } from '../ingestion/pinecone.service';
import type { ChatCitation } from './chat.repository';

type Row = Record<string, unknown>;
export type ToolName = 'searchTenders' | 'getTenderDetails' | 'listTenderDocuments' | 'getTenderItems'
  | 'getItemRequirements' | 'getDeadlineHistory' | 'searchTenderPassages' | 'readDocumentPages';
export interface ToolCall { tool: ToolName; args: Row }
export interface ToolResult {
  tool: ToolName; args: Row; rows: Row[];
  coverage: { total: number; returned: number; offset: number; nextOffset: number | null; hasMore: boolean; exhaustive: boolean; scope: string };
}
export const toolDescriptions = {
  searchTenders: 'Find ready tenders. Optional reference, keyword (title), itemQuery (FTS5 words/phrases/boolean), startDate, endDate (YYYY-MM-DD), offset. Returns tender IDs; 50 per page.',
  getTenderDetails: 'Required tenderId. Returns identity, original publication/start date and listing submission deadline.',
  listTenderDocuments: 'Required tenderId. Lists all document versions, types, publication dates, ready/current flags and page counts. Optional offset; 50 per page.',
  getTenderItems: 'Required tenderId. Optional documentId, itemIds[], itemQuery (name substring), lotNumber, offset. All current ready items by default; 100 per page. Includes totalRequirements on each item and physical pageId.',
  getItemRequirements: 'Required tenderId. Optional documentId, itemIds[], itemQuery (parent name substring), lotNumber, offset. ALL requirements across all matching items by default; 500 per page. Use this with getTenderItems for full BOQ/specifications.',
  getDeadlineHistory: 'Required tenderId. Lists extensions from current ready documents, with reconciliation status. Unreviewed model deadlines are suggestions. Optional offset; 50 per page.',
  searchTenderPassages: 'Required query. Optional tenderIds[] (omit for all ready tenders). Semantic Pinecone search returns up to 12 passages, never exhaustive inventory coverage.',
  readDocumentPages: 'Required documentId, startPage, endPage (inclusive, at most 5 pages). Optional textOffset for continuing long pages. Returns up to 16000 characters per page with textHasMore/nextTextOffset. Read further pages when excerpts are incomplete.',
};
const current = `d.ingestion_status='ready' AND NOT EXISTS(SELECT 1 FROM tender_documents newer
  WHERE newer.tender_id=d.tender_id AND newer.resource_url=d.resource_url AND newer.rowid>d.rowid AND newer.ingestion_status='ready')`;
const itemFields = `i.id,i.tender_id AS tenderId,i.tender_document_id AS documentId,i.document_page_id AS pageId,
  i.item_name AS itemName,i.quantity,i.manufacturer,i.requirement_type AS requirementType,i.reconciliation_status AS reconciliationStatus,
  json_extract(i.raw_extraction,'$.itemNumber') AS itemNumber,json_extract(i.raw_extraction,'$.lotNumber') AS lotNumber`;

@Injectable()
export class ChatTools {
  constructor(private readonly database: DatabaseService, private readonly pinecone: PineconeService) {}
  private get db() { return this.database.connection; }
  catalogue() {
    return this.db.prepare(`SELECT DISTINCT t.id,t.title,t.reference_number AS referenceNumber FROM tenders t
      JOIN tender_documents d ON d.tender_id=t.id WHERE ${current} ORDER BY t.rowid LIMIT 200`).all();
  }
  private text(args: Row, key: string, required = false, max = 2000): string | undefined {
    const value = args[key];
    if (value === undefined && !required) return undefined;
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Invalid ${key}`);
    return value.trim();
  }
  private integer(args: Row, key: string, fallback: number, maximum: number) {
    const value = args[key] ?? fallback;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum) throw new Error(`Invalid ${key}`);
    return value;
  }
  private ids(args: Row, key: string): string[] | undefined {
    const value = args[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || !value.length || value.length > 100 || value.some(v => typeof v !== 'string' || !v || v.length > 100)) throw new Error(`Invalid ${key}`);
    return [...new Set(value)] as string[];
  }
  private checkKeys(args: Row, keys: string[]) {
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !keys.includes(k))) throw new Error('Unsupported tool arguments');
  }
  private page(tool: ToolName, args: Row, sql: string, params: SQLInputValue[], limit: number, order: string): ToolResult {
    const offset = this.integer(args, 'offset', 0, 100_000);
    const total = (this.db.prepare(`SELECT count(*) AS n FROM (${sql})`).get(...params) as { n: number }).n;
    const rows = this.db.prepare(`${sql} ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset) as Row[];
    const nextOffset = offset + rows.length < total ? offset + rows.length : null;
    return { tool, args, rows, coverage: { total, returned: rows.length, offset, nextOffset, hasMore: nextOffset !== null, exhaustive:offset===0&&nextOffset===null,scope:'matching_database_rows' } };
  }
  private tender(args: Row) {
    const id = this.text(args, 'tenderId', true, 100)!;
    if (!this.db.prepare(`SELECT t.id FROM tenders t JOIN tender_documents d ON d.tender_id=t.id WHERE t.id=? AND ${current}`).get(id)) throw new Error('Tender has no current ready documents');
    return id;
  }
  private itemFilter(args: Row) {
    const params: SQLInputValue[] = [this.tender(args)];
    let where = `i.tender_id=? AND ${current}`;
    const document = this.text(args, 'documentId', false, 100);
    const ids = this.ids(args, 'itemIds');
    const query = this.text(args, 'itemQuery', false, 200);
    const lot = this.text(args, 'lotNumber', false, 100);
    if (document) { where += ' AND i.tender_document_id=?'; params.push(document); }
    if (ids) { where += ` AND i.id IN (${ids.map(() => '?').join(',')})`; params.push(...ids); }
    if (query) { where += ' AND instr(lower(i.item_name),lower(?))>0'; params.push(query); }
    if (lot) { where += " AND CAST(json_extract(i.raw_extraction,'$.lotNumber') AS TEXT)=?"; params.push(lot); }
    return { where, params };
  }
  inventoryManifest(args: Row) {
    this.checkKeys(args,['tenderId','documentId','itemIds','itemQuery','lotNumber']);
    const {where,params}=this.itemFilter(args);
    const items=this.db.prepare(`SELECT i.id FROM tender_items i JOIN tender_documents d ON d.id=i.tender_document_id
      WHERE ${where} ORDER BY d.rowid,i.rowid`).all(...params) as {id:string}[];
    const requirements=this.db.prepare(`SELECT r.id FROM tender_item_requirements r JOIN tender_items i ON i.id=r.tender_item_id
      JOIN tender_documents d ON d.id=i.tender_document_id WHERE ${where} ORDER BY d.rowid,i.rowid,r.rowid`).all(...params) as {id:string}[];
    return {itemIds:items.map(r=>r.id),requirementIds:requirements.map(r=>r.id)};
  }
  source(pageId: string): Omit<ChatCitation, 'number'> | undefined {
    return this.db.prepare(`SELECT p.id AS pageId,p.page_number AS pageNumber,d.id AS documentId,d.title,
      t.reference_number AS referenceNumber,substr(p.extracted_text,1,16000) AS text FROM document_pages p
      JOIN tender_documents d ON d.id=p.tender_document_id JOIN tenders t ON t.id=d.tender_id WHERE p.id=? AND ${current}`)
      .get(pageId) as Omit<ChatCitation, 'number'> | undefined;
  }
  async execute(call: ToolCall, signal: AbortSignal): Promise<ToolResult> {
    signal.throwIfAborted();
    const { tool, args } = call;
    if (!Object.hasOwn(toolDescriptions,tool)) throw new Error('Unknown retrieval tool');
    if (tool === 'searchTenders') {
      this.checkKeys(args, ['reference','keyword','itemQuery','startDate','endDate','offset']);
      const params: SQLInputValue[] = [];
      let where = `EXISTS(SELECT 1 FROM tender_documents d WHERE d.tender_id=t.id AND ${current})`;
      for (const key of ['reference','keyword','startDate','endDate'] as const) {
        const value = this.text(args,key,false,200); if (!value) continue;
        if (key.endsWith('Date') && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value+'T00:00:00Z')) || new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)) throw new Error('Invalid date filter');
        where += key==='reference' ? ' AND t.reference_number=? COLLATE NOCASE' : key==='keyword' ? ' AND instr(lower(t.title),lower(?))>0'
          : ` AND t.start_date${key==='startDate'?'>=':'<='}?`; params.push(value);
      }
      const itemQuery = this.text(args,'itemQuery',false,500);
      if (itemQuery) { where += ` AND EXISTS(SELECT 1 FROM item_search JOIN tender_items i ON i.id=item_search.item_id
        JOIN tender_documents d ON d.id=i.tender_document_id WHERE i.tender_id=t.id AND ${current} AND item_search MATCH ?)`; params.push(itemQuery); }
      return this.page(tool,args,`SELECT t.id,t.title,t.reference_number AS referenceNumber,t.start_date AS startDate,t.submission_deadline AS submissionDeadline FROM tenders t WHERE ${where}`,params,50,'ORDER BY t.start_date DESC,t.id');
    }
    if (tool === 'searchTenderPassages') {
      this.checkKeys(args,['query','tenderIds']);
      const rows = await this.pinecone.search(this.text(args,'query',true)!,this.ids(args,'tenderIds')??null,undefined,signal);
      return { tool,args,rows: rows as unknown as Row[],coverage:{total:rows.length,returned:rows.length,offset:0,nextOffset:null,hasMore:false,exhaustive:false,scope:'semantic_matches'} };
    }
    if (tool === 'readDocumentPages') {
      this.checkKeys(args,['documentId','startPage','endPage','textOffset']);
      const id = this.text(args,'documentId',true,100)!;
      const start = this.integer(args,'startPage',1,2000), end = this.integer(args,'endPage',start,2000);
      if (!start || end<start || end-start>=5) throw new Error('Read 1-5 physical pages per call');
      if (!this.db.prepare(`SELECT d.id FROM tender_documents d WHERE d.id=? AND ${current}`).get(id)) throw new Error('Document is not current and ready');
      const offset = this.integer(args,'textOffset',0,2_000_000);
      const pages = this.db.prepare(`SELECT p.id AS pageId,p.tender_document_id AS documentId,p.page_number AS pageNumber,
        substr(p.extracted_text,?,16000) AS text,length(p.extracted_text) AS textLength FROM document_pages p
        WHERE p.tender_document_id=? AND p.page_number BETWEEN ? AND ? ORDER BY p.page_number`).all(offset+1,id,start,end) as Row[];
      const rows=pages.map(p=>({...p,textOffset:offset,textHasMore:Number(p.textLength)>offset+16000,
        nextTextOffset:Number(p.textLength)>offset+16000?offset+16000:null}));
      return {tool,args,rows,coverage:{total:end-start+1,returned:rows.length,offset:0,nextOffset:null,hasMore:rows.length!==end-start+1||rows.some(r=>r.textHasMore),exhaustive:rows.length===end-start+1&&!rows.some(r=>r.textHasMore),scope:'requested_page_range'}};
    }
    if (tool === 'getTenderItems' || tool === 'getItemRequirements') {
      this.checkKeys(args,['tenderId','documentId','itemIds','itemQuery','lotNumber','offset']);
      const {where,params}=this.itemFilter(args);
      if (tool==='getTenderItems') return this.page(tool,args,`SELECT ${itemFields},
        (SELECT count(*) FROM tender_item_requirements r WHERE r.tender_item_id=i.id) AS totalRequirements
        FROM tender_items i JOIN tender_documents d ON d.id=i.tender_document_id WHERE ${where}`,params,100,'ORDER BY d.rowid,i.rowid');
      return this.page(tool,args,`SELECT r.id,r.tender_item_id AS itemId,i.tender_id AS tenderId,i.tender_document_id AS documentId,
        r.document_page_id AS pageId,r.attribute,r.operator,r.value,r.unit,r.requirement_type AS requirementType,r.evidence,
        r.reconciliation_status AS reconciliationStatus FROM tender_item_requirements r JOIN tender_items i ON i.id=r.tender_item_id
        JOIN tender_documents d ON d.id=i.tender_document_id WHERE ${where}`,params,500,'ORDER BY d.rowid,i.rowid,r.rowid');
    }
    this.checkKeys(args,['tenderId',...(tool==='getTenderDetails'?[]:['offset'])]);
    const id=this.tender(args);
    if(tool==='getTenderDetails') return this.page(tool,args,`SELECT id,title,reference_number AS referenceNumber,issuing_authority AS issuingAuthority,
      source_url AS sourceUrl,start_date AS startDate,submission_deadline AS submissionDeadline FROM tenders WHERE id=?`,[id],1,'');
    if(tool==='listTenderDocuments') return this.page(tool,args,`SELECT d.id,d.title,d.document_type AS documentType,d.document_number AS documentNumber,
      d.procurement_number AS procurementNumber,d.published_at AS publishedAt,d.ingestion_status AS status,d.resource_url AS resourceUrl,
      (${current}) AS isCurrentReady,(SELECT count(*) FROM document_pages p WHERE p.tender_document_id=d.id) AS pageCount
      FROM tender_documents d WHERE d.tender_id=?`,[id],50,'ORDER BY d.rowid');
    return this.page(tool,args,`SELECT e.id,e.tender_document_id AS documentId,e.previous_deadline AS previousDeadline,e.new_deadline AS newDeadline,
      e.announced_at AS announcedAt,e.reconciliation_status AS reconciliationStatus,e.raw_extraction AS rawExtraction
      FROM tender_extensions e JOIN tender_documents d ON d.id=e.tender_document_id WHERE e.tender_id=? AND ${current}`,[id],50,'ORDER BY e.announced_at,e.rowid');
  }
}
