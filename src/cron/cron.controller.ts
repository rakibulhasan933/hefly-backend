import {
  Controller,
  Get,
  Headers,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'node:crypto';
import { AbuseService } from '../abuse/abuse.service.js';
import { Public } from '../common/decorators/public.decorator.js';
import type { AppEnv } from '../config/env.js';
import { MarketingService } from '../marketing/marketing.service.js';

@Controller('cron')
export class CronController {
  constructor(
    private readonly config: ConfigService<AppEnv, true>,
    private readonly abuseService: AbuseService,
    private readonly marketingService: MarketingService,
  ) {}

  private assertCronAuth(authHeader?: string): void {
    const secret = this.config.get('CRON_SECRET', { infer: true });
    if (!secret || !authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Invalid cron authorization.');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const expected = Buffer.from(secret, 'utf8');
    const actual = Buffer.from(token, 'utf8');
    if (
      expected.length !== actual.length ||
      !crypto.timingSafeEqual(expected, actual)
    ) {
      throw new UnauthorizedException('Invalid cron authorization.');
    }
  }

  @Public()
  @Get('expire-pending')
  async expirePending(@Headers('authorization') authorization?: string) {
    this.assertCronAuth(authorization);
    const result = await this.abuseService.expireUnconfirmedOrders();
    return { ok: true, ...result };
  }

  @Public()
  @Get('abandoned-carts')
  async abandonedCarts(@Headers('authorization') authorization?: string) {
    this.assertCronAuth(authorization);
    const result = await this.marketingService.processAbandonedCarts();
    return { ok: true, ...result };
  }
}
