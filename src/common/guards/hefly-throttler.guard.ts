import {
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { AppEnv } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { DRIZZLE_DB } from '../../db/database.module.js';
import { securityEvents } from '../../db/schema/index.js';
import type { AuthenticatedUser } from '../decorators/current-user.decorator.js';
import { getClientIp, sha256Hex } from '../utils/security.js';

@Injectable()
export class HeflyThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    @Inject(ConfigService)
    private readonly config: ConfigService<AppEnv, true>,
    @Inject(DRIZZLE_DB)
    private readonly db: Database,
  ) {
    super(options, storageService, reflector);
  }

  protected override async getTracker(
    req: Record<string, unknown>,
  ): Promise<string> {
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

  protected override async throwThrottlingException(
    context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const retryAfterSec = Math.max(
      1,
      Math.ceil(throttlerLimitDetail.timeToExpire || 60),
    );
    res.setHeader('Retry-After', String(retryAfterSec));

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

    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: 'Too many attempts. Please try again in a few minutes.',
        code: 'RATE_LIMITED',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
