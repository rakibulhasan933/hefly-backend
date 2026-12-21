import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import { z } from 'zod';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { OptionalAuth } from '../common/decorators/optional-auth.decorator.js';
import { RequireUserType } from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  cartLeadCaptureSchema,
  type CartLeadCaptureDto,
} from '../marketing/marketing.schemas.js';
import { MarketingService } from '../marketing/marketing.service.js';
import {
  addCartItemSchema,
  mergeCartSchema,
  updateCartItemSchema,
  type AddCartItemDto,
  type MergeCartDto,
  type UpdateCartItemDto,
} from './cart.schemas.js';
import { CartService } from './cart.service.js';

const uuidSchema = z.string().uuid();

@Controller('cart')
export class CartController {
  constructor(
    private readonly cartService: CartService,
    private readonly marketingService: MarketingService,
  ) {}

  @OptionalAuth()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Post('capture-lead')
  @HttpCode(200)
  captureLead(
    @Body(new ZodValidationPipe(cartLeadCaptureSchema))
    body: CartLeadCaptureDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const customerId = user?.type === 'customer' ? user.id : undefined;
    return this.marketingService.captureCartLead(body, customerId);
  }

  @RequireUserType('customer')
  @Get()
  getCart(@CurrentUser() user: AuthenticatedUser) {
    return this.cartService.getCustomerCart(user.id);
  }

  @RequireUserType('customer')
  @Post('items')
  addItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(addCartItemSchema)) body: AddCartItemDto,
  ) {
    return this.cartService.addItem(user.id, body);
  }

  @RequireUserType('customer')
  @Patch('items/:variantId')
  updateItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('variantId', new ZodValidationPipe(uuidSchema)) variantId: string,
    @Body(new ZodValidationPipe(updateCartItemSchema)) body: UpdateCartItemDto,
  ) {
    return this.cartService.updateItem(user.id, variantId, body);
  }

  @RequireUserType('customer')
  @Delete('items/:variantId')
  removeItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('variantId', new ZodValidationPipe(uuidSchema)) variantId: string,
  ) {
    return this.cartService.removeItem(user.id, variantId);
  }

  @RequireUserType('customer')
  @Delete()
  clearCart(@CurrentUser() user: AuthenticatedUser) {
    return this.cartService.clearCart(user.id);
  }

  @RequireUserType('customer')
  @Post('merge')
  @HttpCode(200)
  mergeCart(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(mergeCartSchema)) body: MergeCartDto,
  ) {
    return this.cartService.mergeGuestCart(user.id, body);
  }
}
