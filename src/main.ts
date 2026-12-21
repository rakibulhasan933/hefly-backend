import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Server } from 'node:http';
import { AppModule, ObserveInstrument } from './app.module.js';
import { configureApp } from './app.setup.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
  });

  const config = configureApp(app);
  const port = config.get('PORT', { infer: true });

  const server = app.getHttpServer() as Server;
  server.keepAliveTimeout = 65_000;

  await app.listen(port);
  Logger.log(`Hefly backend listening on port ${port}`, 'Bootstrap');
}

await bootstrap();
