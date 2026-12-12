import { Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { ConfigService } from './config.service';
import { OlostepService } from './discovery/olostep.service';
import { DiscoveryService } from './discovery/discovery.service';

import { DownloadService } from './ingestion/download.service';
import { ExtractionService } from './ingestion/extraction.service';

@Module({ providers: [ConfigService, DatabaseService, OlostepService, DiscoveryService, DownloadService, ExtractionService] })
export class AppModule {}
