import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'node:crypto';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import type { Request, Response } from 'express';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { OptionalAuth } from '../common/decorators/optional-auth.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { getClientIp } from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import {
  createOrderSchema,
  receiptQuerySchema,
  trackOrderQuerySchema,
  type CreateOrderDto,
  type ReceiptQueryDto,
  type TrackOrderQueryDto,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

@Controller('orders')
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @OptionalAuth()
  @Throttle({ default: { ttl: 3_600_000, limit: 15 } })
  @Post()
  createOrder(
    @Body(new ZodValidationPipe(createOrderSchema)) body: CreateOrderDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const proxySecret = this.config.get('SHOP_PROXY_SHARED_SECRET', {
      infer: true,
    });
    const isProd = this.config.get('NODE_ENV', { infer: true }) === 'production';
    if (isProd && proxySecret) {
      const provided = req.header('x-hefly-proxy-secret') || '';
      const expectedBuf = Buffer.from(proxySecret);
      const providedBuf = Buffer.from(provided);
      if (
        expectedBuf.length !== providedBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        throw new ForbiddenException({
          statusCode: 403,
          message: 'Order submission must come through the storefront.',
          code: 'PROXY_REQUIRED',
        });
      }
    }

    const clientIp = getClientIp(req, proxySecret);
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
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('receipt')
  getOrderReceipt(
    @Query(new ZodValidationPipe(receiptQuerySchema))
    query: ReceiptQueryDto,
  ) {
    return this.ordersService.getSignedOrderReceipt(query.order, query.receipt);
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
