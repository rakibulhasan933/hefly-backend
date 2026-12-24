import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  adminAiChatSchema,
  orderRiskBatchSchema,
  productCopyRequestSchema,
  type AdminAiChatDto,
  type OrderRiskBatchDto,
  type ProductCopyRequestDto,
} from './admin-ai.schemas.js';
import { AdminAiService } from './admin-ai.service.js';

const uuidSchema = z.string().uuid();
const refreshQuerySchema = z.object({
  refresh: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

@RequireUserType('admin')
@Throttle({ default: { ttl: 60_000, limit: 30 } })
@Controller('admin/ai')
export class AdminAiController {
  constructor(private readonly adminAiService: AdminAiService) {}

  @RequireAdminRoles('owner', 'manager', 'staff')
  @Post('order-risk/batch')
  @HttpCode(200)
  scoreOrderRiskBatch(
    @Body(new ZodValidationPipe(orderRiskBatchSchema)) body: OrderRiskBatchDto,
  ) {
    return this.adminAiService.scoreOrdersBatch(body.orderIds);
  }

  @RequireAdminRoles('owner', 'manager', 'staff')
  @Get('order-risk/:id')
  getOrderRisk(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.adminAiService.scoreOrderRisk(id, false);
  }

  @RequireAdminRoles('owner', 'manager', 'staff')
  @Post('order-risk/:id')
  @HttpCode(200)
  analyzeOrderRisk(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    return this.adminAiService.scoreOrderRisk(id, true);
  }

  @RequireAdminRoles('owner', 'manager')
  @Get('briefing')
  getBriefing(
    @Query(new ZodValidationPipe(refreshQuerySchema))
    query: { refresh?: boolean },
  ) {
    return this.adminAiService.getExecutiveBriefing(Boolean(query.refresh));
  }

  @RequireAdminRoles('owner', 'manager')
  @Get('restock')
  getRestock(
    @Query(new ZodValidationPipe(refreshQuerySchema))
    query: { refresh?: boolean },
  ) {
    return this.adminAiService.getRestockForecast(Boolean(query.refresh));
  }

  @RequireAdminRoles('owner', 'manager')
  @Post('product-copy')
  @HttpCode(200)
  generateProductCopy(
    @Body(new ZodValidationPipe(productCopyRequestSchema))
    body: ProductCopyRequestDto,
  ) {
    return this.adminAiService.generateProductCopy(body);
  }

  @RequireAdminRoles('owner', 'manager')
  @Post('chat')
  @HttpCode(200)
  async chat(
    @Body(new ZodValidationPipe(adminAiChatSchema)) body: AdminAiChatDto,
    @Res() res: Response,
  ) {
    await this.adminAiService.streamCopilotChat(body, res);
  }
}
