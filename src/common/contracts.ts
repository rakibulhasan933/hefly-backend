import { z } from 'zod';

/**
 * Shared API contracts (backend source of truth).
 * Mirrored in protal/src/lib/contracts.ts and dashboard/src/lib/contracts.ts.
 */

export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'shipped',
  'delivered',
  'returned',
  'delivery_failed',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_METHODS = ['cod', 'bkash_manual', 'online'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = [
  'unpaid',
  'pending_verification',
  'paid',
  'refunded',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const DELIVERY_ZONES = ['inside_dhaka', 'outside_dhaka'] as const;
export type DeliveryZone = (typeof DELIVERY_ZONES)[number];

export const ADMIN_ROLES = ['owner', 'manager', 'staff'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const PRODUCT_STATUSES = ['draft', 'active', 'archived'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const RETURN_TYPES = ['return', 'exchange'] as const;
export type ReturnType = (typeof RETURN_TYPES)[number];

export const RETURN_STATUSES = [
  'requested',
  'approved',
  'rejected',
  'received',
  'refunded',
  'exchanged',
] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

/** Approved Shop sort options (system-design.md §6 — never price) */
export const SHOP_SORT_OPTIONS = [
  'newest',
  'best_selling',
  'top_rated',
  'biggest_discount',
] as const;
export type ShopSortOption = (typeof SHOP_SORT_OPTIONS)[number];

export const HOMEPAGE_SECTION_KEYS = [
  'new_arrivals',
  'categories',
  'best_sellers',
  'hot_deals',
  'trust',
  'story',
  'voices',
  'gallery',
] as const;
export type HomepageSectionKey = (typeof HOMEPAGE_SECTION_KEYS)[number];

export const COURIER_PROVIDERS = ['steadfast', 'pathao', 'redx'] as const;
export type CourierProviderName = (typeof COURIER_PROVIDERS)[number];

export const BLOCKLIST_TYPES = [
  'phone',
  'email',
  'address_hash',
  'ip_hash',
] as const;
export type BlocklistType = (typeof BLOCKLIST_TYPES)[number];

export const BD_PHONE_REGEX = /^(?:\+?88)?01[3-9]\d{8}$/;

export function normalizeBdPhone(input: string): string {
  const digits = input.replace(/[^\d+]/g, '');
  if (!BD_PHONE_REGEX.test(digits)) {
    throw new Error('Invalid Bangladesh mobile number');
  }
  const local = digits.replace(/^\+?88/, '');
  return `+88${local}`;
}

/** Format integer paisa (৳1 = 100 paisa) into BDT display string (e.g. ৳1,290). */
export function formatBdtPaisa(paisa: number): string {
  const taka = Math.round(paisa / 100);
  return `৳${taka.toLocaleString('en-US')}`;
}

export const apiErrorSchema = z.object({
  statusCode: z.number().int(),
  message: z.string(),
  code: z.string().optional(),
});
export type ApiErrorResponse = z.infer<typeof apiErrorSchema>;

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  timestamp: z.string(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const campaignSourceSchema = z.object({
  utmSource: z.string().max(120).optional(),
  utmMedium: z.string().max(120).optional(),
  utmCampaign: z.string().max(120).optional(),
  utmTerm: z.string().max(120).optional(),
  utmContent: z.string().max(120).optional(),
  fbclid: z.string().max(255).optional(),
  gclid: z.string().max(255).optional(),
  referrer: z.string().max(500).optional(),
});
export type CampaignSourceDto = z.infer<typeof campaignSourceSchema>;

export const publicSettingsSchema = z.object({
  deliveryCharges: z.object({
    insideDhakaPaisa: z.number().int().nonnegative(),
    outsideDhakaPaisa: z.number().int().nonnegative(),
    freeDeliveryThresholdPaisa: z.number().int().positive().nullable(),
  }),
  paymentMethods: z.object({
    codEnabled: z.boolean(),
    bkashManualEnabled: z.boolean(),
    onlineEnabled: z.boolean(),
    bkashNumber: z.string(),
    bkashInstructions: z.string(),
  }),
  shopContact: z.object({
    brandName: z.string(),
    hotline: z.string(),
    whatsappNumber: z.string(),
    email: z.string(),
    address: z.string(),
  }),
  turnstileEnabled: z.boolean(),
  aiAssistantEnabled: z.boolean().default(true),
});
export type PublicSettingsDto = z.infer<typeof publicSettingsSchema>;

export const productCardSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  basePrice: z.number().int().nonnegative(),
  compareAtPrice: z.number().int().positive().nullable(),
  discountPercent: z.number().int().min(0).max(100),
  primaryImageUrl: z.string().nullable(),
  primaryImageAlt: z.string(),
  isNewArrival: z.boolean(),
  isBestSeller: z.boolean(),
  isHotDeal: z.boolean(),
  hotDealEndsAt: z.string().nullable(),
  inStock: z.boolean(),
});
export type ProductCardDto = z.infer<typeof productCardSchema>;

export const categoryPublicSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  imageUrl: z.string().nullable(),
  sortOrder: z.number().int(),
  parentId: z.string().uuid().nullable(),
});
export type CategoryPublicDto = z.infer<typeof categoryPublicSchema>;

export const paginatedProductsResponseSchema = z.object({
  items: z.array(productCardSchema),
  meta: z.object({
    page: z.number().int().min(1),
    limit: z.number().int().min(1),
    total: z.number().int().min(0),
    totalPages: z.number().int().min(0),
  }),
});
export type PaginatedProductsResponseDto = z.infer<
  typeof paginatedProductsResponseSchema
>;

export const homeContentResponseSchema = z.object({
  banners: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
      subtitle: z.string().nullable(),
      desktopImageUrl: z.string(),
      mobileImageUrl: z.string(),
      linkUrl: z.string(),
      ctaLabel: z.string().nullable(),
      pricePaisa: z.number().int().positive().nullable(),
      compareAtPricePaisa: z.number().int().positive().nullable(),
      sortOrder: z.number().int(),
    }),
  ),
  sections: z.array(
    z.object({
      key: z.enum(HOMEPAGE_SECTION_KEYS),
      sortOrder: z.number().int(),
      isActive: z.boolean(),
      config: z.record(z.string(), z.unknown()),
    }),
  ),
  categories: z.array(categoryPublicSchema),
  newArrivals: z.array(productCardSchema),
  bestSellers: z.array(productCardSchema),
  hotDeals: z.array(productCardSchema),
  voices: z.array(
    z.object({
      id: z.string().uuid(),
      reviewerName: z.string(),
      rating: z.number().int().min(1).max(5),
      text: z.string(),
      isVerifiedPurchase: z.boolean(),
      product: z.object({
        id: z.string().uuid(),
        name: z.string(),
        slug: z.string(),
        basePrice: z.number().int().nonnegative(),
        primaryImageUrl: z.string().nullable(),
      }),
    }),
  ),
});
export type HomeContentDto = z.infer<typeof homeContentResponseSchema>;

export const COUPON_TYPES = ['percent', 'fixed', 'free_delivery'] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

export const orderItemSnapshotSchema = z.object({
  id: z.string().uuid(),
  productId: z.string().uuid(),
  variantId: z.string().uuid(),
  nameSnapshot: z.string(),
  size: z.string(),
  colour: z.string(),
  unitPrice: z.number().int().nonnegative(),
  qty: z.number().int().positive(),
  lineTotal: z.number().int().nonnegative(),
  imageUrlSnapshot: z.string().nullable(),
});
export type OrderItemSnapshotDto = z.infer<typeof orderItemSnapshotSchema>;

export const orderConfirmationSchema = z.object({
  id: z.string().uuid(),
  orderNumber: z.string(),
  status: z.enum(ORDER_STATUSES),
  subtotal: z.number().int().nonnegative(),
  deliveryCharge: z.number().int().nonnegative(),
  discountTotal: z.number().int().nonnegative(),
  grandTotal: z.number().int().nonnegative(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  deliveryZone: z.enum(DELIVERY_ZONES),
  needsReview: z.boolean(),
  createdAt: z.string(),
  items: z.array(orderItemSnapshotSchema),
});
export type OrderConfirmationDto = z.infer<typeof orderConfirmationSchema>;

export const trackOrderResponseSchema = z.object({
  orderNumber: z.string(),
  status: z.enum(ORDER_STATUSES),
  paymentMethod: z.enum(PAYMENT_METHODS),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  subtotal: z.number().int().nonnegative(),
  deliveryCharge: z.number().int().nonnegative(),
  discountTotal: z.number().int().nonnegative(),
  grandTotal: z.number().int().nonnegative(),
  courierProvider: z.string().nullable(),
  trackingCode: z.string().nullable(),
  createdAt: z.string(),
  items: z.array(
    orderItemSnapshotSchema.omit({ productId: true, variantId: true }),
  ),
  statusHistory: z.array(
    z.object({
      fromStatus: z.enum(ORDER_STATUSES).nullable(),
      toStatus: z.enum(ORDER_STATUSES),
      actor: z.enum(['system', 'customer', 'admin', 'courier']),
      note: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});
export type TrackOrderResponseDto = z.infer<typeof trackOrderResponseSchema>;

export const cartResponseSchema = z.object({
  id: z.string().uuid(),
  items: z.array(
    z.object({
      id: z.string().uuid(),
      variantId: z.string().uuid(),
      productId: z.string().uuid(),
      productName: z.string(),
      productSlug: z.string(),
      size: z.string(),
      colour: z.string(),
      sku: z.string(),
      unitPrice: z.number().int().nonnegative(),
      qty: z.number().int().positive(),
      stockQty: z.number().int().nonnegative(),
      lineTotal: z.number().int().nonnegative(),
      imageUrl: z.string().nullable(),
    }),
  ),
  subtotal: z.number().int().nonnegative(),
  totalItems: z.number().int().nonnegative(),
});
export type CartResponseDto = z.infer<typeof cartResponseSchema>;

export const couponEvaluationSchema = z.object({
  couponId: z.string().uuid(),
  code: z.string(),
  type: z.enum(COUPON_TYPES),
  discountTotalPaisa: z.number().int().nonnegative(),
  freeDelivery: z.boolean(),
});
export type CouponEvaluationDto = z.infer<typeof couponEvaluationSchema>;

export const adminDashboardSnapshotSchema = z.object({
  sales: z.object({
    today: z.object({
      orderCount: z.number().int(),
      grandTotalPaisa: z.number().int(),
    }),
    last7Days: z.object({
      orderCount: z.number().int(),
      grandTotalPaisa: z.number().int(),
    }),
    last30Days: z.object({
      orderCount: z.number().int(),
      grandTotalPaisa: z.number().int(),
    }),
  }),
  ordersByStatus: z.array(
    z.object({
      status: z.enum(ORDER_STATUSES),
      count: z.number().int(),
    }),
  ),
  needsReviewCount: z.number().int(),
  lowStockCount: z.number().int(),
});
export type AdminDashboardSnapshotDto = z.infer<
  typeof adminDashboardSnapshotSchema
>;

export const aiChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(1000),
});
export type AiChatMessageDto = z.infer<typeof aiChatMessageSchema>;

export const aiChatRequestSchema = z.object({
  message: z.string().trim().min(1).max(500),
  history: z.array(aiChatMessageSchema).max(6).optional(),
  currentProductSlug: z.string().trim().max(180).optional(),
});
export type AiChatRequestDto = z.infer<typeof aiChatRequestSchema>;

export const aiChatResponseSchema = z.object({
  reply: z.string(),
  products: z.array(productCardSchema),
  provider: z.enum(['gateway', 'fallback']),
});
export type AiChatResponseDto = z.infer<typeof aiChatResponseSchema>;

export const aiRecommendationsResponseSchema = z.object({
  items: z.array(productCardSchema),
  strategy: z.enum(['personalized', 'similar', 'trending']),
});
export type AiRecommendationsResponseDto = z.infer<
  typeof aiRecommendationsResponseSchema
>;
