import { Injectable, Logger, type OnApplicationBootstrap, type BeforeApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '../config.service';
import { IngestionService } from './ingestion.service';

@Injectable()
export class IngestionWorker implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(IngestionWorker.name);
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopping = false;
  private readonly cancellation = new AbortController();
  constructor(private readonly config: ConfigService, private readonly ingestion: IngestionService) {}

  onApplicationBootstrap() {
    if (!this.config.values.ingestion.enabled) return;
    const tick = async () => {
      try { await this.ingestion.run(undefined, this.cancellation.signal); }
      catch (error) { this.logger.error(error instanceof Error ? error.message : 'Ingestion run failed'); }
      if (!this.stopping) this.timer = setTimeout(() => { this.running = tick(); }, this.config.values.ingestion.intervalMs);
    };
    this.timer = setTimeout(() => { this.running = tick(); }, 0);
  }

  async beforeApplicationShutdown() {
    this.stopping = true;
    this.cancellation.abort();
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
}
