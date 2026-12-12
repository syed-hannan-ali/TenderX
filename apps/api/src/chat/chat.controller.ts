import { BadRequestException, Body, Controller, Get, Logger, Param, Post, Req, Res } from '@nestjs/common';
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ConfigService } from '../config.service';
import { ChatRepository, type ChatCitation } from './chat.repository';
import { ChatService, uuidPattern } from './chat.service';

@Controller()
export class ChatController {
  private readonly logger = new Logger(ChatController.name);
  constructor(private readonly repository: ChatRepository, private readonly chat: ChatService, private readonly config: ConfigService) {}

  private origin(request: IncomingMessage) {
    return new URL(`http://${request.headers.host ?? `127.0.0.1:${this.config.values.api.port}`}`).origin;
  }
  private citation(citation: ChatCitation, origin: string) {
    return { ...citation, url: new URL(`/api/documents/${citation.documentId}/file#page=${citation.pageNumber}`, origin).href };
  }

  @Post('conversations')
  create() { return this.repository.create(); }

  @Get('conversations/:id')
  history(@Param('id') id: string, @Req() request: IncomingMessage) {
    if (!uuidPattern.test(id)) throw new BadRequestException('Invalid conversationId');
    const origin = this.origin(request);
    return { ...this.repository.conversation(id), messages: this.repository.history(id)
      .map(message => ({ ...message, citations: message.citations.map(citation => this.citation(citation, origin)) })) };
  }

  @Post('chat')
  async stream(@Body() body: unknown, @Req() request: IncomingMessage, @Res() response: ServerResponse) {
    const origin = this.origin(request);
    const run = this.chat.begin(body);
    const cancellation = new AbortController();
    const disconnected = () => { if (!response.writableEnded) cancellation.abort(new Error('Client disconnected')); };
    response.once('close', disconnected);
    response.statusCode = 200;
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('X-Accel-Buffering', 'no');
    const heartbeat = setInterval(() => { if (!response.destroyed) response.write(': keep-alive\n\n'); }, 15_000);
    heartbeat.unref();
    const emit = async (event: string, data: unknown) => {
      cancellation.signal.throwIfAborted();
      if (response.destroyed) throw new Error('Client disconnected');
      const payload = event === 'citation' ? this.citation(data as ChatCitation, origin) : data;
      if (!response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)) {
        await once(response, 'drain', { signal: cancellation.signal });
      }
    };
    try { await run(emit, cancellation.signal); }
    catch (error) {
      if (!cancellation.signal.aborted && !response.destroyed) {
        const message = this.chat.errorMessage(error);
        this.logger.warn(message);
        try { await emit('error', { message, conversationId: (body as { conversationId: string }).conversationId }); } catch { /* Client disconnected while reporting the error. */ }
      }
    } finally {
      clearInterval(heartbeat);
      response.off('close', disconnected);
      if (!response.destroyed) response.end();
    }
  }
}
