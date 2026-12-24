import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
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
  addWishlistSchema,
  adminAddressIdParamSchema,
  adminCreateCustomerAddressSchema,
  adminCustomersQuerySchema,
  adminUpdateCustomerAddressSchema,
  createAddressSchema,
  createReturnRequestSchema,
  customerKeyParamSchema,
  paginationQuerySchema,
  updateAddressSchema,
  updateProfileSchema,
  type AddWishlistDto,
  type AdminCreateCustomerAddressDto,
  type AdminCustomersQueryDto,
  type AdminUpdateCustomerAddressDto,
  type CreateAddressDto,
  type CreateReturnRequestDto,
  type PaginationQueryDto,
  type UpdateAddressDto,
  type UpdateProfileDto,
} from './customers.schemas.js';
import { CustomersService } from './customers.service.js';

const uuidSchema = z.string().uuid();

@RequireUserType('customer')
@Controller('account')
export class AccountController {
  constructor(private readonly customersService: CustomersService) {}

  @Get('profile')
  getProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.customersService.getProfile(user.id);
  }

  @Patch('profile')
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateProfileSchema)) body: UpdateProfileDto,
  ) {
    return this.customersService.updateProfile(user.id, body);
  }

  @Get('addresses')
  listAddresses(@CurrentUser() user: AuthenticatedUser) {
    return this.customersService.listAddresses(user.id);
  }

  @Post('addresses')
  createAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createAddressSchema)) body: CreateAddressDto,
  ) {
    return this.customersService.createAddress(user.id, body);
  }

  @Patch('addresses/:id')
  updateAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateAddressSchema)) body: UpdateAddressDto,
  ) {
    return this.customersService.updateAddress(user.id, id, body);
  }

  @Delete('addresses/:id')
  deleteAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    return this.customersService.deleteAddress(user.id, id);
  }

  @Get('orders')
  listOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema))
    query: PaginationQueryDto,
  ) {
    return this.customersService.listOrders(user.id, query);
  }

  @Get('orders/:id')
  getOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    return this.customersService.getOrderDetail(user.id, id);
  }

  @Post('orders/:id/reorder')
  reorder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    return this.customersService.reorder(user.id, id);
  }

  @Get('wishlist')
  listWishlist(@CurrentUser() user: AuthenticatedUser) {
    return this.customersService.listWishlist(user.id);
  }

  @Post('wishlist')
  addWishlist(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(addWishlistSchema)) body: AddWishlistDto,
  ) {
    return this.customersService.addToWishlist(user.id, body);
  }

  @Delete('wishlist/:productId')
  removeWishlist(
    @CurrentUser() user: AuthenticatedUser,
    @Param('productId', new ZodValidationPipe(uuidSchema)) productId: string,
  ) {
    return this.customersService.removeFromWishlist(user.id, productId);
  }

  @Get('returns')
  listReturns(@CurrentUser() user: AuthenticatedUser) {
    return this.customersService.listCustomerReturns(user.id);
  }

  @Post('returns')
  createReturn(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createReturnRequestSchema))
    body: CreateReturnRequestDto,
  ) {
    return this.customersService.createReturnRequest(user.id, body);
  }
}

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager')
@Controller('admin/customers')
export class AdminCustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(adminCustomersQuerySchema))
    query: AdminCustomersQueryDto,
  ) {
    return this.customersService.listAdminCustomers(query);
  }

  @Get(':id')
  getOne(
    @Param('id', new ZodValidationPipe(customerKeyParamSchema)) id: string,
  ) {
    return this.customersService.getAdminCustomerById(id);
  }

  @Post(':customerKey/addresses')
  addAddress(
    @Param('customerKey', new ZodValidationPipe(customerKeyParamSchema))
    customerKey: string,
    @Body(new ZodValidationPipe(adminCreateCustomerAddressSchema))
    body: AdminCreateCustomerAddressDto,
  ) {
    return this.customersService.createAdminCustomerAddress(customerKey, body);
  }

  @Patch(':customerKey/addresses/:addressId')
  updateAddress(
    @Param('customerKey', new ZodValidationPipe(customerKeyParamSchema))
    customerKey: string,
    @Param('addressId', new ZodValidationPipe(adminAddressIdParamSchema))
    addressId: string,
    @Body(new ZodValidationPipe(adminUpdateCustomerAddressSchema))
    body: AdminUpdateCustomerAddressDto,
  ) {
    return this.customersService.updateAdminCustomerAddress(
      customerKey,
      addressId,
      body,
    );
  }

  @Delete(':customerKey/addresses/:addressId')
  deleteAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('customerKey', new ZodValidationPipe(customerKeyParamSchema))
    customerKey: string,
    @Param('addressId', new ZodValidationPipe(adminAddressIdParamSchema))
    addressId: string,
  ) {
    return this.customersService.deleteAdminCustomerAddress(
      customerKey,
      addressId,
      user.id,
    );
  }
}
