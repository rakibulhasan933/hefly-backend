import {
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
import { products } from './catalog.js';
import {
  homepageSectionKeyEnum,
  returnStatusEnum,
  returnTypeEnum,
  reviewSourceEnum,
  reviewStatusEnum,
} from './enums.js';
import { carts, orders } from './orders.js';

export type ReturnItemPayload = {
  orderItemId: string;
  variantId: string;
  qty: number;
  desiredSize?: string;
  desiredColour?: string;
};

export const reviews = pgTable(
  'reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, {
      onDelete: 'set null',
    }),
    orderId: uuid('order_id').references(() => orders.id, {
      onDelete: 'set null',
    }),
    reviewerName: text('reviewer_name').notNull(),
    rating: integer('rating').notNull(),
    text: text('text').notNull(),
    source: reviewSourceEnum('source').notNull().default('website'),
    customerCity: text('customer_city'),
    imageUrls: jsonb('image_urls').$type<string[]>().notNull().default([]),
    isPinned: boolean('is_pinned').notNull().default(false),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    status: reviewStatusEnum('status').notNull().default('pending'),
    isVerifiedPurchase: boolean('is_verified_purchase')
      .notNull()
      .default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('reviews_product_status_idx').on(t.productId, t.status, t.createdAt),
    index('reviews_status_created_idx').on(t.status, t.createdAt),
    index('reviews_pinned_idx').on(t.isPinned, t.status, t.reviewedAt),
  ],
).enableRLS();

export const returnRequests = pgTable(
  'return_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    type: returnTypeEnum('type').notNull(),
    reason: text('reason').notNull(),
    items: jsonb('items').$type<ReturnItemPayload[]>().notNull(),
    status: returnStatusEnum('status').notNull().default('requested'),
    adminNote: text('admin_note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('return_requests_order_idx').on(t.orderId),
    index('return_requests_customer_idx').on(t.customerId, t.createdAt),
  ],
).enableRLS();

export const banners = pgTable(
  'banners',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    desktopImageUrl: text('desktop_image_url').notNull(),
    mobileImageUrl: text('mobile_image_url').notNull(),
    linkUrl: text('link_url').notNull(),
    ctaLabel: text('cta_label'),
    pricePaisa: integer('price_paisa'),
    compareAtPricePaisa: integer('compare_at_price_paisa'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('banners_active_sort_idx').on(t.isActive, t.sortOrder)],
).enableRLS();

export const homepageSections = pgTable(
  'homepage_sections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    key: homepageSectionKeyEnum('key').notNull().unique(),
    sortOrder: integer('sort_order').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    config: jsonb('config')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('homepage_sections_sort_idx').on(t.sortOrder)],
).enableRLS();

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedBy: uuid('updated_by').references(() => adminUsers.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
}).enableRLS();

/** Phase 2 hook: Meta CAPI / GA4 deduplication + abandoned-cart event log */
export const campaignEvents = pgTable(
  'campaign_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventName: text('event_name').notNull(),
    eventId: text('event_id').notNull(),
    orderId: uuid('order_id').references(() => orders.id, {
      onDelete: 'set null',
    }),
    cartId: uuid('cart_id').references(() => carts.id, {
      onDelete: 'set null',
    }),
    channel: text('channel').notNull(),
    payload: jsonb('payload')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('campaign_events_channel_event_uidx').on(t.channel, t.eventId),
  ],
).enableRLS();

export const notificationLog = pgTable(
  'notification_log',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    channel: text('channel').notNull(),
    template: text('template').notNull(),
    recipient: text('recipient').notNull(),
    payload: jsonb('payload')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text('status').notNull().default('queued'),
    errorMessage: text('error_message'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('notification_log_channel_created_idx').on(t.channel, t.createdAt),
  ],
).enableRLS();
