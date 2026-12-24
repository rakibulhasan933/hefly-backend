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

export const REVIEW_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'published',
  'hidden',
] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const REVIEW_SOURCES = [
  'website',
  'facebook',
  'instagram',
  'whatsapp',
  'store',
] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number];

export const ORDER_SOURCES = [
  'website',
  'facebook',
  'whatsapp',
  'instagram',
  'phone',
  'walkin',
] as const;
export type OrderSource = (typeof ORDER_SOURCES)[number];

export const EXCHANGE_NOTE_STATUSES = [
  'open',
  'in_transit',
  'completed',
  'cancelled',
] as const;
export type ExchangeNoteStatus = (typeof EXCHANGE_NOTE_STATUSES)[number];

export const REFUND_VOUCHER_METHODS = [
  'bkash',
  'nagad',
  'rocket',
  'bank',
  'cash',
] as const;
export type RefundVoucherMethod = (typeof REFUND_VOUCHER_METHODS)[number];

export const REFUND_VOUCHER_STATUSES = ['issued', 'void'] as const;
export type RefundVoucherStatus = (typeof REFUND_VOUCHER_STATUSES)[number];

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'sent',
  'received',
  'cancelled',
] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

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
  'collection_banner',
  'story',
  'voices',
  'gallery',
] as const;
export type HomepageSectionKey = (typeof HOMEPAGE_SECTION_KEYS)[number];

export const TRUST_ICON_KEYS = [
  'banknote',
  'globe',
  'refresh_cw',
  'truck',
  'phone',
  'shield_check',
  'sparkles',
] as const;
export type TrustIconKey = (typeof TRUST_ICON_KEYS)[number];

export const collectionBannerConfigSchema = z.object({
  headline: z.string().trim().max(120).optional(),
  imageUrl: z.string().trim().max(500).optional(),
  ctaLabel: z.string().trim().max(60).optional(),
  ctaLink: z.string().trim().max(300).optional(),
});
export type CollectionBannerConfig = z.infer<typeof collectionBannerConfigSchema>;

export const storyStatSchema = z.object({
  label: z.string().trim().min(1).max(40),
  value: z.string().trim().min(1).max(40),
});

export const storyConfigSchema = z.object({
  heading: z.string().trim().max(120).optional(),
  caption: z.string().trim().max(240).optional(),
  imageUrl: z.string().trim().max(500).optional(),
  ctaLabel: z.string().trim().max(60).optional(),
  ctaLink: z.string().trim().max(300).optional(),
  stats: z.array(storyStatSchema).max(3).optional(),
});
export type StoryConfig = z.infer<typeof storyConfigSchema>;

export const trustItemSchema = z.object({
  icon: z.enum(TRUST_ICON_KEYS),
  label: z.string().trim().min(1).max(60),
});

export const trustSectionConfigSchema = z.object({
  items: z.array(trustItemSchema).max(4).optional(),
});
export type TrustSectionConfig = z.infer<typeof trustSectionConfigSchema>;

export const galleryItemSchema = z.object({
  imageUrl: z.string().trim().min(1).max(500),
  alt: z.string().trim().max(120).optional(),
  productSlug: z.string().trim().max(180).optional(),
});

export const galleryConfigSchema = z.object({
  heading: z.string().trim().max(80).optional(),
  items: z.array(galleryItemSchema).max(8).optional(),
});
export type GalleryConfig = z.infer<typeof galleryConfigSchema>;

export const COURIER_PROVIDERS = ['steadfast', 'pathao', 'redx'] as const;
export type CourierProviderName = (typeof COURIER_PROVIDERS)[number];

export const COURIER_ASSIGN_PROVIDERS = [
  'steadfast_api',
  'steadfast_manual',
  'pathao',
  'redx',
  'paperfly',
  'sundarban',
  'manual',
] as const;
export type CourierAssignProvider = (typeof COURIER_ASSIGN_PROVIDERS)[number];

export const COURIER_MODES = ['api', 'manual'] as const;
export type CourierMode = (typeof COURIER_MODES)[number];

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

export function isValidBdPhone(input: string): boolean {
  const digits = input.replace(/[^\d+]/g, '');
  if (!BD_PHONE_REGEX.test(digits)) return false;
  const local = digits.replace(/^\+?88/, '');
  return /^01[3-9]\d{8}$/.test(local);
}

/** Format integer paisa (৳1 = 100 paisa) into BDT display string (e.g. ৳1,290). */
export function formatBdtPaisa(paisa: number): string {
  const taka = Math.round(paisa / 100);
  return `৳${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(taka)}`;
}

/** Read-only delivery zone normalizer for analytics, reports, and AI insights. */
export function normalizeDeliveryZone(
  deliveryZone?: string | null,
  district?: string | null,
): 'Inside Dhaka' | 'Outside Dhaka' {
  if (deliveryZone === 'inside_dhaka') return 'Inside Dhaka';
  if (deliveryZone === 'outside_dhaka') return 'Outside Dhaka';
  const norm = (district ?? '').trim().toLowerCase();
  return norm === 'inside dhaka' || norm === 'dhaka' || norm === 'dhaka city'
    ? 'Inside Dhaka'
    : 'Outside Dhaka';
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
    businessHours: z.string().default('Daily, 10:00 AM – 10:00 PM'),
    facebookUrl: z.string().default(''),
    instagramUrl: z.string().default(''),
    tiktokUrl: z.string().default(''),
    youtubeUrl: z.string().default(''),
    whatsappUrl: z.string().default(''),
    mapEnabled: z.boolean().default(false),
    mapTitle: z.string().default('Visit HeFly'),
    mapAddressLabel: z.string().default(''),
    mapEmbedUrl: z.string().nullable().default(null),
    mapDirectionsUrl: z.string().nullable().default(null),
  }),
  turnstileEnabled: z.boolean(),
  aiAssistantEnabled: z.boolean().default(true),
  brand: z
    .object({
      siteName: z.string().default('HeFly'),
      siteTagline: z.string().default('Everyday Menswear Built Right.'),
      headerLogoUrl: z.string().nullable().default(null),
      footerLogoUrl: z.string().nullable().default(null),
      faviconUrl: z.string().nullable().default(null),
      ogImageUrl: z.string().nullable().default(null),
      announcementText: z.string().default(''),
    })
    .default({
      siteName: 'HeFly',
      siteTagline: 'Everyday Menswear Built Right.',
      headerLogoUrl: null,
      footerLogoUrl: null,
      faviconUrl: null,
      ogImageUrl: null,
      announcementText: '',
    }),
  tracking: z
    .object({
      gtmContainerId: z.string(),
      metaPixelId: z.string(),
      ga4MeasurementId: z.string(),
      googleSiteVerification: z.string(),
    })
    .default({
      gtmContainerId: '',
      metaPixelId: '',
      ga4MeasurementId: '',
      googleSiteVerification: '',
    }),
});
export type PublicSettingsDto = z.infer<typeof publicSettingsSchema>;

export const productCardVariantSchema = z.object({
  id: z.string().uuid(),
  size: z.string(),
  colour: z.string(),
  priceOverride: z.number().int().nonnegative().nullable(),
  stockQty: z.number().int().nonnegative(),
});
export type ProductCardVariantDto = z.infer<typeof productCardVariantSchema>;

export const productCardSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  basePrice: z.number().int().nonnegative(),
  compareAtPrice: z.number().int().positive().nullable(),
  discountPercent: z.number().int().min(0).max(100),
  primaryImageUrl: z.string().nullable(),
  primaryImageAlt: z.string(),
  secondaryImageUrl: z.string().nullable().optional(),
  isNewArrival: z.boolean(),
  isBestSeller: z.boolean(),
  isHotDeal: z.boolean(),
  hotDealEndsAt: z.string().nullable(),
  inStock: z.boolean(),
  variants: z.array(productCardVariantSchema).optional(),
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
      source: z.enum(REVIEW_SOURCES).optional(),
      customerCity: z.string().nullable().optional(),
      imageUrls: z.array(z.string()).optional(),
      isPinned: z.boolean().optional(),
      reviewedAt: z.string().optional(),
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
  sku: z.string().nullable().optional(),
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
  receiptToken: z.string().optional(),
  items: z.array(orderItemSnapshotSchema),
});
export type OrderConfirmationDto = z.infer<typeof orderConfirmationSchema>;

export const orderReceiptSchema = z.object({
  orderNumber: z.string(),
  status: z.enum(ORDER_STATUSES),
  subtotal: z.number().int().nonnegative(),
  deliveryCharge: z.number().int().nonnegative(),
  discountTotal: z.number().int().nonnegative(),
  grandTotal: z.number().int().nonnegative(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  deliveryZone: z.enum(DELIVERY_ZONES),
  shippingName: z.string(),
  maskedPhone: z.string(),
  shippingAddress: z.string(),
  courierProvider: z.string().nullable().optional(),
  courierName: z.string().nullable().optional(),
  courierMode: z.string().nullable().optional(),
  courierTrackingCode: z.string().nullable().optional(),
  trackingCode: z.string().nullable().optional(),
  createdAt: z.string(),
  items: z.array(orderItemSnapshotSchema),
});
export type OrderReceiptDto = z.infer<typeof orderReceiptSchema>;

export const trackOrderResponseSchema = z.object({
  orderNumber: z.string(),
  status: z.enum(ORDER_STATUSES),
  paymentMethod: z.enum(PAYMENT_METHODS),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  deliveryZone: z.enum(DELIVERY_ZONES).optional(),
  shippingName: z.string().optional(),
  maskedPhone: z.string().optional(),
  shippingAddress: z.string().optional(),
  receiptToken: z.string().optional(),
  subtotal: z.number().int().nonnegative(),
  deliveryCharge: z.number().int().nonnegative(),
  discountTotal: z.number().int().nonnegative(),
  grandTotal: z.number().int().nonnegative(),
  courierProvider: z.string().nullable(),
  courierName: z.string().nullable().optional(),
  courierMode: z.string().nullable().optional(),
  courierTrackingCode: z.string().nullable().optional(),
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

export const MARKETING_FUNNEL_EVENTS = [
  'ViewContent',
  'AddToCart',
  'InitiateCheckout',
  'Purchase',
] as const;
export type MarketingFunnelEvent = (typeof MARKETING_FUNNEL_EVENTS)[number];

export const marketingBrowserEventSchema = z.object({
  eventName: z.enum(['ViewContent', 'AddToCart', 'InitiateCheckout']),
  eventId: z.string().trim().min(6).max(120),
  eventSourceUrl: z.string().trim().max(500).optional(),
  fbp: z.string().trim().max(180).optional(),
  fbc: z.string().trim().max(255).optional(),
  email: z.string().trim().email().max(180).optional(),
  phone: z.string().trim().max(30).optional(),
  currency: z.string().trim().max(10).default('BDT'),
  valuePaisa: z.number().int().nonnegative().optional(),
  contentIds: z.array(z.string().trim().max(120)).max(50).optional(),
  contentName: z.string().trim().max(200).optional(),
  numItems: z.number().int().nonnegative().max(200).optional(),
});
export type MarketingBrowserEventDto = z.infer<
  typeof marketingBrowserEventSchema
>;

export const cartLeadCaptureSchema = z.object({
  guestToken: z.string().trim().min(8).max(120).optional(),
  name: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(180).optional(),
  phone: z.string().trim().max(30).optional(),
  marketingConsent: z.boolean().default(true),
  campaignSource: campaignSourceSchema.optional(),
  items: z
    .array(
      z.object({
        variantId: z.string().uuid(),
        qty: z.number().int().min(1).max(50),
      }),
    )
    .max(50),
});
export type CartLeadCaptureDto = z.infer<typeof cartLeadCaptureSchema>;

export const ANALYTICS_RANGES = [
  '7d',
  '30d',
  '90d',
  'this_month',
  'last_month',
  'month',
  'year',
  'custom',
] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

export interface AnalyticsKpiSummary {
  grossOrdersCount: number;
  grossOrderValuePaisa: number;
  grossOrdersDeltaPct: number;
  grossValueDeltaPct: number;
  deliveredRevenuePaisa: number;
  deliveredCount: number;
  deliveredDeltaPct: number;
  deliverySuccessRatePct: number;
  pendingDispatchCount: number;
  inCourierCount: number;
  returnCancelRatePct: number;
  returnCancelDeltaPct: number;
  highRiskCount: number;
  lowStockVariantsCount: number;
  sparklines: {
    orders: number[];
    delivered: number[];
    pending: number[];
    returns: number[];
  };
}

export interface AnalyticsDailySeriesPoint {
  date: string;
  label: string;
  orderedAmountPaisa: number;
  deliveredAmountPaisa: number;
  returnedAmountPaisa: number;
  orderCount: number;
  deliveredCount: number;
  returnedCount: number;
}

export interface AnalyticsPipelinePoint {
  status: OrderStatus;
  label: string;
  count: number;
  amountPaisa: number;
}

export interface AnalyticsCourierPoint {
  courierName: string;
  totalDispatched: number;
  deliveredCount: number;
  returnedCount: number;
  failedCount: number;
  inTransitCount: number;
  successRatePct: number;
  codCollectedPaisa: number;
}

export interface AnalyticsCityPoint {
  city: string;
  zone: DeliveryZone;
  orderCount: number;
  revenuePaisa: number;
  deliveredCount: number;
  returnedCount: number;
  returnRatePct: number;
}

export interface AnalyticsSizeVelocityPoint {
  size: string;
  unitsSold: number;
  revenuePaisa: number;
  currentStock: number;
}

export interface AnalyticsCategoryVelocityPoint {
  categoryId: string;
  categoryName: string;
  unitsSold: number;
  revenuePaisa: number;
  orderCount: number;
}

export interface AnalyticsLowStockRunwayItem {
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  size: string;
  colour: string;
  currentStock: number;
  lowStockThreshold: number;
  soldInWindow: number;
  avgDailySales: number;
  daysLeft: number | null;
}

export interface AnalyticsCampaignPoint {
  source: string;
  orders: number;
  deliveredCount: number;
  deliveredRevenuePaisa: number;
  totalRevenuePaisa: number;
  deliveryRatePct: number;
}

export interface AnalyticsMonthlySeriesPoint {
  month: string;
  label: string;
  orderedAmountPaisa: number;
  deliveredAmountPaisa: number;
  returnedAmountPaisa: number;
  orderCount: number;
  deliveredCount: number;
}

export interface AdminAnalyticsOverviewDto {
  range: AnalyticsRange;
  periodLabel: string;
  comparisonLabel: string;
  month?: string;
  year: number;
  from: string;
  to: string;
  kpis: AnalyticsKpiSummary;
  dailySeries: AnalyticsDailySeriesPoint[];
  monthlySeries: AnalyticsMonthlySeriesPoint[];
  pipeline: AnalyticsPipelinePoint[];
  couriers: AnalyticsCourierPoint[];
  cities: AnalyticsCityPoint[];
  dhakaVsOutside: {
    insideDhakaOrders: number;
    outsideDhakaOrders: number;
    insideDhakaRevenuePaisa: number;
    outsideDhakaRevenuePaisa: number;
  };
  sizes: AnalyticsSizeVelocityPoint[];
  categories: AnalyticsCategoryVelocityPoint[];
  lowStockRunway: AnalyticsLowStockRunwayItem[];
  campaigns: AnalyticsCampaignPoint[];
}

export type OrderRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface AdminOrderRiskDto {
  orderId: string;
  orderNumber: string;
  score: number;
  level: OrderRiskLevel;
  reasons: string[];
  aiTip: string | null;
  aiPowered: boolean;
  computedAt: string;
}

export interface AdminAiBriefingDto {
  headline: string;
  highlights: string[];
  warnings: string[];
  recommendedActions: string[];
  aiPowered: boolean;
  generatedAt: string;
  cached: boolean;
  metrics: {
    orders24h: number;
    revenue24hPaisa: number;
    orders7d: number;
    revenue7dPaisa: number;
    pendingDispatch: number;
    highRiskPending: number;
    lowStockCount: number;
    returnRate7dPct: number;
    topCity: string | null;
  };
}

export interface AdminAiRestockItemDto {
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  size: string;
  colour: string;
  currentStock: number;
  lowStockThreshold: number;
  sold30d: number;
  avgDailySales: number;
  daysLeft: number | null;
  recommendedReorderQty: number;
  priority: 'URGENT' | 'SOON' | 'WATCH';
  reason: string;
}

export interface AdminAiRestockDto {
  aiPowered: boolean;
  generatedAt: string;
  summary: string;
  items: AdminAiRestockItemDto[];
}

export interface AdminAiProductCopyDto {
  description: string;
  highlights: string[];
  seoTitle: string;
  seoDescription: string;
  facebookAdEn: string;
  instagramAdEn: string;
  facebookAdBn?: string;
  aiPowered: boolean;
}

export interface AdminMonthlyReportDto {
  month: string;
  from: string;
  to: string;
  generatedAt: string;
  salesSummary: {
    totalOrders: number;
    nonCancelledOrders: number;
    cancelledOrders: number;
    deliveredOrders: number;
    grossOrderValuePaisa: number;
    subtotalPaisa: number;
    deliveryChargePaisa: number;
    discountTotalPaisa: number;
    deliveredRevenuePaisa: number;
    codOrdersCount: number;
    codAmountPaisa: number;
    bkashOrdersCount: number;
    bkashAmountPaisa: number;
    insideDhakaCount: number;
    outsideDhakaCount: number;
  };
  dailyRows: Array<{
    date: string;
    orderCount: number;
    subtotalPaisa: number;
    deliveryChargePaisa: number;
    discountTotalPaisa: number;
    grandTotalPaisa: number;
    deliveredCount: number;
    deliveredRevenuePaisa: number;
  }>;
  courierSummary: AnalyticsCourierPoint[];
  topProducts: Array<{
    productId: string;
    productName: string;
    unitsSold: number;
    revenuePaisa: number;
  }>;
  restockList: AdminAiRestockItemDto[];
}

export interface AdminPickListItemDto {
  sku: string;
  productName: string;
  variantLabel: string;
  size: string;
  colour: string;
  totalQty: number;
  currentStock: number;
  orderCount: number;
  orderNumbers: string[];
}

export interface AdminPickListResponseDto {
  referenceId: string;
  generatedAt: string;
  totalOrders: number;
  totalPieces: number;
  items: AdminPickListItemDto[];
}

export interface ExchangeNoteItemDto {
  sku?: string | null;
  productName: string;
  variantLabel: string;
  qty: number;
  unitPrice: number;
}

export interface AdminExchangeNoteDto {
  id: string;
  noteNumber: string;
  orderId: string;
  orderNumber?: string;
  type: ReturnType;
  reason: string;
  returnedItems: ExchangeNoteItemDto[];
  replacementItems: ExchangeNoteItemDto[];
  extraDeliveryFee: number;
  adjustmentAmount: number;
  netDifference: number;
  status: ExchangeNoteStatus;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminRefundVoucherDto {
  id: string;
  voucherNumber: string;
  orderId: string;
  orderNumber?: string;
  recipientName?: string;
  recipientPhone?: string;
  method: RefundVoucherMethod;
  accountRef: string;
  transactionId: string | null;
  amount: number;
  reason: string;
  note: string | null;
  issuedBy: string | null;
  issuedAt: string;
  status: RefundVoucherStatus;
}

export interface PurchaseOrderItemDto {
  variantId?: string | null;
  sku: string;
  productName: string;
  variantLabel: string;
  size: string;
  qty: number;
  unitCost: number;
  lineTotal: number;
}

export interface AdminPurchaseOrderDto {
  id: string;
  poNumber: string;
  supplierName: string;
  supplierPhone: string | null;
  supplierAddress: string | null;
  expectedDate: string | null;
  items: PurchaseOrderItemDto[];
  subtotal: number;
  shippingCost: number;
  grandTotal: number;
  terms: string | null;
  note: string | null;
  status: PurchaseOrderStatus;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminCourierReconciliationRowDto {
  orderId: string;
  orderNumber: string;
  trackingCode: string | null;
  courierName: string;
  customerName: string;
  phone: string;
  city: string;
  deliveryZone: DeliveryZone;
  deliveredAt: string | null;
  createdAt: string;
  codAmountPaisa: number;
  grandTotalPaisa: number;
  orderStatus: OrderStatus;
}

export interface AdminCourierReconciliationDto {
  courier: string;
  from: string;
  to: string;
  generatedAt: string;
  rows: AdminCourierReconciliationRowDto[];
  totals: {
    parcelCount: number;
    deliveredCount: number;
    totalCodPaisa: number;
    totalOrderValuePaisa: number;
  };
}

export interface AdminInventoryValuationItemDto {
  variantId: string;
  productId: string;
  sku: string;
  productName: string;
  categoryId: string;
  categoryName: string;
  variantLabel: string;
  size: string;
  colour: string;
  currentStock: number;
  lowStockThreshold: number;
  soldLast30d: number;
  soldInWindow: number;
  daysSinceLastSale: number | null;
  status: 'dead' | 'slow' | 'healthy' | 'low_stock' | 'out_of_stock';
  unitSellingPricePaisa: number;
  unitCostPricePaisa: number | null;
  stockValuePaisa: number;
}

export interface AdminInventoryValuationDto {
  deadDays: number;
  basis: 'retail_price';
  generatedAt: string;
  summary: {
    totalSkus: number;
    totalUnits: number;
    deadStockSkus: number;
    deadStockUnits: number;
    deadStockValuePaisa: number;
    totalRetailValuePaisa: number;
  };
  items: AdminInventoryValuationItemDto[];
}

export interface AdminAiDigestDto {
  aiPowered: boolean;
  periodLabel: string;
  generatedAt: string;
  headline: string;
  highlights: string[];
  warnings: string[];
  recommendedActions: string[];
  kpis: {
    ordersCount: number;
    revenuePaisa: number;
    deliveredRevenuePaisa: number;
    pendingDispatch: number;
    highRiskPending: number;
    lowStockCount: number;
    returnRatePct: number;
  };
  flaggedOrders: Array<{
    id: string;
    orderNumber: string;
    customerName: string;
    phone: string;
    status: OrderStatus;
    riskScore: number;
    riskFlags: string[];
    grandTotalPaisa: number;
    createdAt: string;
  }>;
}

export interface AdminCustomerHistorySummaryDto {
  totalOrders: number;
  deliveredCount: number;
  returnedCount: number;
  cancelledCount: number;
  badge: 'repeat_vip' | 'verify_call' | 'high_return_risk' | 'first_time';
  badgeLabel: string;
  internalNote: string;
}

export interface AdminAiInventoryBriefDto {
  aiPowered: boolean;
  cached: boolean;
  generatedAt: string;
  language: 'en' | 'bn';
  deadDays: number;
  stats: {
    totalSkus: number;
    totalUnits: number;
    totalRetailValuePaisa: number;
    deadStockSkus: number;
    deadStockUnits: number;
    deadStockValuePaisa: number;
    deadCapitalPct: number;
    healthyCapitalPct: number;
    slowCapitalPct: number;
  };
  executiveSummary: string;
  clearancePlaybook: Array<{
    productName: string;
    sku?: string;
    deadUnits: number;
    deadValuePaisa: number;
    suggestedDiscountBand: string;
    bundleIdea?: string;
    rationale: string;
  }>;
  restockAlerts: Array<{
    productName: string;
    sku: string;
    currentStock: number;
    sold30d: number;
    daysOfCover: number | null;
    suggestedReorderQty: number;
    rationale: string;
  }>;
  topThreeActions: string[];
}

export interface AdminAiClearanceCopyDto {
  aiPowered: boolean;
  generatedAt: string;
  tone: 'en' | 'bn' | 'banglish';
  discountPct: number;
  items: Array<{
    productName: string;
    sku: string;
    variantLabel: string;
    originalPricePaisa: number;
    discountedPricePaisa: number;
  }>;
  headline: string;
  facebookCopy: string;
  instagramCopy: string;
}

export interface AdminAiMonthlyAnalysisDto {
  aiPowered: boolean;
  cached: boolean;
  generatedAt: string;
  month: string;
  language: 'en' | 'bn';
  takeawayHeadline: string;
  momShiftSummary: string;
  zoneVarianceNote: string;
  courierInsight: string;
  nextMonthActions: string[];
  deterministicMetrics: {
    month: string;
    prevMonth: string;
    revenuePaisa: number;
    prevRevenuePaisa: number;
    revenueDeltaPct: number;
    deliveryRatePct: number;
    prevDeliveryRatePct: number;
    insideDhakaOrders: number;
    insideDhakaReturnPct: number;
    outsideDhakaOrders: number;
    outsideDhakaReturnPct: number;
  };
}

export interface AdminAiPoGuardDto {
  aiPowered: boolean;
  generatedAt: string;
  flaggedCount: number;
  overallNote: string;
  warnings: Array<{
    sku: string;
    productName: string;
    variantLabel: string;
    requestedQty: number;
    currentStock: number;
    sold30d: number;
    severity: 'warn' | 'critical';
    reason: string;
  }>;
}

export interface AdminAiReportAskDto {
  aiPowered: boolean;
  cached: boolean;
  generatedAt: string;
  reportType: 'inventory_valuation' | 'monthly_sales';
  question: string;
  answer: string;
  deterministicMathSummary: string | null;
}

export interface AdminCustomerAddressDto {
  id: string;
  label: string;
  recipientName: string;
  recipientPhone: string;
  phone: string;
  address: string;
  addressLine: string;
  area: string;
  district: string;
  zone: DeliveryZone;
  zoneLabel: 'Inside Dhaka' | 'Outside Dhaka';
  isDefault: boolean;
  source: 'manual' | 'order';
  createdAt: string;
}

export interface AdminCustomerRowDto {
  id: string;
  customerKey: string;
  isGuest: boolean;
  name: string;
  email: string;
  phone: string | null;
  emailVerifiedAt: string | null;
  preferredSize: string | null;
  createdAt: string;
  orderCount: number;
  deliveredCount: number;
  returnedCount: number;
  totalSpentPaisa: number;
  addressCount: number;
  defaultAddress: AdminCustomerAddressDto | null;
  addresses: AdminCustomerAddressDto[];
}

export interface AdminCustomerDetailDto {
  id: string;
  customerKey: string;
  isGuest: boolean;
  name: string;
  email: string;
  phone: string | null;
  emailVerifiedAt: string | null;
  preferredSize: string | null;
  notificationPrefs: {
    orderEmail: boolean;
    promoEmail: boolean;
    smsUpdates: boolean;
  };
  createdAt: string;
  addressCount: number;
  addresses: AdminCustomerAddressDto[];
  orders: unknown[];
}
