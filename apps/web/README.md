# TenderX Web

Single-page RAG chat UI for TenderX. React + TypeScript + Vite + Tailwind v4.

## Backend contract

The UI talks to exactly **one** endpoint. It POSTs:

```json
{ "prompt": "your question" }
```

and expects either plain text or JSON with the answer in any of these fields:
`response`, `answer`, `message`, `text`, `output`, `result`.

All server communication lives in [`src/lib/api.ts`](src/lib/api.ts).

## Run

```bash
npm install
cp .env.example .env   # point VITE_PROXY_TARGET at your backend
npm run dev            # http://localhost:5173
```

Set `VITE_API_URL` to an absolute URL to call the backend directly instead of
using the dev proxy.

## Build

```bash
npm run build && npm run preview
```

## Structure

- `src/App.tsx` — app shell: top bar, message list, composer
- `src/hooks/useChat.ts` — conversation state + the single API call
- `src/hooks/useTheme.ts` — light/dark toggle (persisted)
- `src/components/` — `ChatMessage`, `Composer`, `EmptyState`
- `src/lib/api.ts` — the one backend call
- `src/index.css` — design tokens (light/dark) + markdown styling

Design spec: `.claude/skills/rag-chat-ui/SKILL.md` at the repo root.
