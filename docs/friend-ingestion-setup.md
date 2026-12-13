# Populate TenderX with fresh tender data

Use this guide after cloning the repository onto another computer. The Git repository contains the code, but `.data/` and `.env` are ignored: your SQLite database, downloaded PDFs and provider credentials are not included.

Run every command from the repository root, where `package.json` lives. This workflow discovers tenders from PITB and ingests their PDFs; it does not require copying another person's database.

## 1. Install the local dependencies

Requirements: Node.js **24.12 or newer**, npm, Python **3.12**, and internet access.

```sh
npm ci
python3.12 -m venv .data/docling-venv
.data/docling-venv/bin/python -m pip install -r apps/api/requirements.txt
```

The Python commands use macOS/Linux paths. Create the environment locally rather than copying another computer's virtual environment.

## 2. Configure the providers

If the root `.env` does not exist, copy `.env.example` to `.env`. Preserve an existing file. Fill in these settings using credentials you are authorized to use:

```dotenv
OLOSTEP_API_KEY=your-olostep-key
KIMI_API_KEY=your-kimi-key
PINECONE_API_KEY=your-pinecone-key

SQLITE_PATH=.data/app.sqlite
DOCUMENT_STORAGE_PATH=.data/documents
DOCLING_PYTHON=.data/docling-venv/bin/python

PINECONE_INDEX_NAME=tenderx
PINECONE_NAMESPACE=tenderx-friend-demo
PINECONE_REGION=us-east-1

KIMI_BASE_URL=https://api.moonshot.ai/v1
KIMI_MODEL=kimi-k3.1-pro

PITB_SOURCE_URLS=https://pitb.gov.pk/tendernotices
PITB_DISCOVERY_MAX_PAGES=5
INGESTION_MAX_DOCUMENTS=3
INGESTION_ENABLED=false
OCR_ENABLED=true
```

Use a Pinecone namespace unique to this local database if sharing a Pinecone account/index. Keep that namespace unchanged between ingestion and chat. SQLite stores passages and page coordinates; Pinecone stores the matching vectors, so both must refer to the same ingested data.

The configured Kimi model must be available on your account. `INGESTION_ENABLED=false` disables the automatic worker when serving the app; the explicit `ingest:once` command below still runs ingestion. Keep credentials in `.env`, not Git.

## 3. Initialize SQLite and Pinecone

```sh
npm run db:migrate
npm run setup:pinecone
```

These commands initialize/check storage without ingesting tenders. They preserve existing data. No separate SQLite server is needed.

## 4. Discover and ingest a small batch

Stop any API process that has automatic ingestion enabled before running this command. A chat-only API with `INGESTION_ENABLED=false` can remain running.

```sh
PITB_DISCOVERY_MAX_PAGES=5 INGESTION_MAX_DOCUMENTS=3 npm run ingest:once
```

This scans up to **five listing pages** and processes/rechecks up to **three PDF document records**. Three documents can include amendments or multiple documents belonging to one tender; it does not guarantee three distinct tenders or three successful extractions.

The command performs discovery through Olostep, downloads PDFs, extracts pages with Docling/OCR, extracts items and requirements with Kimi, writes SQLite records, and indexes/verifies passages in Pinecone. Structured extraction is mandatory. New documents become `ready` after index verification. For existing documents, check the [refresh and review limits](../ARCHITECTURE.md#refresh-and-review-limits).

Allow the command to finish. First use downloads local models, and OCR/Kimi can take several minutes per PDF. It uses Olostep, Kimi and Pinecone API credits.

The final JSON summary includes:

- `processed`: documents successfully processed and verified during this run.
- `unchanged`: existing ready documents whose content/extraction did not need refreshing.
- `failed`: document IDs and error messages; other documents can still succeed.
- `discovery`: listing scan results, including `remainingPages` when more listings remain.
- `skipped: true`: another local ingestion worker owns the database; stop that worker or wait for it to finish.

Run the same command again to process more queued documents. It prefers documents never checked, but can also recheck existing documents. Discovery alone can register more documents than the processing budget, leaving the rest `pending`.

The scan covers the configured listing window. To discover older listings, use a continuation URL reported in `discovery.remainingPages` as `PITB_SOURCE_URLS`; the [operator guide](ingestion.md#limits-and-retries) explains the limits. This CLI currently accepts registered document IDs for targeted work, rather than arbitrary PDF URLs.

## 5. Check which documents are ready

This read-only command uses Node's built-in SQLite support; no SQLite CLI installation is required:

```sh
node --env-file=.env --input-type=module <<'NODE'
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.env.SQLITE_PATH || '.data/app.sqlite', { readOnly: true });
console.table(db.prepare(`
  SELECT d.id, t.reference_number, d.document_number, d.title,
         d.ingestion_status,
         (SELECT COUNT(*) FROM document_pages p WHERE p.tender_document_id=d.id) AS pages,
         (SELECT COUNT(*) FROM tender_items i WHERE i.tender_document_id=d.id) AS items,
         d.ingestion_error, d.next_retry_at
  FROM tender_documents d
  JOIN tenders t ON t.id=d.tender_id
  ORDER BY d.created_at DESC, d.rowid DESC
`).all());
db.close();
NODE
```

Choose a `ready` tender with extracted pages. An amendment can legitimately contain no procurement items; choose a ready bidding document with items to test the inventory cards. A pending document can lack a PDF document number until extraction runs.

Run summaries are also saved in `.data/ingestion-runs.jsonl` when using the default database path.

## 6. Run chat and check citations

```sh
INGESTION_ENABLED=false npm run dev
```

Open [TenderX](http://localhost:5173/). Use a reference, document number or distinctive title from the ready-document table above; ITOPS-18 might not be in your newly scanned listings.

Ask:

> List all procurement items and quantities for [your tender reference/title], including every stored requirement and PDF page citations.

Then ask in the same conversation:

> What prior experience is required? Include any minimum project value and cite the supporting pages.

Check that:

1. The inventory cards expand to show requirements and original evidence quotations.
2. Clicking a citation opens its source excerpt and identifies a PDF page.
3. **Open PDF at page N** opens the saved PDF and the relevant page. Embedded PDF previews depend on browser support; use this link if the preview is blank.
4. The follow-up retains the tender context without repeating the reference.

Citation links use the local backend, such as `http://localhost:3000/api/documents/<document-id>/file#page=47`. Keep the backend running and preserve `.data/documents/`; Pinecone alone cannot serve the PDF. Extracted requirements are unreviewed, so compare the answer with the actual cited page.

For curl testing, see [conversation creation and streaming chat](chat.md).

## Retry a failed document

Fix the reported dependency/provider/source issue, then use a real document ID from the table:

```sh
npm run ingest:once -- --document DOCUMENT_UUID
```

This skips listing discovery and bypasses the document's retry timer, while retaining the worker lock. It also works for rechecking a registered ready document. An unchanged, current ready document is reused; this is **not** a force-fresh Kimi extraction command. Parsed caches can also be reused during processing.

For normal batch runs, failed documents wait until `next_retry_at` before becoming eligible again. A failed command exits nonzero; inspect the summary rather than assuming every document failed.

Do not delete the database, PDFs or Pinecone namespace to retry a document. See [ingestion operations](ingestion.md#operator-commands) for targeted troubleshooting.

## Optional: enable automatic ingestion later

Stop the chat-only server, then run:

```sh
INGESTION_ENABLED=true npm run dev
```

The backend starts an immediate ingestion run and schedules the next after completion plus `INGESTION_INTERVAL_MINUTES` (default 60). It scans/processes according to the configured budgets and runs only while the API is running. Do not run a separate one-shot ingestion worker concurrently.
