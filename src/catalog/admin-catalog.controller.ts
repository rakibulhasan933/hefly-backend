import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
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
  adjustInventorySchema,
  adminInventoryQuerySchema,
  adminProductsQuerySchema,
  createCategorySchema,
  createProductSchema,
  createVariantSchema,
  replaceProductImagesSchema,
  updateCategorySchema,
  updateProductSchema,
  updateVariantSchema,
  type AdjustInventoryDto,
  type AdminInventoryQueryDto,
  type AdminProductsQueryDto,
  type CreateCategoryDto,
  type CreateProductDto,
  type CreateVariantDto,
  type ReplaceProductImagesDto,
  type UpdateCategoryDto,
  type UpdateProductDto,
  type UpdateVariantDto,
} from './catalog.schemas.js';
import { CatalogService } from './catalog.service.js';

const uuidSchema = z.string().uuid();

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager')
@Controller('admin')
export class AdminCatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get('categories')
  listCategories() {
    return this.catalogService.listAdminCategories();
  }

  @Post('categories')
  createCategory(
    @Body(new ZodValidationPipe(createCategorySchema)) body: CreateCategoryDto,
  ) {
    return this.catalogService.createCategory(body);
  }

  @Patch('categories/:id')
  updateCategory(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateCategorySchema)) body: UpdateCategoryDto,
  ) {
    return this.catalogService.updateCategory(id, body);
  }

  @Delete('categories/:id')
  deleteCategory(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.catalogService.deleteCategory(id);
  }

  @Get('products')
  listProducts(
    @Query(new ZodValidationPipe(adminProductsQuerySchema))
    query: AdminProductsQueryDto,
  ) {
    return this.catalogService.listAdminProducts(query);
  }

  @Get('products/:id')
  getProduct(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.catalogService.getAdminProductById(id);
  }

  @Post('products')
  createProduct(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createProductSchema)) body: CreateProductDto,
  ) {
    return this.catalogService.createProduct(body, user.id);
  }

  @Patch('products/:id')
  updateProduct(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateProductSchema)) body: UpdateProductDto,
  ) {
    return this.catalogService.updateProduct(id, body);
  }

  @Delete('products/:id')
  deleteProduct(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.catalogService.deleteProduct(id);
  }

  @Put('products/:id/images')
  replaceImages(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(replaceProductImagesSchema))
    body: ReplaceProductImagesDto,
  ) {
    return this.catalogService.replaceProductImages(id, body);
  }

  @Post('products/:id/variants')
  createVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(createVariantSchema)) body: CreateVariantDto,
  ) {
    return this.catalogService.createVariant(id, body, user.id);
  }

  @Patch('variants/:variantId')
  updateVariant(
    @Param('variantId', new ZodValidationPipe(uuidSchema)) variantId: string,
    @Body(new ZodValidationPipe(updateVariantSchema)) body: UpdateVariantDto,
  ) {
    return this.catalogService.updateVariant(variantId, body);
  }

  @Get('inventory')
  listInventory(
    @Query(new ZodValidationPipe(adminInventoryQuerySchema))
    query: AdminInventoryQueryDto,
  ) {
    return this.catalogService.listAdminInventory(query);
  }

  @Post('inventory/adjust')
  adjustInventory(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(adjustInventorySchema)) body: AdjustInventoryDto,
  ) {
    return this.catalogService.adjustInventory(body, user.id);
  }
}
