import 'reflect-metadata';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ConfigService } from './config.service';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  const config = app.get(ConfigService).values;
  mkdirSync(config.documentStoragePath, { recursive: true });

  const webDist = resolve(__dirname, '../../web/dist');
  if (existsSync(webDist)) app.useStaticAssets(webDist);

  await app.listen(config.api.port, config.api.host);
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
