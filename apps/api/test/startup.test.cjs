require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { NestFactory } = require('@nestjs/core');
const { ApiModule } = require('../dist/api.module');
const { DatabaseService } = require('../dist/database.service');
const { IngestionService } = require('../dist/ingestion/ingestion.service');

test('real Nest lifecycle starts the worker and keeps SQLite open until cancelled work has stopped', async () => {
  const previous = { SQLITE_PATH: process.env.SQLITE_PATH, INGESTION_ENABLED: process.env.INGESTION_ENABLED };
  process.env.SQLITE_PATH = ':memory:';
  process.env.INGESTION_ENABLED = 'true';
  const app = await NestFactory.create(ApiModule, { logger: false });
  let started;
  const running = new Promise(resolve => { started = resolve; });
  const db = app.get(DatabaseService).connection;
  let stoppedWithDatabaseOpen = false;
  app.get(IngestionService).run = async (_documentId, signal) => {
    started();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    assert.equal(db.prepare('SELECT 1 AS ok').get().ok, 1);
    stoppedWithDatabaseOpen = true;
  };
  try {
    await app.init();
    await running;
    await app.close();
    assert.equal(stoppedWithDatabaseOpen, true);
    assert.equal(db.isOpen, false);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
