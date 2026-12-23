import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import { json, urlencoded } from 'express';
import helmet from 'helmet';
import type { AppEnv } from './config/env.js';

const MAX_REQUEST_BODY = '300mb';

export function configureApp(app: NestExpressApplication): ConfigService<AppEnv, true> {
  const config = app.get<ConfigService<AppEnv, true>>(ConfigService);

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
  app.use(json({ limit: MAX_REQUEST_BODY }));
  app.use(urlencoded({ extended: true, limit: MAX_REQUEST_BODY }));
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

  return config;
}
