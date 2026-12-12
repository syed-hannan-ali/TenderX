# TenderX Web

React + TypeScript + Vite chat interface for the NestJS backend, with streamed Markdown answers, general conversation threads and clickable PDF citations. The interface has no PDF or tender binding.

## Run

From the repository root:

```sh
npm install
INGESTION_ENABLED=false npm run dev
```

Open http://localhost:5173. The backend runs on port 3000; Vite proxies `/api` requests to it. Disabling automatic ingestion keeps the single-PDF demo data in place. If the backend is already running, start only the frontend with `npm run dev:web`.

The backend needs the existing root `.env` credentials and at least one ready document. Provider keys stay on the server. No signup or supplier profile is required.

For a different backend port, export the same `API_PORT` when starting both apps. `VITE_API_BASE_URL` defaults to `/api`; the optional `apps/web/.env` file may override that browser API base path. Restart Vite after changing environment configuration. Build-time `VITE_` variables are public; do not put provider keys in them.

## Chat behavior

- The first question creates a conversation with `POST /api/conversations`.
- Every question sends `{ conversationId, message }` to `POST /api/chat`, including follow-ups.
- The client consumes `meta`, `delta`, `citation`, `done` and `error` SSE events. The backend uses capped multi-step tools for SQL inventories, item specifications and PDF evidence. Complete inventory responses show stored-data coverage counts. Text appears while the model is generating it. An incomplete stream is shown as an error rather than a completed answer.
- Inline citation numbers and source chips open the stored PDF at its physical `#page=N` position. Source labels are linked only when the backend supplies their metadata.
- **Stop** aborts the request and marks partial output as incomplete. A completed turn remains stored on the backend; failed/cancelled generation is not a reliable completed answer.
- **New chat** aborts the previous request and starts a fresh thread on the next question. Late events from the previous request cannot update the new chat.
- The active conversation ID is held in the mounted tab. Reloading the page starts a new UI thread; stored history remains available through `GET /api/conversations/:id`. A saved-chat browser is outside this integration.
- Enter sends; Shift+Enter inserts a newline. Messages are limited to 8,000 characters, matching the API.

Ask “What prior experience is required for ITOPS-18?”, then “What about the minimum project value?” without repeating the tender reference. The follow-up uses the same backend conversation.

See [the curl guide](../../docs/chat.md) for the complete endpoint and event contract.

## Checks and build

```sh
npm run test:web
npm run typecheck
npm run build
```

Frontend tests cover fragmented SSE/UTF-8, incremental delivery, conversation IDs on follow-ups, incomplete/error responses, cancellation and citation links. Backend regression tests run with `npm run test:api`.

`npm run build` builds both workspaces. `npm start` runs the backend, which also serves the built frontend. Set `INGESTION_ENABLED=false` for a chat-only demo.
