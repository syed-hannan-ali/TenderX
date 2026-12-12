import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConversation, readChatStream, sendPrompt } from '../src/lib/api.ts';
import { citationLinks } from '../src/lib/citations.ts';

const id = '10000000-0000-4000-8000-000000000001';
const doc = '20000000-0000-4000-8000-000000000002';
const source = { number: 2, pageId: 'page48', pageNumber: 48, documentId: doc, title: 'Hardware', referenceNumber: 'ITOPS-18', text: 'PKR 16 million and above', url: `http://localhost:5173/api/documents/${doc}/file#page=48` };
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const meta = frame('meta', { conversationId: id });
const done = frame('done', { conversationId: id, messageId: 'answer', citations: 1 });
const response = (text: string) => new Response(text, { headers: { 'Content-Type': 'text/event-stream' } });

test('parses fragmented UTF-8, CRLF, comments and multiline SSE data', async () => {
  const text = ': keep-alive\n\n' + meta + 'event: delta\ndata: {"text":\ndata: "PKR 16 million — required [2]."}\n\n' + frame('citation', source) + done;
  const bytes = new TextEncoder().encode(text.replaceAll('\n', '\r\n'));
  const stream = new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close(); } });
  const events: any[] = [];
  await readChatStream(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }), id, event => events.push(event));
  assert.deepEqual(events.map(e => e.event), ['meta', 'delta', 'citation', 'done']);
  assert.equal(events[1].data.text, 'PKR 16 million — required [2].');
  assert.equal(events[2].data.url, source.url);
});

test('delivers text while generation is still running', { timeout: 5000 }, async t => {
  let release!: () => void, sawText!: () => void;
  const gate = new Promise<void>(r => release = r);
  const first = new Promise<void>(r => sawText = r);
  t.after(() => release());
  let completed = false;
  const stream = new ReadableStream({ async start(c) {
    c.enqueue(new TextEncoder().encode(meta + frame('delta', { text: 'Comparable projects ' })));
    await gate;
    c.enqueue(new TextEncoder().encode(frame('citation', source) + done)); c.close();
  } });
  const pending = readChatStream(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }), id, event => { if (event.event === 'delta') sawText(); }).then(() => completed = true);
  await first; assert.equal(completed, false);
  release(); await pending;
});

test('creates a thread and sends the same required ID on follow-ups', async t => {
  const calls: any[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push({ url, options });
    return url.endsWith('/conversations') ? Response.json({ conversationId: id }) : response(meta + frame('citation', source) + done);
  });
  const signal = new AbortController().signal;
  const conversationId = await createConversation(signal);
  await sendPrompt(conversationId, 'Experience for ITOPS-18?', () => {}, signal);
  await sendPrompt(conversationId, 'What about the amount?', () => {}, signal);
  assert.deepEqual(calls.map(c => c.url), ['/api/conversations', '/api/chat', '/api/chat']);
  assert.deepEqual(JSON.parse(calls[2].options.body), { conversationId: id, message: 'What about the amount?' });
  assert.equal(calls[1].options.headers.Accept, 'text/event-stream');
  assert.ok(calls.every(c => c.options.signal === signal));
});

test('reports HTTP errors, stream errors, malformed/truncated events and thread mismatches', async () => {
  await assert.rejects(readChatStream(Response.json({ message: 'Conversation not found' }, { status: 404 }), id, () => {}), /Conversation not found/);
  await assert.rejects(readChatStream(Response.json({ answer: 'not a stream' }), id, () => {}), /streaming chat response/);
  await assert.rejects(readChatStream(response(meta + frame('error', { message: 'Provider unavailable' })), id, () => {}), /Provider unavailable/);
  await assert.rejects(readChatStream(response(meta + frame('delta', { text: 'Partial' })), id, () => {}), /before completion/);
  await assert.rejects(readChatStream(response(meta + 'event: delta\ndata: {broken}\n\n'), id, () => {}), SyntaxError);
  await assert.rejects(readChatStream(response(frame('meta', { conversationId: 'different' })), id, () => {}), /mismatch/);
  await assert.rejects(readChatStream(response(frame('delta', { text: 'No thread' })), id, () => {}), /metadata/);
  await assert.rejects(readChatStream(response(meta + frame('citation', { ...source, url: 'javascript:alert(1)' })), id, () => {}), /PDF link/);
});

test('cancelled body reads fail and release the stream reader', async () => {
  const controller = new AbortController();
  let released = false;
  const stream = new ReadableStream({ start(c) { controller.signal.addEventListener('abort', () => c.error(new DOMException('Stopped', 'AbortError'))); } });
  const pending = readChatStream(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }), id, () => {}).finally(() => released = !stream.locked);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' }); assert.equal(released, true);
});

test('only known citation labels become links; code and existing links stay intact', () => {
  const tree: any = { type: 'root', children: [{ type: 'paragraph', children: [
    { type: 'text', value: 'Amount [2], unknown [99], repeat [2].' },
    { type: 'inlineCode', value: '[2]' },
    { type: 'link', url: 'https://example.com', children: [{ type: 'text', value: '[2]' }] },
  ] }] };
  citationLinks([source])(tree);
  const children = tree.children[0].children;
  assert.equal(children.filter((n: any) => n.type === 'link' && n.url === source.url).length, 2);
  assert.ok(children.some((n: any) => n.value?.includes('unknown [99]')));
  assert.deepEqual(children.at(-2), { type: 'inlineCode', value: '[2]' });
  assert.deepEqual(children.at(-1), { type: 'link', url: 'https://example.com', children: [{ type: 'text', value: '[2]' }] });
});

test('progress and structured inventory events preserve values and row counts', async () => {
  const requirement = { id: 'r1', attribute: 'storage_capacity', operator: '>=', value: 1.2, unit: 'metres', requirementType: 'required', evidence: '1.2 metres', sourceNumber: 2 };
  const inventory = { title: 'ITOPS-18', preamble: 'Inventory', footer: '', markdownLength: 50, requirementsRequested: true, items: [
    { id: 'i1', itemNumber: '01', itemName: 'Equipment', quantity: 10, manufacturer: null, lotNumber: '1', requirementType: 'required', totalRequirements: 1, sourceNumber: 2, requirements: [requirement] },
  ] };
  const events: any[] = [];
  await readChatStream(response(meta + frame('status', { message: 'Reading PDF pages…' }) + frame('inventory', inventory) + frame('citation', source) + done), id, event => events.push(event));
  assert.equal(events[1].data.message, 'Reading PDF pages…');
  assert.deepEqual(events[2].data.items[0].requirements[0], requirement);
  await assert.rejects(readChatStream(response(meta + frame('inventory', { ...inventory, items: [{ ...inventory.items[0], quantity: { invented: true } }] })), id, () => {}), /Invalid inventory item/);
});
