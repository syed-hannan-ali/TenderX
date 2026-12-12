import { Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { ConfigService } from './config.service';
import { OlostepService } from './discovery/olostep.service';
import { DiscoveryService } from './discovery/discovery.service';

import { DownloadService } from './ingestion/download.service';

@Module({ providers: [ConfigService, DatabaseService, OlostepService, DiscoveryService, DownloadService] })
export class AppModule {}
