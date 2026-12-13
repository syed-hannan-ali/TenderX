# Run TenderX locally

[Overview](README.md) · [Architecture](ARCHITECTURE.md)

Run commands from the repository root. These examples use macOS or Linux shell syntax.

## Discover notices with Olostep

1. Install Node.js 24.12 or newer and run `npm ci`.
2. Copy [`.env.example`](.env.example) to `.env` if you don't already have one. Set `OLOSTEP_API_KEY` there. Keep credentials out of Git.
3. Run `PITB_DISCOVERY_MAX_PAGES=1 npm run discover:pitb` to scan up to one page per configured source. This uses Olostep credits. SQLite initializes automatically at `.data/app.sqlite` unless you set `SQLITE_PATH`.

Discovery saves notices and document links. You can skip this separate scan if you're going straight to full ingestion, which runs discovery itself.

## Prepare the PDFs for chat

Install Python 3.12 and set up Docling.

```sh
python3.12 -m venv .data/docling-venv
.data/docling-venv/bin/python -m pip install -r apps/api/requirements.txt
```

In `.env`, set `KIMI_API_KEY` and `PINECONE_API_KEY` alongside the Olostep key. Choose a `PINECONE_NAMESPACE` unique to this database and keep it the same for chat. Set `INGESTION_ENABLED=false` for a manual first run.

```sh
npm run db:migrate
npm run setup:pinecone
PITB_DISCOVERY_MAX_PAGES=1 INGESTION_MAX_DOCUMENTS=3 npm run ingest:once
```

This uses provider credits and processes up to three document records. Check `processed`, `unchanged` and `failed` in the output. Search uses ready documents. Check failures on previously ready documents against the [refresh limits](ARCHITECTURE.md#refresh-and-review-limits). See the [first ingestion guide](docs/friend-ingestion-setup.md) for a query to list them.

## Start the app

```sh
npm run dev
```

Open [localhost:5173](http://localhost:5173). Vite proxies `/api` to NestJS on port 3000. Ask about a ready tender by reference number, then open a citation to check the source page.

To refresh automatically, set `INGESTION_ENABLED=true` and restart the API. The worker runs at startup and waits `INGESTION_INTERVAL_MINUTES` after each run (60 by default). See [ingestion operations](docs/ingestion.md) for limits and retries.

## Development commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Check both TypeScript workspaces |
| `npm run test:api` | Run backend tests |
| `npm run test:web` | Run frontend tests |
| `npm run build` then `npm start` | Build both workspaces and serve the app |
| `INGESTION_ENABLED=false npm run dev:api` | Start only the API with background ingestion disabled |

See [backend configuration](docs/backend.md) for environment settings and [chat examples](docs/chat.md) for HTTP requests.
