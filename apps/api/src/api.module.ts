import { Module } from '@nestjs/common';
import { AppModule } from './app.module';
import { ChatController } from './chat/chat.controller';
import { DocumentsController } from './chat/documents.controller';
import { IngestionWorker } from './ingestion/ingestion-worker.service';

@Module({ imports: [AppModule], controllers: [ChatController, DocumentsController], providers: [IngestionWorker] })
export class ApiModule {}
