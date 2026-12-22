import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  sql,
} from 'drizzle-orm';
import {
  formatBdtPaisa,
  normalizeBdPhone,
  type CampaignSourceDto,
} from '../common/contracts.js';
import { sha256Hex } from '../common/utils/security.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  campaignEvents,
  cartItems,
  carts,
  customers,
  notificationLog,
  orders,
  products,
  productVariants,
} from '../db/schema/index.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type {
  CartLeadCaptureDto,
  MarketingBrowserEventDto,
} from './marketing.schemas.js';

@Injectable()
export class MarketingService {
  private readonly logger = new Logger(MarketingService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly settingsService: SettingsService,
    private readonly notificationsService: NotificationsService,
  ) {}

  private normalizeHashedPhone(phone?: string | null): string | undefined {
    if (!phone) return undefined;
    try {
      const normalized = normalizeBdPhone(phone).replace(/\D/g, '');
      return sha256Hex(normalized);
    } catch {
      const digits = phone.replace(/\D/g, '');
      return digits ? sha256Hex(digits) : undefined;
    }
  }

  private normalizeHashedEmail(email?: string | null): string | undefined {
    if (!email) return undefined;
    const trimmed = email.trim().toLowerCase();
    return trimmed ? sha256Hex(trimmed) : undefined;
  }

  async dispatchCapiEvent(params: {
    eventName: 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'Purchase';
    eventId: string;
    orderId?: string;
    cartId?: string;
    eventSourceUrl?: string;
    clientIp?: string;
    userAgent?: string;
    fbp?: string;
    fbc?: string;
    email?: string | null;
    phone?: string | null;
    valuePaisa?: number;
    contentIds?: string[];
    contentName?: string;
    numItems?: number;
  }): Promise<{ eventId: string; status: string; deduplicated: boolean }> {
    const channel = 'meta_capi';
    const [existing] = await this.db
      .select({ id: campaignEvents.id, status: campaignEvents.status })
      .from(campaignEvents)
      .where(
        and(
          eq(campaignEvents.channel, channel),
          eq(campaignEvents.eventId, params.eventId),
        ),
      )
      .limit(1);

    if (existing) {
      return {
        eventId: params.eventId,
        status: existing.status,
        deduplicated: true,
      };
    }

    const marketingSetting =
      await this.settingsService.getMarketingSettingInternal();

    const emHash = this.normalizeHashedEmail(params.email);
    const phHash = this.normalizeHashedPhone(params.phone);

    const userData: Record<string, unknown> = {};
    if (emHash) userData.em = [emHash];
    if (phHash) userData.ph = [phHash];
    if (params.clientIp) userData.client_ip_address = params.clientIp;
    if (params.userAgent) userData.client_user_agent = params.userAgent;
    if (params.fbp) userData.fbp = params.fbp;
    if (params.fbc) userData.fbc = params.fbc;

    const customData: Record<string, unknown> = {
      currency: 'BDT',
    };
    if (params.valuePaisa !== undefined) {
      customData.value = Math.round(params.valuePaisa / 100);
    }
    if (params.contentIds && params.contentIds.length > 0) {
      customData.content_ids = params.contentIds;
      customData.content_type = 'product';
    }
    if (params.contentName) {
      customData.content_name = params.contentName;
    }
    if (params.numItems !== undefined) {
      customData.num_items = params.numItems;
    }

    const capiEventBody = {
      event_name: params.eventName,
      event_time: Math.floor(Date.now() / 1000),
      event_id: params.eventId,
      action_source: 'website',
      ...(params.eventSourceUrl
        ? { event_source_url: params.eventSourceUrl }
        : {}),
      user_data: userData,
      custom_data: customData,
    };

    let status: 'sent' | 'failed' | 'logged_dev' = 'logged_dev';
    let dispatchError: string | undefined;

    if (marketingSetting.metaPixelId && marketingSetting.metaCapiAccessToken) {
      try {
        const graphUrl = new URL(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(
            marketingSetting.metaPixelId,
          )}/events`,
        );
        graphUrl.searchParams.set(
          'access_token',
          marketingSetting.metaCapiAccessToken,
        );

        const body: Record<string, unknown> = {
          data: [capiEventBody],
        };
        if (marketingSetting.metaTestEventCode) {
          body.test_event_code = marketingSetting.metaTestEventCode;
        }

        const res = await fetch(graphUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(8000),
        });

        if (res.ok) {
          status = 'sent';
        } else {
          status = 'failed';
          dispatchError = `Meta CAPI HTTP ${res.status}`;
        }
      } catch (err) {
        status = 'failed';
        dispatchError =
          err instanceof Error ? err.message.slice(0, 180) : 'Network failure';
      }
    }

    await this.db
      .insert(campaignEvents)
      .values({
        eventName: params.eventName,
        eventId: params.eventId,
        orderId: params.orderId ?? null,
        cartId: params.cartId ?? null,
        channel,
        payload: {
          ...capiEventBody,
          ...(dispatchError ? { dispatchError } : {}),
        },
        status,
      })
      .onConflictDoNothing({
        target: [campaignEvents.channel, campaignEvents.eventId],
      });

    return {
      eventId: params.eventId,
      status,
      deduplicated: false,
    };
  }

  async trackBrowserEvent(params: {
    dto: MarketingBrowserEventDto;
    clientIp?: string;
    userAgent?: string;
    customerId?: string;
  }) {
    let customerEmail: string | null = params.dto.email ?? null;
    let customerPhone: string | null = params.dto.phone ?? null;

    if (params.customerId && (!customerEmail || !customerPhone)) {
      const [cust] = await this.db
        .select({ email: customers.email, phone: customers.phone })
        .from(customers)
        .where(eq(customers.id, params.customerId))
        .limit(1);
      if (cust) {
        customerEmail = customerEmail ?? cust.email;
        customerPhone = customerPhone ?? cust.phone;
      }
    }

    return this.dispatchCapiEvent({
      eventName: params.dto.eventName,
      eventId: params.dto.eventId,
      eventSourceUrl: params.dto.eventSourceUrl,
      clientIp: params.clientIp,
      userAgent: params.userAgent,
      fbp: params.dto.fbp,
      fbc: params.dto.fbc,
      email: customerEmail,
      phone: customerPhone,
      valuePaisa: params.dto.valuePaisa,
      contentIds: params.dto.contentIds,
      contentName: params.dto.contentName,
      numItems: params.dto.numItems,
    });
  }

  async captureCartLead(
    dto: CartLeadCaptureDto,
    customerId?: string,
  ): Promise<{ cartId: string; itemCount: number }> {
    let normalizedPhone: string | null = null;
    if (dto.phone) {
      try {
        normalizedPhone = normalizeBdPhone(dto.phone);
      } catch {
        normalizedPhone = null;
      }
    }

    const now = new Date();
    const guestToken = dto.guestToken?.trim() || null;

    let cartRow: typeof carts.$inferSelect | undefined;
    if (customerId) {
      [cartRow] = await this.db
        .select()
        .from(carts)
        .where(eq(carts.customerId, customerId))
        .limit(1);
    } else if (guestToken) {
      [cartRow] = await this.db
        .select()
        .from(carts)
        .where(eq(carts.guestToken, guestToken))
        .limit(1);
    }

    const variantIds = Array.from(new Set(dto.items.map((i) => i.variantId)));
    const validVariants =
      variantIds.length > 0
        ? await this.db
            .select({
              id: productVariants.id,
              priceOverride: productVariants.priceOverride,
              basePrice: products.basePrice,
            })
            .from(productVariants)
            .innerJoin(products, eq(productVariants.productId, products.id))
            .where(inArray(productVariants.id, variantIds))
        : [];
    const variantPriceMap = new Map(
      validVariants.map((v) => [v.id, v.priceOverride ?? v.basePrice]),
    );

    const savedCart = await this.db.transaction(async (tx) => {
      let targetCart = cartRow;
      if (targetCart) {
        [targetCart] = await tx
          .update(carts)
          .set({
            leadName: dto.name ?? targetCart.leadName,
            leadEmail: dto.email ?? targetCart.leadEmail,
            leadPhone: normalizedPhone ?? targetCart.leadPhone,
            marketingConsent: dto.marketingConsent ?? true,
            campaignSource: dto.campaignSource ?? targetCart.campaignSource,
            convertedOrderId: null,
            abandonedNotifiedAt: null,
            updatedAt: now,
          })
          .where(eq(carts.id, targetCart.id))
          .returning();
      } else {
        [targetCart] = await tx
          .insert(carts)
          .values({
            customerId: customerId ?? null,
            guestToken: customerId ? null : guestToken,
            leadName: dto.name ?? null,
            leadEmail: dto.email ?? null,
            leadPhone: normalizedPhone,
            marketingConsent: dto.marketingConsent ?? true,
            campaignSource: dto.campaignSource ?? null,
            updatedAt: now,
          })
          .returning();
      }

      if (variantPriceMap.size > 0) {
        await tx.delete(cartItems).where(eq(cartItems.cartId, targetCart.id));
        for (const item of dto.items) {
          const price = variantPriceMap.get(item.variantId);
          if (price !== undefined) {
            await tx.insert(cartItems).values({
              cartId: targetCart.id,
              variantId: item.variantId,
              qty: item.qty,
              priceSnapshot: price,
            });
          }
        }
      }

      return targetCart;
    });

    return {
      cartId: savedCart.id,
      itemCount: dto.items.length,
    };
  }

  async markCartConverted(params: {
    orderId: string;
    customerId?: string | null;
    guestToken?: string | null;
    phoneNormalized?: string | null;
  }): Promise<void> {
    const now = new Date();
    const matchedIds: string[] = [];

    if (params.customerId) {
      const rows = await this.db
        .select({ id: carts.id })
        .from(carts)
        .where(eq(carts.customerId, params.customerId));
      matchedIds.push(...rows.map((r) => r.id));
    }
    if (params.guestToken) {
      const rows = await this.db
        .select({ id: carts.id })
        .from(carts)
        .where(eq(carts.guestToken, params.guestToken));
      matchedIds.push(...rows.map((r) => r.id));
    }
    if (params.phoneNormalized) {
      const rows = await this.db
        .select({ id: carts.id })
        .from(carts)
        .where(
          and(
            eq(carts.leadPhone, params.phoneNormalized),
            isNull(carts.convertedOrderId),
          ),
        );
      matchedIds.push(...rows.map((r) => r.id));
    }

    const uniqueIds = Array.from(new Set(matchedIds));
    if (uniqueIds.length === 0) return;

    await this.db.transaction(async (tx) => {
      await tx
        .update(carts)
        .set({ convertedOrderId: params.orderId, updatedAt: now })
        .where(inArray(carts.id, uniqueIds));
      await tx.delete(cartItems).where(inArray(cartItems.cartId, uniqueIds));
    });
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async processAbandonedCarts(overrideDelayMinutes?: number): Promise<{
    processedCount: number;
    skipped: boolean;
  }> {
    const marketingSetting =
      await this.settingsService.getMarketingSettingInternal();
    if (!marketingSetting.abandonedCartEnabled) {
      return { processedCount: 0, skipped: true };
    }

    const delayMinutes =
      overrideDelayMinutes ?? marketingSetting.abandonedCartDelayMinutes ?? 60;
    const cutoff = new Date(Date.now() - delayMinutes * 60_000);

    const staleCarts = await this.db
      .select({
        cartId: carts.id,
        customerId: carts.customerId,
        leadName: carts.leadName,
        leadEmail: carts.leadEmail,
        leadPhone: carts.leadPhone,
        marketingConsent: carts.marketingConsent,
        customerName: customers.name,
        customerEmail: customers.email,
        customerPhone: customers.phone,
      })
      .from(carts)
      .leftJoin(customers, eq(carts.customerId, customers.id))
      .where(
        and(
          isNull(carts.convertedOrderId),
          isNull(carts.abandonedNotifiedAt),
          eq(carts.marketingConsent, true),
          lte(carts.updatedAt, cutoff),
        ),
      )
      .limit(50);

    if (staleCarts.length === 0) {
      return { processedCount: 0, skipped: false };
    }

    const cartIds = staleCarts.map((c) => c.cartId);
    const itemStats = await this.db
      .select({
        cartId: cartItems.cartId,
        itemCount: sql<number>`coalesce(sum(${cartItems.qty}), 0)::int`,
        subtotalPaisa: sql<number>`coalesce(sum(${cartItems.qty} * ${cartItems.priceSnapshot}), 0)::int`,
      })
      .from(cartItems)
      .where(inArray(cartItems.cartId, cartIds))
      .groupBy(cartItems.cartId);
    const statsMap = new Map(itemStats.map((s) => [s.cartId, s]));

    let processedCount = 0;
    const now = new Date();
    const shopUrl = (
      process.env.SHOP_URL || 'https://hefly.example'
    ).replace(/\/+$/, '');

    for (const c of staleCarts) {
      const stats = statsMap.get(c.cartId);
      if (!stats || stats.itemCount <= 0) continue;

      const recipientPhone = c.leadPhone ?? c.customerPhone ?? null;
      const recipientEmail = c.leadEmail ?? c.customerEmail ?? null;
      if (!recipientPhone && !recipientEmail) continue;

      const recipientName = c.leadName ?? c.customerName ?? 'there';
      const subtotalFormatted = formatBdtPaisa(stats.subtotalPaisa);

      if (recipientPhone) {
        await this.notificationsService.sendWhatsAppTemplate({
          toPhone: recipientPhone,
          template: 'hefly_abandoned_cart',
          bodyParams: [
            recipientName,
            String(stats.itemCount),
            subtotalFormatted,
            `${shopUrl}/checkout`,
          ],
          previewText: `Hi ${recipientName}, you left ${stats.itemCount} item(s) (${subtotalFormatted}) in your Hefly bag. Complete checkout: ${shopUrl}/checkout`,
          meta: { cartId: c.cartId },
        });
      } else if (recipientEmail) {
        await this.notificationsService.logAndSendEmail({
          to: recipientEmail,
          template: 'abandoned_cart_reminder',
          subject: 'Complete your Hefly order',
          payload: {
            cartId: c.cartId,
            itemCount: stats.itemCount,
            subtotalPaisa: stats.subtotalPaisa,
            checkoutUrl: `${shopUrl}/checkout`,
          },
        });
      }

      await this.db
        .insert(campaignEvents)
        .values({
          eventName: 'AbandonedCartReminder',
          eventId: `abandoned-${c.cartId}`,
          cartId: c.cartId,
          channel: 'abandoned_cart',
          payload: {
            itemCount: stats.itemCount,
            subtotalPaisa: stats.subtotalPaisa,
          },
          status: 'sent',
        })
        .onConflictDoNothing({
          target: [campaignEvents.channel, campaignEvents.eventId],
        });

      await this.db
        .update(carts)
        .set({ abandonedNotifiedAt: now, updatedAt: now })
        .where(eq(carts.id, c.cartId));

      processedCount += 1;
    }

    if (processedCount > 0) {
      this.logger.log(
        `Processed ${processedCount} abandoned cart reminder(s).`,
      );
    }

    return { processedCount, skipped: false };
  }

  async getAdminOverview(params?: {
    sourcesPage?: number;
    sourcesLimit?: number;
    eventsPage?: number;
    eventsLimit?: number;
  }) {
    const sourcesPage = Math.max(1, params?.sourcesPage ?? 1);
    const sourcesLimit = Math.min(Math.max(1, params?.sourcesLimit ?? 20), 100);
    const eventsPage = Math.max(1, params?.eventsPage ?? 1);
    const eventsLimit = Math.min(Math.max(1, params?.eventsLimit ?? 20), 100);

    const orderRows = await this.db
      .select({
        campaignSource: orders.campaignSource,
        grandTotal: orders.grandTotal,
        status: orders.status,
      })
      .from(orders)
      .orderBy(desc(orders.createdAt))
      .limit(1000);

    const bucketMap = new Map<
      string,
      {
        source: string;
        campaign: string;
        hasFbclid: boolean;
        orderCount: number;
        revenuePaisa: number;
      }
    >();

    for (const row of orderRows) {
      if (row.status === 'cancelled' || row.status === 'returned') continue;
      const src = (row.campaignSource ?? {}) as CampaignSourceDto;
      const sourceLabel =
        src.utmSource || (src.fbclid ? 'facebook_ad' : 'direct');
      const campaignLabel = src.utmCampaign || 'none';
      const hasFbclid = Boolean(src.fbclid);
      const key = `${sourceLabel}::${campaignLabel}::${hasFbclid ? '1' : '0'}`;

      const prev = bucketMap.get(key) ?? {
        source: sourceLabel,
        campaign: campaignLabel,
        hasFbclid,
        orderCount: 0,
        revenuePaisa: 0,
      };
      prev.orderCount += 1;
      prev.revenuePaisa += row.grandTotal;
      bucketMap.set(key, prev);
    }

    const sortedSources = Array.from(bucketMap.values()).sort(
      (a, b) => b.revenuePaisa - a.revenuePaisa,
    );
    const sourcesTotal = sortedSources.length;
    const sources = sortedSources.slice(
      (sourcesPage - 1) * sourcesLimit,
      sourcesPage * sourcesLimit,
    );

    const [[{ eventsTotal }], recentEvents] = await Promise.all([
      this.db
        .select({ eventsTotal: sql<number>`count(*)::int` })
        .from(campaignEvents),
      this.db
        .select({
          id: campaignEvents.id,
          eventName: campaignEvents.eventName,
          eventId: campaignEvents.eventId,
          orderId: campaignEvents.orderId,
          cartId: campaignEvents.cartId,
          channel: campaignEvents.channel,
          status: campaignEvents.status,
          payload: campaignEvents.payload,
          createdAt: campaignEvents.createdAt,
        })
        .from(campaignEvents)
        .orderBy(desc(campaignEvents.createdAt))
        .limit(eventsLimit)
        .offset((eventsPage - 1) * eventsLimit),
    ]);

    return {
      sources,
      sourcesMeta: {
        page: sourcesPage,
        limit: sourcesLimit,
        total: sourcesTotal,
        totalPages:
          sourcesTotal === 0 ? 0 : Math.ceil(sourcesTotal / sourcesLimit),
      },
      recentEvents,
      eventsMeta: {
        page: eventsPage,
        limit: eventsLimit,
        total: eventsTotal,
        totalPages:
          eventsTotal === 0 ? 0 : Math.ceil(eventsTotal / eventsLimit),
      },
    };
  }

  async listAdminAbandonedCarts(page = 1, limit = 20) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const whereClause = and(
      isNull(carts.convertedOrderId),
      sql`exists (select 1 from ${cartItems} where ${cartItems.cartId} = ${carts.id})`,
    );

    const [[{ total }], cartRows] = await Promise.all([
      this.db
        .select({ total: sql<number>`count(*)::int` })
        .from(carts)
        .where(whereClause),
      this.db
        .select({
          id: carts.id,
          customerId: carts.customerId,
          customerName: customers.name,
          leadName: carts.leadName,
          leadEmail: carts.leadEmail,
          leadPhone: carts.leadPhone,
          customerEmail: customers.email,
          customerPhone: customers.phone,
          marketingConsent: carts.marketingConsent,
          abandonedNotifiedAt: carts.abandonedNotifiedAt,
          updatedAt: carts.updatedAt,
        })
        .from(carts)
        .leftJoin(customers, eq(carts.customerId, customers.id))
        .where(whereClause)
        .orderBy(desc(carts.updatedAt))
        .limit(safeLimit)
        .offset((safePage - 1) * safeLimit),
    ]);

    const emptyMeta = {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / safeLimit),
    };
    if (cartRows.length === 0) return { items: [], meta: emptyMeta };

    const ids = cartRows.map((c) => c.id);
    const aggRows = await this.db
      .select({
        cartId: cartItems.cartId,
        itemCount: sql<number>`coalesce(sum(${cartItems.qty}), 0)::int`,
        subtotalPaisa: sql<number>`coalesce(sum(${cartItems.qty} * ${cartItems.priceSnapshot}), 0)::int`,
      })
      .from(cartItems)
      .where(inArray(cartItems.cartId, ids))
      .groupBy(cartItems.cartId);
    const aggMap = new Map(aggRows.map((a) => [a.cartId, a]));

    const items = cartRows.map((c) => {
      const agg = aggMap.get(c.id);
      return {
        id: c.id,
        customerId: c.customerId,
        customerName: c.leadName ?? c.customerName ?? null,
        contactEmail: c.leadEmail ?? c.customerEmail ?? null,
        contactPhone: c.leadPhone ?? c.customerPhone ?? null,
        marketingConsent: c.marketingConsent,
        itemCount: agg?.itemCount ?? 0,
        subtotalPaisa: agg?.subtotalPaisa ?? 0,
        abandonedNotifiedAt: c.abandonedNotifiedAt,
        updatedAt: c.updatedAt,
      };
    });

    return { items, meta: emptyMeta };
  }

  async listAdminNotifications(page = 1, limit = 20) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);

    const [[{ total }], items] = await Promise.all([
      this.db
        .select({ total: sql<number>`count(*)::int` })
        .from(notificationLog),
      this.db
        .select({
          id: notificationLog.id,
          channel: notificationLog.channel,
          template: notificationLog.template,
          recipient: notificationLog.recipient,
          status: notificationLog.status,
          errorMessage: notificationLog.errorMessage,
          payload: notificationLog.payload,
          sentAt: notificationLog.sentAt,
          createdAt: notificationLog.createdAt,
        })
        .from(notificationLog)
        .orderBy(desc(notificationLog.createdAt))
        .limit(safeLimit)
        .offset((safePage - 1) * safeLimit),
    ]);

    return {
      items,
      meta: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / safeLimit),
      },
    };
  }
}
