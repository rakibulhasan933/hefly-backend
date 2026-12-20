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
import { z } from 'zod';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { RequireUserType } from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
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

@RequireUserType('customer')
@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  getCart(@CurrentUser() user: AuthenticatedUser) {
    return this.cartService.getCustomerCart(user.id);
  }

  @Post('items')
  addItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(addCartItemSchema)) body: AddCartItemDto,
  ) {
    return this.cartService.addItem(user.id, body);
  }

  @Patch('items/:variantId')
  updateItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('variantId', new ZodValidationPipe(uuidSchema)) variantId: string,
    @Body(new ZodValidationPipe(updateCartItemSchema)) body: UpdateCartItemDto,
  ) {
    return this.cartService.updateItem(user.id, variantId, body);
  }

  @Delete('items/:variantId')
  removeItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('variantId', new ZodValidationPipe(uuidSchema)) variantId: string,
  ) {
    return this.cartService.removeItem(user.id, variantId);
  }

  @Delete()
  clearCart(@CurrentUser() user: AuthenticatedUser) {
    return this.cartService.clearCart(user.id);
  }

  @Post('merge')
  @HttpCode(200)
  mergeCart(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(mergeCartSchema)) body: MergeCartDto,
  ) {
    return this.cartService.mergeGuestCart(user.id, body);
  }
}
