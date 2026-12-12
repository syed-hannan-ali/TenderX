import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConfigService } from './config.service';
import { migrateDatabase } from './database/migrations';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  readonly connection: DatabaseSync;

  constructor(config: ConfigService) {
    const path = config.values.sqlitePath;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.connection = new DatabaseSync(path);
    try {
      this.connection.exec('PRAGMA journal_mode = WAL;');
      migrateDatabase(this.connection);
    } catch (error) {
      this.connection.close();
      throw error;
    }
  }

  onApplicationShutdown() {
    this.connection.close();
  }
}
