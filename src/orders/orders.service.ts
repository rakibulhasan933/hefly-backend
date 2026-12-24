import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import type { Response } from 'express';
import crypto from 'node:crypto';
import { AbuseService } from '../abuse/abuse.service.js';
import {
  normalizeBdPhone,
  type AdminCustomerHistorySummaryDto,
  type CourierAssignProvider,
  type DeliveryZone,
  type OrderStatus,
} from '../common/contracts.js';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import {
  isPgUniqueViolation,
  signOrderReceiptToken,
  verifyOrderReceiptToken,
} from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import type { CourierProvider } from '../courier/courier.adapter.js';
import { COURIER_PROVIDER } from '../courier/courier.module.js';
import { SteadfastCourierAdapter } from '../courier/steadfast-courier.adapter.js';
import { CouponsService } from '../coupons/coupons.service.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  coupons,
  customers,
  exchangeNotes,
  orderItems,
  orders,
  orderStatusHistory,
  payments,
  productImages,
  products,
  productVariants,
  refundVouchers,
  stockMovements,
} from '../db/schema/index.js';
import { SettingsService } from '../settings/settings.service.js';
import { MarketingService } from '../marketing/marketing.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  AdminOrdersQueryDto,
  AssignCourierDto,
  ConfirmCallDto,
  CourierWebhookBodyDto,
  CreateExchangeNoteDto,
  CreateManualOrderDto,
  CreateOrderDto,
  CreateRefundVoucherDto,
  ListRefundVouchersQueryDto,
  MarkFakeDto,
  PickListOrdersDto,
  PrintBatchOrdersDto,
  TrackOrderQueryDto,
  UpdateExchangeNoteDto,
  UpdateOrderStatusDto,
  VerifyBkashDto,
} from './orders.schemas.js';

const MANUAL_COURIER_LABELS: Record<
  Exclude<CourierAssignProvider, 'steadfast_api' | 'manual'>,
  string
> = {
  steadfast_manual: 'Steadfast',
  pathao: 'Pathao',
  redx: 'RedX',
  paperfly: 'Paperfly',
  sundarban: 'Sundarban',
};

function formatShippingAddress(snap: {
  addressLine: string;
  area?: string;
  district: string;
}): string {
  const parts = [snap.addressLine.trim()];
  const area = snap.area?.trim() || '';
  const district = snap.district.trim();
  if (area && area.toLowerCase() !== district.toLowerCase()) {
    parts.push(area);
  }
  if (district) {
    parts.push(district);
  }
  return parts.join(', ');
}

function resolveDeliveryZoneFromCity(
  city: string,
  explicitZone?: DeliveryZone,
): DeliveryZone {
  if (explicitZone) return explicitZone;
  const normalized = city.trim().toLowerCase();
  return normalized === 'dhaka' ||
    normalized === 'dhaka city' ||
    normalized === 'inside dhaka'
    ? 'inside_dhaka'
    : 'outside_dhaka';
}

const TRACK_NOT_FOUND_BODY = {
  statusCode: 404,
  message: 'Order not found. Please check your order number and phone number.',
  code: 'ORDER_NOT_FOUND',
};

const VALID_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['shipped', 'cancelled'],
  shipped: ['delivered', 'returned', 'delivery_failed'],
  delivery_failed: ['shipped', 'returned', 'delivered'],
  delivered: ['returned'],
  returned: [],
  cancelled: [],
};

@Injectable()
export class OrdersService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly abuseService: AbuseService,
    private readonly settingsService: SettingsService,
    private readonly couponsService: CouponsService,
    @Inject(COURIER_PROVIDER)
    private readonly courierProvider: CourierProvider,
    private readonly steadfastAdapter: SteadfastCourierAdapter,
    private readonly marketingService: MarketingService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async createOrder(params: {
    dto: CreateOrderDto;
    idempotencyKey: string | undefined;
    clientIp: string;
    userAgent?: string;
    user?: AuthenticatedUser;
    res?: Response;
  }) {
    const route = '/api/v1/orders';
    const idempotencyKey = params.idempotencyKey?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Idempotency-Key header is required',
        code: 'MISSING_IDEMPOTENCY_KEY',
      });
    }

    // Idempotent replay check before running rate/anti-bot checks
    const [existingOrder] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.idempotencyKey, idempotencyKey))
      .limit(1);

    if (existingOrder) {
      return this.formatPublicOrderConfirmation(existingOrder.id);
    }

    const dto = params.dto;

    // 1. Validate BD phone
    let phoneNormalized: string;
    try {
      phoneNormalized = normalizeBdPhone(dto.phone);
    } catch {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Please enter a valid Bangladesh mobile number (01XXXXXXXXX).',
        code: 'INVALID_PHONE',
      });
    }

    // 2. Invisible checks (honeypot, signed form-start timestamp + nonce, Turnstile)
    await this.abuseService.verifyFormAntiBotChecks({
      honeypot: dto.website,
      companyWebsite: dto.companyWebsite,
      formToken: dto.formToken,
      turnstileToken: dto.turnstileToken,
      clientIp: params.clientIp,
      route,
    });

    // 3. Name and address sanity checks
    this.abuseService.validateNameAndAddress(
      dto.recipientName,
      dto.addressLine,
    );

    const resolvedZone = resolveDeliveryZoneFromCity(
      dto.city || dto.district || '',
      dto.deliveryZone,
    );
    const resolvedCity = (
      dto.city ||
      dto.district ||
      (resolvedZone === 'inside_dhaka' ? 'Inside Dhaka' : 'Outside Dhaka')
    ).trim();
    const resolvedArea = (dto.area || '').trim();

    const protection = await this.abuseService.getOrderProtectionConfig();
    const ipHash = this.abuseService.computeIpHash(params.clientIp);
    const addressHash = this.abuseService.computeAddressHash(
      dto.addressLine,
      resolvedArea || resolvedCity,
      resolvedCity,
    );

    // 4. Per-phone / per-IP / cooldown rate limits (§13.2)
    await this.abuseService.consumeRateBucket({
      key: `orders:phone:${phoneNormalized}`,
      limit: protection.rateLimits.ordersPerPhonePerHour,
      windowMs: 3_600_000,
      route,
      res: params.res,
    });
    await this.abuseService.consumeRateBucket({
      key: `orders:ip:${ipHash}`,
      limit: protection.rateLimits.ordersPerIpPerHour,
      windowMs: 3_600_000,
      route,
      res: params.res,
    });
    if (protection.rateLimits.ordersCooldownSeconds > 0) {
      await this.abuseService.consumeRateBucket({
        key: `orders:cooldown:${ipHash}`,
        limit: 1,
        windowMs: protection.rateLimits.ordersCooldownSeconds * 1000,
        route,
        res: params.res,
      });
    }

    // 5. Blocklist check (§13.3)
    await this.abuseService.assertNotBlocklisted({
      phoneNormalized,
      email: dto.email,
      addressHash,
      ipHash,
      route,
    });

    // 6. Payment method toggle check
    const publicSettings = await this.settingsService.getPublicSettings();
    if (
      dto.paymentMethod === 'cod' &&
      !publicSettings.paymentMethods.codEnabled
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Cash on Delivery is currently unavailable.',
        code: 'PAYMENT_METHOD_DISABLED',
      });
    }
    if (
      dto.paymentMethod === 'bkash_manual' &&
      !publicSettings.paymentMethods.bkashManualEnabled
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'bKash Manual payment is currently unavailable.',
        code: 'PAYMENT_METHOD_DISABLED',
      });
    }

    // 7. Merge duplicate variant rows & enforce quantity caps
    const qtyByVariant = new Map<string, number>();
    for (const item of dto.items) {
      qtyByVariant.set(
        item.variantId,
        (qtyByVariant.get(item.variantId) ?? 0) + item.qty,
      );
    }

    let totalQty = 0;
    for (const qty of qtyByVariant.values()) {
      if (qty > protection.maxQtyPerVariant) {
        throw new BadRequestException({
          statusCode: 400,
          message: `Maximum ${protection.maxQtyPerVariant} units allowed per variant.`,
          code: 'MAX_QTY_EXCEEDED',
        });
      }
      totalQty += qty;
    }
    if (totalQty > protection.maxItemsPerOrder) {
      throw new BadRequestException({
        statusCode: 400,
        message: `Maximum ${protection.maxItemsPerOrder} items allowed per order.`,
        code: 'MAX_ORDER_ITEMS_EXCEEDED',
      });
    }

    const variantIds = Array.from(qtyByVariant.keys());
    const variantRows = await this.db
      .select({
        variantId: productVariants.id,
        size: productVariants.size,
        colour: productVariants.colour,
        priceOverride: productVariants.priceOverride,
        stockQty: productVariants.stockQty,
        productId: products.id,
        productName: products.name,
        basePrice: products.basePrice,
        status: products.status,
        deletedAt: products.deletedAt,
      })
      .from(productVariants)
      .innerJoin(products, eq(productVariants.productId, products.id))
      .where(inArray(productVariants.id, variantIds));

    if (variantRows.length !== variantIds.length) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'One or more selected items are no longer available.',
        code: 'VARIANT_NOT_FOUND',
      });
    }

    const productIds = Array.from(new Set(variantRows.map((v) => v.productId)));
    const imageRows = await this.db
      .select({
        productId: productImages.productId,
        url: productImages.url,
      })
      .from(productImages)
      .where(inArray(productImages.productId, productIds))
      .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder));
    const imageMap = new Map<string, string>();
    for (const img of imageRows) {
      if (!imageMap.has(img.productId)) {
        imageMap.set(img.productId, img.url);
      }
    }

    let subtotal = 0;
    const preparedItems = variantRows.map((v) => {
      if (v.status !== 'active' || v.deletedAt) {
        throw new BadRequestException({
          statusCode: 400,
          message: `${v.productName} is not currently available.`,
          code: 'PRODUCT_UNAVAILABLE',
        });
      }
      const qty = qtyByVariant.get(v.variantId)!;
      if (v.stockQty < qty) {
        throw new ConflictException({
          statusCode: 409,
          message: `Insufficient stock for ${v.productName} (${v.size}/${v.colour}).`,
          code: 'INSUFFICIENT_STOCK',
        });
      }
      const unitPrice = v.priceOverride ?? v.basePrice;
      const lineTotal = unitPrice * qty;
      subtotal += lineTotal;
      return {
        productId: v.productId,
        variantId: v.variantId,
        nameSnapshot: v.productName,
        size: v.size,
        colour: v.colour,
        unitPrice,
        qty,
        lineTotal,
        imageUrlSnapshot: imageMap.get(v.productId) ?? null,
      };
    });

    // 8. Delivery charge + coupon calculation
    let deliveryCharge =
      resolvedZone === 'inside_dhaka'
        ? publicSettings.deliveryCharges.insideDhakaPaisa
        : publicSettings.deliveryCharges.outsideDhakaPaisa;

    if (
      publicSettings.deliveryCharges.freeDeliveryThresholdPaisa !== null &&
      subtotal >= publicSettings.deliveryCharges.freeDeliveryThresholdPaisa
    ) {
      deliveryCharge = 0;
    }

    let couponId: string | null = null;
    let discountTotal = 0;
    if (dto.couponCode) {
      const evaluated = await this.couponsService.evaluateCoupon({
        code: dto.couponCode,
        subtotalPaisa: subtotal,
        deliveryZone: resolvedZone,
        phone: phoneNormalized,
      });
      couponId = evaluated.couponId;
      if (evaluated.freeDelivery) {
        deliveryCharge = 0;
      } else {
        discountTotal = evaluated.discountTotalPaisa;
      }
    }

    const grandTotal = Math.max(0, subtotal + deliveryCharge - discountTotal);

    // 8b. 5-minute duplicate cooldown: block identical phone + same total within 5 minutes
    const duplicateCutoff = new Date(Date.now() - 5 * 60_000);
    const [recentDuplicate] = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.phoneNormalized, phoneNormalized),
          eq(orders.grandTotal, grandTotal),
          sql`${orders.status} <> 'cancelled'`,
          gte(orders.createdAt, duplicateCutoff),
        ),
      )
      .limit(1);

    if (recentDuplicate) {
      throw new ConflictException({
        statusCode: 409,
        message:
          'A matching order was just placed with this phone number. Please wait 5 minutes before ordering again.',
        code: 'DUPLICATE_ORDER_COOLDOWN',
      });
    }

    // 9. COD risk scoring + open pending hoarding cap (§13.3)
    const risk = await this.abuseService.assessCodRisk({
      phoneNormalized,
      ipHash,
      addressLine: dto.addressLine,
      area: resolvedArea || resolvedCity,
      district: resolvedCity,
      grandTotalPaisa: grandTotal,
      protection,
      route,
    });

    const expiresAt = new Date(
      Date.now() + protection.pendingAutoCancelHours * 3_600_000,
    );

    const customerUserId =
      params.user?.type === 'customer' ? params.user.id : null;

    // 10. Atomic DB transaction: conditional stock decrement + order + items + payment + history
    let createdOrder: { orderId: string; customerId: string | null };
    try {
      createdOrder = await this.db.transaction(async (tx) => {
        for (const item of preparedItems) {
          const [decremented] = await tx
            .update(productVariants)
            .set({
              stockQty: sql`${productVariants.stockQty} - ${item.qty}`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(productVariants.id, item.variantId),
                gte(productVariants.stockQty, item.qty),
              ),
            )
            .returning({ id: productVariants.id });

          if (!decremented) {
            throw new ConflictException({
              statusCode: 409,
              message: `Insufficient stock for ${item.nameSnapshot} (${item.size}/${item.colour}).`,
              code: 'INSUFFICIENT_STOCK',
            });
          }
        }

        if (couponId) {
          const [updatedCoupon] = await tx
            .update(coupons)
            .set({
              usedCount: sql`${coupons.usedCount} + 1`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(coupons.id, couponId),
                or(
                  sql`${coupons.usageLimit} is null`,
                  sql`${coupons.usedCount} < ${coupons.usageLimit}`,
                ),
              ),
            )
            .returning({ id: coupons.id });

          if (!updatedCoupon) {
            throw new BadRequestException({
              statusCode: 400,
              message: 'This coupon has reached its usage limit.',
              code: 'COUPON_LIMIT_REACHED',
            });
          }
        }

        let resolvedCustomerId = customerUserId;
        if (!resolvedCustomerId && dto.email) {
          const [existingCustomer] = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(eq(customers.email, dto.email))
            .limit(1);

          if (existingCustomer) {
            resolvedCustomerId = existingCustomer.id;
          } else {
            const [guestCustomer] = await tx
              .insert(customers)
              .values({
                name: dto.recipientName,
                email: dto.email,
                phone: phoneNormalized,
              })
              .returning({ id: customers.id });
            resolvedCustomerId = guestCustomer.id;
          }
        }

        const isBkash = dto.paymentMethod === 'bkash_manual';
        const [order] = await tx
          .insert(orders)
          .values({
            customerId: resolvedCustomerId,
            status: 'pending',
            subtotal,
            deliveryCharge,
            discountTotal,
            grandTotal,
            paymentMethod: dto.paymentMethod,
            paymentStatus: isBkash ? 'pending_verification' : 'unpaid',
            bkashTxnId: isBkash ? dto.bkashTxnId! : null,
            deliveryZone: resolvedZone,
            shippingSnapshot: {
              recipientName: dto.recipientName,
              phone: phoneNormalized,
              addressLine: dto.addressLine,
              area: resolvedArea,
              district: resolvedCity,
              zone: resolvedZone,
            },
            couponId,
            idempotencyKey,
            campaignSource: dto.campaignSource ?? null,
            codAmount: isBkash ? 0 : grandTotal,
            phoneNormalized,
            ipHash,
            riskScore: risk.riskScore,
            riskFlags: risk.riskFlags,
            needsReview: risk.needsReview,
            expiresAt,
          })
          .returning();

        for (const item of preparedItems) {
          await tx.insert(orderItems).values({
            orderId: order.id,
            ...item,
          });

          await tx.insert(stockMovements).values({
            variantId: item.variantId,
            delta: -item.qty,
            reason: 'order',
            refId: order.orderNumber,
            note: `Order ${order.orderNumber} checkout`,
          });
        }

        await tx.insert(payments).values({
          orderId: order.id,
          method: dto.paymentMethod,
          amount: grandTotal,
          status: isBkash ? 'pending_verification' : 'unpaid',
          providerRef: isBkash ? dto.bkashTxnId! : null,
        });

        await tx.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: null,
          toStatus: 'pending',
          actor: resolvedCustomerId ? 'customer' : 'system',
          actorId: resolvedCustomerId,
          note: isBkash
            ? 'Order placed with bKash Manual payment'
            : 'Order placed with Cash on Delivery',
        });

        return {
          orderId: order.id,
          customerId: resolvedCustomerId ?? null,
        };
      });
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        // Could be duplicate idempotencyKey race or duplicate bKash txn ID
        const [replay] = await this.db
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.idempotencyKey, idempotencyKey))
          .limit(1);
        if (replay) {
          return this.formatPublicOrderConfirmation(replay.id);
        }
        throw new ConflictException({
          statusCode: 409,
          message: 'This bKash Transaction ID has already been used.',
          code: 'DUPLICATE_BKASH_TXN',
        });
      }
      throw error;
    }

    const confirmation = await this.formatPublicOrderConfirmation(
      createdOrder.orderId,
    );

    try {
      await this.marketingService.markCartConverted({
        orderId: confirmation.id,
        customerId: createdOrder.customerId,
        guestToken: dto.guestToken ?? null,
        phoneNormalized,
      });

      const shopUrl = (
        this.config.get('SHOP_URL', { infer: true }) || ''
      ).replace(/\/+$/, '');

      await this.marketingService.dispatchCapiEvent({
        eventName: 'Purchase',
        eventId: confirmation.orderNumber,
        orderId: confirmation.id,
        eventSourceUrl: shopUrl
          ? `${shopUrl}/order-success?order=${encodeURIComponent(confirmation.orderNumber)}`
          : undefined,
        clientIp: params.clientIp,
        userAgent: params.userAgent,
        fbp: dto.fbp,
        fbc: dto.fbc,
        email: dto.email ?? null,
        phone: phoneNormalized,
        valuePaisa: confirmation.grandTotal,
        contentIds: confirmation.items.map((i) => i.productId),
        numItems: confirmation.items.reduce((acc, i) => acc + i.qty, 0),
      });

      await this.notificationsService.notifyAdminOrderAlert({
        orderNumber: confirmation.orderNumber,
        grandTotal: confirmation.grandTotal,
        paymentMethod: confirmation.paymentMethod,
      });
    } catch {
      // Do not fail completed checkout on marketing/notification dispatch
    }

    return confirmation;
  }

  private async formatPublicOrderConfirmation(orderId: string) {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const items = await this.db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    const receiptToken = signOrderReceiptToken(
      this.abuseService.getFormSecret(),
      order.orderNumber,
    );

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      subtotal: order.subtotal,
      deliveryCharge: order.deliveryCharge,
      discountTotal: order.discountTotal,
      grandTotal: order.grandTotal,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      deliveryZone: order.deliveryZone,
      needsReview: order.needsReview,
      createdAt: order.createdAt.toISOString(),
      receiptToken,
      items,
    };
  }

  private maskPhone(phoneNormalized: string): string {
    const clean = phoneNormalized.trim();
    if (clean.length <= 7) return '****';
    return `${clean.slice(0, 6)}****${clean.slice(-3)}`;
  }

  async getSignedOrderReceipt(orderNumberRaw: string, receiptToken: string) {
    const orderNumber = orderNumberRaw.trim().toUpperCase();
    const valid = verifyOrderReceiptToken(
      this.abuseService.getFormSecret(),
      receiptToken.trim(),
      orderNumber,
    );
    if (!valid) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid or expired order receipt link.',
        code: 'INVALID_RECEIPT_TOKEN',
      });
    }

    const [order] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.orderNumber, orderNumber))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order receipt not found.',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const items = await this.db
      .select({
        id: orderItems.id,
        productId: orderItems.productId,
        variantId: orderItems.variantId,
        nameSnapshot: orderItems.nameSnapshot,
        size: orderItems.size,
        colour: orderItems.colour,
        sku: productVariants.sku,
        unitPrice: orderItems.unitPrice,
        qty: orderItems.qty,
        lineTotal: orderItems.lineTotal,
        imageUrlSnapshot: orderItems.imageUrlSnapshot,
      })
      .from(orderItems)
      .leftJoin(productVariants, eq(orderItems.variantId, productVariants.id))
      .where(eq(orderItems.orderId, order.id));

    return {
      orderNumber: order.orderNumber,
      status: order.status,
      subtotal: order.subtotal,
      deliveryCharge: order.deliveryCharge,
      discountTotal: order.discountTotal,
      grandTotal: order.grandTotal,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      deliveryZone: order.deliveryZone,
      shippingName: order.shippingSnapshot.recipientName,
      maskedPhone: this.maskPhone(order.phoneNormalized),
      shippingAddress: formatShippingAddress(order.shippingSnapshot),
      courierProvider: order.courierProvider,
      courierName: order.courierName,
      courierMode: order.courierMode,
      courierTrackingCode: order.courierTrackingCode ?? order.trackingCode,
      trackingCode: order.trackingCode ?? order.courierTrackingCode,
      createdAt: order.createdAt.toISOString(),
      items,
    };
  }

  async trackOrder(query: TrackOrderQueryDto) {
    const route = '/api/v1/orders/track';
    const orderNumber = query.orderNumber.trim().toUpperCase();

    let phoneNormalized: string;
    try {
      phoneNormalized = normalizeBdPhone(query.phone);
    } catch {
      throw new NotFoundException(TRACK_NOT_FOUND_BODY);
    }

    if (this.abuseService.isTrackLocked(orderNumber, phoneNormalized)) {
      throw new NotFoundException(TRACK_NOT_FOUND_BODY);
    }

    const [order] = await this.db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.orderNumber, orderNumber),
          eq(orders.phoneNormalized, phoneNormalized),
        ),
      )
      .limit(1);

    if (!order) {
      await this.abuseService.recordTrackFailure(
        orderNumber,
        phoneNormalized,
        route,
      );
      throw new NotFoundException(TRACK_NOT_FOUND_BODY);
    }

    this.abuseService.clearTrackFailures(orderNumber, phoneNormalized);

    const [items, history] = await Promise.all([
      this.db
        .select({
          id: orderItems.id,
          nameSnapshot: orderItems.nameSnapshot,
          size: orderItems.size,
          colour: orderItems.colour,
          sku: productVariants.sku,
          unitPrice: orderItems.unitPrice,
          qty: orderItems.qty,
          lineTotal: orderItems.lineTotal,
          imageUrlSnapshot: orderItems.imageUrlSnapshot,
        })
        .from(orderItems)
        .leftJoin(productVariants, eq(orderItems.variantId, productVariants.id))
        .where(eq(orderItems.orderId, order.id)),
      this.db
        .select({
          fromStatus: orderStatusHistory.fromStatus,
          toStatus: orderStatusHistory.toStatus,
          actor: orderStatusHistory.actor,
          note: orderStatusHistory.note,
          createdAt: orderStatusHistory.createdAt,
        })
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, order.id))
        .orderBy(asc(orderStatusHistory.createdAt)),
    ]);

    const receiptToken = signOrderReceiptToken(
      this.abuseService.getFormSecret(),
      order.orderNumber,
    );

    return {
      orderNumber: order.orderNumber,
      status: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      deliveryZone: order.deliveryZone,
      shippingName: order.shippingSnapshot.recipientName,
      maskedPhone: this.maskPhone(order.phoneNormalized),
      shippingAddress: formatShippingAddress(order.shippingSnapshot),
      receiptToken,
      subtotal: order.subtotal,
      deliveryCharge: order.deliveryCharge,
      discountTotal: order.discountTotal,
      grandTotal: order.grandTotal,
      courierProvider: order.courierProvider,
      courierName: order.courierName,
      courierMode: order.courierMode,
      courierTrackingCode: order.courierTrackingCode ?? order.trackingCode,
      trackingCode: order.trackingCode ?? order.courierTrackingCode,
      createdAt: order.createdAt.toISOString(),
      items,
      statusHistory: history.map((h) => ({
        ...h,
        createdAt: h.createdAt.toISOString(),
      })),
    };
  }

  // ================= ADMIN ORDERS =================

  async listAdminOrders(query: AdminOrdersQueryDto) {
    const conditions = [];
    if (query.status) conditions.push(eq(orders.status, query.status));
    if (query.needsReview !== undefined) {
      conditions.push(eq(orders.needsReview, query.needsReview));
    }
    if (query.date) {
      const start = new Date(`${query.date}T00:00:00.000+06:00`);
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      conditions.push(gte(orders.createdAt, start), lt(orders.createdAt, end));
    }
    if (query.q) {
      const term = `%${query.q}%`;
      conditions.push(
        or(
          ilike(orders.orderNumber, term),
          ilike(orders.phoneNormalized, term),
          sql`${orders.shippingSnapshot}->>'recipientName' ilike ${term}`,
        )!,
      );
    }

    const whereClause = conditions.length ? and(...conditions) : undefined;
    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(orders)
      .where(whereClause);

    const items = await this.db
      .select()
      .from(orders)
      .where(whereClause)
      .orderBy(desc(orders.needsReview), desc(orders.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  private async computeCustomerHistoriesByPhone(
    orderRows: Array<{
      id: string;
      phoneNormalized: string;
      riskScore: number;
      needsReview: boolean;
    }>,
  ): Promise<Map<string, AdminCustomerHistorySummaryDto>> {
    const result = new Map<string, AdminCustomerHistorySummaryDto>();
    if (orderRows.length === 0) return result;

    const phones = Array.from(
      new Set(orderRows.map((o) => o.phoneNormalized).filter(Boolean)),
    );
    const allPhoneOrders =
      phones.length > 0
        ? await this.db
            .select({
              id: orders.id,
              phoneNormalized: orders.phoneNormalized,
              status: orders.status,
            })
            .from(orders)
            .where(inArray(orders.phoneNormalized, phones))
        : [];

    for (const order of orderRows) {
      const prior = allPhoneOrders.filter(
        (p) => p.phoneNormalized === order.phoneNormalized && p.id !== order.id,
      );
      const deliveredCount = prior.filter((p) => p.status === 'delivered').length;
      const returnedCount = prior.filter(
        (p) => p.status === 'returned' || p.status === 'delivery_failed',
      ).length;
      const cancelledCount = prior.filter((p) => p.status === 'cancelled').length;
      const totalOrders = prior.length + 1;

      let badge: AdminCustomerHistorySummaryDto['badge'] = 'first_time';
      let badgeLabel = 'First-Time Buyer';
      let internalNote =
        'First-time phone on record. Standard confirmation call recommended.';

      if (
        returnedCount >= 2 ||
        (returnedCount >= 1 && deliveredCount === 0) ||
        order.riskScore >= 60
      ) {
        badge = 'high_return_risk';
        badgeLabel = 'High Return Risk';
        internalNote = `${returnedCount} prior returned/failed order(s), ${deliveredCount} delivered. Verify full address & COD readiness before dispatch.`;
      } else if (deliveredCount >= 2 && returnedCount === 0) {
        badge = 'repeat_vip';
        badgeLabel = 'Repeat VIP';
        internalNote = `Trusted repeat buyer with ${deliveredCount} prior delivered order(s) and 0 returns.`;
      } else if (
        order.riskScore >= 30 ||
        order.needsReview ||
        cancelledCount >= 1 ||
        returnedCount >= 1
      ) {
        badge = 'verify_call';
        badgeLabel = 'Verify Call';
        internalNote = `${deliveredCount} delivered / ${returnedCount} returned / ${cancelledCount} cancelled previously. Confirm delivery landmark before shipping.`;
      } else if (deliveredCount === 1) {
        badge = 'repeat_vip';
        badgeLabel = 'Repeat Buyer';
        internalNote = '1 prior delivered order with zero returns.';
      }

      result.set(order.id, {
        totalOrders,
        deliveredCount,
        returnedCount,
        cancelledCount,
        badge,
        badgeLabel,
        internalNote,
      });
    }
    return result;
  }

  async getOrdersPrintBatch(dto: PrintBatchOrdersDto) {
    const conditions = [];
    if (dto.orderIds && dto.orderIds.length > 0) {
      conditions.push(inArray(orders.id, dto.orderIds.slice(0, 100)));
    } else {
      if (dto.status) conditions.push(eq(orders.status, dto.status));
      if (dto.needsReview !== undefined) {
        conditions.push(eq(orders.needsReview, dto.needsReview));
      }
      if (dto.date) {
        const start = new Date(`${dto.date}T00:00:00.000+06:00`);
        const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
        conditions.push(gte(orders.createdAt, start), lt(orders.createdAt, end));
      }
      if (dto.q) {
        const term = `%${dto.q}%`;
        conditions.push(
          or(
            ilike(orders.orderNumber, term),
            ilike(orders.phoneNormalized, term),
            sql`${orders.shippingSnapshot}->>'recipientName' ilike ${term}`,
          )!,
        );
      }
      if (dto.courier && dto.courier !== 'all') {
        const courierTerm = `%${dto.courier.trim()}%`;
        conditions.push(
          or(
            ilike(orders.courierName, courierTerm),
            ilike(orders.courierProvider, courierTerm),
          )!,
        );
      }
    }

    const whereClause = conditions.length ? and(...conditions) : undefined;
    const orderRows = await this.db
      .select()
      .from(orders)
      .where(whereClause)
      .orderBy(desc(orders.createdAt))
      .limit(Math.min(100, dto.limit ?? 100));

    if (orderRows.length === 0) {
      return [];
    }

    const orderIds = orderRows.map((o) => o.id);
    const [allItems, historyMap] = await Promise.all([
      this.db
        .select({
          id: orderItems.id,
          orderId: orderItems.orderId,
          productId: orderItems.productId,
          variantId: orderItems.variantId,
          nameSnapshot: orderItems.nameSnapshot,
          size: orderItems.size,
          colour: orderItems.colour,
          sku: productVariants.sku,
          unitPrice: orderItems.unitPrice,
          qty: orderItems.qty,
          lineTotal: orderItems.lineTotal,
          imageUrlSnapshot: orderItems.imageUrlSnapshot,
        })
        .from(orderItems)
        .leftJoin(productVariants, eq(orderItems.variantId, productVariants.id))
        .where(inArray(orderItems.orderId, orderIds)),
      this.computeCustomerHistoriesByPhone(orderRows),
    ]);

    const itemsByOrder = new Map<string, typeof allItems>();
    for (const item of allItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }

    const rowMap = new Map(orderRows.map((o) => [o.id, o]));
    const orderedRows =
      dto.orderIds && dto.orderIds.length > 0
        ? dto.orderIds
            .map((id) => rowMap.get(id))
            .filter((o): o is NonNullable<typeof o> => Boolean(o))
        : orderRows;

    return orderedRows.map((order) => ({
      ...order,
      customerHistory: historyMap.get(order.id),
      items: (itemsByOrder.get(order.id) ?? []).map(({ orderId: _oid, ...rest }) => rest),
      statusHistory: [],
      payments: [],
    }));
  }

  async getAdminOrderById(id: string) {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, id))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const [items, history, paymentRows, historyMap] = await Promise.all([
      this.db
        .select({
          id: orderItems.id,
          orderId: orderItems.orderId,
          productId: orderItems.productId,
          variantId: orderItems.variantId,
          nameSnapshot: orderItems.nameSnapshot,
          size: orderItems.size,
          colour: orderItems.colour,
          sku: productVariants.sku,
          unitPrice: orderItems.unitPrice,
          qty: orderItems.qty,
          lineTotal: orderItems.lineTotal,
          imageUrlSnapshot: orderItems.imageUrlSnapshot,
        })
        .from(orderItems)
        .leftJoin(productVariants, eq(orderItems.variantId, productVariants.id))
        .where(eq(orderItems.orderId, order.id)),
      this.db
        .select()
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, order.id))
        .orderBy(asc(orderStatusHistory.createdAt)),
      this.db
        .select()
        .from(payments)
        .where(eq(payments.orderId, order.id))
        .orderBy(desc(payments.createdAt)),
      this.computeCustomerHistoriesByPhone([order]),
    ]);

    return {
      ...order,
      customerHistory: historyMap.get(order.id),
      items,
      statusHistory: history,
      payments: paymentRows,
    };
  }

  async logConfirmationCall(
    orderId: string,
    dto: ConfirmCallDto,
    adminId: string,
  ) {
    const now = new Date();
    const outcome = await this.db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);
      if (!order) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Order not found',
          code: 'ORDER_NOT_FOUND',
        });
      }

      const nextStatus: OrderStatus =
        dto.confirmOrder && order.status === 'pending'
          ? 'confirmed'
          : order.status;

      await tx
        .update(orders)
        .set({
          confirmationCalledAt: now,
          confirmationCalledBy: adminId,
          confirmationNote: dto.note,
          status: nextStatus,
          expiresAt: nextStatus === 'confirmed' ? null : order.expiresAt,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      if (nextStatus !== order.status) {
        await tx.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: order.status,
          toStatus: nextStatus,
          actor: 'admin',
          actorId: adminId,
          note: `Confirmed after call: ${dto.note}`,
        });
      }

      return {
        becameConfirmed: nextStatus === 'confirmed' && nextStatus !== order.status,
        orderNumber: order.orderNumber,
        phoneNormalized: order.phoneNormalized,
        grandTotal: order.grandTotal,
        recipientName: order.shippingSnapshot.recipientName,
      };
    });

    if (outcome.becameConfirmed) {
      try {
        await this.notificationsService.notifyOrderConfirmedWhatsApp(outcome);
      } catch {
        // Non-fatal
      }
    }

    return this.getAdminOrderById(orderId);
  }

  async updateOrderStatus(
    orderId: string,
    dto: UpdateOrderStatusDto,
    adminId: string,
  ) {
    const now = new Date();

    const transition = await this.db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);

      if (!order) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Order not found',
          code: 'ORDER_NOT_FOUND',
        });
      }

      if (order.status === dto.status) return null;

      const allowed = VALID_TRANSITIONS[order.status] ?? [];
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException({
          statusCode: 400,
          message: `Cannot transition order from ${order.status} to ${dto.status}.`,
          code: 'INVALID_STATUS_TRANSITION',
        });
      }

      if (
        dto.status === 'confirmed' &&
        order.needsReview &&
        !order.confirmationCalledAt
      ) {
        throw new BadRequestException({
          statusCode: 400,
          message:
            'Flagged orders require a logged confirmation call before confirming.',
          code: 'CONFIRMATION_CALL_REQUIRED',
        });
      }

      await tx
        .update(orders)
        .set({
          status: dto.status,
          expiresAt: dto.status === 'confirmed' ? null : order.expiresAt,
          paymentStatus:
            dto.status === 'delivered' && order.paymentMethod === 'cod'
              ? 'paid'
              : order.paymentStatus,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      // Restock on cancellation (from pending/confirmed) or physical return receipt
      if (
        (dto.status === 'cancelled' &&
          (order.status === 'pending' || order.status === 'confirmed')) ||
        dto.status === 'returned'
      ) {
        const items = await tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, order.id));

        for (const item of items) {
          await tx
            .update(productVariants)
            .set({
              stockQty: sql`${productVariants.stockQty} + ${item.qty}`,
              updatedAt: now,
            })
            .where(eq(productVariants.id, item.variantId));

          await tx.insert(stockMovements).values({
            variantId: item.variantId,
            delta: item.qty,
            reason: dto.status === 'returned' ? 'return' : 'cancel',
            refId: order.orderNumber,
            adminId,
            note: dto.note ?? `Order ${dto.status}`,
          });
        }
      }

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: dto.status,
        actor: 'admin',
        actorId: adminId,
        note: dto.note ?? null,
      });

      return {
        toStatus: dto.status,
        orderNumber: order.orderNumber,
        phoneNormalized: order.phoneNormalized,
        grandTotal: order.grandTotal,
        recipientName: order.shippingSnapshot.recipientName,
      };
    });

    if (transition) {
      try {
        if (transition.toStatus === 'confirmed') {
          await this.notificationsService.notifyOrderConfirmedWhatsApp(
            transition,
          );
        } else if (transition.toStatus === 'delivered') {
          await this.notificationsService.notifyOrderDeliveredWhatsApp(
            transition,
          );
        }
      } catch {
        // Non-fatal
      }
    }

    return this.getAdminOrderById(orderId);
  }

  async verifyBkashPayment(
    orderId: string,
    dto: VerifyBkashDto,
    adminId: string,
  ) {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);
      if (!order) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Order not found',
          code: 'ORDER_NOT_FOUND',
        });
      }
      if (order.paymentMethod !== 'bkash_manual') {
        throw new BadRequestException({
          statusCode: 400,
          message: 'This order does not use bKash Manual payment.',
          code: 'NOT_BKASH_MANUAL',
        });
      }

      const nextPaymentStatus = dto.action === 'approve' ? 'paid' : 'unpaid';
      await tx
        .update(orders)
        .set({
          paymentStatus: nextPaymentStatus,
          codAmount: dto.action === 'approve' ? 0 : order.grandTotal,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      await tx
        .update(payments)
        .set({
          status: nextPaymentStatus,
          verifiedBy: adminId,
          verifiedAt: now,
          rawPayload: { verifiedAction: dto.action, note: dto.note ?? null },
          updatedAt: now,
        })
        .where(eq(payments.orderId, order.id));
    });

    return this.getAdminOrderById(orderId);
  }

  async markOrderAsFake(
    orderId: string,
    dto: MarkFakeDto,
    adminId: string,
  ) {
    const now = new Date();
    const order = await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);
      if (!existing) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Order not found',
          code: 'ORDER_NOT_FOUND',
        });
      }
      if (existing.status !== 'pending' && existing.status !== 'confirmed') {
        throw new BadRequestException({
          statusCode: 400,
          message: `Cannot mark order in status ${existing.status} as fake.`,
          code: 'INVALID_STATUS_TRANSITION',
        });
      }

      const [updated] = await tx
        .update(orders)
        .set({
          status: 'cancelled',
          confirmationNote: `MARKED FAKE: ${dto.reason}`,
          confirmationCalledAt: existing.confirmationCalledAt ?? now,
          confirmationCalledBy: existing.confirmationCalledBy ?? adminId,
          expiresAt: null,
          updatedAt: now,
        })
        .where(eq(orders.id, existing.id))
        .returning();

      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, existing.id));

      for (const item of items) {
        await tx
          .update(productVariants)
          .set({
            stockQty: sql`${productVariants.stockQty} + ${item.qty}`,
            updatedAt: now,
          })
          .where(eq(productVariants.id, item.variantId));

        await tx.insert(stockMovements).values({
          variantId: item.variantId,
          delta: item.qty,
          reason: 'cancel',
          refId: existing.orderNumber,
          adminId,
          note: `Marked fake: ${dto.reason}`,
        });
      }

      await tx.insert(orderStatusHistory).values({
        orderId: existing.id,
        fromStatus: existing.status,
        toStatus: 'cancelled',
        actor: 'admin',
        actorId: adminId,
        note: `Marked fake: ${dto.reason}`,
      });

      return updated;
    });

    if (dto.blockPhone) {
      await this.abuseService.upsertPhoneBlock(
        order.phoneNormalized,
        `Marked fake on ${order.orderNumber}: ${dto.reason}`,
        adminId,
      );
    }

    return this.getAdminOrderById(orderId);
  }

  async bookCourier(orderId: string, adminId: string) {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    if (order.needsReview && !order.confirmationCalledAt) {
      throw new BadRequestException({
        statusCode: 400,
        message:
          'Flagged orders require a logged confirmation call before courier booking.',
        code: 'CONFIRMATION_CALL_REQUIRED',
      });
    }

    if (order.status !== 'confirmed') {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Only confirmed orders can be booked with a courier.',
        code: 'ORDER_NOT_CONFIRMED',
      });
    }

    if (order.consignmentId) {
      return this.getAdminOrderById(orderId);
    }

    const snap = order.shippingSnapshot;
    const codAmountTaka = Math.round(order.codAmount / 100);
    const booked = await this.courierProvider.book({
      orderNumber: order.orderNumber,
      recipientName: snap.recipientName,
      recipientPhone: snap.phone,
      recipientAddress: formatShippingAddress(snap),
      codAmountTaka,
    });

    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({
          status: 'shipped',
          courierProvider: 'steadfast_api',
          courierName: 'Steadfast',
          courierMode: 'api',
          consignmentId: booked.consignmentId,
          trackingCode: booked.trackingCode,
          courierTrackingCode: booked.trackingCode,
          dispatchedAt: now,
          expiresAt: null,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: 'confirmed',
        toStatus: 'shipped',
        actor: 'admin',
        actorId: adminId,
        note: `Booked with Steadfast API (tracking: ${booked.trackingCode})`,
      });
    });

    try {
      await this.notificationsService.notifyOrderShippedWhatsApp({
        orderNumber: order.orderNumber,
        phoneNormalized: order.phoneNormalized,
        trackingCode: booked.trackingCode,
        recipientName: snap.recipientName,
      });
    } catch {
      // Non-fatal
    }

    return this.getAdminOrderById(orderId);
  }

  async assignCourier(
    orderId: string,
    dto: AssignCourierDto,
    adminId: string,
  ) {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    if (order.status === 'cancelled' || order.status === 'returned') {
      throw new BadRequestException({
        statusCode: 400,
        message: `Cannot assign courier to a ${order.status} order.`,
        code: 'INVALID_STATUS_TRANSITION',
      });
    }

    if (order.needsReview && !order.confirmationCalledAt) {
      throw new BadRequestException({
        statusCode: 400,
        message:
          'Flagged orders require a logged confirmation call before courier dispatch.',
        code: 'CONFIRMATION_CALL_REQUIRED',
      });
    }

    const now = new Date();
    const snap = order.shippingSnapshot;
    const cleanNote = dto.note?.trim() || null;

    if (dto.courierProvider === 'steadfast_api') {
      const booked =
        order.consignmentId && order.courierMode === 'api' && order.trackingCode
          ? {
              consignmentId: order.consignmentId,
              trackingCode: order.trackingCode,
            }
          : await this.courierProvider.book({
              orderNumber: order.orderNumber,
              recipientName: snap.recipientName,
              recipientPhone: snap.phone,
              recipientAddress: formatShippingAddress(snap),
              codAmountTaka: Math.round(order.codAmount / 100),
              note: cleanNote ?? undefined,
            });

      const canShip =
        dto.markAsShipped &&
        (order.status === 'pending' ||
          order.status === 'confirmed' ||
          order.status === 'delivery_failed');
      const nextStatus: OrderStatus = canShip ? 'shipped' : order.status;

      await this.db.transaction(async (tx) => {
        await tx
          .update(orders)
          .set({
            status: nextStatus,
            courierProvider: 'steadfast_api',
            courierName: 'Steadfast',
            courierMode: 'api',
            consignmentId: booked.consignmentId,
            trackingCode: booked.trackingCode,
            courierTrackingCode: booked.trackingCode,
            courierNote: cleanNote,
            dispatchedAt: order.dispatchedAt ?? now,
            expiresAt: null,
            updatedAt: now,
          })
          .where(eq(orders.id, order.id));

        await tx.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: order.status,
          toStatus: nextStatus,
          actor: 'admin',
          actorId: adminId,
          note: `Sent via Steadfast (Auto API) · Tracking: ${booked.trackingCode}${cleanNote ? ` · ${cleanNote}` : ''}`,
        });
      });

      if (nextStatus === 'shipped' && order.status !== 'shipped') {
        try {
          await this.notificationsService.notifyOrderShippedWhatsApp({
            orderNumber: order.orderNumber,
            phoneNormalized: order.phoneNormalized,
            trackingCode: booked.trackingCode,
            recipientName: snap.recipientName,
          });
        } catch {
          // Non-fatal
        }
      }

      return this.getAdminOrderById(orderId);
    }

    const resolvedName =
      dto.courierProvider === 'manual'
        ? (dto.courierName?.trim() || 'Manual Courier')
        : MANUAL_COURIER_LABELS[dto.courierProvider];
    const cleanTracking = dto.trackingCode?.trim() || null;

    const canShip =
      dto.markAsShipped &&
      (order.status === 'pending' ||
        order.status === 'confirmed' ||
        order.status === 'delivery_failed');
    const nextStatus: OrderStatus = canShip ? 'shipped' : order.status;

    await this.db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({
          status: nextStatus,
          courierProvider: dto.courierProvider,
          courierName: resolvedName,
          courierMode: 'manual',
          trackingCode: cleanTracking,
          courierTrackingCode: cleanTracking,
          courierNote: cleanNote,
          dispatchedAt: now,
          expiresAt: null,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      const detailParts = [
        `Manual courier: ${resolvedName}`,
        cleanTracking ? `Tracking: ${cleanTracking}` : null,
        cleanNote ? `Note: ${cleanNote}` : null,
      ].filter(Boolean);

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: nextStatus,
        actor: 'admin',
        actorId: adminId,
        note: detailParts.join(' · '),
      });
    });

    if (nextStatus === 'shipped' && order.status !== 'shipped') {
      try {
        await this.notificationsService.notifyOrderShippedWhatsApp({
          orderNumber: order.orderNumber,
          phoneNormalized: order.phoneNormalized,
          trackingCode: cleanTracking,
          recipientName: snap.recipientName,
        });
      } catch {
        // Non-fatal
      }
    }

    return this.getAdminOrderById(orderId);
  }

  async handleCourierWebhook(
    provider: string,
    authHeader: string | undefined,
    body: CourierWebhookBodyDto,
  ) {
    if (provider !== 'steadfast') {
      throw new BadRequestException({
        statusCode: 400,
        message: `Unsupported courier provider: ${provider}`,
        code: 'UNSUPPORTED_PROVIDER',
      });
    }

    const configuredSecret = this.config.get('STEADFAST_WEBHOOK_SECRET', {
      infer: true,
    });
    if (!configuredSecret || !authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid webhook credentials',
        code: 'INVALID_WEBHOOK_SECRET',
      });
    }

    const providedSecret = authHeader.slice(7).trim();
    if (
      providedSecret.length !== configuredSecret.length ||
      !crypto.timingSafeEqual(
        Buffer.from(providedSecret),
        Buffer.from(configuredSecret),
      )
    ) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid webhook credentials',
        code: 'INVALID_WEBHOOK_SECRET',
      });
    }

    const consignmentId =
      body.consignment_id !== undefined
        ? String(body.consignment_id)
        : undefined;
    const orderNumber = body.invoice?.trim();

    if (!consignmentId && !orderNumber) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'consignment_id or invoice is required',
        code: 'INVALID_WEBHOOK_PAYLOAD',
      });
    }

    const [order] = await this.db
      .select()
      .from(orders)
      .where(
        consignmentId
          ? eq(orders.consignmentId, consignmentId)
          : eq(orders.orderNumber, orderNumber!),
      )
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found for webhook',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const mappedStatus = this.steadfastAdapter.mapSteadfastStatus(body.status);
    if (!mappedStatus || mappedStatus === order.status) {
      return { ok: true, idempotent: true, status: order.status };
    }

    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({
          status: mappedStatus,
          paymentStatus:
            mappedStatus === 'delivered' && order.paymentMethod === 'cod'
              ? 'paid'
              : order.paymentStatus,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      // Restock ONLY when parcel is physically returned, never on courier cancel signal
      if (mappedStatus === 'returned' && order.status !== 'returned') {
        const items = await tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, order.id));

        for (const item of items) {
          await tx
            .update(productVariants)
            .set({
              stockQty: sql`${productVariants.stockQty} + ${item.qty}`,
              updatedAt: now,
            })
            .where(eq(productVariants.id, item.variantId));

          await tx.insert(stockMovements).values({
            variantId: item.variantId,
            delta: item.qty,
            reason: 'return',
            refId: order.orderNumber,
            note: `Courier webhook returned (${body.status})`,
          });
        }
      }

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: mappedStatus,
        actor: 'courier',
        note: `Webhook (${provider}): ${JSON.stringify(body)}`,
      });
    });

    return { ok: true, status: mappedStatus };
  }

  // ================= WAREHOUSE PICK LIST =================

  async getOrdersPickList(dto: PickListOrdersDto) {
    const conditions = [];
    if (dto.orderIds && dto.orderIds.length > 0) {
      conditions.push(inArray(orders.id, dto.orderIds.slice(0, 200)));
    } else {
      if (dto.status) conditions.push(eq(orders.status, dto.status));
      if (dto.needsReview !== undefined) {
        conditions.push(eq(orders.needsReview, dto.needsReview));
      }
      if (dto.date) {
        const start = new Date(`${dto.date}T00:00:00.000+06:00`);
        const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
        conditions.push(gte(orders.createdAt, start), lt(orders.createdAt, end));
      }
      if (dto.q) {
        const term = `%${dto.q}%`;
        conditions.push(
          or(
            ilike(orders.orderNumber, term),
            ilike(orders.phoneNormalized, term),
            sql`${orders.shippingSnapshot}->>'recipientName' ilike ${term}`,
          )!,
        );
      }
      if (dto.courier && dto.courier !== 'all') {
        const courierTerm = `%${dto.courier.trim()}%`;
        conditions.push(
          or(
            ilike(orders.courierName, courierTerm),
            ilike(orders.courierProvider, courierTerm),
          )!,
        );
      }
    }

    const whereClause = conditions.length ? and(...conditions) : undefined;
    const orderRows = await this.db
      .select({ id: orders.id, orderNumber: orders.orderNumber })
      .from(orders)
      .where(whereClause)
      .orderBy(desc(orders.createdAt))
      .limit(Math.min(200, dto.limit ?? 200));

    const nowIso = new Date().toISOString();
    const dhakaStamp = new Date(Date.now() + 6 * 3_600_000)
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, '');
    const referenceId = `PICK-${dhakaStamp}-${String(orderRows.length).padStart(2, '0')}`;

    if (orderRows.length === 0) {
      return {
        referenceId,
        generatedAt: nowIso,
        totalOrders: 0,
        totalPieces: 0,
        items: [],
      };
    }

    const orderIds = orderRows.map((o) => o.id);
    const orderNumMap = new Map(orderRows.map((o) => [o.id, o.orderNumber]));

    const lineRows = await this.db
      .select({
        orderId: orderItems.orderId,
        variantId: orderItems.variantId,
        productName: orderItems.nameSnapshot,
        size: orderItems.size,
        colour: orderItems.colour,
        qty: orderItems.qty,
        sku: productVariants.sku,
        stockQty: productVariants.stockQty,
      })
      .from(orderItems)
      .leftJoin(productVariants, eq(orderItems.variantId, productVariants.id))
      .where(inArray(orderItems.orderId, orderIds));

    const grouped = new Map<
      string,
      {
        sku: string;
        productName: string;
        variantLabel: string;
        size: string;
        colour: string;
        totalQty: number;
        currentStock: number;
        orderNumberSet: Set<string>;
      }
    >();

    let totalPieces = 0;
    for (const row of lineRows) {
      const sku = row.sku || `${row.variantId.slice(0, 8).toUpperCase()}`;
      const key = `${sku}::${row.variantId}`;
      const orderNum = orderNumMap.get(row.orderId);
      totalPieces += row.qty;

      const existing = grouped.get(key);
      if (existing) {
        existing.totalQty += row.qty;
        if (orderNum) existing.orderNumberSet.add(orderNum);
      } else {
        const orderNumberSet = new Set<string>();
        if (orderNum) orderNumberSet.add(orderNum);
        grouped.set(key, {
          sku,
          productName: row.productName,
          variantLabel: `${row.size} / ${row.colour}`,
          size: row.size,
          colour: row.colour,
          totalQty: row.qty,
          currentStock: row.stockQty ?? 0,
          orderNumberSet,
        });
      }
    }

    const items = Array.from(grouped.values())
      .map((g) => {
        const orderNumbers = Array.from(g.orderNumberSet).sort();
        return {
          sku: g.sku,
          productName: g.productName,
          variantLabel: g.variantLabel,
          size: g.size,
          colour: g.colour,
          totalQty: g.totalQty,
          currentStock: g.currentStock,
          orderCount: orderNumbers.length,
          orderNumbers,
        };
      })
      .sort((a, b) => a.sku.localeCompare(b.sku));

    return {
      referenceId,
      generatedAt: nowIso,
      totalOrders: orderRows.length,
      totalPieces,
      items,
    };
  }

  // ================= MANUAL / PHONE ORDER =================

  async createManualOrder(dto: CreateManualOrderDto, adminId: string) {
    let phoneNormalized: string;
    try {
      phoneNormalized = normalizeBdPhone(dto.customerPhone);
    } catch {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Please enter a valid Bangladesh mobile number (01XXXXXXXXX).',
        code: 'INVALID_PHONE',
      });
    }

    const deliveryZone: DeliveryZone =
      dto.city === 'Inside Dhaka' ? 'inside_dhaka' : 'outside_dhaka';

    const qtyByVariant = new Map<string, number>();
    for (const item of dto.items) {
      qtyByVariant.set(
        item.variantId,
        (qtyByVariant.get(item.variantId) ?? 0) + item.qty,
      );
    }

    const variantIds = Array.from(qtyByVariant.keys());
    const variantRows = await this.db
      .select({
        variantId: productVariants.id,
        size: productVariants.size,
        colour: productVariants.colour,
        priceOverride: productVariants.priceOverride,
        stockQty: productVariants.stockQty,
        productId: products.id,
        productName: products.name,
        basePrice: products.basePrice,
        status: products.status,
        deletedAt: products.deletedAt,
      })
      .from(productVariants)
      .innerJoin(products, eq(productVariants.productId, products.id))
      .where(inArray(productVariants.id, variantIds));

    if (variantRows.length !== variantIds.length) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'One or more selected variants were not found.',
        code: 'VARIANT_NOT_FOUND',
      });
    }

    const productIds = Array.from(new Set(variantRows.map((v) => v.productId)));
    const imageRows = await this.db
      .select({
        productId: productImages.productId,
        url: productImages.url,
      })
      .from(productImages)
      .where(inArray(productImages.productId, productIds))
      .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder));
    const imageMap = new Map<string, string>();
    for (const img of imageRows) {
      if (!imageMap.has(img.productId)) {
        imageMap.set(img.productId, img.url);
      }
    }

    let subtotal = 0;
    const preparedItems = variantRows.map((v) => {
      if (v.status !== 'active' || v.deletedAt) {
        throw new BadRequestException({
          statusCode: 400,
          message: `${v.productName} is not active.`,
          code: 'PRODUCT_UNAVAILABLE',
        });
      }
      const qty = qtyByVariant.get(v.variantId)!;
      if (v.stockQty < qty) {
        throw new ConflictException({
          statusCode: 409,
          message: `Insufficient stock for ${v.productName} (${v.size}/${v.colour}).`,
          code: 'INSUFFICIENT_STOCK',
        });
      }
      const unitPrice = v.priceOverride ?? v.basePrice;
      const lineTotal = unitPrice * qty;
      subtotal += lineTotal;
      return {
        productId: v.productId,
        variantId: v.variantId,
        nameSnapshot: v.productName,
        size: v.size,
        colour: v.colour,
        unitPrice,
        qty,
        lineTotal,
        imageUrlSnapshot: imageMap.get(v.productId) ?? null,
      };
    });

    if (dto.discountAmountPaisa > subtotal) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Discount cannot exceed order subtotal.',
        code: 'INVALID_DISCOUNT',
      });
    }

    const publicSettings = await this.settingsService.getPublicSettings();
    let deliveryCharge =
      deliveryZone === 'inside_dhaka'
        ? publicSettings.deliveryCharges.insideDhakaPaisa
        : publicSettings.deliveryCharges.outsideDhakaPaisa;
    if (
      publicSettings.deliveryCharges.freeDeliveryThresholdPaisa !== null &&
      subtotal >= publicSettings.deliveryCharges.freeDeliveryThresholdPaisa
    ) {
      deliveryCharge = 0;
    }

    const grandTotal = Math.max(
      0,
      subtotal + deliveryCharge - dto.discountAmountPaisa,
    );
    const paidAmount = Math.min(grandTotal, dto.paidAmountPaisa ?? 0);
    const resolvedPaymentStatus =
      dto.paymentStatus ??
      (paidAmount >= grandTotal && grandTotal > 0 ? 'paid' : 'unpaid');
    const codAmount =
      resolvedPaymentStatus === 'paid' ? 0 : Math.max(0, grandTotal - paidAmount);

    const now = new Date();
    const createdOrderId = await this.db.transaction(async (tx) => {
      for (const item of preparedItems) {
        const [decremented] = await tx
          .update(productVariants)
          .set({
            stockQty: sql`${productVariants.stockQty} - ${item.qty}`,
            updatedAt: now,
          })
          .where(
            and(
              eq(productVariants.id, item.variantId),
              gte(productVariants.stockQty, item.qty),
            ),
          )
          .returning({ id: productVariants.id });

        if (!decremented) {
          throw new ConflictException({
            statusCode: 409,
            message: `Insufficient stock for ${item.nameSnapshot} (${item.size}/${item.colour}).`,
            code: 'INSUFFICIENT_STOCK',
          });
        }
      }

      const [order] = await tx
        .insert(orders)
        .values({
          customerId: null,
          status: dto.status,
          subtotal,
          deliveryCharge,
          discountTotal: dto.discountAmountPaisa,
          grandTotal,
          paymentMethod: dto.paymentMethod,
          paymentStatus: resolvedPaymentStatus,
          deliveryZone,
          orderSource: dto.orderSource,
          shippingSnapshot: {
            recipientName: dto.customerName.trim(),
            phone: phoneNormalized,
            addressLine: dto.customerAddress.trim(),
            area: '',
            district: dto.city,
            zone: deliveryZone,
          },
          codAmount,
          confirmationCalledAt: dto.status === 'confirmed' ? now : null,
          confirmationCalledBy: dto.status === 'confirmed' ? adminId : null,
          confirmationNote: dto.note?.trim() || `Manual ${dto.orderSource} order`,
          phoneNormalized,
          riskScore: 0,
          riskFlags: [],
          needsReview: false,
        })
        .returning();

      for (const item of preparedItems) {
        await tx.insert(orderItems).values({
          orderId: order.id,
          ...item,
        });

        await tx.insert(stockMovements).values({
          variantId: item.variantId,
          delta: -item.qty,
          reason: 'order',
          refId: order.orderNumber,
          adminId,
          note: `Manual order (${dto.orderSource})`,
        });
      }

      await tx.insert(payments).values({
        orderId: order.id,
        method: dto.paymentMethod,
        amount: paidAmount > 0 ? paidAmount : grandTotal,
        status: resolvedPaymentStatus,
        verifiedBy: resolvedPaymentStatus === 'paid' ? adminId : null,
        verifiedAt: resolvedPaymentStatus === 'paid' ? now : null,
      });

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: null,
        toStatus: dto.status,
        actor: 'admin',
        actorId: adminId,
        note: `Created manually (${dto.orderSource})${dto.note ? ` · ${dto.note.trim()}` : ''}`,
      });

      return order.id;
    });

    return this.getAdminOrderById(createdOrderId);
  }

  // ================= EXCHANGE / RETURN NOTES =================

  async listOrderExchanges(orderId: string) {
    const [order] = await this.db
      .select({ id: orders.id, orderNumber: orders.orderNumber })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const rows = await this.db
      .select()
      .from(exchangeNotes)
      .where(eq(exchangeNotes.orderId, orderId))
      .orderBy(desc(exchangeNotes.createdAt));

    return rows.map((r) => ({
      ...r,
      orderNumber: order.orderNumber,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async createExchangeNote(
    orderId: string,
    dto: CreateExchangeNoteDto,
    adminId: string,
  ) {
    const [order] = await this.db
      .select({ id: orders.id, orderNumber: orders.orderNumber })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const returnedValue = dto.returnedItems.reduce(
      (sum, it) => sum + it.unitPrice * it.qty,
      0,
    );
    const replacementValue = dto.replacementItems.reduce(
      (sum, it) => sum + it.unitPrice * it.qty,
      0,
    );
    const netDifference =
      replacementValue -
      returnedValue +
      dto.extraDeliveryFee +
      dto.adjustmentAmount;

    const [created] = await this.db
      .insert(exchangeNotes)
      .values({
        orderId,
        type: dto.type,
        reason: dto.reason,
        returnedItems: dto.returnedItems,
        replacementItems: dto.replacementItems,
        extraDeliveryFee: dto.extraDeliveryFee,
        adjustmentAmount: dto.adjustmentAmount,
        netDifference,
        status: 'open',
        note: dto.note?.trim() || null,
        createdBy: adminId,
      })
      .returning();

    return {
      ...created,
      orderNumber: order.orderNumber,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  async updateExchangeNote(id: string, dto: UpdateExchangeNoteDto) {
    const [updated] = await this.db
      .update(exchangeNotes)
      .set({
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(exchangeNotes.id, id))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Exchange note not found',
        code: 'EXCHANGE_NOTE_NOT_FOUND',
      });
    }

    return {
      ...updated,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  // ================= REFUND VOUCHERS =================

  async listOrderRefundVouchers(orderId: string) {
    const [order] = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        shippingSnapshot: orders.shippingSnapshot,
        phoneNormalized: orders.phoneNormalized,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const rows = await this.db
      .select()
      .from(refundVouchers)
      .where(eq(refundVouchers.orderId, orderId))
      .orderBy(desc(refundVouchers.issuedAt));

    return rows.map((r) => ({
      ...r,
      orderNumber: order.orderNumber,
      recipientName: order.shippingSnapshot.recipientName,
      recipientPhone: order.phoneNormalized,
      issuedAt: r.issuedAt.toISOString(),
    }));
  }

  async createRefundVoucher(
    orderId: string,
    dto: CreateRefundVoucherDto,
    adminId: string,
  ) {
    const [order] = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        shippingSnapshot: orders.shippingSnapshot,
        phoneNormalized: orders.phoneNormalized,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const [created] = await this.db
      .insert(refundVouchers)
      .values({
        orderId,
        method: dto.method,
        accountRef: dto.accountRef.trim(),
        transactionId: dto.transactionId?.trim() || null,
        amount: dto.amount,
        reason: dto.reason.trim(),
        note: dto.note?.trim() || null,
        issuedBy: adminId,
        status: 'issued',
      })
      .returning();

    return {
      ...created,
      orderNumber: order.orderNumber,
      recipientName: order.shippingSnapshot.recipientName,
      recipientPhone: order.phoneNormalized,
      issuedAt: created.issuedAt.toISOString(),
    };
  }

  async listAllRefundVouchers(query: ListRefundVouchersQueryDto) {
    const conditions = [];
    if (query.q) {
      const term = `%${query.q}%`;
      conditions.push(
        or(
          ilike(refundVouchers.voucherNumber, term),
          ilike(orders.orderNumber, term),
          ilike(refundVouchers.accountRef, term),
          ilike(refundVouchers.transactionId, term),
        )!,
      );
    }

    const whereClause = conditions.length ? and(...conditions) : undefined;

    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(refundVouchers)
      .innerJoin(orders, eq(refundVouchers.orderId, orders.id))
      .where(whereClause);

    const rows = await this.db
      .select({
        id: refundVouchers.id,
        voucherNumber: refundVouchers.voucherNumber,
        orderId: refundVouchers.orderId,
        orderNumber: orders.orderNumber,
        shippingSnapshot: orders.shippingSnapshot,
        phoneNormalized: orders.phoneNormalized,
        method: refundVouchers.method,
        accountRef: refundVouchers.accountRef,
        transactionId: refundVouchers.transactionId,
        amount: refundVouchers.amount,
        reason: refundVouchers.reason,
        note: refundVouchers.note,
        issuedBy: refundVouchers.issuedBy,
        issuedAt: refundVouchers.issuedAt,
        status: refundVouchers.status,
      })
      .from(refundVouchers)
      .innerJoin(orders, eq(refundVouchers.orderId, orders.id))
      .where(whereClause)
      .orderBy(desc(refundVouchers.issuedAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    return {
      items: rows.map((r) => ({
        id: r.id,
        voucherNumber: r.voucherNumber,
        orderId: r.orderId,
        orderNumber: r.orderNumber,
        recipientName: r.shippingSnapshot.recipientName,
        recipientPhone: r.phoneNormalized,
        method: r.method,
        accountRef: r.accountRef,
        transactionId: r.transactionId,
        amount: r.amount,
        reason: r.reason,
        note: r.note,
        issuedBy: r.issuedBy,
        issuedAt: r.issuedAt.toISOString(),
        status: r.status,
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }
}
