import { Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { ConfigService } from './config.service';
import { OlostepService } from './discovery/olostep.service';
import { DiscoveryService } from './discovery/discovery.service';
import { DownloadService } from './ingestion/download.service';
import { ExtractionService } from './ingestion/extraction.service';
import { StructuredService } from './ingestion/structured.service';
import { PassagesService } from './ingestion/passages.service';
import { PineconeService } from './ingestion/pinecone.service';
import { IngestionService } from './ingestion/ingestion.service';

@Module({ providers: [ConfigService, DatabaseService, OlostepService, DiscoveryService, DownloadService, ExtractionService,
  StructuredService, PassagesService, PineconeService, IngestionService], exports: [ConfigService, IngestionService] })
export class AppModule {}
