import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import helmet from 'helmet';
import type { Server } from 'node:http';
import { AppModule, ObserveInstrument } from './app.module.js';
import type { AppEnv } from './config/env.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
  });

  const config = app.get<ConfigService<AppEnv, true>>(ConfigService);
  const port = config.get('PORT', { infer: true });

  const allowedOrigins = new Set(
    config
      .get('CORS_ALLOWED_ORIGINS', { infer: true })
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const shopUrl = config.get('SHOP_URL', { infer: true });
  const adminUrl = config.get('ADMIN_URL', { infer: true });
  if (shopUrl) allowedOrigins.add(shopUrl);
  if (adminUrl) allowedOrigins.add(adminUrl);

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(compression());
  app.enableCors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error('Origin not allowed by CORS'));
    },
    credentials: true,
  });

  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();

  const server = app.getHttpServer() as Server;
  server.keepAliveTimeout = 65_000;

  await app.listen(port);
  Logger.log(`Hefly backend listening on port ${port}`, 'Bootstrap');
}

await bootstrap();
