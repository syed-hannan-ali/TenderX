# General streaming chat MVP

The backend supports anonymous general conversation threads across the ready, ingested tender documents. A conversation has no PDF or tender binding. Each message uses the thread history to resolve follow-ups and retrieve relevant current source passages. Kimi generates the answer; Pinecone retrieves passages and SQLite stores threads/citations.

## Start the backend

From the repository root, with the existing root `.env` containing Kimi and Pinecone credentials:

```sh
INGESTION_ENABLED=false npm run dev:api
```

Migrations run on startup. Disabling the automatic worker keeps the chat demo from starting another catalogue ingestion run. Structured extraction remains mandatory when you explicitly ingest a document:

```sh
npm run ingest:once -- --document REGISTERED_DOCUMENT_UUID
```

That command processes one registered PDF. Its source pages, passages and searchable vectors must be ready before chat can use them. Kimi extraction records are retained as unreviewed data, without the former business-validation rejection. There is no optional-extraction mode.

## Create a thread once

```sh
curl -sS -X POST http://localhost:3000/api/conversations
```

The response contains `conversationId`, `createdAt`, and `updatedAt`. Copy the ID, or capture it automatically:

```sh
CID=$(curl -sS -X POST http://localhost:3000/api/conversations \
  | node -pe "JSON.parse(require('node:fs').readFileSync(0,'utf8')).conversationId")
```

## Ask a question

```sh
curl -N http://localhost:3000/api/chat \
  -H 'Content-Type: application/json' \
  -H 'Accept: text/event-stream' \
  --data "{\"conversationId\":\"$CID\",\"message\":\"What prior experience is required for ITOPS-18?\"}"
```

`conversationId` is required for every chat request, including the first question after creation. `message` must be nonempty and at most 8,000 characters. A `documentId` or `tenderId` field is rejected: chats are general threads, not fixed-document sessions.

## Ask a follow-up in the same thread

```sh
curl -N http://localhost:3000/api/chat \
  -H 'Content-Type: application/json' \
  -H 'Accept: text/event-stream' \
  --data "{\"conversationId\":\"$CID\",\"message\":\"What about the minimum project value?\"}"
```

The backend loads recent messages and previous citation metadata. You do not need to repeat ITOPS-18. A later question can switch tenders in the same thread; a general question can search the ready catalogue.

The last 20 messages are supplied as context. The complete stored history remains available through the history route. Each answer is grounded in newly retrieved source passages; previous assistant messages provide context rather than independent evidence.

## Streaming format

The response content type is `text/event-stream`. `curl -N` disables output buffering. Events use JSON data:

```text
event: meta
data: {"conversationId":"..."}

event: delta
data: {"text":"Comparable projects are required [1]."}

event: citation
data: {"number":1,"pageId":"...","pageNumber":47,"documentId":"...","title":"...","referenceNumber":"ITOPS-18","text":"supporting source passage","url":"http://localhost:3000/api/documents/.../file#page=47"}

event: done
data: {"conversationId":"...","messageId":"...","citations":1}
```

- `meta`: confirms the conversation before retrieval/generation.
- `delta`: incremental answer text, forwarded as Kimi produces it; reasoning is not forwarded.
- `citation`: source page, document identity, supporting passage and clickable local PDF URL. Citation numbers match `[1]`, `[2]`, etc. in the answer.
- `done`: model output and the completed turn/citations have been saved.
- `error`: generation failed; there is no successful `done` event. An error contains a message and conversation ID.

Keep-alive comments are sent every 15 seconds while retrieval/model work is pending. Before streaming begins, invalid requests return HTTP 400, unknown threads return 404, and unavailable documents or a busy thread return 409. Missing provider configuration returns 503.

Do not treat partial deltas as a completed answer. Only completed responses with supported citation labels are committed. A client disconnect aborts upstream work. Failed/cancelled generation can be retried with the same conversation ID. If a connection is lost after a completed turn was committed, retrieve history to recover it.

## History and source PDFs

```sh
curl -sS "http://localhost:3000/api/conversations/$CID"
```

History includes ordered user/assistant messages and each assistant message's page citations. It persists across backend restarts.

`GET /api/documents/:id/file` serves the saved PDF. A citation's `#page=47` fragment opens physical PDF page 47 in a browser. Source documents are addressed by internal IDs; file paths are not accepted from chat requests.

## Retrieval and MVP limits

A short Kimi request resolves the current message into a standalone search question and a per-question tender scope. That scope is checked against the ready catalogue, and no AI-generated SQL is executed. Pinecone is filtered to ready/current source documents; returned passage IDs are resolved against SQLite before they can be cited. FTS item search remains available separately through SQL; chat currently uses semantic passage retrieval.

The API serializes requests within each conversation in one backend process. Different conversations can run independently. The frontend now uses these same endpoints; see [web setup and usage](../apps/web/README.md). Cross-process chat concurrency, authentication, uploads and a saved-chat browser are outside this MVP. API defaults remain loopback HTTP on port 3000.

Structured extraction is mandatory and its returned rows are unreviewed. Value/quotation mismatches no longer reject a complete extraction. Unresolved model page references remain null links rather than fabricated citations; the full raw JSON is retained for reconciliation. Chat citations come from actual PDF passage coordinates, not those unreviewed model references. Model answers still require checking the cited PDF before relying on a bid decision; citation membership checks cannot prove every generated statement is correct.
