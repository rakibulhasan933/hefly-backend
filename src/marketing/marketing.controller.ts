import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import type { Request } from 'express';
import { z } from 'zod';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { OptionalAuth } from '../common/decorators/optional-auth.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { getClientIp } from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import {
  marketingBrowserEventSchema,
  type MarketingBrowserEventDto,
} from './marketing.schemas.js';
import { MarketingService } from './marketing.service.js';

const runAbandonedQuerySchema = z.object({
  delayMinutes: z.coerce.number().int().min(0).max(10080).optional(),
});

const marketingPageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const marketingOverviewQuerySchema = z.object({
  sourcesPage: z.coerce.number().int().min(1).default(1),
  sourcesLimit: z.coerce.number().int().min(1).max(100).default(20),
  eventsPage: z.coerce.number().int().min(1).default(1),
  eventsLimit: z.coerce.number().int().min(1).max(100).default(20),
});

@Controller()
export class MarketingController {
  constructor(
    private readonly marketingService: MarketingService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @OptionalAuth()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Post('marketing/events')
  @HttpCode(200)
  trackEvent(
    @Req() req: Request,
    @Body(new ZodValidationPipe(marketingBrowserEventSchema))
    body: MarketingBrowserEventDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const clientIp = getClientIp(
      req,
      this.config.get('SHOP_PROXY_SHARED_SECRET', { infer: true }),
    );
    const userAgent = req.header('user-agent') || undefined;
    return this.marketingService.trackBrowserEvent({
      dto: body,
      clientIp,
      userAgent,
      customerId: user?.type === 'customer' ? user.id : undefined,
    });
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/marketing/overview')
  getOverview(
    @Query(new ZodValidationPipe(marketingOverviewQuerySchema))
    query: z.infer<typeof marketingOverviewQuerySchema>,
  ) {
    return this.marketingService.getAdminOverview(query);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/marketing/abandoned-carts')
  listAbandonedCarts(
    @Query(new ZodValidationPipe(marketingPageQuerySchema))
    query: z.infer<typeof marketingPageQuerySchema>,
  ) {
    return this.marketingService.listAdminAbandonedCarts(
      query.page,
      query.limit,
    );
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Post('admin/marketing/abandoned-carts/run')
  @HttpCode(200)
  runAbandonedCarts(
    @Query(new ZodValidationPipe(runAbandonedQuerySchema))
    query: { delayMinutes?: number },
  ) {
    return this.marketingService.processAbandonedCarts(query.delayMinutes);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/marketing/notifications')
  listNotifications(
    @Query(new ZodValidationPipe(marketingPageQuerySchema))
    query: z.infer<typeof marketingPageQuerySchema>,
  ) {
    return this.marketingService.listAdminNotifications(
      query.page,
      query.limit,
    );
  }
}
