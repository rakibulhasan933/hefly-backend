import { Body, Controller, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { Public } from '../common/decorators/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  courierWebhookBodySchema,
  type CourierWebhookBodyDto,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

@Public()
@Controller('webhooks/courier')
export class CourierWebhookController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post(':provider')
  @HttpCode(200)
  handleWebhook(
    @Param('provider') provider: string,
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodValidationPipe(courierWebhookBodySchema))
    body: CourierWebhookBodyDto,
  ) {
    return this.ordersService.handleCourierWebhook(provider, authorization, body);
  }
}
