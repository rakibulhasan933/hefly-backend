import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppModule, ObserveInstrument } from './app.module.js';
import { configureApp } from './app.setup.js';

type ExpressHandler = (req: IncomingMessage, res: ServerResponse) => void;

let cachedHandlerPromise: Promise<ExpressHandler> | null = null;
let cachedApp: INestApplication | null = null;

async function getHandler(): Promise<ExpressHandler> {
  if (!cachedHandlerPromise) {
    cachedHandlerPromise = (async () => {
      const app = await NestFactory.create<NestExpressApplication>(AppModule, {
        instrument: ObserveInstrument,
      });
      cachedApp = app;
      configureApp(app);
      await app.init();
      return app.getHttpAdapter().getInstance() as ExpressHandler;
    })();
  }
  return cachedHandlerPromise;
}

export async function closeCachedHandler(): Promise<void> {
  if (cachedApp) {
    await cachedApp.close();
    cachedApp = null;
    cachedHandlerPromise = null;
  }
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const expressHandler = await getHandler();
  expressHandler(req, res);
}
