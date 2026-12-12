# Automatic ingestion

The NestJS backend owns discovery and ingestion. Users do not scrape or upload documents. Starting the API schedules an immediate run; later runs start after the previous run finishes plus `INGESTION_INTERVAL_MINUTES` (default 60). There is no frontend work or public ingestion endpoint.

## Setup

1. Use Node.js 24.12+ and Python 3.12.
2. Run `npm ci`.
3. Preserve the root `.env` and set `OLOSTEP_API_KEY`, `PINECONE_API_KEY`, and `KIMI_API_KEY`. `MOONSHOT_API_KEY` is also accepted for Kimi. The example file contains the optional settings.
4. Install the local PDF runtime:

```sh
python3.12 -m venv .data/docling-venv
.data/docling-venv/bin/python -m pip install -r apps/api/requirements.txt
```

5. Initialize services and start the backend:

```sh
npm run db:migrate
npm run setup:pinecone
npm run dev:api
```

`DOCLING_PYTHON` can point at another Python environment with those requirements installed. First extraction downloads Docling layout/table models, OCR models and the E5 tokenizer. Model downloads, source PDFs and intermediate outputs remain local and git-ignored. The project environment on this Mac has already been installed and used successfully.

Kimi uses its Chat Completions API with JSON mode and streaming transport. The backend assembles the response internally and requires a stop finish reason plus stream completion before parsing or saving it; this is not a frontend chat stream. Defaults: `KIMI_BASE_URL=https://api.moonshot.ai/v1`, `KIMI_MODEL=kimi-k3.1-pro`. K3.1 requests use low reasoning effort. Structured extraction allows up to 48,000 output tokens and a ten-minute request window because per-item specifications can be substantially larger than item summaries. Truncated or timed-out responses are rejected rather than saved partially. Changing endpoint/model requires an available compatible model on that account. Keys are loaded from `.env` without being printed or copied into generated artifacts. Restart the backend after changing configuration.

To start the API without processing documents:

```sh
INGESTION_ENABLED=false npm run dev:api
```

The worker runs only while the backend process is running. It does not create an OS scheduler or an external automation.

## Pipeline

1. **Discover:** Olostep reads configured PITB listing pages, preserving pagination. Each new notice is registered independently; title/reference matching does not establish a parent.
2. **Download:** recheck current document URLs, follow only configured HTTPS source origins, enforce size/time limits, and require PDF content. Download failures are isolated to that document.
3. **Version:** SHA-256 identifies content. Identical content reuses the saved file; changed content creates another document record and preserves the old file and evidence. File writes are atomic. A corrupt or missing local file is repaired from the source.
4. **Extract:** Docling recognizes layout/tables. Native PDF text is retained separately because table recognition can omit cells. Image-heavy pages also receive full-page RapidOCR with spatial line grouping. Physical page positions remain 1-based. Before structured extraction, the labelled PDF Tender Document No. is read from the first three pages and used to join documents within the issuing authority. Observed numeric C/C-2 corrigendum suffixes map to the original number; other suffixes are not inferred. Missing/conflicting numbers fail for review. Previously stored evidence is never silently moved to another tender.
5. **Structure:** Kimi structured extraction remains mandatory. Every complete returned item, requirement and extension is retained without evidence/value, quantity, classification, completeness or duplicate-conflict rejection. Raw replies are cached before parsing, and successful JSON is also saved in SQLite. Rows are unreviewed; unknown source pages remain null links, with the model's page value preserved separately. API failures, truncated streams, malformed JSON and a missing items array remain technical errors. No unit conversion is performed.
6. **Chunk:** the `multilingual-e5-large` tokenizer creates page-scoped passages with a 440-token target and 50-token overlap. It preserves original substrings, disables tokenizer truncation, and verifies the model input limit. Pages and chunks receive deterministic UUIDs.
7. **Persist:** pages, items, child requirements, passages and extension history are written transactionally. Database triggers update the per-item FTS5 keyword index in that same transaction. Resolvable source pages must belong to the owning PDF; unresolvable model references are retained without inventing a page link. Unreviewed deadline suggestions do not overwrite the source listing deadline. Repeated processing reuses IDs.
8. **Index:** Pinecone-hosted E5 embeddings are generated in batches of 32, with truncation disabled. Records use `passages.id` and metadata `tender_id` / `tender_document_id`. No vector is stored in SQLite.
9. **Verify:** a Pinecone query must reflect at least the last write's sequence number and return the document's evidence before its status becomes `ready`.

Retrieval selects ready document versions and resolves returned IDs against SQLite for passage text and physical PDF pages. An internal search method supports verification; general streaming chat and citation routes are documented in [the curl chat guide](chat.md).

## Storage and schema

| Location | Contents |
| --- | --- |
| `.data/app.sqlite` | Seven ingestion entities, three chat entities, a derived FTS5 item index and worker coordination state. |
| `.data/documents/tenders/{tenderId}/{sha256}.pdf` | Immutable source files. Database paths are relative to `DOCUMENT_STORAGE_PATH`. |
| `.data/extraction/{sha256}-docling-v2-{ocrEnabled}/pages.json` | Parsed tables, native fallback and OCR page text. |
| `.data/structured/` | Raw Kimi replies and completed parsed JSON, keyed by document checksum and model/prompt configuration. |
| `.data/chunks/` | Tokenizer input/output cache. |
| `.data/models/` | Hugging Face models and tokenizer. RapidOCR may also cache models inside the local Python environment. |
| `.data/ingestion-runs.jsonl` | Run summaries with counts, failures and timestamps. |

Schema version 2 adds operational fields `last_checked_at`, `next_retry_at`, `ingestion_attempts` on `tender_documents`, plus `ingestion_worker_lock`. The lock uses a SQLite transaction and local PID ownership. It prevents API processes and operator commands from processing the same database concurrently, and recovers ownership after a process dies. This is a single-host design; use distributed coordination before deploying workers across machines. The schema PDF remains the conceptual entity reference; these runtime fields are documented here.

Downloads are checked even for ready versions, so replacement PDFs at the same source URL can be discovered. A failed remote recheck preserves the previous ready version. If a changed version fails processing, the older ready version remains usable while the new version is retried. Schema version 4 adds `tender_item_requirements` and a `structured_version` marker. Existing documents start at 0 and receive the expanded extraction on their next eligible processing run; the old cache is not reused. Numeric and text values retain their types, source unit labels are preserved without aliases or conversions, and evidence is checked before persistence. See the backend guide for the column design.

Schema version 5 moves legacy processor values into source-backed child requirements and removes `tender_items.processor`. Kimi must put processor/chipset specifications in the requirements array. Stop active ingestion before upgrading; the migration fails safely if a worker is active or a legacy processor cannot be supported by a quotation from its PDF. Existing PDFs, page/passages and Pinecone records are retained.

Schema version 6 adds `item_search`, a derived FTS5 virtual table containing each item name and its distinct evidence quotations. It backfills existing items and stays synchronized through database triggers. `item_search_source` is an aggregation view; SQLite also creates internal shadow tables. Search results join back to canonical items/requirements for tender metadata and PDF page citations. FTS itself does not change extraction fields; schema version 7 describes the current permissive storage. See the backend guide for a SQL example.

Schema version 7 retains raw model records, allows unresolved structured fields/pages, and removes the Kimi business-validation layer. All returned entries remain available for reconciliation. The original PDF text remains the source for chat citations. Existing constraints on real document ownership and physical page positions remain enforced. Old strict extractions (`structured_version < 2`) refresh on their next processing run.

Schema version 8 adds general conversation threads, ordered messages and page citations. Conversations have no tender/PDF foreign key; every chat request requires its thread ID. See [curl chat usage](chat.md).

Schema version 3 adds full `document_number` and normalized `procurement_number` fields. Parent matching happens before Kimi/indexing; downloaded files retain their existing relative path even if their document is subsequently assigned to another tender.

History is retained; query code must inspect amendments before treating an original item requirement as current.

## Limits and retries

| Setting | Default | Meaning |
| --- | --- | --- |
| `INGESTION_ENABLED` | `true` | Start automatic worker with the API. |
| `INGESTION_INTERVAL_MINUTES` | `60` | Delay between completed runs. |
| `PITB_DISCOVERY_MAX_PAGES` | `5` | Listing-page budget per source per run. |
| `INGESTION_MAX_DOCUMENTS` | `5` | Document processing/recheck budget per run. |
| `INGESTION_RETRY_MINUTES` | `15` | Failed document becomes eligible after this delay; actual retry occurs on a later run. |
| `MAX_PDF_SIZE_MB` | `50` | Maximum buffered download size. |
| `MAX_PDF_PAGES` | `300` | Maximum physical PDF pages per document. |
| `PDF_EXTRACTION_TIMEOUT_MINUTES` | `30` | Docling conversion timeout. |
| `OCR_ENABLED` | `true` | Enable OCR, including image-heavy annexes. |

Transient network failures, HTTP 429 and 5xx responses receive up to three request attempts with bounded backoff. A failed document records a redacted error and `next_retry_at`; one failure does not stop other documents. Work is serial to bound OCR memory and external API usage. Runs prefer documents never checked, then older checks, and skip obsolete versions of the same source URL.

A failed discovery scan is reported but already queued documents can still run. A normal shutdown cancels downloads, OCR and structured extraction where possible, leaves interrupted work pending, and releases ownership. A hard crash is recovered on the next worker run. Tokenizer or Pinecone calls already in flight may finish before shutdown completes.

The configured listing budget is a scan window, not a full historical import. Discovery reports `remainingPages`; configure a continuation source or increase the page budget to backfill older notices. Tenders with amendments but no matched original remain provisional until the original PDF is processed. The listing alone cannot complete this relationship.

OCR can misread numeric cells, and normalized extraction is not a substitute for checking the cited PDF. Annex A's top-five brand names were recovered in the evaluation; some OCR market-share digits remain imperfect. Validation fails explicitly where a supported extraction cannot be established. Very large structured inputs (over 600,000 characters after preparation) require splitting/review rather than silent truncation.

## Operator commands

Run one bounded discovery and processing pass without starting an HTTP server:

```sh
npm run ingest:once
```

Process/recheck one registered document without scanning listings:

```sh
npm run ingest:once -- --document DOCUMENT_UUID
```

The targeted command bypasses the retry timer for troubleshooting but still acquires the worker lock. CLI commands do not start a second scheduler. A failed run exits nonzero and writes a summary. `skipped: true` means another local worker owns the database.

Read state without changing it:

```sh
sqlite3 .data/app.sqlite "SELECT id, ingestion_status, ingestion_error, next_retry_at FROM tender_documents;"
```

If Docling fails, inspect `.data/extraction/.../error.log`. After fixing a dependency or an invalid cached extraction, remove only the relevant cache directory and retry that document. Preserve source PDFs and the database. Do not manually mark documents ready to bypass index verification.

## Verification

```sh
npm run test:api
.data/docling-venv/bin/python -m unittest discover -s apps/api/test -p 'test_*.py'
npm run typecheck
npm run build
npm run verify:itops18
```

The first four commands use local/mocked checks; the final command queries live Pinecone and requires ITOPS-18 to have been ingested. It verifies 90 pages, 28 item quantities, the price schedule, Annex A text, and evidence from pages 47 and 48. It does not generate a chat answer.

See [stage review and live evaluation](ingestion-review.md) for the measured result and fixes made during review.
