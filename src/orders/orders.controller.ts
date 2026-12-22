import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import type { Request, Response } from 'express';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { RequireUserType } from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { getClientIp } from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import {
  createOrderSchema,
  trackOrderQuerySchema,
  type CreateOrderDto,
  type TrackOrderQueryDto,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

@Controller('orders')
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @RequireUserType('customer')
  @Throttle({ default: { ttl: 3_600_000, limit: 15 } })
  @Post()
  createOrder(
    @Body(new ZodValidationPipe(createOrderSchema)) body: CreateOrderDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const clientIp = getClientIp(
      req,
      this.config.get('SHOP_PROXY_SHARED_SECRET', { infer: true }),
    );
    return this.ordersService.createOrder({
      dto: body,
      idempotencyKey,
      clientIp,
      userAgent: req.header('user-agent') || undefined,
      user,
      res,
    });
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Get('track')
  trackOrder(
    @Query(new ZodValidationPipe(trackOrderQuerySchema))
    query: TrackOrderQueryDto,
  ) {
    return this.ordersService.trackOrder(query);
  }
}
