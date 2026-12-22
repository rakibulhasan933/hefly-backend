import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import { z } from 'zod';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  createCouponSchema,
  updateCouponSchema,
  validateCouponSchema,
  type CreateCouponDto,
  type UpdateCouponDto,
  type ValidateCouponDto,
} from './coupons.schemas.js';
import { CouponsService } from './coupons.service.js';

const uuidSchema = z.string().uuid();
const listCouponsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

@Controller()
export class CouponsController {
  constructor(private readonly couponsService: CouponsService) {}

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('coupons/validate')
  @HttpCode(200)
  validateCoupon(
    @Body(new ZodValidationPipe(validateCouponSchema)) body: ValidateCouponDto,
  ) {
    return this.couponsService.evaluateCoupon(body);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/coupons')
  listAdminCoupons(
    @Query(new ZodValidationPipe(listCouponsQuerySchema))
    query: z.infer<typeof listCouponsQuerySchema>,
  ) {
    return this.couponsService.listAdminCoupons(query.page, query.limit);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Post('admin/coupons')
  createCoupon(
    @Body(new ZodValidationPipe(createCouponSchema)) body: CreateCouponDto,
  ) {
    return this.couponsService.createCoupon(body);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Patch('admin/coupons/:id')
  updateCoupon(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateCouponSchema)) body: UpdateCouponDto,
  ) {
    return this.couponsService.updateCoupon(id, body);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Delete('admin/coupons/:id')
  deleteCoupon(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.couponsService.deleteCoupon(id);
  }
}
