# Ingestion stage reviews

These notes record past releases and test runs. For current validation rules, refresh behavior and chat capabilities, see the [architecture guide](../ARCHITECTURE.md) and [version 8 schema](tenderx-schema.pdf).

Reviewed for a single backend host, serial PDF processing, five listing pages and five documents per scheduled run by default. The live evaluation used PITB ITOPS-18 on 12 December 2026. The earlier sections record the ingestion implementation; the final section records the general chat MVP. Frontend work remains outside scope.

## 1. Discovery commit

Committed as `346fdfe` (`feat(api): discover PITB tender notices through Olostep`). Existing discovery tests passed before the commit. The live five-page scan registered 42 tenders and 48 distinct documents; two notices remained provisional because their originals were outside the scanned window.

## 2. Downloading and deduplication

Reviewed redirect handling, source-origin restrictions, size limits, PDF validation, local path containment, atomic writes and database updates. Tests verify identical content, repaired local corruption, changed-version preservation, rejected HTML and oversized/unsafe responses. The original ITOPS-18 PDF was downloaded successfully. Its SHA-256 is `9f49f4b3dcdbede2441148f3b975e929c602e4f665376ab47d78379efa887a12`.

## 3. Docling and OCR

The first Docling conversion retained price-schedule quantities but omitted the page-48 PKR 16 million threshold and most image-based annex content. Review found that parsed table output alone was insufficient.

Fixed by retaining native PDF text on each physical page and adding full-page RapidOCR for sparse native-text pages. OCR uses spatial line grouping. The corrected extraction has all 90 pages, all 28 technical quantities, all 28 price-schedule quantities, and the five named Annex A brands. Some OCR numeric cells remain imperfect; source PDFs remain the authority.

## 4. Structured extraction

Verified the supplied Kimi credential without printing it. `kimi-k3.1-pro` extracted 28 actual item records with correct quantities and source quotations, and no invented extensions from the original bidding document. Equivalent MacBook specifications were classified as examples rather than mandatory exact models.

Tests cover invalid JSON/completion shape, credentials and HTTP failures, invented quotations/pages, invalid quantities and dates, conflicting duplicates, missing declared quantities and repeated item numbering in separate lots. Lot labels participate in internal item identity without adding a public endpoint.

## 5. Page-scoped passages

The actual E5 tokenizer produced 272 passages from 90 pages. All embedding requests used truncation disabled. Tests verify overlap, short/empty pages, retention of a long page's end, stable IDs, transactional writes and failure rollback.

## 6. Pinecone indexing

The live index accepted all 272 passage vectors. Readiness required a query with an indexed log sequence number at least as new as the final write. The document became ready only after that check.

A real query, “What prior experience is required?”, returned the comparable-project requirement from page 47 and the PKR 16 million threshold from page 48. Tests verify batching, dimension validation, missing write acknowledgements, filtering to ready current versions and resolution against SQLite source pages.

## 7. Automatic worker

Reviewed API startup, serial execution, bounded runs, local process ownership, retries, cancelled conversion and restart recovery. SQLite coordinates ownership transactionally across local processes; dead owners can be reclaimed. Commands share the lock and do not start an extra scheduler.

The review found a Nest lifecycle ordering issue: closing SQLite during module destruction could interrupt a running worker's shutdown. Fixed by stopping the worker before application shutdown and closing SQLite afterwards. A regression test exercises the real Nest lifecycle with active work and confirms SQLite remains open until that work stops. An additional localhost startup smoke test confirmed the scheduled worker is triggered.

## 8. End-to-end verification and documentation

The full document pipeline completed on ITOPS-18 with zero failures. Verification checks source-file availability, 90 physical pages, 28 stored items, exact quantities in technical and price tables, Annex A brands, indexed passages, pages 47/48 retrieval, database integrity and foreign-key consistency.

Reproducible checks:

```sh
npm run test:api
.data/docling-venv/bin/python -m unittest discover -s apps/api/test -p 'test_*.py'
npm run typecheck
npm run build
npm run verify:itops18
```

The initial automated suite contained 48 backend tests and 2 Python chunk tests; later changes add regression coverage below. See [ingestion operations](ingestion.md) for setup, limits, cache locations, cancellation, retries and troubleshooting.

## Original ingestion scope and limits

At completion of the original ingestion workflow, conversation APIs and generated chat answers had not yet been added; the later chat implementation is recorded below. Frontend work remains outside scope. The historical PITB catalogue has not been fully backfilled, and the remaining queued documents are not all processed yet. Automatic runs continue that queue when the backend is running. Different amendment sources remain preserved; the future query layer must check them before presenting an original requirement as current. Multi-host worker ownership and pixel-perfect OCR have not been claimed.

## PDF parent matching update

Parent matching now uses the PDF Tender Document No. instead of listing reference/title/date heuristics. Regression tests cover the confirmed EGOV-26 original/corrigendum number pattern, changed titles, reused references, original/amendment processing order, issuer isolation, unsupported suffixes, missing/conflicting numbers, ambiguous groups and safe handling of existing evidence. Discovery replay and pipeline checks remain covered. The parser was also checked against the cached ITOPS-18 extraction. No new paid source, Kimi or Pinecone requests were made for this update.

## Per-item specifications update

Schema version 4 adds `tender_item_requirements`, per-specification page quotations and typed values/operators/units, plus a refresh marker for legacy documents. The prompt extracts each item's specifications independently, including specifications on later pages. SQL constraints and regression tests protect same-PDF provenance, numeric comparisons, transaction rollback, stable replacements, duplicate-line merging and old ready-document refresh behavior.

The local database was backed up under `.data/validation/before-schema-v4.sqlite` and migrated from version 2 to version 4. All 48 document records and 28 existing items were preserved; integrity and foreign-key checks passed. The cached ITOPS-18 document number was backfilled as `211122026-1` without changing its tender or indexed evidence.

Live structured validation used physical ITOPS-18 pages 34-35: Kimi returned 6 procurement items and 74 child specifications. Every record passed validation, all 74 specifications persisted in an isolated database copy, and its foreign-key check returned no violations. Production item rows were not replaced with this excerpt. Results and the test database are git-ignored under `.data/validation/requirements-stream/`.

A full-document non-streaming attempt exceeded the earlier five-minute bound; a subsequent non-streaming retry was stopped when streaming transport was implemented. Requests now stream internally, allow 48,000 output tokens and have a ten-minute bound. A successful stop and terminal stream marker are required before validation/cache writes. The expanded full 90-page extraction was not completed or claimed; a future full refresh still needs its own latency/coverage check. No OCR rerun or Pinecone re-embedding was needed for this update.

Final local checks: 61 backend tests and 2 Python chunk tests pass; both workspaces build and typecheck. The updated seven-page schema PDF was rendered and visually inspected, with every SQLite entity before Pinecone.

## Processor requirement migration

Schema version 5 removes `tender_items.processor` and preserves its contents as source-backed `processor` child requirements. The migration locates exact quotations within the item's PDF, including later pages, retains existing matching requirements, and rejects unsupported values or an active ingestion worker. A boundary check prevents M10 from being treated as M1. The Kimi contract and item inserts no longer include a top-level processor property.

The existing ingestion worker had exited before the live migration. A version-4 database backup was saved under `.data/validation/before-schema-v5.sqlite`, and the migration was first checked against an isolated copy. The live migration preserved all 32 items and all 19 legacy processor values through 19 processor child requirements; 17 rows were added alongside the two existing matching processor requirements. Database integrity and foreign-key checks passed.

Unit labels are now retained without an alias dictionary or conversion layer. The prompt keeps source values and units, and existing evidence validation is preserved. Generic extraction diagnostics, targeted repair and partial-ingestion handling remain proposed work; they were not silently implemented with this schema change.

Validation: 65 backend tests pass; both workspaces build and typecheck. The seven-page schema PDF was regenerated and visually inspected. No paid model, scraper or embedding requests were made. SQLite FTS5 availability was confirmed with an in-memory example only; no full-text search index or retrieval feature was added to the application.

## FTS5 item search index

Schema version 6 adds the derived `item_search` virtual table with unindexed `item_id`, indexed `item_name` and indexed `evidence_text`. Distinct source quotations are aggregated per item through `item_search_source`. Six SQLite triggers keep item/requirement inserts, edits, reassignment and deletion synchronized in the source transaction; failed writes and ingestion rollbacks also restore index postings. Normal source tables and their validation are unchanged.

The existing version-5 database was backed up under `.data/validation/before-schema-v6.sqlite`; an isolated copy was migrated and checked first. The live migration preserved all 32 items and 80 child requirements and created 32 search entries. A `MacBook` MATCH query returned four stored items. Comparing index contents to the aggregation view found zero mismatches and zero orphaned entries. FTS integrity, SQLite integrity and foreign-key checks passed. The measured summary is git-ignored at `.data/validation/item-search-summary.json`.

Validation: 71 backend tests pass, including migration backfill/replay, distinct evidence, matching across pages of one item, separation of different items, direct SQL edits, requirement reassignment, cascading deletion, rollback, failed-migration preservation and ingestion reprocessing. Both workspaces build and typecheck. The schema PDF now has eight pages, with the derived FTS index before Pinecone; all pages were rendered and visually reviewed.

No paid model, scrape or embedding calls were made. No public keyword-search endpoint or chat flow was added. FTS covers stored item names and quotations; it does not fix Kimi validation failures, interpret numerical thresholds or establish that an illustrative model is mandatory. Consumers must filter ready/current document versions and resolve source citations through the canonical tables.


## General streaming chat and permissive mandatory extraction

Implemented in separate commits: `efa6544` retains all returned Kimi records for reconciliation; `6db7a01` adds general conversation/message/citation storage; `0dd63b4` adds contextual retrieval and incremental cited generation. A separate endpoint commit adds HTTP delivery, curl instructions and the updated schema PDF.

Structured extraction remains mandatory. Schema version 7 removes model-field business checks, preserves duplicate/incomplete records and original JSON, and allows unresolved page references to remain null. API failures, incomplete streams, invalid JSON and a missing root items array remain errors. Physical page coordinates and real document ownership remain enforced. Unreviewed model deadline suggestions do not overwrite the source listing deadline. The old strict validation test descriptions above are historical; the current suite tests permissive retention and technical failures.

Schema version 8 adds conversations without tender/document foreign keys. Every chat request requires a previously created conversation ID. The last 20 messages and previous citation identities resolve implicit follow-ups; every question independently selects its tender scope and retrieves current ready passages. Source labels are resolved against SQLite. Complete turns and citations commit together after generation; cancellation and failure do not save partial turns. Local concurrency, backpressure, credential redaction and shutdown cancellation were reviewed.

Live curl verification on an isolated database copy used the configured Kimi and Pinecone services. The first question, “What prior experience is required for ITOPS-18?”, streamed an answer citing physical pages 47 and 48 and the PKR 16 million threshold. A second question, “What about the minimum project value?”, used the same conversation ID without repeating the tender name and retained ITOPS-18 context. Both returned done events. History contained four ordered messages, still present on disk after stopping the temporary server. The citation file endpoint served the original PDF bytes, verified by SHA-256. Logs and the isolated test database remain git-ignored under `.data/validation/`.

The actual database was backed up to `.data/validation/before-chat-schema.sqlite` before migrating to version 8. Counts were preserved: 42 tenders, 48 documents, 340 pages, 1,027 passages, 32 items, 80 child requirements and 32 FTS entries. SQLite integrity, foreign-key consistency, FTS integrity and index/source consistency passed. Live test conversations were kept in the isolated copy rather than the actual database.

Validation: 74 backend tests and 2 Python chunk tests pass; both workspaces build and typecheck. HTTP tests verify incremental delivery before model completion, required thread IDs, follow-up context, page citations, local PDF delivery, failed-turn rollback and disconnect cancellation. The nine-page schema PDF was rendered and visually inspected, with all SQLite entities before Pinecone. See [curl chat usage](chat.md).

The bulk ingestion queue was not rerun. Existing strict extractions refresh on their next processing run. Extraction data is unreviewed, and citation-label membership does not prove every generated assertion. This remains a single-process local backend MVP; chat currently uses semantic passage retrieval rather than SQL/FTS catalogue querying.


## Bounded multi-step chat retrieval and inventory coverage

Implemented in individual stages: `dc10c99` adds eight read-only retrieval tools; `7089257` adds capped planning, coverage repair and direct inventory formatting. The integration stage connects these to the existing streaming endpoint and conversation history.

Tool executions are capped at eight per question, including automatic inventory reads. Planning is capped at four rounds; identical calls are blocked and two rounds without new results stop retrieval. Retrieval and overall request deadlines are 180 and 300 seconds. Structured inventory coverage uses canonical item/requirement IDs, not semantic relevance or the number of search passages. Missing requirement pages are fetched within the same budget, and requirement coverage cannot be downgraded later in the plan. Partial results and unresolved PDF references are explicit.

Live Kimi verification used an isolated SQLite copy and the original saved PDFs/Pinecone namespace. A request for all ITOPS-18 items and technical requirements streamed 28/28 items and 327/327 requirements, with ten distinct page citations covering pages 34–43. Every requirement output line had a citation and no source links were unresolved. The completed turn used one planning round and two tool calls. Full output and counts are git-ignored under `.data/operations/tool-live-inventory.*` and `tool-live-verification.json`.

A follow-up, “Now show only item 28 with all of its requirements,” omitted the tender reference and resolved the selected item through two rounds and three calls. It returned one item, all 18 requirements and pages 42/43 citations. A subsequent prior-experience question switched back to narrative evidence, used two rounds and two calls, and cited pages 47/48 for comparable projects and the PKR 16 million threshold. Original user conversations and source records were preserved; no migration or re-ingestion was required.

Automated coverage includes all eight tools, current/ready document filtering, dates/FTS, page/row bounds, SQL injection attempts, malformed plans, repeated calls, changing-result loops, call/round/deadline caps, cancellation, 500+ requirement pagination, complete HTTP/SSE inventory output, own-page citations, retained unreviewed rows and unresolved sources. Inventory results remain unreviewed extraction; complete stored coverage does not prove semantic accuracy or extraction completeness. See [chat operations and caps](chat.md#tool-call-and-time-limits).

Final validation: 89 backend tests and six frontend tests pass; both workspaces build and typecheck. The normal backend was restarted with automatic ingestion disabled. In the chat interface, the complete response rendered 28 item headings, 327 requirement rows and a citation on every requirement, with ten source links and no browser console errors. Clicking the final source opened physical PDF page 43. The temporary verification API was stopped; operational logs and reports remain git-ignored.
