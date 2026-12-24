import { pgEnum } from 'drizzle-orm/pg-core';

export const adminRoleEnum = pgEnum('admin_role', ['owner', 'manager', 'staff']);

export const deliveryZoneEnum = pgEnum('delivery_zone', [
  'inside_dhaka',
  'outside_dhaka',
]);

export const productStatusEnum = pgEnum('product_status', [
  'draft',
  'active',
  'archived',
]);

export const stockMovementReasonEnum = pgEnum('stock_movement_reason', [
  'order',
  'return',
  'cancel',
  'adjust',
  'import',
]);

export const orderStatusEnum = pgEnum('order_status', [
  'pending',
  'confirmed',
  'shipped',
  'delivered',
  'returned',
  'delivery_failed',
  'cancelled',
]);

export const paymentMethodEnum = pgEnum('payment_method', [
  'cod',
  'bkash_manual',
  'online',
]);

export const paymentStatusEnum = pgEnum('payment_status', [
  'unpaid',
  'pending_verification',
  'paid',
  'refunded',
]);

export const orderActorEnum = pgEnum('order_actor', [
  'system',
  'customer',
  'admin',
  'courier',
]);

export const couponTypeEnum = pgEnum('coupon_type', [
  'percent',
  'fixed',
  'free_delivery',
]);

export const reviewStatusEnum = pgEnum('review_status', [
  'pending',
  'approved',
  'rejected',
  'published',
  'hidden',
]);

export const reviewSourceEnum = pgEnum('review_source', [
  'website',
  'facebook',
  'instagram',
  'whatsapp',
  'store',
]);

export const orderSourceEnum = pgEnum('order_source', [
  'website',
  'facebook',
  'whatsapp',
  'instagram',
  'phone',
  'walkin',
]);

export const exchangeNoteStatusEnum = pgEnum('exchange_note_status', [
  'open',
  'in_transit',
  'completed',
  'cancelled',
]);

export const refundVoucherMethodEnum = pgEnum('refund_voucher_method', [
  'bkash',
  'nagad',
  'rocket',
  'bank',
  'cash',
]);

export const refundVoucherStatusEnum = pgEnum('refund_voucher_status', [
  'issued',
  'void',
]);

export const purchaseOrderStatusEnum = pgEnum('purchase_order_status', [
  'draft',
  'sent',
  'received',
  'cancelled',
]);

export const returnTypeEnum = pgEnum('return_type', ['return', 'exchange']);

export const returnStatusEnum = pgEnum('return_status', [
  'requested',
  'approved',
  'rejected',
  'received',
  'refunded',
  'exchanged',
]);

export const homepageSectionKeyEnum = pgEnum('homepage_section_key', [
  'new_arrivals',
  'categories',
  'best_sellers',
  'hot_deals',
  'trust',
  'collection_banner',
  'story',
  'voices',
  'gallery',
]);

export const tokenUserTypeEnum = pgEnum('token_user_type', [
  'customer',
  'admin',
]);

export const blocklistTypeEnum = pgEnum('blocklist_type', [
  'phone',
  'email',
  'address_hash',
  'ip_hash',
]);

export const securityEventTypeEnum = pgEnum('security_event_type', [
  'rate_limited',
  'turnstile_failed',
  'honeypot',
  'order_rejected',
  'login_locked',
  'admin_password_reset',
  'admin_password_changed',
]);
