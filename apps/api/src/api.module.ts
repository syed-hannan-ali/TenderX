import { Module } from '@nestjs/common';
import { AppModule } from './app.module';
import { IngestionWorker } from './ingestion/ingestion-worker.service';

@Module({ imports: [AppModule], providers: [IngestionWorker] })
export class ApiModule {}
