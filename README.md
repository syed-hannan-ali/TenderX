# TenderX

An npm workspace with a React + TypeScript frontend in `apps/web` and a NestJS API in `apps/api`.

## Development

Use Node.js 24.12 or newer. From the repository root, run:

```sh
npm ci
npm run dev
```

Vite serves the frontend at [localhost:5173](http://localhost:5173) and proxies `/api` to NestJS on port 3000. NestJS loads the repository-root `.env` and initializes the ingestion schema at `.data/app.sqlite` on startup. Override the location with `SQLITE_PATH`.

Run `npm run typecheck` to check both workspaces. Use `npm run build` followed by `npm start` to serve the built frontend and backend together.

## Backend setup

See [backend documentation](docs/backend.md) for environment settings, database migrations, Pinecone setup, and the current implementation scope.

For a fresh clone on another computer, follow [populate TenderX with fresh tender data](docs/friend-ingestion-setup.md) to ingest a small batch and test chat citations.

```sh
npm run db:migrate
npm run setup:pinecone
npm run discover:pitb
npm run test:api
```

The backend now runs automatic discovery and ingestion on startup and on the configured interval. Set up the local Docling environment and Kimi credentials first; see [ingestion operations](docs/ingestion.md). Use `INGESTION_ENABLED=false npm run dev:api` to start the backend without background work.
