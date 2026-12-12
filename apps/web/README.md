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
- The client consumes `meta`, `status`, `inventory`, `delta`, `citation`, `done` and `error` SSE events. Progress reflects actual retrieval/generation work. Narrative text appears while the model generates it; an incomplete stream is an error.
- Structured inventories use collapsed item cards with quantities and requirement counts. Search matches item names, properties, values and evidence; expand/collapse all controls keep every matching item's requirements available. Readable labels preserve extracted values and units, and **View evidence** reveals the original quotation. Existing coverage text remains in the answer.
- Citation numbers, item sources and source chips open a source panel with the excerpt, PDF preview and a link to the physical `#page=N`. The panel becomes a drawer on narrow screens; Escape closes it and restores focus. Ctrl/Cmd-click on citation links still opens a separate tab. Embedded PDF rendering depends on browser support; the open-PDF link remains available.
- Scrolling up pauses automatic following. **Jump to latest** returns to the bottom; sending a new question resumes following.
- **Stop** aborts the request and marks partial output as incomplete. A completed turn remains stored on the backend; failed/cancelled generation is not a reliable completed answer.
- Failed questions return to an empty composer without replacing a newer draft. **Retry response** replaces the failed answer in place. It first checks server history for that exact completed turn to recover a lost stream without generating a duplicate; otherwise it retries in the same conversation. Recovery after a disconnect can fall back to the saved Markdown answer.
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

Frontend tests cover fragmented SSE/UTF-8, structured inventory validation, readable values, inventory search, retry recovery, conversation IDs on follow-ups, incomplete/error responses, cancellation and citation links. Backend regression tests run with `npm run test:api`.

`npm run build` builds both workspaces. `npm start` runs the backend, which also serves the built frontend. Set `INGESTION_ENABLED=false` for a chat-only demo.
