import type { DatabaseSync } from 'node:sqlite';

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

export function migrateDatabase(connection: DatabaseSync): void {
  connection.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;');
  try {
    const { user_version: version } = connection.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > 4) throw new Error('Database schema is newer than this backend supports');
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
    connection.exec('COMMIT;');
  } catch (error) {
    connection.exec('ROLLBACK;');
    throw error;
  }
}
