import { setTimeout } from 'node:timers/promises';

export async function fetchWithRetry(url: string | URL, options: RequestInit, fetcher: typeof fetch = fetch): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try { response = await fetcher(url, options); }
    catch {
      if (attempt === 2 || options.signal?.aborted) throw new Error('Remote request failed or timed out');
      await setTimeout(500 * 2 ** attempt);
      continue;
    }
    if (attempt === 2 || response.status !== 429 && response.status < 500) return response;
    const header = response.headers.get('retry-after');
    const retryAfter = Number(header);
    const delay = Number.isFinite(retryAfter) ? retryAfter * 1000 : Math.max(0, Date.parse(header ?? '') - Date.now()) || 0;
    await response.body?.cancel();
    await setTimeout(Math.min(5000, Math.max(500 * 2 ** attempt, delay)));
  }
}
