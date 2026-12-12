import { Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { ConfigService, PROJECT_ROOT } from '../config.service';
import { storedFile, type DocumentRecord } from './download.service';

export interface ExtractedPage {
  pageNumber: number;
  text: string;
  extractionMethod: 'text' | 'ocr' | 'mixed';
  tables: string[];
}

export function validatePages(value: unknown): ExtractedPage[] {
  const result = value as { pageCount?: number; pages?: ExtractedPage[] } | null;
  if (!result || !Array.isArray(result.pages) || result.pages.length !== result.pageCount || !result.pages.length) {
    throw new Error('Extraction returned an invalid or incomplete page list');
  }
  for (const [index, page] of result.pages.entries()) {
    if (page.pageNumber !== index + 1 || typeof page.text !== 'string'
      || !['text', 'ocr', 'mixed'].includes(page.extractionMethod)
      || !Array.isArray(page.tables) || page.tables.some((table) => typeof table !== 'string')) {
      throw new Error('Extraction returned invalid page content or PDF positions');
    }
  }
  if (!result.pages.some((page) => page.text.trim())) throw new Error('Extraction returned no usable text');
  return result.pages;
}

@Injectable()
export class ExtractionService {
  constructor(private readonly config: ConfigService) {}

  async extract(document: DocumentRecord, signal?: AbortSignal): Promise<ExtractedPage[]> {
    if (!document.sha256 || !/^[a-f0-9]{64}$/.test(document.sha256) || !document.local_file_path) {
      throw new Error('Download the document before extraction');
    }
    const settings = this.config.values.extraction;
    const directory = resolve(this.config.values.documentStoragePath, '../extraction', `${document.sha256}-docling-v2-${settings.ocrEnabled}`);
    const output = resolve(directory, 'pages.json');
    try { return validatePages(JSON.parse(await readFile(output, 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await mkdir(directory, { recursive: true });
    const python = settings.python;
    try {
      await promisify(execFile)(python, [resolve(PROJECT_ROOT, 'apps/api/scripts/extract_pdf.py'),
        storedFile(this.config.values.documentStoragePath, document.local_file_path), output,
        '--ocr', String(settings.ocrEnabled), '--max-pages', String(settings.maxPages)], {
        timeout: settings.timeoutMs, maxBuffer: 8 * 1024 * 1024, signal,
        env: { ...process.env, HF_HOME: resolve(PROJECT_ROOT, '.data/models'),
          XDG_CACHE_HOME: resolve(PROJECT_ROOT, '.data/cache'), OMP_NUM_THREADS: '4' },
      });
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr;
      if (stderr) await writeFile(resolve(directory, 'error.log'), stderr);
      const code = (error as NodeJS.ErrnoException).code;
      throw new Error(code === 'ENOENT' ? 'Docling Python environment is missing; run the documented extraction setup'
        : 'Docling extraction failed or timed out; inspect the PDF and local extraction environment');
    }
    return validatePages(JSON.parse(await readFile(output, 'utf8')));
  }
}
