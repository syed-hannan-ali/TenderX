# TenderX architecture

[Overview](README.md) · [Run locally](INSTRUCTIONS.md) · [Schema reference (PDF)](docs/tenderx-schema.pdf) · [Chat API](docs/chat.md)

TenderX has two workflows. A NestJS worker discovers PITB notices and prepares searchable documents. The React client asks the NestJS API questions about the stored collection. A chat request can use SQLite, Pinecone and Kimi without scraping PITB again.

```mermaid
flowchart TD
  O[Olostep] -->|Listing HTML| D[Discovery]
  D -->|Notices and PDF links| S[(SQLite)]
  S -->|Queued documents| I[Ingestion worker]
  P[PITB] -->|PDF bytes| I
  I --> F[Local PDFs]
  I -->|Docling pages and Kimi records| S
  I -->|Passage vectors| V[(Pinecone)]
  W[React client] -->|Question and conversation ID| C[NestJS chat API]
  C <-->|Tools and history| S
  C <-->|Semantic search| V
  C <-->|Planning and narrative answers| K[Kimi]
  C -->|Streamed answer and citations| W
  F -->|PDF via document API| W
```

## Where the data lives

| Store | Contents | How other components use it |
| --- | --- | --- |
| SQLite, default `.data/app.sqlite` | Notices, file versions, pages, passages, structured records, chat history and citations | Supplies exact records, keyword matches, source text and page coordinates |
| Local files under `DOCUMENT_STORAGE_PATH` | PDFs at `tenders/{tenderId}/{sha256}.pdf` | The document API resolves the stored relative path, even after a change of tender ownership |
| Pinecone, namespace `PINECONE_NAMESPACE` | One vector per indexed passage, keyed by `passages.id`, with `tender_id` and `tender_document_id` metadata | Semantic search returns IDs that the API resolves back to SQLite pages |

Keep the database, PDF directory and vector namespace together. SQLite can identify a cited page without the file, but the browser needs the PDF to display it. A Pinecone match without a corresponding SQLite passage cannot supply a citation.

## From a notice to a searchable document

1. **Discover.** [DiscoveryService](apps/api/src/discovery/discovery.service.ts) asks [Olostep](apps/api/src/discovery/olostep.service.ts) for each PITB listing page as HTML. The [parser](apps/api/src/discovery/pitb-parser.ts) reads the table and follows same-origin pagination. The default budget is five pages per source. Registration starts only after the selected pages parse successfully. A repeated PITB document URL and publication date reuse the existing record.
2. **Download.** The [downloader](apps/api/src/ingestion/download.service.ts) fetches PDFs directly from PITB and computes SHA-256. A changed checksum on a previously downloaded record creates a new document version. Earlier files and their citations stay available.
3. **Identify the tender.** Docling and optional OCR extract physical pages. [Document matching](apps/api/src/ingestion/document-matching.ts) reads the labelled Tender Document No. from the first three pages and compares procurement numbers within the issuing authority. For example, corrigendum `126112026-1C-2` can join original `126112026-1`. A shared title or listing reference alone cannot establish this relationship. Ambiguous matches and moves of existing page evidence require review.
4. **Extract and save.** [Kimi extraction](apps/api/src/ingestion/structured.service.ts) produces items, child requirements and extension suggestions. The [tokenizer](apps/api/scripts/chunk_pages.py) splits each page separately, targeting 440 tokens with 50 tokens of overlap. [PassagesService](apps/api/src/ingestion/passages.service.ts) writes the pages, passages and structured rows in one SQLite transaction. Triggers maintain keyword search in that transaction.
5. **Index.** [PineconeService](apps/api/src/ingestion/pinecone.service.ts) embeds passages with `multilingual-e5-large` using 1,024 dimensions and cosine similarity. It checks the indexed write sequence and a document-filtered search result before marking a new document ready. Query embeddings use the same model with the query input type.

### Scheduling and version selection

The [worker](apps/api/src/ingestion/ingestion-worker.service.ts) starts with the API when enabled. It waits 60 minutes by default after each run. An internal SQLite lock coordinates one ingestion process per local database on a single host. An explicit `ingest:once` run also takes the lock. A failed discovery scan still allows queued documents to run.

Discovery creates `pending` records. The worker sets `processing` during extraction and indexing. A successful first pass sets `ready`. Failures on new documents set `failed` and schedule a retry. See [limits and retries](docs/ingestion.md#limits-and-retries).

For each tender and resource URL, retrieval uses the ready row with the highest SQLite row ID. A newer failed version leaves the previous ready version searchable. An amendment at a different URL can appear alongside the original. Version selection alone cannot determine which clauses the amendment supersedes.

### Refresh and review limits

- **Index verification.** SQLite commits before Pinecone indexing. When refreshing an unchanged, previously ready PDF, an indexing failure or cancellation can restore `ready` after passages changed. In that case, search vectors may be stale. Check the run result and index visibility before relying on that refresh. Repeating the command can skip an unchanged, current-format document.
- **Reviewed values.** A full extraction rewrite deletes and recreates items, requirements and extensions. Their review flags reset to `unreviewed`, even if their IDs stay the same. A routine check that skips extraction leaves them intact.
- **Deadlines.** Discovery records the original listing deadline. An extension is a suggestion until reviewed. When an original completes a provisional tender, matching can use an existing reconciled extension with an announcement date. There is no review endpoint or automatic recalculation on status changes.

## SQLite relationships

[Schema version 8](apps/api/src/database/migrations.ts) has ten application tables and 83 columns. The [extraction schema](apps/api/src/database/extraction-schema.ts) defines the current structured tables. The diagram shows the foreign-key relationships. A dotted line marks an optional page link here.

```mermaid
erDiagram
  tenders ||--o{ tender_documents : owns
  tenders ||--o{ tender_extensions : receives
  tender_documents ||--o{ tender_extensions : supports
  tender_documents ||--o{ document_pages : contains
  document_pages ||--o{ passages : contains
  tenders ||--o{ tender_items : requests
  tender_documents ||--o{ tender_items : lists
  document_pages |o..o{ tender_items : locates
  tender_items ||--o{ tender_item_requirements : specifies
  document_pages |o..o{ tender_item_requirements : supports
  conversations ||--o{ messages : orders
  messages ||--o{ citations : cites
  document_pages ||--o{ citations : supports
```

- **Ownership.** Both `tender_items` and `tender_extensions` reference `tenders.id` and use the composite key `(tender_document_id, tender_id)` to reference `tender_documents(id, tender_id)`. A valid document ID from another tender fails this check.
- **Evidence.** Page numbers start at one and chunk indexes at zero. Each position is unique within its parent. A resolved item or requirement page must belong to the item's PDF. An unresolved page leaves a null link and preserves the model's original page value.
- **Model output.** The backend requires a complete JSON response with an items array. It accepts incomplete fields, conflicting quantities and unfamiliar classifications. Raw JSON and per-row review status preserve those distinctions. A page link verifies ownership, not the accuracy of an extracted value.
- **Derived and operational objects.** The `item_search_source` view combines each item name with distinct requirement quotations. Six triggers synchronize the FTS5 `item_search` index. The `ingestion_worker_lock` table tracks worker ownership. These objects sit outside the ten application entities.

## From a question to a source page

### Choosing evidence

The [chat service](apps/api/src/chat/chat.service.ts) uses the latest 20 messages and prior citation metadata to resolve follow-ups. A conversation has no fixed tender or PDF. Kimi proposes tool calls and the [retrieval agent](apps/api/src/chat/retrieval-agent.ts) validates them against eight [read-only tools](apps/api/src/chat/chat.tools.ts).

| Question | Tools | Coverage |
| --- | --- | --- |
| Which tenders mention a product? | `searchTenders`, `getTenderDetails` | Reference, title, issue dates and per-item FTS5 keywords. No catalogue-wide numeric specification filter or unit conversion. |
| What changed after publication? | `listTenderDocuments`, `getDeadlineHistory` | Document versions, readiness and extension suggestions with review status |
| What items and specifications are listed? | `getTenderItems`, `getItemRequirements` | Paginated rows for one tender. Coverage compares returned IDs with matching stored IDs. |
| Where is a condition stated? | `searchTenderPassages`, `readDocumentPages` | Up to 12 semantic matches or up to five physical pages per call |

For example, a keyword search for `MacBook AND M1` can match a name and a quotation from the same item. To determine whether that model is mandatory, inspect the linked requirements, PDF wording and amendments.

Each question allows four planning rounds and eight tool executions, including automatic inventory pagination. Retrieval has a 180-second budget within a 300-second request limit. Two rounds without progress stop retrieval. [Inventory answers](apps/api/src/chat/inventory-answer.ts) stream directly from stored rows and report partial coverage. Complete coverage means all matching stored rows were returned. Extraction may still have missed a PDF row.

### Streaming and persistence

1. `POST /api/conversations` creates an anonymous thread. `POST /api/chat` accepts its ID and a message. The API rejects a concurrent turn in the same thread.
2. The server streams `meta`, progress `status`, optional structured `inventory`, answer `delta` and `citation` events. Inventory citations can arrive before their text. Kimi writes narrative answers. The backend formats inventories.
3. The [repository](apps/api/src/chat/chat.repository.ts) commits the user message, assistant Markdown and used citations together after generation. Only assistant messages can own citations. The API sends `done` after commit. A failed generation emits `error` when connected. After a disconnect, check `GET /api/conversations/:id` before retrying.
4. The [source panel](apps/web/src/components/SourcePanel.tsx) shows the stored excerpt and opens `GET /api/documents/:id/file#page=N`. The [document API](apps/api/src/chat/documents.controller.ts) resolves the file by ID. The browser uses the fragment to select the physical page.

See [chat examples and limits](docs/chat.md) for request bodies, event payloads and recovery behavior.
