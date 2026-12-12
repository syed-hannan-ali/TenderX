export async function readKimiResponse(response: Response, onDelta?: (text: string) => void | Promise<void>): Promise<string> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const payload = await response.json() as { choices?: { finish_reason?: string; message?: { content?: unknown } }[] };
    const choice = payload.choices?.[0];
    if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') {
      throw new Error('Kimi did not return a complete response');
    }
    await onDelta?.(choice.message.content);
    return choice.message.content;
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Kimi returned an empty stream');
  const decoder = new TextDecoder();
  let buffer = '', content = '', finishReason = '', bytes = 0, complete = false;
  try {
    while (!complete) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 8 * 1024 * 1024) throw new Error('Kimi response exceeds the response size limit');
      buffer += decoder.decode(chunk.value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop()!;
      for (const event of events) {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
        if (!data) continue;
        if (data === '[DONE]') { complete = true; break; }
        const payload = JSON.parse(data) as { error?: unknown; choices?: { finish_reason?: string; delta?: { content?: unknown } }[] };
        if (payload.error) throw new Error('Kimi stream reported an error');
        const choice = payload.choices?.[0];
        if (choice?.delta?.content != null) {
          if (typeof choice.delta.content !== 'string') throw new Error('Kimi returned invalid streamed content');
          content += choice.delta.content;
          await onDelta?.(choice.delta.content);
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
      }
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  if (!complete || finishReason !== 'stop' || !content) throw new Error('Kimi did not return a complete response');
  return content;
}
