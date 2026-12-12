import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { extractionSchema } from './extraction-schema';

const ingestionSchema = `
  CREATE TABLE tenders (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    reference_number TEXT,
    issuing_authority TEXT NOT NULL,
    source_url TEXT NOT NULL,
    start_date TEXT,
    submission_deadline TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;

  CREATE TABLE tender_documents (
    id TEXT PRIMARY KEY NOT NULL,
    tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    document_type TEXT NOT NULL CHECK (document_type IN (
      'tender_notice', 'bidding_document', 'amendment', 'extension_notice'
    )),
    resource_url TEXT NOT NULL,
    local_file_path TEXT,
    sha256 TEXT,
    published_at TEXT,
    ingestion_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (ingestion_status IN ('pending', 'processing', 'ready', 'failed')),
    ingestion_error TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (id, tender_id)
  ) STRICT;

  CREATE TABLE tender_extensions (
    id TEXT PRIMARY KEY NOT NULL,
    tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE RESTRICT,
    tender_document_id TEXT NOT NULL,
    previous_deadline TEXT,
    new_deadline TEXT NOT NULL,
    announced_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY (tender_document_id, tender_id)
      REFERENCES tender_documents(id, tender_id) ON DELETE RESTRICT
  ) STRICT;

  CREATE TABLE document_pages (
    id TEXT PRIMARY KEY NOT NULL,
    tender_document_id TEXT NOT NULL REFERENCES tender_documents(id) ON DELETE RESTRICT,
    page_number INTEGER NOT NULL CHECK (page_number > 0),
    extracted_text TEXT NOT NULL,
    extraction_method TEXT NOT NULL CHECK (extraction_method IN ('text', 'ocr', 'mixed')),
    UNIQUE (tender_document_id, page_number)
  ) STRICT;

  CREATE TABLE passages (
    id TEXT PRIMARY KEY NOT NULL,
    document_page_id TEXT NOT NULL REFERENCES document_pages(id) ON DELETE RESTRICT,
    chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
    text TEXT NOT NULL,
    embedding_model TEXT,
    UNIQUE (document_page_id, chunk_index)
  ) STRICT;

  CREATE TABLE tender_items (
    id TEXT PRIMARY KEY NOT NULL,
    tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE RESTRICT,
    document_page_id TEXT NOT NULL REFERENCES document_pages(id) ON DELETE RESTRICT,
    item_name TEXT NOT NULL COLLATE NOCASE,
    manufacturer TEXT COLLATE NOCASE,
    processor TEXT COLLATE NOCASE,
    quantity REAL CHECK (quantity > 0),
    requirement_type TEXT NOT NULL CHECK (requirement_type IN ('required', 'preferred', 'example'))
  ) STRICT;

  CREATE INDEX tenders_start_date ON tenders(start_date);
  CREATE INDEX tender_documents_tender ON tender_documents(tender_id);
  CREATE INDEX tender_documents_ingestion_status ON tender_documents(ingestion_status);
  CREATE INDEX tender_extensions_tender ON tender_extensions(tender_id);
  CREATE INDEX tender_extensions_document ON tender_extensions(tender_document_id, tender_id);
  CREATE INDEX tender_items_tender ON tender_items(tender_id);
  CREATE INDEX tender_items_page ON tender_items(document_page_id);
  CREATE INDEX tender_items_product ON tender_items(manufacturer, processor, item_name, requirement_type);

  CREATE TRIGGER tender_items_source_insert BEFORE INSERT ON tender_items
  WHEN NOT EXISTS (
    SELECT 1 FROM document_pages p JOIN tender_documents d ON d.id = p.tender_document_id
    WHERE p.id = NEW.document_page_id AND d.tender_id = NEW.tender_id
  ) BEGIN
    SELECT RAISE(ABORT, 'Item source page must belong to the same tender');
  END;

  CREATE TRIGGER tender_items_source_update
  BEFORE UPDATE OF tender_id, document_page_id ON tender_items
  WHEN NOT EXISTS (
    SELECT 1 FROM document_pages p JOIN tender_documents d ON d.id = p.tender_document_id
    WHERE p.id = NEW.document_page_id AND d.tender_id = NEW.tender_id
  ) BEGIN
    SELECT RAISE(ABORT, 'Item source page must belong to the same tender');
  END;

  CREATE TRIGGER document_pages_source_update
  BEFORE UPDATE OF tender_document_id ON document_pages
  WHEN EXISTS (
    SELECT 1 FROM tender_items i JOIN tender_documents d ON d.id = NEW.tender_document_id
    WHERE i.document_page_id = OLD.id AND i.tender_id <> d.tender_id
  ) BEGIN
    SELECT RAISE(ABORT, 'Page reassignment would invalidate item provenance');
  END;

  CREATE TRIGGER tender_documents_source_update BEFORE UPDATE OF tender_id ON tender_documents
  WHEN EXISTS (
    SELECT 1 FROM document_pages p JOIN tender_items i ON i.document_page_id = p.id
    WHERE p.tender_document_id = OLD.id AND i.tender_id <> NEW.tender_id
  ) BEGIN
    SELECT RAISE(ABORT, 'Document reassignment would invalidate item provenance');
  END;
`;

const itemSearchSchema = `CREATE VIEW item_search_source AS
        SELECT i.rowid AS item_rowid,i.id AS item_id,i.item_name,
          COALESCE((SELECT group_concat(evidence,char(10)) FROM
            (SELECT DISTINCT evidence FROM tender_item_requirements WHERE tender_item_id=i.id ORDER BY evidence)), '') AS evidence_text
        FROM tender_items i;
        CREATE VIRTUAL TABLE item_search USING fts5(item_id UNINDEXED,item_name,evidence_text,tokenize='unicode61');
        INSERT INTO item_search(rowid,item_id,item_name,evidence_text)
          SELECT item_rowid,item_id,item_name,evidence_text FROM item_search_source;
        CREATE TRIGGER item_search_item_insert AFTER INSERT ON tender_items BEGIN
          INSERT INTO item_search(rowid,item_id,item_name,evidence_text)
            SELECT item_rowid,item_id,item_name,evidence_text FROM item_search_source WHERE item_id=NEW.id;
        END;
        CREATE TRIGGER item_search_item_update AFTER UPDATE ON tender_items BEGIN
          DELETE FROM item_search WHERE rowid=OLD.rowid;
          INSERT INTO item_search(rowid,item_id,item_name,evidence_text)
            SELECT item_rowid,item_id,item_name,evidence_text FROM item_search_source WHERE item_id=NEW.id;
        END;
        CREATE TRIGGER item_search_item_delete AFTER DELETE ON tender_items BEGIN
          DELETE FROM item_search WHERE rowid=OLD.rowid;
        END;
        -- shortcut: rebuild one item per requirement write; batch if large specification sets make this costly.
        CREATE TRIGGER item_search_requirement_insert AFTER INSERT ON tender_item_requirements BEGIN
          DELETE FROM item_search WHERE rowid=(SELECT rowid FROM tender_items WHERE id=NEW.tender_item_id);
          INSERT INTO item_search(rowid,item_id,item_name,evidence_text)
            SELECT item_rowid,item_id,item_name,evidence_text FROM item_search_source WHERE item_id=NEW.tender_item_id;
        END;
        CREATE TRIGGER item_search_requirement_update AFTER UPDATE OF tender_item_id,evidence ON tender_item_requirements BEGIN
          DELETE FROM item_search WHERE rowid IN (SELECT rowid FROM tender_items WHERE id IN (OLD.tender_item_id,NEW.tender_item_id));
          INSERT INTO item_search(rowid,item_id,item_name,evidence_text)
            SELECT item_rowid,item_id,item_name,evidence_text FROM item_search_source WHERE item_id IN (OLD.tender_item_id,NEW.tender_item_id);
        END;
        CREATE TRIGGER item_search_requirement_delete AFTER DELETE ON tender_item_requirements BEGIN
          DELETE FROM item_search WHERE rowid=(SELECT rowid FROM tender_items WHERE id=OLD.tender_item_id);
          INSERT INTO item_search(rowid,item_id,item_name,evidence_text)
            SELECT item_rowid,item_id,item_name,evidence_text FROM item_search_source WHERE item_id=OLD.tender_item_id;
        END;
`;

export function migrateDatabase(connection: DatabaseSync): void {
  connection.exec('PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;');
  try {
    const { user_version: version } = connection.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > 8) throw new Error('Database schema is newer than this backend supports');
    if (version === 0) {
      connection.exec(ingestionSchema);
      connection.exec('PRAGMA user_version = 1;');
    }
    if (version < 2) {
      connection.exec(`ALTER TABLE tender_documents ADD COLUMN last_checked_at TEXT;
        ALTER TABLE tender_documents ADD COLUMN next_retry_at TEXT;
        ALTER TABLE tender_documents ADD COLUMN ingestion_attempts INTEGER NOT NULL DEFAULT 0 CHECK (ingestion_attempts >= 0);
        CREATE INDEX tender_documents_resource ON tender_documents(tender_id,resource_url);
        CREATE TABLE ingestion_worker_lock (name TEXT PRIMARY KEY NOT NULL, pid INTEGER NOT NULL CHECK(pid>0), token TEXT NOT NULL) STRICT;
        PRAGMA user_version = 2;`);
    }
    if (version < 3) {
      connection.exec(`ALTER TABLE tender_documents ADD COLUMN document_number TEXT;
        ALTER TABLE tender_documents ADD COLUMN procurement_number TEXT;
        CREATE INDEX tender_documents_procurement ON tender_documents(procurement_number);
        PRAGMA user_version = 3;`);
    }
    if (version < 4) {
      connection.exec(`CREATE TABLE tender_item_requirements (
        id TEXT PRIMARY KEY NOT NULL,
        tender_item_id TEXT NOT NULL REFERENCES tender_items(id) ON DELETE CASCADE,
        document_page_id TEXT NOT NULL REFERENCES document_pages(id) ON DELETE RESTRICT,
        attribute TEXT NOT NULL COLLATE NOCASE CHECK(length(trim(attribute))>0),
        operator TEXT NOT NULL CHECK(operator IN ('=','!=','>','>=','<','<=','contains')),
        value ANY NOT NULL CHECK(typeof(value) IN ('integer','real','text') AND (typeof(value)<>'text' OR length(trim(value))>0)),
        unit TEXT COLLATE NOCASE CHECK(unit IS NULL OR length(trim(unit))>0),
        requirement_type TEXT NOT NULL CHECK(requirement_type IN ('required','preferred','example')),
        evidence TEXT NOT NULL CHECK(length(trim(evidence))>=8),
        CHECK(operator NOT IN ('>','>=','<','<=') OR typeof(value) IN ('integer','real')),
        CHECK(operator<>'contains' OR typeof(value)='text')
      ) STRICT;
      CREATE INDEX tender_item_requirements_item ON tender_item_requirements(tender_item_id);
      CREATE INDEX tender_item_requirements_filter ON tender_item_requirements(attribute,unit,value,requirement_type);
      CREATE INDEX tender_item_requirements_page ON tender_item_requirements(document_page_id);
      CREATE TRIGGER item_requirements_source_insert BEFORE INSERT ON tender_item_requirements
      WHEN NOT EXISTS (SELECT 1 FROM tender_items i JOIN document_pages ip ON ip.id=i.document_page_id
        JOIN document_pages rp ON rp.id=NEW.document_page_id
        WHERE i.id=NEW.tender_item_id AND ip.tender_document_id=rp.tender_document_id)
      BEGIN SELECT RAISE(ABORT,'Requirement source page must belong to the item document'); END;
      CREATE TRIGGER item_requirements_source_update BEFORE UPDATE OF tender_item_id,document_page_id ON tender_item_requirements
      WHEN NOT EXISTS (SELECT 1 FROM tender_items i JOIN document_pages ip ON ip.id=i.document_page_id
        JOIN document_pages rp ON rp.id=NEW.document_page_id
        WHERE i.id=NEW.tender_item_id AND ip.tender_document_id=rp.tender_document_id)
      BEGIN SELECT RAISE(ABORT,'Requirement source page must belong to the item document'); END;
      CREATE TRIGGER item_requirements_parent_update BEFORE UPDATE OF document_page_id ON tender_items
      WHEN EXISTS (SELECT 1 FROM tender_item_requirements r JOIN document_pages rp ON rp.id=r.document_page_id
        JOIN document_pages np ON np.id=NEW.document_page_id
        WHERE r.tender_item_id=OLD.id AND rp.tender_document_id<>np.tender_document_id)
      BEGIN SELECT RAISE(ABORT,'Item change would invalidate requirement provenance'); END;
      CREATE TRIGGER item_requirements_page_update BEFORE UPDATE OF tender_document_id ON document_pages
      WHEN EXISTS (SELECT 1 FROM tender_item_requirements r JOIN tender_items i ON i.id=r.tender_item_id
        JOIN document_pages ip ON ip.id=i.document_page_id JOIN document_pages rp ON rp.id=r.document_page_id
        WHERE (rp.id=OLD.id OR ip.id=OLD.id)
        AND CASE WHEN rp.id=OLD.id THEN NEW.tender_document_id ELSE rp.tender_document_id END
          <>CASE WHEN ip.id=OLD.id THEN NEW.tender_document_id ELSE ip.tender_document_id END)
      BEGIN SELECT RAISE(ABORT,'Page change would invalidate requirement provenance'); END;
      ALTER TABLE tender_documents ADD COLUMN structured_version INTEGER NOT NULL DEFAULT 0 CHECK(structured_version>=0);
      PRAGMA user_version=4;`);
    }
    if (version < 5) {
      const owner = connection.prepare("SELECT pid FROM ingestion_worker_lock WHERE name='ingestion'").get() as { pid: number } | undefined;
      if (owner) {
        let running = true;
        try { process.kill(owner.pid, 0); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') running = false; }
        if (running) throw new Error('Stop the active ingestion worker before migrating processor requirements');
      }
      const normalize = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
      const items = connection.prepare(`SELECT i.id,i.processor,i.requirement_type,pg.tender_document_id,pg.page_number
        FROM tender_items i JOIN document_pages pg ON pg.id=i.document_page_id WHERE i.processor IS NOT NULL`)
        .all() as { id: string; processor: string; requirement_type: string; tender_document_id: string; page_number: number }[];
      for (const item of items) {
        const value = normalize(item.processor).toLowerCase();
        const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');
        const existing = connection.prepare("SELECT value FROM tender_item_requirements WHERE tender_item_id=? AND attribute='processor'")
          .all(item.id) as { value: string | number }[];
        if (existing.some((row) => typeof row.value === 'string' && pattern.test(normalize(row.value).toLowerCase()))) continue;
        const pages = connection.prepare(`SELECT id,extracted_text FROM document_pages WHERE tender_document_id=?
          ORDER BY abs(page_number-?),page_number`).all(item.tender_document_id, item.page_number) as { id: string; extracted_text: string }[];
        const source = pages.map((page) => ({ id: page.id, text: normalize(page.extracted_text) }))
          .find((page) => pattern.test(page.text.toLowerCase()));
        if (!source) throw new Error(`Processor for item ${item.id} has no matching source quotation; migration was rolled back`);
        const position = pattern.exec(source.text.toLowerCase())!.index;
        const evidence = source.text.slice(Math.max(0, position - 60), position + value.length + 60).trim();
        connection.prepare(`INSERT INTO tender_item_requirements
          (id,tender_item_id,document_page_id,attribute,operator,value,unit,requirement_type,evidence)
          VALUES (?,?,?,'processor','=',?,NULL,?,?)`)
          .run(randomUUID(), item.id, source.id, item.processor, item.requirement_type, evidence);
      }
      connection.exec(`DROP INDEX tender_items_product;
        ALTER TABLE tender_items DROP COLUMN processor;
        CREATE INDEX tender_items_product ON tender_items(manufacturer,item_name,requirement_type);
        PRAGMA user_version=5;`);
    }
    if (version < 6) {
      connection.exec(itemSearchSchema + 'PRAGMA user_version=6;');
    }
    if (version < 7) {
      const owner = connection.prepare("SELECT pid FROM ingestion_worker_lock WHERE name='ingestion'").get() as { pid: number } | undefined;
      if (owner) {
        let active = true;
        try { process.kill(owner.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') active = false; }
        if (active) throw new Error('Stop the active ingestion worker before migrating unreviewed extraction records');
      }
      connection.exec(`CREATE TEMP TABLE saved_items AS SELECT i.*,pg.tender_document_id AS source_document,pg.page_number AS source_page
        FROM tender_items i JOIN document_pages pg ON pg.id=i.document_page_id;
        CREATE TEMP TABLE saved_requirements AS SELECT r.*,pg.page_number AS source_page FROM tender_item_requirements r
          JOIN document_pages pg ON pg.id=r.document_page_id;
        CREATE TEMP TABLE saved_extensions AS SELECT * FROM tender_extensions;`);
      const triggers = connection.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('tender_items','tender_item_requirements','document_pages','tender_documents')").all() as { name: string }[];
      for (const trigger of triggers) connection.exec(`DROP TRIGGER "${trigger.name.replace(/"/g, '""')}"`);
      connection.exec(`DROP VIEW item_search_source; DROP TABLE item_search;
        DROP TABLE tender_item_requirements; DROP TABLE tender_items; DROP TABLE tender_extensions;`);
      connection.exec(extractionSchema);
      connection.exec(`INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,manufacturer,quantity,requirement_type,source_page_number,raw_extraction)
        SELECT id,tender_id,source_document,document_page_id,item_name,manufacturer,quantity,requirement_type,source_page,
          json_object('itemName',item_name,'manufacturer',manufacturer,'quantity',quantity,'requirementType',requirement_type,'pageNumber',source_page)
        FROM saved_items;
        INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,operator,value,unit,requirement_type,evidence,source_page_number,raw_extraction)
        SELECT id,tender_item_id,document_page_id,attribute,operator,value,unit,requirement_type,evidence,source_page,
          json_object('attribute',attribute,'operator',operator,'value',value,'unit',unit,'requirementType',requirement_type,'pageNumber',source_page,'evidence',evidence)
        FROM saved_requirements;
        INSERT INTO tender_extensions(id,tender_id,tender_document_id,previous_deadline,new_deadline,announced_at,created_at,raw_extraction)
        SELECT id,tender_id,tender_document_id,previous_deadline,new_deadline,announced_at,created_at,
          json_object('previousDeadline',previous_deadline,'newDeadline',new_deadline) FROM saved_extensions;
        DROP TABLE saved_items; DROP TABLE saved_requirements; DROP TABLE saved_extensions;
        ALTER TABLE tender_documents ADD COLUMN structured_extraction TEXT CHECK(structured_extraction IS NULL OR json_valid(structured_extraction));`);
      connection.exec(itemSearchSchema + 'PRAGMA user_version=7;');
    }
    if (version < 8) {
      connection.exec(`CREATE TABLE conversations (
        id TEXT PRIMARY KEY NOT NULL,
        created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ) STRICT;
      CREATE TABLE messages (
        id TEXT PRIMARY KEY NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        sequence_number INTEGER NOT NULL CHECK(sequence_number>0),
        role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        UNIQUE(conversation_id,sequence_number)
      ) STRICT;
      CREATE TABLE citations (
        id TEXT PRIMARY KEY NOT NULL,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        document_page_id TEXT NOT NULL REFERENCES document_pages(id) ON DELETE RESTRICT,
        citation_number INTEGER NOT NULL CHECK(citation_number>0),
        supporting_excerpt TEXT NOT NULL,
        UNIQUE(message_id,citation_number)
      ) STRICT;
      CREATE INDEX citations_page ON citations(document_page_id);
      CREATE TRIGGER citations_assistant_insert BEFORE INSERT ON citations
      WHEN NOT EXISTS(SELECT 1 FROM messages WHERE id=NEW.message_id AND role='assistant')
      BEGIN SELECT RAISE(ABORT,'Citations must belong to assistant messages'); END;
      CREATE TRIGGER citations_assistant_update BEFORE UPDATE OF message_id ON citations
      WHEN NOT EXISTS(SELECT 1 FROM messages WHERE id=NEW.message_id AND role='assistant')
      BEGIN SELECT RAISE(ABORT,'Citations must belong to assistant messages'); END;
      CREATE TRIGGER citations_message_role BEFORE UPDATE OF role ON messages
      WHEN NEW.role<>'assistant' AND EXISTS(SELECT 1 FROM citations WHERE message_id=OLD.id)
      BEGIN SELECT RAISE(ABORT,'Cited messages must remain assistant messages'); END;
      PRAGMA user_version=8;`);
    }
    if (connection.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Migration would violate source relationships');
    connection.exec('COMMIT;');
  } catch (error) {
    connection.exec('ROLLBACK;');
    throw error;
  } finally { connection.exec('PRAGMA foreign_keys = ON;'); }
}
