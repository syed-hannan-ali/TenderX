<h1 align="center">
  <img src="docs/tenderx-olostep.svg" width="1500" alt="TenderX × Olostep" />
</h1>

<p align="center">
  <strong>Find PITB tenders, ask questions, and check answers against the original PDFs.</strong><br />
  TenderX uses <a href="https://www.olostep.com/">Olostep</a> to discover new tender notices.
</p>

<p align="center">
  <a href="https://www.olostep.com/"><img alt="Discovery by Olostep" src="https://img.shields.io/badge/Discovery-Olostep-4f46e5" /></a>
  <a href="docs/chat.md"><img alt="Chat with PDF citations" src="https://img.shields.io/badge/Chat-PDF%20citations-0e7490" /></a>
  <a href="LICENSE"><img alt="Apache 2.0 license" src="https://img.shields.io/badge/License-Apache%202.0-3730a3" /></a>
</p>

[Setup and usage](INSTRUCTIONS.md) · [Architecture](ARCHITECTURE.md) · [Try discovery with Olostep](#try-one-listing-page)

## Why we built TenderX

Imagine you're preparing a bid. The [Punjab Information Technology Board (PITB)](https://pitb.gov.pk/tendernotices) lists a closing date, the bidding document spells out the eligibility criteria, and a later notice may extend the deadline. To answer “Can we bid, and how much time do we have?” you have to find the related notices and check several PDFs.

We built TenderX to bring those documents into one searchable collection. You can ask which certificates a bidder must submit, follow up with a question about bid security, and open the cited PDF pages to check the wording.

## How we use Olostep

We use [Olostep](https://www.olostep.com/) to find tender documents on PITB's website. One detail shaped the integration. We need both the tender table and the **Next** link below it. If the scraper strips navigation, discovery stops after the first page.

### 1. Start a scan

The [discovery command](apps/api/src/discover-pitb.ts) and the [scheduled ingestion worker](apps/api/src/ingestion/ingestion-worker.service.ts) both use [DiscoveryService](apps/api/src/discovery/discovery.service.ts). It starts with the listing URLs in `PITB_SOURCE_URLS` and sends each page URL to `OlostepService.scrapeListing()`.

### 2. Fetch the listing HTML

The [NestJS backend](apps/api/src/discovery/olostep.service.ts) sends `POST https://api.olostep.com/v1/scrapes` with `Authorization: Bearer <OLOSTEP_API_KEY>`. The key stays on the server. Here's the request body for the first page.

```json
{
  "url_to_scrape": "https://pitb.gov.pk/tendernotices",
  "formats": ["html"],
  "remove_css_selectors": "none",
  "transformer": "none"
}
```

The two `"none"` settings preserve the table and navigation. TenderX checks that the source returned HTTP 200 and rejects empty or truncated HTML before reading `result.html_content`.

### 3. Extract notices and follow the next page

Our [PITB parser](apps/api/src/discovery/pitb-parser.ts) reads each row with `parse5`. It extracts the title, reference number when available, PDF links, release date and closing date. It also distinguishes bidding documents, amendments and extensions.

For each valid **Next** link, TenderX calls Olostep again. The default limit is five pages per source. If the scan reaches that limit, `remainingPages` lists where to continue. TenderX saves notices in SQLite and skips documents it already knows by URL and publication date.

### 4. Turn the PDFs into cited answers

Once discovery finishes, TenderX downloads PDFs directly from PITB. Docling extracts text by page, Kimi identifies bid requirements and items, and Pinecone indexes passages for search. When you ask a question, TenderX searches the processed documents and links answers to the relevant pages. Chat uses the saved collection without calling Olostep again.

## Try one listing page

With Node.js 24.12 or newer, run `npm ci` and set `OLOSTEP_API_KEY` in the repository's root `.env`. Then run this from the repository root.

```sh
PITB_DISCOVERY_MAX_PAGES=1 npm run discover:pitb
```

This uses Olostep credits and writes notices to SQLite. Check `pagesScanned`, `noticesFound` and `documentsCreated` in the JSON output. A repeat scan can find notices while creating zero documents.

To process PDFs and ask your first question, follow the [setup instructions](INSTRUCTIONS.md).
