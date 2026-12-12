import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { IngestionService } from './ingestion/ingestion.service';

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--document')) throw new Error('Usage: ingest:once [--document UUID]');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });
  try {
    const summary = await app.get(IngestionService).run(args[1]);
    console.log(JSON.stringify(summary, null, 2));
    if ('failed' in summary && summary.failed.length || 'discovery' in summary && (summary.discovery as { error?: string })?.error) process.exitCode = 1;
  } finally { await app.close(); }
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Ingestion failed'); process.exitCode = 1; });
