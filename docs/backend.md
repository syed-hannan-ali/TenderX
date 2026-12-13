# TenderX backend

## Current scope

The automatic ingestion pipeline is implemented: Olostep discovery, local PDF downloads and version checks, Docling/OCR extraction, Kimi structured extraction, page-scoped passages, Pinecone indexing and the scheduled worker. See [ingestion setup and operations](ingestion.md). General streaming chat with persistent threads and PDF citations is also implemented; see [curl chat usage](chat.md). The frontend chat interface is integrated; see [web setup and usage](../apps/web/README.md).

See the [version 8 schema reference](tenderx-schema.pdf) for columns and constraints and the [architecture guide](../ARCHITECTURE.md) for data flow. Conversations, messages and citations are implemented as general threads without tender/PDF binding.

## Setup

Use Node.js 24.12 or newer and run `npm ci` from the repository root. If `.env` does not exist, copy `.env.example` to `.env` and supply the credentials. Preserve an existing `.env`.

The API and setup commands load the repository-root `.env` regardless of the working directory. Process environment variables take precedence. Credentials are not logged. The example file contains placeholders only.

```sh
npm run db:migrate
npm run setup:pinecone
npm run dev:api
```

`db:migrate` builds the API, applies pending SQLite migrations, creates the local document directory, and exits. API startup also applies migrations automatically. `setup:pinecone` checks the hosted embedding model, creates the index if missing, verifies matching dimensions and metric, and waits for readiness. Repeating either command preserves existing data. Pinecone setup does not scrape documents, generate embeddings or upload records.

`dev:api` starts only the backend. `/api` is the API prefix; conversation, streaming chat and source PDF routes are described in the chat guide. It also starts the ingestion worker unless INGESTION_ENABLED=false. Set up the Python extraction environment and Kimi key first, as described in the ingestion guide.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `OLOSTEP_API_KEY` | Empty | Existing Olostep credential; required for discovery. |
| `PINECONE_API_KEY` | Empty | Existing Pinecone credential; required for index setup and embedding/indexing operations. |
| `SQLITE_PATH` | `.data/app.sqlite` | Database file; `:memory:` is supported for isolated checks. |
| `DOCUMENT_STORAGE_PATH` | `.data/documents` | Directory containing downloaded document files. |
| `API_PORT` | `3000` | Backend HTTP port. |
| `HOST` | `127.0.0.1` | Backend bind address. |
| `PITB_SOURCE_URLS` | `https://pitb.gov.pk/tendernotices` | Comma-separated HTTPS listing URLs. |
| `PITB_DISCOVERY_MAX_PAGES` | `5` | Maximum listing pages fetched per configured source in one discovery run; integer from 1 to 1000. |
| `INGESTION_INTERVAL_MINUTES` | `60` | Delay between completed ingestion runs. |
| `DOCLING_PYTHON` | `.data/docling-venv/bin/python` | Python environment for local extraction. |
| `KIMI_API_KEY` | Empty | Credential for structured extraction, chat planning and narrative answers. |
| `KIMI_MODEL` | `kimi-k3.1-pro` | Kimi model for extraction and chat. |
| `OCR_ENABLED` | `true` | Extraction configuration; accepts `true` or `false`. |
| `PINECONE_INDEX_NAME` | `tenderx` | Index name used by the setup command. |
| `PINECONE_NAMESPACE` | `tenderx` | Namespace for passage records. |
| `PINECONE_REGION` | `us-east-1` | AWS region used when creating a new index. |

Relative database and storage paths resolve from the repository root. `.data/` is git-ignored. Store document paths relative to `DOCUMENT_STORAGE_PATH`, for example `tenders/{tenderId}/{sha256}.pdf`. See the ingestion guide for caches and runtime controls.

Missing API keys do not prevent local API/database startup. Pinecone setup fails immediately if its key is missing. Invalid URLs, port numbers, intervals, OCR flags and index names fail configuration validation without echoing their values.

Docling with native-text fallback and full-page OCR has been evaluated on ITOPS-18. The ingestion guide documents installation, quality limits and operational settings.

## PITB discovery

```sh
npm run discover:pitb
```

This backend command invokes the same `DiscoveryService` used by the scheduled worker. It does not expose a user-facing scraping endpoint. The full worker runs automatically on API startup.

Discovery requests HTML from Olostep with `remove_css_selectors: none` and `transformer: none`. Olostep's default cleanup removes navigation, including the next-page links. The parser reads PITB's tender table directly using parse5 and preserves title, reference, source URL, document URL, release date and closing date without an additional LLM extraction step.

The command follows same-origin listing pagination up to the configured page budget. Its JSON summary includes pages scanned, notices found, tenders/documents created, existing documents skipped, provisional tender IDs and `remainingPages`. A non-empty `remainingPages` means older listing pages remain unscanned; this is not a complete historical import. Each scraped page uses Olostep credits.

To continue an older portion of the catalogue, use a reported continuation URL as a configured source, for example:

```sh
PITB_SOURCE_URLS='https://pitb.gov.pk/tendernotices?page=5' npm run discover:pitb
```

Discovery registers each new notice independently because the listing has no PDF Tender Document No. It does not join notices by title or by reusable references such as EGOV-26. After PDF extraction, ingestion reads the labelled Tender Document No. from the first three physical pages and matches within the issuing authority. For the observed numeric convention, `126112026-1C` and `126112026-1C-2` belong to `126112026-1`; other suffixes are not guessed. An amendment without a matching original remains provisional. An original processed later completes the same provisional tender without moving its existing amendment evidence. Missing/conflicting numbers and multiple matching tender groups fail for operator review.

Documents are registered as `pending`. Repeating a notice with the same document URL and publication date preserves its existing ID, download path and ingestion state. A later notice using the same URL can create a separate document record; the downloader detects changed content using checksums and preserves previous versions.

Listing dates are saved as calendar dates, without inferring an exact submission time from the CMS datetime attribute. Amendment dates do not overwrite the original deadline during discovery. Extraction stores proposed deadlines without checking their wording against the PDF.

All fetched pages must parse successfully before registration starts. Registration is transactional. Failed requests, blocked or truncated responses, unexpected table layouts, invalid dates, unsafe document links and pagination cycles fail explicitly without persisting a partial batch. Discovery currently accepts PDF links from the source's `/system/files` area. Unsupported attachment formats fail visibly for review.

## Database

The backend uses Node's built-in `node:sqlite`, without an ORM or additional database dependency. Schema version 8 contains ten application tables.

| Table | Purpose |
| --- | --- |
| `tenders` | Opportunity metadata, issue date and stored deadline. Check extensions separately. |
| `tender_documents` | Source URLs, local paths, checksums, publication dates and ingestion state. |
| `tender_extensions` | Proposed deadline changes, supporting documents and review status. |
| `document_pages` | Physical PDF page positions, extracted text and extraction method. |
| `passages` | Page-scoped searchable text and embedding-model provenance. |
| `tender_items` | Unreviewed line items, quantities and optional page links. |
| `tender_item_requirements` | Unreviewed per-item specifications, raw JSON and resolvable source-page references. |
| `conversations` | General anonymous threads, with no document/tender binding. |
| `messages` | Ordered completed user/assistant turns. |
| `citations` | Assistant answer labels, physical source pages and supporting passages. |

Document/tender IDs are generated UUID strings. Page, passage and item IDs are deterministic UUIDs for repeat processing. Timestamps default to UTC ISO 8601 text. Missing item attributes and quantities can be null. Vectors are stored in Pinecone; there is no SQLite embedding column.

SQLite foreign keys and strict column types are enabled. The file database uses WAL mode and a five-second busy timeout. Migrations run transactionally and use `PRAGMA user_version`; a failed migration rolls back its changes, and an unsupported newer schema is rejected.

SQLite checks document types, ingestion states, extraction methods, positive page numbers, non-negative chunk indexes and unique page/chunk coordinates. Quantities and requirement classifications are unreviewed model output. Both items and extensions reference `tender_documents(id, tender_id)` through `(tender_document_id, tender_id)`. Triggers enforce document ownership for resolved item and requirement pages.

Schema version 2 adds document retry/check timestamps, attempt counts and an internal worker-ownership table. Schema version 3 stores `document_number` (the full PDF number) and `procurement_number` (its normalized parent stem) on `tender_documents`. Matching runs before Kimi extraction and indexing. It only reparents documents without stored pages; corrections involving existing evidence fail for explicit review/reindexing. Old ready documents without numbers are checked on their next processing run; a failed recheck preserves their ready state. Indexes cover publication dates, tender/document relationships, ingestion state, source pages and product filters. Unique page/chunk constraints provide their own lookup indexes.

## Unreviewed structured extraction

Schema version 7 keeps structured extraction mandatory while removing business validation of Kimi output. Evidence mismatches, value/quantity disagreements, duplicate item numbers, missing fields and model classifications do not reject a PDF. API errors, incomplete streams, JSON syntax and the required `items` array remain technical boundaries.

Every item/requirement gets an ID based on its document and array position, so duplicate or conflicting entries are preserved. Each row has `raw_extraction` JSON and `reconciliation_status` (`unreviewed` by default). `tender_documents.structured_extraction` retains the complete JSON reply; `.data/structured/*.raw.txt` retains complete replies before parsing. Successful parsed replies are cached without keys.

Items now have an explicit `tender_document_id` owner. `document_page_id` can be null if the model's page cannot be resolved; `source_page_number` retains the model's original value. Names, attributes, operators, units, evidence and classifications are nullable; quantities and values use SQLite ANY. Non-scalar model values are represented as JSON text in the scalar column and preserved with their original JSON type in `raw_extraction`. Source unit labels are retained without aliases or conversions. Processor details remain child requirements.

Actual source-page links still enforce document ownership. A missing page is not replaced with a fabricated citation. Source PDFs/pages/passages retain their own integrity checks. Extension suggestions leave the listing deadline unchanged. When an original completes a provisional tender, matching can use a previously reconciled extension. There is no review endpoint or automatic deadline update when a flag changes.

The migration preserves existing rows, quotations, IDs and FTS content, then rebuilds the affected tables. It requires the ingestion worker to be stopped and checks foreign keys before committing. A version-6 schema fixture tests old database upgrades. Reprocessing replaces the selected document's extracted rows while retaining every entry in the new response; `structured_version=2` identifies this extraction format. Replacement resets review flags. If reindexing fails after a refresh commits to SQLite, the document can retain a ready status with stale vectors. See [refresh and review limits](../ARCHITECTURE.md#refresh-and-review-limits).

Search filters over unreviewed values are provisional; numerical/string types and raw data can disagree. Inventories display unreviewed rows with citations where a page resolves. Narrative answers can also use semantic passages and direct page reads.

## General conversation storage

Schema version 8 implements `conversations`, `messages` and `citations`. A conversation has an ID and timestamps, with no tender/PDF foreign key. Messages have an ordered sequence, user/assistant role and content. Citations belong only to assistant messages and reference physical document pages with supporting excerpts.

Completed user/assistant turns and their citations are saved in one short transaction after generation. No database write transaction is held open during model generation. Failed or cancelled generation does not save a partial turn. Conversation history survives API restarts. Source page records remain protected while citations reference them.

## Contextual chat generation

Chat uses a bounded multi-step JSON planner and eight read-only tools for tender lookup, details, documents, items, item requirements, deadline history, Pinecone passages and physical PDF pages. SQL is predefined and parameterized. The current question and recent thread history determine scope; conversations retain no tender/PDF binding. See [the tool contract and limits](chat.md#retrieval-and-mvp-limits).

Each question allows eight tool executions, four planning rounds, a 180-second retrieval window and a 300-second overall deadline. Identical calls are blocked and two rounds without new results stop retrieval. Automatic inventory coverage repair shares the eight-call budget. There is at most one final narrative model request; full inventories are streamed directly from canonical rows.

Inventory coverage compares IDs against the current matching stored rows, including every child requirement when requested. Pagination, truncated page text and semantic-search coverage are explicit. A partial response is labeled partial. Source ownership, actual PDF page coordinates and assistant-only citations remain enforced; unresolved extraction references are retained and counted rather than fabricated. Quantities, values and quotations remain unreviewed.

Text deltas and citation events retain the existing public contract. Completed turns commit atomically after streaming/generation; per-thread concurrency remains serialized in one backend process. Disconnects and shutdown cancel upstream work, and SQLite stays open until active chat work stops. `done` adds retrieval counts/stop reasons and inventory coverage. No new tables or ingestion pass are required.

## Full-text item search

Schema version 6 adds the SQLite FTS5 virtual table `item_search`. It is a derived keyword index; `tender_items` and `tender_item_requirements` remain the source of record, with their current unreviewed extraction fields; the search index does not impose additional business validation.

| Field | Search behavior |
| --- | --- |
| `item_id` | Unindexed item UUID used to join back to `tender_items.id`. FTS virtual tables do not enforce a foreign key here. |
| `item_name` | Indexed product name. |
| `evidence_text` | Indexed, newline-separated collection of distinct evidence quotations belonging to that item. |
| `rowid` | SQLite's implicit integer row ID, synchronized with the owning item row ID. |

Each item has one index entry, including items with no child requirements yet. Evidence can span pages but cannot come from another item. The `unicode61` tokenizer supports case-insensitive word/phrase matching and boolean queries. No unit conversion, synonym catalogue or semantic embedding is introduced.

The `item_search_source` view aggregates current names and quotations. Six database triggers synchronize item and requirement inserts, updates, reassignment and deletion, including cascading deletes and direct SQL edits. Index changes commit or roll back with the corresponding source writes. The migration backfills existing items automatically. SQLite maintains the internal `item_search_*` shadow tables; edit the canonical item/requirement tables rather than the index.

Example for TablePlus, returning eligible current document versions:

```sql
SELECT t.id AS tender_id, t.title, i.id AS item_id, i.item_name,
       item_search.evidence_text
FROM item_search
JOIN tender_items i ON i.id = item_search.item_id
JOIN tender_documents d ON d.id = i.tender_document_id
JOIN tenders t ON t.id = i.tender_id
WHERE item_search MATCH 'MacBook'
  AND d.ingestion_status = 'ready'
  AND NOT EXISTS (
    SELECT 1 FROM tender_documents newer
    WHERE newer.tender_id = d.tender_id
      AND newer.resource_url = d.resource_url
      AND newer.rowid > d.rowid
      AND newer.ingestion_status = 'ready'
  )
ORDER BY rank
LIMIT 20;
```

Application callers must bind the MATCH expression and date filters as parameters. A query such as `MacBook AND M1` can match the item name and quotations on different pages of that same item. It cannot combine evidence from two different items. Reliable numeric comparisons require reconciled numeric values, compatible source units and the applicable operators; FTS does not interpret a phrase as a numeric threshold or determine whether a model is mandatory.

Resolve citations by joining the matched item to its child requirements and their physical source pages; an aggregated FTS hit is not itself a single-page citation. Searchable index content is not proof that ingestion is ready: consumers must filter ready/current documents and inspect amendments. Coverage is limited to stored items and quotations, not all source PDF text. This index has no separate keyword-search HTTP endpoint; the internal chat `searchTenders` tool can use it alongside canonical SQL and semantic retrieval. See [SQLite FTS5](https://www.sqlite.org/fts5.html).

## Pinecone

The selected embedding provider is Pinecone, using its hosted `multilingual-e5-large` model with 1024 dimensions and cosine similarity. These model settings are defined together in backend configuration so setup cannot silently create an incompatible index. A future model change must update and validate the corresponding index configuration.

The setup command uses Pinecone REST API version `2026-07` and creates a managed dense-vector index on AWS. It refuses to modify an existing index with incompatible dimensions or metric. If initialization takes longer than its readiness window, rerun the command; it reuses the existing index.

Ingestion calls Pinecone's standalone embedding API and writes records whose IDs match `passages.id`, with `tender_id` and `tender_document_id` metadata. Passage text and source pages remain in SQLite. Query embeddings must use the same model and the model's query input type; document embeddings use its passage input type.

References: [Pinecone model](https://docs.pinecone.io/models/multilingual-e5-large), [standalone embedding API](https://docs.pinecone.io/reference/api/2026-07/inference/generate-vectors), [index setup](https://docs.pinecone.io/guides/indexes/create-an-index), [Olostep scraping API](https://docs.olostep.com/api-reference/scrapes/create), [PITB tender notices](https://pitb.gov.pk/tendernotices), [Kimi Chat Completions and streaming](https://platform.kimi.ai/docs/api/chat).

## Checks

```sh
npm run test:api
npm run typecheck
npm run build
```

The backend tests use temporary/in-memory databases, a captured public PITB listing fixture, and mocked Olostep/Pinecone HTTP responses. They cover migrations, source provenance, configuration, discovery, downloads, unreviewed Kimi record retention, contextual chat, streaming, PDF citation delivery, Pinecone readiness, retries, concurrency and failure rollback. Automated provider calls are mocked; HTTP tests bind temporary localhost ports. Live model/retrieval smoke tests are recorded separately in the review.

See [general curl chat](chat.md) for conversation creation, required thread IDs on every chat request, SSE event formats, history, citations and local MVP limits.
