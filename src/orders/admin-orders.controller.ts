import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { AbuseService } from '../abuse/abuse.service.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  adminOrdersQuerySchema,
  assignCourierSchema,
  confirmCallSchema,
  createExchangeNoteSchema,
  createManualOrderSchema,
  createRefundVoucherSchema,
  markFakeSchema,
  pickListOrdersSchema,
  printBatchOrdersSchema,
  updateOrderStatusSchema,
  verifyBkashSchema,
  type AdminOrdersQueryDto,
  type AssignCourierDto,
  type ConfirmCallDto,
  type CreateExchangeNoteDto,
  type CreateManualOrderDto,
  type CreateRefundVoucherDto,
  type MarkFakeDto,
  type PickListOrdersDto,
  type PrintBatchOrdersDto,
  type UpdateOrderStatusDto,
  type VerifyBkashDto,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

const uuidSchema = z.string().uuid();

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager', 'staff')
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly abuseService: AbuseService,
  ) {}

  @Get()
  listOrders(
    @Query(new ZodValidationPipe(adminOrdersQuerySchema))
    query: AdminOrdersQueryDto,
  ) {
    return this.ordersService.listAdminOrders(query);
  }

  @Post('expire-pending')
  @HttpCode(200)
  expirePending() {
    return this.abuseService.expireUnconfirmedOrders();
  }

  @Post('print-batch')
  @HttpCode(200)
  printBatch(
    @Body(new ZodValidationPipe(printBatchOrdersSchema))
    body: PrintBatchOrdersDto,
  ) {
    return this.ordersService.getOrdersPrintBatch(body);
  }

  @Post('pick-list')
  @HttpCode(200)
  pickList(
    @Body(new ZodValidationPipe(pickListOrdersSchema))
    body: PickListOrdersDto,
  ) {
    return this.ordersService.getOrdersPickList(body);
  }

  @Post('manual')
  createManualOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createManualOrderSchema))
    body: CreateManualOrderDto,
  ) {
    return this.ordersService.createManualOrder(body, user.id);
  }

  @Get(':id')
  getOrder(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.ordersService.getAdminOrderById(id);
  }

  @Post(':id/confirm-call')
  @HttpCode(200)
  confirmCall(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(confirmCallSchema)) body: ConfirmCallDto,
  ) {
    return this.ordersService.logConfirmationCall(id, body, user.id);
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateOrderStatusSchema))
    body: UpdateOrderStatusDto,
  ) {
    return this.ordersService.updateOrderStatus(id, body, user.id);
  }

  @Post(':id/verify-bkash')
  @HttpCode(200)
  verifyBkash(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(verifyBkashSchema)) body: VerifyBkashDto,
  ) {
    return this.ordersService.verifyBkashPayment(id, body, user.id);
  }

  @Post(':id/mark-fake')
  @HttpCode(200)
  markFake(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(markFakeSchema)) body: MarkFakeDto,
  ) {
    return this.ordersService.markOrderAsFake(id, body, user.id);
  }

  @Post(':id/book-courier')
  @HttpCode(200)
  bookCourier(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ordersService.bookCourier(id, user.id);
  }

  @Patch(':id/courier')
  @HttpCode(200)
  assignCourier(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(assignCourierSchema)) body: AssignCourierDto,
  ) {
    return this.ordersService.assignCourier(id, body, user.id);
  }

  @Get(':id/exchanges')
  listExchanges(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.ordersService.listOrderExchanges(id);
  }

  @Post(':id/exchanges')
  createExchange(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createExchangeNoteSchema))
    body: CreateExchangeNoteDto,
  ) {
    return this.ordersService.createExchangeNote(id, body, user.id);
  }

  @Get(':id/refund-vouchers')
  listRefundVouchers(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    return this.ordersService.listOrderRefundVouchers(id);
  }

  @Post(':id/refund-vouchers')
  createRefundVoucher(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createRefundVoucherSchema))
    body: CreateRefundVoucherDto,
  ) {
    return this.ordersService.createRefundVoucher(id, body, user.id);
  }
}
