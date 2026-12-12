import { Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { ConfigService } from './config.service';
import { OlostepService } from './discovery/olostep.service';
import { DiscoveryService } from './discovery/discovery.service';

@Module({ providers: [ConfigService, DatabaseService, OlostepService, DiscoveryService] })
export class AppModule {}
