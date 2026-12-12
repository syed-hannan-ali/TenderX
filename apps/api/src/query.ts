import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DatabaseService } from './database.service';
import { PineconeService } from './ingestion/pinecone.service';

/**
 * Ad-hoc retrieval test. Embeds a question, queries Pinecone scoped to one
 * tender, and prints the ranked passages (text + physical PDF page). This is
 * the same internal search the chat endpoint will eventually use — no answer
 * is generated, just the retrieved evidence.
 *
 *   npm run query -- --list
 *   npm run query -- --tender ITOPS-18 "What prior experience is required?"
 *   npm run query -- --tender-id <uuid> "submission deadline"
 */
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tender: { type: 'string' },
      'tender-id': { type: 'string' },
      list: { type: 'boolean' },
    },
  });

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const db = app.get(DatabaseService).connection;

    // --list: show tenders that have at least one ready (searchable) document.
    if (values.list) {
      const rows = db.prepare(`SELECT t.reference_number AS ref, t.id, t.title,
          COUNT(d.id) AS readyDocs
        FROM tenders t JOIN tender_documents d
          ON d.tender_id=t.id AND d.ingestion_status='ready'
        GROUP BY t.id ORDER BY t.reference_number`).all();
      if (!rows.length) {
        console.log('No tenders have ready documents yet. Run ingestion first (npm run ingest:once).');
      } else {
        console.log(JSON.stringify(rows, null, 2));
      }
      return;
    }

    const query = positionals.join(' ').trim();
    if (!query) throw new Error('Provide a question, e.g. npm run query -- --tender ITOPS-18 "deadline?"');

    // Resolve the tender to search.
    let tenderId = values['tender-id'];
    if (!tenderId && values.tender) {
      const match = db.prepare(`SELECT t.id FROM tenders t
        WHERE t.reference_number=? AND EXISTS
          (SELECT 1 FROM tender_documents d WHERE d.tender_id=t.id AND d.ingestion_status='ready')
        ORDER BY t.rowid DESC LIMIT 1`).get(values.tender) as { id: string } | undefined;
      if (!match) throw new Error(`No ready tender found with reference "${values.tender}". Try --list.`);
      tenderId = match.id;
    }
    if (!tenderId) throw new Error('Specify --tender <reference> or --tender-id <uuid> (or --list to see options).');

    const results = await app.get(PineconeService).search(query, tenderId);
    if (!results.length) {
      console.log('No passages returned (tender has no ready documents, or no matches).');
      return;
    }

    console.log(`\nQuery: ${query}\nTender: ${tenderId}\nTop ${results.length} passages:\n`);
    results.forEach((passage, index) => {
      const snippet = String(passage.text).replace(/\s+/g, ' ').trim().slice(0, 320);
      console.log(`#${index + 1}  score=${passage.score.toFixed(4)}  page=${passage.pageNumber}`);
      console.log(`    ${snippet}${snippet.length === 320 ? '…' : ''}\n`);
    });
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Query failed');
  process.exitCode = 1;
});
