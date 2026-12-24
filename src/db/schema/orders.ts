import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { adminUsers, customers } from './auth.js';
import { productVariants, products } from './catalog.js';
import {
  couponTypeEnum,
  deliveryZoneEnum,
  exchangeNoteStatusEnum,
  orderActorEnum,
  orderSourceEnum,
  orderStatusEnum,
  paymentMethodEnum,
  paymentStatusEnum,
  purchaseOrderStatusEnum,
  refundVoucherMethodEnum,
  refundVoucherStatusEnum,
  returnTypeEnum,
} from './enums.js';

export type CampaignSource = {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  fbclid?: string;
  gclid?: string;
  referrer?: string;
};

export type ShippingSnapshot = {
  recipientName: string;
  phone: string;
  addressLine: string;
  area: string;
  district: string;
  zone: 'inside_dhaka' | 'outside_dhaka';
};

export const orderNumberSeq = pgSequence('order_number_seq', {
  startWith: 10001,
  increment: 1,
});

export const coupons = pgTable(
  'coupons',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(),
    type: couponTypeEnum('type').notNull(),
    /** Percent integer (0-100) or fixed discount in paisa */
    value: integer('value').notNull(),
    minSubtotal: integer('min_subtotal').notNull().default(0),
    maxDiscount: integer('max_discount'),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    usageLimit: integer('usage_limit'),
    perCustomerLimit: integer('per_customer_limit'),
    usedCount: integer('used_count').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('coupons_active_idx').on(t.isActive, t.endsAt)],
).enableRLS();

export const carts = pgTable(
  'carts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id').references(() => customers.id, {
      onDelete: 'cascade',
    }),
    guestToken: text('guest_token').unique(),
    leadName: text('lead_name'),
    leadEmail: text('lead_email'),
    leadPhone: text('lead_phone'),
    marketingConsent: boolean('marketing_consent').notNull().default(true),
    convertedOrderId: uuid('converted_order_id'),
    campaignSource: jsonb('campaign_source').$type<CampaignSource | null>(),
    /** Phase 2 abandoned-cart hook */
    abandonedNotifiedAt: timestamp('abandoned_notified_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('carts_customer_idx').on(t.customerId)],
).enableRLS();

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    qty: integer('qty').notNull(),
    /** Price snapshot in integer paisa */
    priceSnapshot: integer('price_snapshot').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('cart_items_cart_variant_uidx').on(t.cartId, t.variantId),
  ],
).enableRLS();

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderNumber: text('order_number')
      .notNull()
      .unique()
      .default(sql`'HF-' || nextval('order_number_seq')::text`),
    customerId: uuid('customer_id').references(() => customers.id, {
      onDelete: 'set null',
    }),
    status: orderStatusEnum('status').notNull().default('pending'),
    /** All money amounts stored in integer paisa */
    subtotal: integer('subtotal').notNull(),
    deliveryCharge: integer('delivery_charge').notNull(),
    discountTotal: integer('discount_total').notNull().default(0),
    grandTotal: integer('grand_total').notNull(),
    paymentMethod: paymentMethodEnum('payment_method').notNull().default('cod'),
    paymentStatus: paymentStatusEnum('payment_status')
      .notNull()
      .default('unpaid'),
    bkashTxnId: text('bkash_txn_id'),
    deliveryZone: deliveryZoneEnum('delivery_zone').notNull(),
    shippingSnapshot: jsonb('shipping_snapshot')
      .$type<ShippingSnapshot>()
      .notNull(),
    couponId: uuid('coupon_id').references(() => coupons.id, {
      onDelete: 'set null',
    }),
    orderSource: orderSourceEnum('order_source').notNull().default('website'),
    idempotencyKey: text('idempotency_key').unique(),
    campaignSource: jsonb('campaign_source').$type<CampaignSource | null>(),
    courierProvider: text('courier_provider'),
    courierName: text('courier_name'),
    courierMode: text('courier_mode'),
    consignmentId: text('consignment_id'),
    trackingCode: text('tracking_code'),
    courierTrackingCode: text('courier_tracking_code'),
    courierNote: text('courier_note'),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    codAmount: integer('cod_amount').notNull().default(0),
    confirmationCalledAt: timestamp('confirmation_called_at', {
      withTimezone: true,
    }),
    confirmationCalledBy: uuid('confirmation_called_by').references(
      () => adminUsers.id,
      { onDelete: 'set null' },
    ),
    confirmationNote: text('confirmation_note'),
    phoneNormalized: text('phone_normalized').notNull(),
    ipHash: text('ip_hash'),
    riskScore: integer('risk_score').notNull().default(0),
    riskFlags: jsonb('risk_flags').$type<string[]>().notNull().default([]),
    needsReview: boolean('needs_review').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('orders_phone_normalized_idx').on(t.phoneNormalized),
    index('orders_status_created_idx').on(t.status, t.createdAt),
    index('orders_customer_created_idx').on(t.customerId, t.createdAt),
    index('orders_needs_review_idx').on(t.needsReview, t.status),
    index('orders_expires_at_idx').on(t.expiresAt),
  ],
).enableRLS();

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    nameSnapshot: text('name_snapshot').notNull(),
    size: text('size').notNull(),
    colour: text('colour').notNull(),
    unitPrice: integer('unit_price').notNull(),
    qty: integer('qty').notNull(),
    lineTotal: integer('line_total').notNull(),
    imageUrlSnapshot: text('image_url_snapshot'),
  },
  (t) => [index('order_items_order_idx').on(t.orderId)],
).enableRLS();

export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: orderStatusEnum('from_status'),
    toStatus: orderStatusEnum('to_status').notNull(),
    actor: orderActorEnum('actor').notNull(),
    actorId: uuid('actor_id'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('order_status_history_order_idx').on(t.orderId, t.createdAt)],
).enableRLS();

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    method: paymentMethodEnum('method').notNull(),
    amount: integer('amount').notNull(),
    status: paymentStatusEnum('status').notNull(),
    providerRef: text('provider_ref'),
    verifiedBy: uuid('verified_by').references(() => adminUsers.id, {
      onDelete: 'set null',
    }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    rawPayload: jsonb('raw_payload').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('payments_order_idx').on(t.orderId),
    uniqueIndex('payments_method_provider_ref_uidx')
      .on(t.method, t.providerRef)
      .where(sql`${t.providerRef} is not null`),
  ],
).enableRLS();

export type ExchangeNoteItemPayload = {
  sku?: string | null;
  productName: string;
  variantLabel: string;
  qty: number;
  unitPrice: number;
};

export type PurchaseOrderItemPayload = {
  variantId?: string | null;
  sku: string;
  productName: string;
  variantLabel: string;
  size: string;
  qty: number;
  unitCost: number;
  lineTotal: number;
};

export const exchangeNoteSeq = pgSequence('exchange_note_seq', {
  startWith: 1001,
  increment: 1,
});

export const refundVoucherSeq = pgSequence('refund_voucher_seq', {
  startWith: 1001,
  increment: 1,
});

export const purchaseOrderSeq = pgSequence('purchase_order_seq', {
  startWith: 1001,
  increment: 1,
});

export const exchangeNotes = pgTable(
  'exchange_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    noteNumber: text('note_number')
      .notNull()
      .unique()
      .default(
        sql`'EX-' || to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY') || '-' || lpad(nextval('exchange_note_seq')::text, 4, '0')`,
      ),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    type: returnTypeEnum('type').notNull().default('exchange'),
    reason: text('reason').notNull(),
    returnedItems: jsonb('returned_items')
      .$type<ExchangeNoteItemPayload[]>()
      .notNull(),
    replacementItems: jsonb('replacement_items')
      .$type<ExchangeNoteItemPayload[]>()
      .notNull()
      .default([]),
    extraDeliveryFee: integer('extra_delivery_fee').notNull().default(0),
    adjustmentAmount: integer('adjustment_amount').notNull().default(0),
    netDifference: integer('net_difference').notNull().default(0),
    status: exchangeNoteStatusEnum('status').notNull().default('open'),
    note: text('note'),
    createdBy: uuid('created_by').references(() => adminUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('exchange_notes_order_idx').on(t.orderId, t.createdAt)],
).enableRLS();

export const refundVouchers = pgTable(
  'refund_vouchers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    voucherNumber: text('voucher_number')
      .notNull()
      .unique()
      .default(
        sql`'RV-' || to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY') || '-' || lpad(nextval('refund_voucher_seq')::text, 4, '0')`,
      ),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    method: refundVoucherMethodEnum('method').notNull(),
    accountRef: text('account_ref').notNull(),
    transactionId: text('transaction_id'),
    amount: integer('amount').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    issuedBy: uuid('issued_by').references(() => adminUsers.id, {
      onDelete: 'set null',
    }),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    status: refundVoucherStatusEnum('status').notNull().default('issued'),
  },
  (t) => [
    index('refund_vouchers_order_idx').on(t.orderId, t.issuedAt),
    index('refund_vouchers_issued_at_idx').on(t.issuedAt),
  ],
).enableRLS();

export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    poNumber: text('po_number')
      .notNull()
      .unique()
      .default(
        sql`'PO-' || to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY') || '-' || lpad(nextval('purchase_order_seq')::text, 4, '0')`,
      ),
    supplierName: text('supplier_name').notNull(),
    supplierPhone: text('supplier_phone'),
    supplierAddress: text('supplier_address'),
    expectedDate: timestamp('expected_date', { withTimezone: true }),
    items: jsonb('items').$type<PurchaseOrderItemPayload[]>().notNull(),
    subtotal: integer('subtotal').notNull().default(0),
    shippingCost: integer('shipping_cost').notNull().default(0),
    grandTotal: integer('grand_total').notNull().default(0),
    terms: text('terms'),
    note: text('note'),
    status: purchaseOrderStatusEnum('status').notNull().default('draft'),
    createdBy: uuid('created_by').references(() => adminUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('purchase_orders_status_created_idx').on(t.status, t.createdAt)],
).enableRLS();
