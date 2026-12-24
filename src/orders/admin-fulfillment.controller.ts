import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  listRefundVouchersQuerySchema,
  updateExchangeNoteSchema,
  type ListRefundVouchersQueryDto,
  type UpdateExchangeNoteDto,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

const uuidSchema = z.string().uuid();

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager', 'staff')
@Controller('admin')
export class AdminFulfillmentController {
  constructor(private readonly ordersService: OrdersService) {}

  @Patch('exchanges/:id')
  updateExchangeNote(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateExchangeNoteSchema))
    body: UpdateExchangeNoteDto,
  ) {
    return this.ordersService.updateExchangeNote(id, body);
  }

  @Get('refund-vouchers')
  listAllRefundVouchers(
    @Query(new ZodValidationPipe(listRefundVouchersQuerySchema))
    query: ListRefundVouchersQueryDto,
  ) {
    return this.ordersService.listAllRefundVouchers(query);
  }
}
