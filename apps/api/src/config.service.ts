import { Injectable } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export const PROJECT_ROOT = resolve(__dirname, '../../..');

export function readConfiguration(env: NodeJS.ProcessEnv, root = PROJECT_ROOT) {
  const text = (name: string, fallback = '') => env[name]?.trim() || fallback;
  const integer = (name: string, fallback: number, maximum: number) => {
    const value = Number(text(name, String(fallback)));
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new Error(`${name} must be an integer between 1 and ${maximum}`);
    }
    return value;
  };
  const boolean = (name: string, fallback: boolean) => {
    const value = text(name, String(fallback));
    if (value !== 'true' && value !== 'false') throw new Error(`${name} must be true or false`);
    return value === 'true';
  };
  const sourceUrls = text('PITB_SOURCE_URLS', 'https://pitb.gov.pk/tendernotices')
    .split(',').map((url) => url.trim());
  for (const source of sourceUrls) {
    let url: URL;
    try { url = new URL(source); } catch { throw new Error('PITB_SOURCE_URLS must contain valid HTTPS URLs'); }
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('PITB_SOURCE_URLS must contain valid HTTPS URLs');
    }
  }
  const indexName = text('PINECONE_INDEX_NAME', 'tenderx');
  if (!/^[a-z0-9](?:[a-z0-9-]{0,43}[a-z0-9])?$/.test(indexName)) {
    throw new Error('PINECONE_INDEX_NAME must be 1-45 lowercase letters, digits or internal hyphens');
  }
  const sqlitePath = text('SQLITE_PATH', '.data/app.sqlite');
  const kimiBaseUrl = text('KIMI_BASE_URL', 'https://api.moonshot.ai/v1');
  try {
    const url = new URL(kimiBaseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
  } catch { throw new Error('KIMI_BASE_URL must be an HTTPS API base URL without credentials or query parameters'); }
  return {
    api: { port: integer('API_PORT', 3000, 65535), host: text('HOST', '127.0.0.1') },
    sqlitePath: sqlitePath === ':memory:' ? sqlitePath : resolve(root, sqlitePath),
    documentStoragePath: resolve(root, text('DOCUMENT_STORAGE_PATH', '.data/documents')),
    ingestion: {
      sourceUrls,
      intervalMs: integer('INGESTION_INTERVAL_MINUTES', 60, 10080) * 60_000,
      maxPagesPerSource: integer('PITB_DISCOVERY_MAX_PAGES', 5, 1000),
      maxPdfBytes: integer('MAX_PDF_SIZE_MB', 50, 500) * 1024 * 1024,
      enabled: boolean('INGESTION_ENABLED', true),
      maxDocumentsPerRun: integer('INGESTION_MAX_DOCUMENTS', 5, 100),
      retryMinutes: integer('INGESTION_RETRY_MINUTES', 15, 1440),
    },
    olostep: { apiKey: text('OLOSTEP_API_KEY') },
    extraction: {
      provider: 'docling' as const,
      python: resolve(root, text('DOCLING_PYTHON', '.data/docling-venv/bin/python')),
      ocrEnabled: boolean('OCR_ENABLED', true),
      maxPages: integer('MAX_PDF_PAGES', 300, 2000),
      timeoutMs: integer('PDF_EXTRACTION_TIMEOUT_MINUTES', 30, 120) * 60_000,
    },
    pinecone: {
      apiKey: text('PINECONE_API_KEY'),
      indexName,
      namespace: text('PINECONE_NAMESPACE', 'tenderx'),
      cloud: 'aws' as const,
      region: text('PINECONE_REGION', 'us-east-1'),
    },
    embeddings: {
      provider: 'pinecone' as const,
      model: 'multilingual-e5-large',
      dimensions: 1024,
      metric: 'cosine' as const,
    },
    kimi: {
      apiKey: text('KIMI_API_KEY', text('MOONSHOT_API_KEY')),
      baseUrl: kimiBaseUrl.replace(/\/$/, ''),
      model: text('KIMI_MODEL', 'kimi-k3.1-pro'),
    },
  };
}

export type AppConfiguration = ReturnType<typeof readConfiguration>;

export function loadConfiguration(root = PROJECT_ROOT, env: NodeJS.ProcessEnv = process.env): AppConfiguration {
  const path = resolve(root, '.env');
  const fileEnv = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
  return readConfiguration({ ...fileEnv, ...env }, root);
}

@Injectable()
export class ConfigService {
  readonly values = loadConfiguration();
}
