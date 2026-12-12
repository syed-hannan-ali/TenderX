import { Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { ConfigService } from './config.service';

@Module({ providers: [ConfigService, DatabaseService] })
export class AppModule {}
