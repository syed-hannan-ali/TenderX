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

```sh
npm run db:migrate
npm run setup:pinecone
npm run discover:pitb
npm run test:api
```
