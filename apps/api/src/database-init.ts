import { mkdirSync } from 'node:fs';
import { ConfigService } from './config.service';
import { DatabaseService } from './database.service';

const config = new ConfigService();
const database = new DatabaseService(config);
try {
  mkdirSync(config.values.documentStoragePath, { recursive: true });
  console.log('Ingestion schema initialized; schema version 2.');
} finally {
  database.onApplicationShutdown();
}
