# General streaming chat MVP

The backend supports anonymous general conversation threads across the ready, ingested tender documents. A conversation has no PDF or tender binding. Each message uses the thread history to resolve follow-ups and retrieve relevant current source passages. Kimi plans bounded retrieval and generates narrative answers. SQLite supplies paginated inventories and page text. Pinecone finds relevant passage IDs. SQLite also stores threads and citations.

## Start the backend

From the repository root, with the existing root `.env` containing Kimi and Pinecone credentials:

```sh
INGESTION_ENABLED=false npm run dev:api
```

Migrations run on startup. Disabling the automatic worker keeps the chat demo from starting another catalogue ingestion run. Structured extraction remains mandatory when you explicitly ingest a document:

```sh
npm run ingest:once -- --document REGISTERED_DOCUMENT_UUID
```

That command processes one registered PDF. Retrieval filters by ready status. After a failed refresh, check the [index verification caveat](../ARCHITECTURE.md#refresh-and-review-limits). Kimi extraction records are retained as unreviewed data, without the former business-validation rejection. There is no optional-extraction mode.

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

The last 20 messages are supplied as context, with individual messages shortened to 12,000 characters for model input. Full stored history is preserved. The complete stored history remains available through the history route. Each answer is grounded in newly retrieved source passages; previous assistant messages provide context rather than independent evidence.

## Streaming format

The response content type is `text/event-stream`. `curl -N` disables output buffering. Events use JSON data:

```text
event: meta
data: {"conversationId":"..."}

event: status
data: {"message":"Finding relevant tender information…"}

event: delta
data: {"text":"Comparable projects are required [1]."}

event: citation
data: {"number":1,"pageId":"...","pageNumber":47,"documentId":"...","title":"...","referenceNumber":"ITOPS-18","text":"supporting source passage","url":"http://localhost:3000/api/documents/.../file#page=47"}

event: done
data: {"conversationId":"...","messageId":"...","citations":1}
```

- `meta`: confirms the conversation before retrieval/generation.
- `status`: short progress text for actual retrieval tool executions and answer preparation; no model reasoning is exposed.
- `inventory`: optional structured inventory for item-card clients; see below. Curl clients can ignore it and consume the complete Markdown deltas.
- `delta`: Markdown from stored inventory rows or streamed narrative text from Kimi. Model reasoning stays private.
- `citation`: source page, document identity, supporting passage and clickable local PDF URL. Citation numbers match `[1]`, `[2]`, etc. in the answer.
- `done`: the API committed both messages and their citations. The event includes retrieval details and inventory coverage when applicable.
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

Kimi returns validated JSON retrieval plans. The backend executes only eight allowlisted read-only tools; no AI-generated SQL is executed. Tool results feed later planning rounds when more evidence is needed. Tender and item scope is resolved from the current question and conversation history.

| Tool | Purpose |
| --- | --- |
| `searchTenders` | Reference/title/date filters and per-item FTS keyword search. |
| `getTenderDetails` | Tender identity, issue date and stored deadline. Check extension suggestions separately with `getDeadlineHistory`. |
| `listTenderDocuments` | Original/amendment/version metadata, readiness and page counts. |
| `getTenderItems` | Canonical matching items, quantities, lot/item numbers and source pages. |
| `getItemRequirements` | Up to 500 stored requirements per call for matching items in one tender. |
| `getDeadlineHistory` | Extension suggestions and reconciliation status. |
| `searchTenderPassages` | Pinecone semantic evidence; at most 12 passages per call. |
| `readDocumentPages` | Physical page ranges with explicit continuation for long pages. |

SQL tools return totals, offsets and continuation metadata. Item queries return up to 100 items per call; requirement queries up to 500. Tender/document/history listings return up to 50. Page reads cover at most five physical pages per call and 16,000 characters per page, with `nextTextOffset` when needed. Semantic matches are explicitly non-exhaustive. Tool results distinguish matching database rows, requested page ranges and semantic matches.

### Tool-call and time limits

Each question has hard server-side limits:

- **8 tool executions total**, including automatic inventory pagination/coverage repair.
- **4 Kimi planning rounds**, plus at most one final narrative-generation request.
- Identical calls are blocked; two consecutive rounds without new results stop retrieval.
- **180-second retrieval deadline** and **300-second overall request deadline**. Client cancellation and shutdown also abort upstream requests.

Planning requests allow 2,048 output tokens; narrative requests allow 4,096. Transport retries are separately bounded by the existing HTTP helper and share the deadlines. A limit produces a stop reason and explicit incompleteness rather than another unbounded planning cycle.

### Complete inventory answers

For an inventory request, the planner declares one selected tender and optional document/item/lot filters. The backend checks retrieved item and requirement IDs against the current canonical matching row set. It automatically fills missing pages within the same eight-tool budget. Counts measure stored-data coverage for those filters; they do not establish extraction completeness or factual correctness.

The backend streams every returned item and requirement as Markdown, with page citations. Kimi does not rewrite or shorten that inventory. This avoids omitting rows through summarization or the narrative output-token limit. Additional narrative requests may use one final model response. The inventory response limit is 300,000 characters; larger requests must be narrowed explicitly rather than silently truncated. Unresolved source pages remain visible as unresolved links and are counted separately.

Before the inventory deltas, an `inventory` event supplies `title`, `preamble`, `footer`, `markdownLength`, `requirementsRequested` and `items`. Each item has `id`, `itemNumber`, `itemName`, `quantity`, `manufacturer`, `lotNumber`, `requirementType`, `totalRequirements`, `sourceNumber` and `requirements`. Each requirement has `id`, `attribute`, `operator`, `value`, `unit`, `requirementType`, `evidence` and `sourceNumber`. Extracted scalar fields retain their stored string/number/null values. Source numbers are positive citation labels or null when unresolved.

The structured event is limited to 800,000 UTF-8 bytes. Clients displaying it as cards skip the first `markdownLength` JavaScript string units of accumulated deltas, then render any appended narrative. Other clients render every delta normally. Canonical inventory `citation` events arrive before those deltas so card sources work while the response is still streaming; each citation is emitted once. The saved answer remains complete Markdown, with no new database schema.

`done` includes additional metadata:

```json
{
  "coverage": {
    "totalItems": 28, "returnedItems": 28,
    "totalRequirements": 327, "returnedRequirements": 327,
    "requirementsRequested": true, "complete": true,
    "uncitedItems": 0, "uncitedRequirements": 0
  },
  "retrieval": { "rounds": 1, "toolCalls": 2, "stopReason": null }
}
```

Coverage is included for inventory answers. All answers include the retrieval trace. The frontend uses the structured inventory event for collapsible cards and preserves the existing coverage header. Source labels resolve to real SQLite page coordinates and saved PDFs. No schema migration or re-ingestion is needed for these tools.

The API serializes requests within each conversation in one backend process. Different conversations can run independently. The frontend now uses these same endpoints; see [web setup and usage](../apps/web/README.md). Cross-process chat concurrency, authentication, uploads and a saved-chat browser are outside this MVP. API defaults remain loopback HTTP on port 3000.

Structured extraction is mandatory and its returned rows are unreviewed. Value/quotation mismatches no longer reject a complete extraction. Unresolved model page references remain null links rather than fabricated citations; the full raw JSON is retained for reconciliation. Inventory citations use resolved PDF pages. Narrative citations can also use passages or direct page reads. A valid page link does not verify a model quotation. Model answers still require checking the cited PDF before relying on a bid decision; citation membership checks cannot prove every generated statement is correct.
