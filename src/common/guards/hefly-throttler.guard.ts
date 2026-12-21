import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { AppEnv } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { DRIZZLE_DB } from '../../db/database.module.js';
import { securityEvents } from '../../db/schema/index.js';
import type { AuthenticatedUser } from '../decorators/current-user.decorator.js';
import { getClientIp, sha256Hex } from '../utils/security.js';

@Injectable()
export class HeflyThrottlerGuard implements CanActivate {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly reflector: Reflector,
    @Inject(ConfigService)
    private readonly config: ConfigService<AppEnv, true>,
    @Inject(DRIZZLE_DB)
    private readonly db: Database,
  ) {
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const classRef = context.getClass();
    if (this.reflector.getAllAndOverride<boolean>(HEFLY_SKIP_THROTTLE, [handler, classRef])) {
      return true;
    }

    const options = this.reflector.getAllAndOverride<ThrottleOptions>(
      HEFLY_THROTTLE,
      [handler, classRef],
    ) ?? DEFAULT_THROTTLE;
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user?: AuthenticatedUser }>();
    const res = http.getResponse<Response>();
    const tracker = this.getTracker(req);
    const routeKey = `${classRef.name}:${handler.name}:${tracker}`;
    const now = Date.now();
    const timestamps = (this.buckets.get(routeKey) ?? []).filter(
      (timestamp) => timestamp > now - options.ttl,
    );
    timestamps.push(now);
    this.buckets.set(routeKey, timestamps);

    if (timestamps.length > options.limit) {
      const oldest = timestamps[0] ?? now;
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + options.ttl - now) / 1000),
      );
      res.setHeader('Retry-After', String(retryAfterSec));
      await this.logRateLimited(req);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many attempts. Please try again in a few minutes.',
          code: 'RATE_LIMITED',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    res.setHeader('X-RateLimit-Limit', String(options.limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.limit - timestamps.length)));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((timestamps[0] + options.ttl - now) / 1000)));
    return true;
  }

  private getTracker(req: Request & { user?: AuthenticatedUser }): string {
    const expressReq = req as unknown as Request & { user?: AuthenticatedUser };
    const ip = getClientIp(
      expressReq,
      this.config.get('SHOP_PROXY_SHARED_SECRET', { infer: true }),
    );

    const body = (expressReq.body ?? {}) as Record<string, unknown>;
    const query = (expressReq.query ?? {}) as Record<string, unknown>;

    const target =
      (typeof body.phone === 'string' && body.phone.trim()) ||
      (typeof body.email === 'string' && body.email.trim().toLowerCase()) ||
      (typeof query.orderNumber === 'string' &&
        query.orderNumber.trim().toUpperCase()) ||
      (typeof query.phone === 'string' && query.phone.trim()) ||
      expressReq.user?.id ||
      '';

    if (target) {
      return `${ip}:${sha256Hex(target)}`;
    }
    return ip;
  }

  private async logRateLimited(req: Request): Promise<void> {
    try {
      const ip = getClientIp(
        req,
        this.config.get('SHOP_PROXY_SHARED_SECRET', { infer: true }),
      );
      await this.db.insert(securityEvents).values({
        type: 'rate_limited',
        keyHash: sha256Hex(ip),
        route: req.originalUrl || req.url,
      });
    } catch {
      // Do not mask 429 with logging failure
    }

  }
}

export type ThrottleOptions = { ttl: number; limit: number };
export const HEFLY_THROTTLE = 'hefly:throttle';
export const HEFLY_SKIP_THROTTLE = 'hefly:skip-throttle';
export const DEFAULT_THROTTLE: ThrottleOptions = { ttl: 60_000, limit: 120 };

export const Throttle = (options: { default: ThrottleOptions }) =>
  SetMetadata(HEFLY_THROTTLE, options.default);

export const SkipThrottle = () => SetMetadata(HEFLY_SKIP_THROTTLE, true);
