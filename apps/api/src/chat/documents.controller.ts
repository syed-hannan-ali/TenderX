import { BadRequestException, Controller, Get, NotFoundException, Param, StreamableFile } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { ConfigService } from '../config.service';
import { DatabaseService } from '../database.service';
import { storedFile } from '../ingestion/download.service';
import { uuidPattern } from './chat.service';

@Controller('documents')
export class DocumentsController {
  constructor(private readonly config: ConfigService, private readonly database: DatabaseService) {}

  @Get(':id/file')
  async file(@Param('id') id: string) {
    if (!uuidPattern.test(id)) throw new BadRequestException('Invalid document ID');
    const document = this.database.connection.prepare('SELECT local_file_path FROM tender_documents WHERE id=?').get(id) as { local_file_path: string | null } | undefined;
    if (!document?.local_file_path) throw new NotFoundException('Stored PDF not found');
    try {
      const path = storedFile(this.config.values.documentStoragePath, document.local_file_path);
      const info = await stat(path);
      if (!info.isFile()) throw new Error('Not a file');
      return new StreamableFile(createReadStream(path), { type: 'application/pdf', disposition: `inline; filename="${id}.pdf"`, length: info.size });
    } catch { throw new NotFoundException('Stored PDF not found'); }
  }
}
