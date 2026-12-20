import { sql } from 'drizzle-orm';
import {
  AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { adminUsers, customers } from './auth.js';
import { productStatusEnum, stockMovementReasonEnum } from './enums.js';

export type SizeChartRow = {
  size: string;
  chest?: string;
  length?: string;
  shoulder?: string;
  waist?: string;
};

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    imageUrl: text('image_url'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, {
      onDelete: 'set null',
    }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('categories_sort_active_idx').on(t.isActive, t.sortOrder),
    index('categories_deleted_at_idx').on(t.deletedAt),
  ],
).enableRLS();

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    description: text('description').notNull().default(''),
    fabricGsm: text('fabric_gsm'),
    /** Base price stored in integer paisa (৳1 = 100 paisa) */
    basePrice: integer('base_price').notNull(),
    /** Optional compare-at price in integer paisa */
    compareAtPrice: integer('compare_at_price'),
    status: productStatusEnum('status').notNull().default('draft'),
    isNewArrival: boolean('is_new_arrival').notNull().default(false),
    isBestSeller: boolean('is_best_seller').notNull().default(false),
    isHotDeal: boolean('is_hot_deal').notNull().default(false),
    hotDealEndsAt: timestamp('hot_deal_ends_at', { withTimezone: true }),
    sizeChart: jsonb('size_chart').$type<SizeChartRow[] | null>(),
    seoTitle: text('seo_title'),
    seoDescription: text('seo_description'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('products_category_status_idx').on(t.categoryId, t.status),
    index('products_status_created_idx').on(t.status, t.createdAt),
    index('products_name_trgm_idx').using(
      'gin',
      sql`${t.name} gin_trgm_ops`,
    ),
    index('products_deleted_at_idx').on(t.deletedAt),
  ],
).enableRLS();

export const productImages = pgTable(
  'product_images',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    alt: text('alt').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('product_images_product_sort_idx').on(t.productId, t.sortOrder)],
).enableRLS();

export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    size: text('size').notNull(),
    colour: text('colour').notNull(),
    colourHex: text('colour_hex'),
    sku: text('sku').notNull().unique(),
    /** Optional variant price override in integer paisa */
    priceOverride: integer('price_override'),
    stockQty: integer('stock_qty').notNull().default(0),
    lowStockThreshold: integer('low_stock_threshold').notNull().default(5),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('product_variants_product_size_colour_uidx').on(
      t.productId,
      t.size,
      t.colour,
    ),
    index('product_variants_stock_idx').on(t.stockQty, t.lowStockThreshold),
  ],
).enableRLS();

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    delta: integer('delta').notNull(),
    reason: stockMovementReasonEnum('reason').notNull(),
    refId: text('ref_id'),
    adminId: uuid('admin_id').references(() => adminUsers.id, {
      onDelete: 'set null',
    }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('stock_movements_variant_created_idx').on(t.variantId, t.createdAt),
  ],
).enableRLS();

export const wishlists = pgTable(
  'wishlists',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('wishlists_customer_product_uidx').on(
      t.customerId,
      t.productId,
    ),
  ],
).enableRLS();
