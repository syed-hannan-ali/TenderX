---
name: rag-chat-ui
description: Build or restyle the TenderX single-page RAG chatbot frontend. Use whenever creating, editing, or reviewing the chat UI, its message bubbles, citation chips, the sources panel, streaming states, or the composer. Encodes one fixed design so every build looks the same ("draw the same thing").
---

# TenderX RAG Chat UI

A single-page RAG chatbot for querying tender / procurement documents. One screen,
no routing. The whole value is **trustworthy, verifiable answers** — so citations and
source visibility are first-class, not an afterthought.

Follow this spec exactly so every regeneration produces the same interface. Do not
invent new colors, spacing, or layouts; change the design only when the user asks, and
when they do, update this file in the same turn.

## 1. Layout (the one true layout)

Two-column app shell, full viewport height, no page scroll — only inner regions scroll.

```
┌───────────────────────────────────────────────────────────────┐
│  Top bar: logo "TenderX"  ·  active collection  ·  theme + ⚙   │  56px
├──────────────────────────────────────┬────────────────────────┤
│                                      │                         │
│   Conversation column (center)       │   Sources panel         │
│   max-width 760px, centered          │   width 360px           │
│   - messages scroll here             │   - cited passages      │
│                                      │   - collapsible         │
│                                      │                         │
├──────────────────────────────────────┤                         │
│   Composer (sticky bottom)           │                         │
│   textarea + send + attach           │                         │
└──────────────────────────────────────┴────────────────────────┘
```

- **Conversation column**: centered, `max-width: 760px`. Messages scroll; composer is
  pinned to the bottom of this column (not the viewport edge).
- **Sources panel**: right, fixed `360px`. Shows the retrieved passages behind the
  **most recent assistant answer**. Collapsible to a thin rail (chevron) — collapsed by
  default on screens < 1100px, where it becomes a slide-over sheet instead.
- **Empty state**: before the first message, the conversation column shows a centered
  greeting + 3–4 example prompt chips ("Summarize the eligibility criteria", "What is
  the submission deadline?", "Compare bid bonds across tenders"). Sources panel shows a
  hint, not an empty box.

## 2. Message anatomy

**User message**: right-aligned bubble, `--accent` tinted background, no avatar.

**Assistant message**: left-aligned, no bubble (full-width within the column, like
ChatGPT/Perplexity), markdown-rendered. Must support:

- **Inline citation chips** — superscript numbered chips `[1] [2]` placed *immediately
  after the sentence they support* (inline/integrated layout — the dominant pattern).
  Clicking a chip scrolls+highlights the matching card in the sources panel. Hovering
  shows a small popover with the source title + snippet.
- **Streaming**: render markdown progressively with a blinking caret at the tail.
  Reserve layout so text does not thrash as tokens arrive. Show a **stop** button while
  streaming; swap to **regenerate** when done.
- **Retrieved-context disclosure**: a collapsed "Retrieved N passages" row under the
  answer that expands to list what was fed to the model (for power users / debugging).
- **Message actions** on hover: copy, regenerate, thumbs up/down.
- **Grounding honesty**: if retrieval returned nothing usable, the answer must say so
  explicitly ("I couldn't find this in the indexed tenders") instead of guessing. Never
  show a fabricated citation.

**Do NOT** show a numeric "confidence %". Confidence scores are contested and erode
trust. If sources conflict, surface the conflict in prose instead.

## 3. Sources panel

- One **source card** per retrieved passage, numbered to match the inline chips.
- Card = number badge · document title · tender ref / page · snippet (2–3 lines, with
  the matched phrase highlighted) · "Open document" link.
- Active (just-clicked) card gets an `--accent` left border + subtle background.
- Header: "Sources for this answer" + count. Updates to follow the latest answer.

## 4. Composer

- Auto-growing `textarea` (max ~6 lines) with placeholder "Ask about your tenders…".
- Left: attach / collection selector. Right: send button (enabled only with text).
- `Enter` sends, `Shift+Enter` newlines. Disabled + spinner while a response streams.
- Thin helper line under it: "Answers cite your indexed tender documents."

## 5. Design tokens

Use CSS custom properties. Ship **light and dark**; default to system preference.

```css
:root {
  /* Neutrals (light) */
  --bg:        #FbFbFA;
  --surface:   #FFFFFF;
  --surface-2: #F3F4F6;
  --border:    #E5E7EB;
  --text:      #1A1A1A;
  --text-muted:#6B7280;
  /* Brand accent — calm, trustworthy blue-indigo (procurement = serious) */
  --accent:    #4F46E5;
  --accent-weak:#EEF0FF;
  --accent-ink:#3730A3;
  /* Semantic */
  --success:#15803D; --warning:#B45309; --danger:#B91C1C;
  /* Shape & motion */
  --radius:14px; --radius-sm:10px;
  --shadow:0 1px 2px rgba(16,24,40,.06), 0 8px 24px rgba(16,24,40,.06);
  --font: "Inter", ui-sans-serif, system-ui, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, monospace;
}
:root[data-theme="dark"] {
  --bg:#0E0F13; --surface:#16181D; --surface-2:#1E2026; --border:#2A2D35;
  --text:#ECECEC; --text-muted:#9AA0AA;
  --accent:#8B8CF0; --accent-weak:#20223A; --accent-ink:#C7C8FF;
}
```

- Spacing scale: 4 / 8 / 12 / 16 / 24 / 32. Base font 15px, line-height 1.6.
- Citation chip: `--accent-weak` bg, `--accent-ink` text, `border-radius:6px`, 11px,
  min-tap 20px.

## 6. Tech stack (default)

- **React + TypeScript + Vite**, Tailwind CSS (map the tokens above to Tailwind theme
  vars), `react-markdown` + `remark-gfm` for rendering, `lucide-react` for icons.
- Streaming via `fetch` + `ReadableStream` (SSE); keep the transport behind a single
  `useChat` hook so the UI is backend-agnostic.
- Keep it a genuine single page — no router. Accessibility: focus rings, `aria-live`
  on the streaming answer, keyboard-reachable chips and cards.
- If asked for a quick standalone preview instead of the app, produce one self-contained
  HTML file using the same tokens and layout.

## 7. States checklist (don't ship without these)

Empty · first-token latency (skeleton/shimmer) · streaming · done · retrieval-empty ·
error + retry · long answer (sticky sources) · mobile (sources become a sheet) ·
offline/disabled composer.

## Sources / rationale

Inline integrated citations + a reachable sources list is the dominant, best-tested
pattern (Perplexity-style). Persistent-vs-secondary source panel is the main open
debate — this spec picks a collapsible panel to get both. Avoid confidence scores;
prefer explicit uncertainty. See research links in the conversation that created this
skill.
