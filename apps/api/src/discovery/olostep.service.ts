import { Injectable } from '@nestjs/common';
import { ConfigService } from '../config.service';
import { fetchWithRetry } from '../ingestion/http';

@Injectable()
export class OlostepService {
  constructor(private readonly config: ConfigService) {}

  async scrapeListing(url: string, fetcher: typeof fetch = fetch, cancellation?: AbortSignal): Promise<string> {
    const apiKey = this.config.values.olostep.apiKey;
    if (!apiKey) throw new Error('OLOSTEP_API_KEY is required for discovery');
    const response = await fetchWithRetry('https://api.olostep.com/v1/scrapes', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(cancellation ? [cancellation] : [])]),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url_to_scrape: url, formats: ['html'], remove_css_selectors: 'none', transformer: 'none',
      }),
    }, fetcher);
    if (!response.ok) throw new Error(`Olostep listing scrape failed (HTTP ${response.status})`);
    const payload = await response.json() as {
      object?: unknown;
      result?: { html_content?: unknown; size_exceeded?: unknown; page_metadata?: { status_code?: unknown } };
    } | null;
    const result = payload?.result;
    if (payload?.object !== 'scrape' || typeof result?.html_content !== 'string'
      || !result.html_content.trim() || result.size_exceeded || result.page_metadata?.status_code !== 200) {
      throw new Error('Olostep did not return a complete, successful HTML listing');
    }
    return result.html_content;
  }
}
