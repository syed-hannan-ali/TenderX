// Unreviewed model fields are retained; document ownership remains enforced independently.
export const extractionSchema = `
CREATE TABLE tender_items (
  id TEXT PRIMARY KEY NOT NULL,
  tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE RESTRICT,
  tender_document_id TEXT NOT NULL,
  document_page_id TEXT REFERENCES document_pages(id) ON DELETE RESTRICT,
  item_name TEXT COLLATE NOCASE,
  manufacturer TEXT COLLATE NOCASE,
  quantity ANY,
  requirement_type TEXT,
  source_page_number ANY,
  raw_extraction TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_extraction)),
  reconciliation_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK(reconciliation_status IN ('unreviewed','reconciled')),
  FOREIGN KEY(tender_document_id,tender_id) REFERENCES tender_documents(id,tender_id) ON DELETE RESTRICT
) STRICT;
CREATE TABLE tender_item_requirements (
  id TEXT PRIMARY KEY NOT NULL,
  tender_item_id TEXT NOT NULL REFERENCES tender_items(id) ON DELETE CASCADE,
  document_page_id TEXT REFERENCES document_pages(id) ON DELETE RESTRICT,
  attribute TEXT COLLATE NOCASE,
  operator TEXT,
  value ANY,
  unit TEXT COLLATE NOCASE,
  requirement_type TEXT,
  evidence TEXT,
  source_page_number ANY,
  raw_extraction TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_extraction)),
  reconciliation_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK(reconciliation_status IN ('unreviewed','reconciled'))
) STRICT;
CREATE TABLE tender_extensions (
  id TEXT PRIMARY KEY NOT NULL,
  tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE RESTRICT,
  tender_document_id TEXT NOT NULL,
  previous_deadline TEXT,
  new_deadline TEXT,
  announced_at TEXT,
  created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  raw_extraction TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_extraction)),
  reconciliation_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK(reconciliation_status IN ('unreviewed','reconciled')),
  FOREIGN KEY(tender_document_id,tender_id) REFERENCES tender_documents(id,tender_id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX tender_items_tender ON tender_items(tender_id);
CREATE INDEX tender_items_document ON tender_items(tender_document_id);
CREATE INDEX tender_items_page ON tender_items(document_page_id);
CREATE INDEX tender_items_product ON tender_items(manufacturer,item_name,requirement_type);
CREATE INDEX tender_item_requirements_item ON tender_item_requirements(tender_item_id);
CREATE INDEX tender_item_requirements_filter ON tender_item_requirements(attribute,unit,value,requirement_type);
CREATE INDEX tender_item_requirements_page ON tender_item_requirements(document_page_id);
CREATE INDEX tender_extensions_tender ON tender_extensions(tender_id);
CREATE INDEX tender_extensions_document ON tender_extensions(tender_document_id,tender_id);
CREATE TRIGGER tender_items_source_insert BEFORE INSERT ON tender_items
WHEN NEW.document_page_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM document_pages p WHERE p.id=NEW.document_page_id AND p.tender_document_id=NEW.tender_document_id)
BEGIN SELECT RAISE(ABORT,'Item source page must belong to the same tender document'); END;
CREATE TRIGGER tender_items_source_update BEFORE UPDATE OF tender_document_id,document_page_id ON tender_items
WHEN NEW.document_page_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM document_pages p WHERE p.id=NEW.document_page_id AND p.tender_document_id=NEW.tender_document_id)
BEGIN SELECT RAISE(ABORT,'Item source page must belong to the same tender document'); END;
CREATE TRIGGER item_requirements_source_insert BEFORE INSERT ON tender_item_requirements
WHEN NEW.document_page_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM tender_items i JOIN document_pages p ON p.id=NEW.document_page_id WHERE i.id=NEW.tender_item_id AND p.tender_document_id=i.tender_document_id)
BEGIN SELECT RAISE(ABORT,'Requirement source page must belong to the item document'); END;
CREATE TRIGGER item_requirements_source_update BEFORE UPDATE OF tender_item_id,document_page_id ON tender_item_requirements
WHEN NEW.document_page_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM tender_items i JOIN document_pages p ON p.id=NEW.document_page_id WHERE i.id=NEW.tender_item_id AND p.tender_document_id=i.tender_document_id)
BEGIN SELECT RAISE(ABORT,'Requirement source page must belong to the item document'); END;
CREATE TRIGGER item_requirements_parent_update BEFORE UPDATE OF tender_document_id ON tender_items
WHEN EXISTS(SELECT 1 FROM tender_item_requirements r JOIN document_pages p ON p.id=r.document_page_id WHERE r.tender_item_id=OLD.id AND p.tender_document_id<>NEW.tender_document_id)
BEGIN SELECT RAISE(ABORT,'Item change would invalidate requirement provenance'); END;
CREATE TRIGGER document_pages_source_update BEFORE UPDATE OF tender_document_id ON document_pages
WHEN EXISTS(SELECT 1 FROM tender_items i WHERE i.document_page_id=OLD.id AND i.tender_document_id<>NEW.tender_document_id)
  OR EXISTS(SELECT 1 FROM tender_item_requirements r JOIN tender_items i ON i.id=r.tender_item_id WHERE r.document_page_id=OLD.id AND i.tender_document_id<>NEW.tender_document_id)
BEGIN SELECT RAISE(ABORT,'Page change would invalidate requirement provenance'); END;
`;
