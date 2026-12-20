import { z } from 'zod';
import {
  PRODUCT_STATUSES,
  SHOP_SORT_OPTIONS,
} from '../common/contracts.js';

export const publicProductsQuerySchema = z.object({
  category: z.string().trim().max(120).optional(),
  size: z.string().trim().max(32).optional(),
  colour: z.string().trim().max(64).optional(),
  inStock: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  sort: z.enum(SHOP_SORT_OPTIONS).default('newest'),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(20),
});
export type PublicProductsQueryDto = z.infer<typeof publicProductsQuerySchema>;

export const searchSuggestQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  category: z.string().trim().max(120).optional(),
  inStock: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(12).default(8),
});
export type SearchSuggestQueryDto = z.infer<typeof searchSuggestQuerySchema>;

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: z.string().trim().min(1).max(120).optional(),
  imageUrl: z.string().trim().max(500).nullable().optional(),
  sortOrder: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
  parentId: z.string().uuid().nullable().optional(),
});
export type CreateCategoryDto = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = createCategorySchema.partial();
export type UpdateCategoryDto = z.infer<typeof updateCategorySchema>;

export const sizeChartRowSchema = z.object({
  size: z.string().trim().min(1).max(20),
  chest: z.string().trim().max(30).optional(),
  length: z.string().trim().max(30).optional(),
  shoulder: z.string().trim().max(30).optional(),
  waist: z.string().trim().max(30).optional(),
});

export const productImageInputSchema = z.object({
  url: z.string().trim().min(1).max(500),
  alt: z.string().trim().max(200).default(''),
  sortOrder: z.number().int().min(0).default(0),
  isPrimary: z.boolean().default(false),
});

export const createVariantSchema = z.object({
  size: z.string().trim().min(1).max(32),
  colour: z.string().trim().min(1).max(64),
  colourHex: z.string().trim().max(16).nullable().optional(),
  sku: z.string().trim().min(1).max(80),
  priceOverride: z.number().int().positive().nullable().optional(),
  stockQty: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(5),
});
export type CreateVariantDto = z.infer<typeof createVariantSchema>;

export const updateVariantSchema = createVariantSchema.partial();
export type UpdateVariantDto = z.infer<typeof updateVariantSchema>;

export const createProductSchema = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().min(1).max(180).optional(),
  categoryId: z.string().uuid(),
  description: z.string().trim().max(4000).default(''),
  fabricGsm: z.string().trim().max(120).nullable().optional(),
  basePrice: z.number().int().positive(),
  compareAtPrice: z.number().int().positive().nullable().optional(),
  status: z.enum(PRODUCT_STATUSES).default('draft'),
  isNewArrival: z.boolean().default(false),
  isBestSeller: z.boolean().default(false),
  isHotDeal: z.boolean().default(false),
  hotDealEndsAt: z.string().datetime().nullable().optional(),
  sizeChart: z.array(sizeChartRowSchema).nullable().optional(),
  seoTitle: z.string().trim().max(160).nullable().optional(),
  seoDescription: z.string().trim().max(320).nullable().optional(),
  images: z.array(productImageInputSchema).optional(),
  variants: z.array(createVariantSchema).optional(),
});
export type CreateProductDto = z.infer<typeof createProductSchema>;

export const updateProductSchema = createProductSchema
  .omit({ images: true, variants: true })
  .partial();
export type UpdateProductDto = z.infer<typeof updateProductSchema>;

export const replaceProductImagesSchema = z.object({
  images: z.array(productImageInputSchema),
});
export type ReplaceProductImagesDto = z.infer<typeof replaceProductImagesSchema>;

export const adminProductsQuerySchema = z.object({
  status: z.enum(PRODUCT_STATUSES).optional(),
  categoryId: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type AdminProductsQueryDto = z.infer<typeof adminProductsQuerySchema>;

export const adminInventoryQuerySchema = z.object({
  lowStock: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type AdminInventoryQueryDto = z.infer<typeof adminInventoryQuerySchema>;

export const adjustInventorySchema = z.object({
  variantId: z.string().uuid(),
  delta: z.number().int().refine((n) => n !== 0, 'delta cannot be 0'),
  reason: z.enum(['adjust', 'import']).default('adjust'),
  note: z.string().trim().max(240).optional(),
});
export type AdjustInventoryDto = z.infer<typeof adjustInventorySchema>;
