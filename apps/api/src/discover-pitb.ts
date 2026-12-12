import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DiscoveryService } from './discovery/discovery.service';

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });
  try {
    console.log(JSON.stringify(await app.get(DiscoveryService).discover(), null, 2));
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'PITB discovery failed');
  process.exitCode = 1;
});
