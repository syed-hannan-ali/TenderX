# Ingestion stage reviews

Reviewed for a single backend host, serial PDF processing, five listing pages and five documents per scheduled run by default. The live evaluation used PITB ITOPS-18 on 12 December 2026. Frontend and chat implementation are outside this change.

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

## Remaining product scope and limits

The implementation is complete for this ingestion workflow. Conversation APIs, generated chat answers and frontend work have not been added. The historical PITB catalogue has not been fully backfilled, and the remaining queued documents are not all processed yet. Automatic runs continue that queue when the backend is running. Different amendment sources remain preserved; the future query layer must check them before presenting an original requirement as current. Multi-host worker ownership and pixel-perfect OCR have not been claimed.

## PDF parent matching update

Parent matching now uses the PDF Tender Document No. instead of listing reference/title/date heuristics. Regression tests cover the confirmed EGOV-26 original/corrigendum number pattern, changed titles, reused references, original/amendment processing order, issuer isolation, unsupported suffixes, missing/conflicting numbers, ambiguous groups and safe handling of existing evidence. Discovery replay and pipeline checks remain covered. The parser was also checked against the cached ITOPS-18 extraction. No new paid source, Kimi or Pinecone requests were made for this update.
