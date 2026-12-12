import { mkdirSync } from 'node:fs';
import { ConfigService } from './config.service';
import { DatabaseService } from './database.service';

const config = new ConfigService();
const database = new DatabaseService(config);
try {
  mkdirSync(config.values.documentStoragePath, { recursive: true });
  const { user_version: version } = database.connection.prepare('PRAGMA user_version').get() as { user_version: number };
  console.log(`Ingestion schema initialized; schema version ${version}.`);
} finally {
  database.onApplicationShutdown();
}
