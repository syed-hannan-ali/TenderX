import { setTimeout } from 'node:timers/promises';
import { ConfigService, type AppConfiguration } from './config.service';

interface IndexDescription {
  name: string;
  host: string;
  dimension?: number;
  metric?: string;
  schema?: { fields: Record<string, { dimension?: number; metric?: string }> };
  status: { ready: boolean };
}

export async function setupPinecone(config: AppConfiguration, fetcher: typeof fetch = fetch) {
  if (!config.pinecone.apiKey) throw new Error('PINECONE_API_KEY is required');
  const headers = {
    'Api-Key': config.pinecone.apiKey,
    'Content-Type': 'application/json',
    'X-Pinecone-Api-Version': '2026-07',
  };
  const request = (path: string, options?: RequestInit) => fetcher(`https://api.pinecone.io${path}`, {
    ...options, headers, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  const modelResponse = await request(`/models/${encodeURIComponent(config.embeddings.model)}`);
  if (!modelResponse.ok) throw new Error(`Pinecone model check failed (HTTP ${modelResponse.status})`);
  const model = await modelResponse.json() as {
    default_dimension: number; supported_dimensions: number[]; supported_metrics: string[];
  };
  if (!(model.supported_dimensions ?? [model.default_dimension]).includes(config.embeddings.dimensions)
    || !model.supported_metrics.includes(config.embeddings.metric)) {
    throw new Error('Pinecone embedding model does not match the configured vector dimensions and metric');
  }

  const indexPath = `/indexes/${encodeURIComponent(config.pinecone.indexName)}`;
  let response = await request(indexPath);
  if (response.status === 404) {
    response = await request('/indexes', {
      method: 'POST',
      body: JSON.stringify({
        name: config.pinecone.indexName,
        deployment: { deployment_type: 'managed', cloud: config.pinecone.cloud, region: config.pinecone.region },
        schema: {
          fields: { _values: { type: 'dense_vector', dimension: config.embeddings.dimensions, metric: config.embeddings.metric } },
        },
      }),
    });
    if (response.status === 409) response = await request(indexPath);
  }
  if (!response.ok) throw new Error(`Pinecone index setup failed (HTTP ${response.status})`);
  let index = await response.json() as IndexDescription;
  for (let attempt = 0; attempt < 30; attempt++) {
    const dimensions = index.dimension ?? index.schema?.fields._values?.dimension;
    const metric = index.metric ?? index.schema?.fields._values?.metric;
    if (dimensions !== config.embeddings.dimensions || metric !== config.embeddings.metric) {
      throw new Error('Existing Pinecone index has incompatible dimensions or metric; it has not been modified');
    }
    if (index.status.ready) {
      return {
        index: index.name, host: index.host, namespace: config.pinecone.namespace,
        model: config.embeddings.model, dimensions, metric, ready: true,
      };
    }
    await setTimeout(2000);
    response = await request(indexPath);
    if (!response.ok) throw new Error(`Pinecone readiness check failed (HTTP ${response.status})`);
    index = await response.json() as IndexDescription;
  }
  throw new Error('Pinecone index is still initializing; run setup:pinecone again to check readiness');
}

if (require.main === module) {
  setupPinecone(new ConfigService().values).then((result) => {
    console.log(JSON.stringify(result, null, 2));
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Pinecone setup failed');
    process.exitCode = 1;
  });
}
