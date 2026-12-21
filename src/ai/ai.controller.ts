import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import type { Request } from 'express';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { OptionalAuth } from '../common/decorators/optional-auth.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { getClientIp, sha256Hex } from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import {
  aiChatRequestSchema,
  aiRecommendationsQuerySchema,
  type AiChatBodyDto,
  type AiRecommendationsQueryDto,
} from './ai.schemas.js';
import { AiService } from './ai.service.js';

@Controller('ai')
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @OptionalAuth()
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  @Post('chat')
  @HttpCode(200)
  chat(
    @Req() req: Request,
    @Body(new ZodValidationPipe(aiChatRequestSchema)) body: AiChatBodyDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const ip = getClientIp(
      req,
      this.config.get('SHOP_PROXY_SHARED_SECRET', { infer: true }),
    );
    this.aiService.enforceHourlyChatLimit(sha256Hex(ip));
    const customerId = user?.type === 'customer' ? user.id : undefined;
    return this.aiService.chat(body, customerId);
  }

  @OptionalAuth()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('recommendations')
  recommendations(
    @Query(new ZodValidationPipe(aiRecommendationsQuerySchema))
    query: AiRecommendationsQueryDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const customerId = user?.type === 'customer' ? user.id : undefined;
    return this.aiService.getRecommendations(query, customerId);
  }
}
