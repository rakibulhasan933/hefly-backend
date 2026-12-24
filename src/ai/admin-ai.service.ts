import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateObject, stepCountIs, streamText, tool } from 'ai';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import {
  formatBdtPaisa,
  normalizeDeliveryZone,
  type AdminAiBriefingDto,
  type AdminAiProductCopyDto,
  type AdminAiRestockDto,
  type AdminAiRestockItemDto,
  type AdminOrderRiskDto,
  type OrderRiskLevel,
} from '../common/contracts.js';
import type { AppEnv } from '../config/env.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  orderItems,
  orders,
  products,
  productVariants,
} from '../db/schema/index.js';
import { resolveAdminAiModel } from './ai-provider.js';
import type {
  AdminAiChatDto,
  ProductCopyRequestDto,
} from './admin-ai.schemas.js';

const BRIEFING_CACHE_TTL_MS = 15 * 60 * 1000;
const RESTOCK_CACHE_TTL_MS = 10 * 60 * 1000;
const FORBIDDEN_PROMO_REGEX = /up\s+to\s+30%\s+off/gi;

function sanitizeCopyText(val: string): string {
  return val.replace(FORBIDDEN_PROMO_REGEX, 'limited seasonal offer').trim();
}

function classifyRiskLevel(score: number): OrderRiskLevel {
  if (score >= 60) return 'HIGH';
  if (score >= 30) return 'MEDIUM';
  return 'LOW';
}

const FLAG_REASON_LABELS: Record<string, string> = {
  prior_failed_or_fake_order: 'Customer has prior returned/failed/fake orders',
  multiple_open_pending: 'Multiple unconfirmed pending orders on this phone',
  shared_address_multiple_phones: 'Same address used by multiple phone numbers recently',
  high_ip_velocity_24h: 'High order frequency from this IP address in 24h',
  high_value_first_order: 'High-value COD order from a first-time buyer',
};

@Injectable()
export class AdminAiService {
  private readonly logger = new Logger(AdminAiService.name);
  private briefingCache: {
    data: AdminAiBriefingDto;
    expiresAt: number;
  } | null = null;
  private restockCache: {
    data: AdminAiRestockDto;
    expiresAt: number;
  } | null = null;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  // ================= 1. ORDER RISK SCORER =================

  private async computeDeterministicOrderRisk(orderRow: {
    id: string;
    orderNumber: string;
    phoneNormalized: string;
    ipHash: string | null;
    grandTotal: number;
    paymentMethod: string;
    riskScore: number;
    riskFlags: string[];
    shippingSnapshot: {
      recipientName: string;
      phone: string;
      addressLine: string;
      area: string;
      district: string;
    };
    createdAt: Date;
  }): Promise<AdminOrderRiskDto> {
    const now = new Date();
    const last24h = new Date(orderRow.createdAt.getTime() - 24 * 60 * 60 * 1000);
    const district = (orderRow.shippingSnapshot?.district || '').trim();
    const addr = (orderRow.shippingSnapshot?.addressLine || '').trim();

    const [
      [priorIssues],
      [openPending],
      [recentRepeat],
      [qtyRow],
      [districtStats],
    ] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            ne(orders.id, orderRow.id),
            or(
              eq(orders.phoneNormalized, orderRow.phoneNormalized),
              ...(orderRow.ipHash ? [eq(orders.ipHash, orderRow.ipHash)] : []),
            ),
            inArray(orders.status, ['returned', 'delivery_failed', 'cancelled']),
          ),
        ),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            ne(orders.id, orderRow.id),
            eq(orders.phoneNormalized, orderRow.phoneNormalized),
            eq(orders.status, 'pending'),
          ),
        ),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            ne(orders.id, orderRow.id),
            gte(orders.createdAt, last24h),
            or(
              eq(orders.phoneNormalized, orderRow.phoneNormalized),
              ...(orderRow.ipHash ? [eq(orders.ipHash, orderRow.ipHash)] : []),
            ),
          ),
        ),
      this.db
        .select({ totalQty: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int` })
        .from(orderItems)
        .where(eq(orderItems.orderId, orderRow.id)),
      district
        ? this.db
            .select({
              total: sql<number>`count(*)::int`,
              returned: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
            })
            .from(orders)
            .where(
              sql`lower(trim(${orders.shippingSnapshot}->>'district')) = ${district.toLowerCase()}`,
            )
        : Promise.resolve([{ total: 0, returned: 0 }]),
    ]);

    let score = Math.min(40, Math.round((orderRow.riskScore || 0) * 0.4));
    const reasons: string[] = [];

    for (const flag of orderRow.riskFlags ?? []) {
      const label = FLAG_REASON_LABELS[flag];
      if (label && !reasons.includes(label)) {
        reasons.push(label);
      }
    }

    if ((priorIssues?.count ?? 0) > 0) {
      score += 32;
      reasons.push(
        `${priorIssues.count} prior cancelled/returned order(s) matched on same phone or IP`,
      );
    }

    if ((openPending?.count ?? 0) >= 1) {
      score += 20;
      reasons.push(`${openPending.count} other open pending order(s) on this phone`);
    }

    if ((recentRepeat?.count ?? 0) >= 2) {
      score += 18;
      reasons.push(`${recentRepeat.count} rapid repeat attempts in 24h`);
    }

    const totalQty = qtyRow?.totalQty ?? 0;
    if (totalQty >= 4 || (orderRow.paymentMethod === 'cod' && orderRow.grandTotal >= 500_000)) {
      score += 16;
      reasons.push(
        totalQty >= 4
          ? `Abnormal quantity (${totalQty} units) on single COD order`
          : `High COD value (${formatBdtPaisa(orderRow.grandTotal)})`,
      );
    }

    const wordCount = addr.split(/\s+/).filter(Boolean).length;
    if (addr.length < 15 || wordCount < 3 || /(.)\1{4,}/.test(addr)) {
      score += 15;
      reasons.push('Short or vague street address — verify landmark before dispatch');
    }

    const distTotal = districtStats?.total ?? 0;
    const distReturned = districtStats?.returned ?? 0;
    if (distTotal >= 3 && distReturned / distTotal >= 0.25) {
      score += 14;
      const pct = Math.round((distReturned / distTotal) * 100);
      reasons.push(`${district} has elevated ${pct}% return/fail rate`);
    }

    if (reasons.length === 0) {
      reasons.push('No negative risk signals detected');
    }

    const finalScore = Math.max(0, Math.min(100, score));
    return {
      orderId: orderRow.id,
      orderNumber: orderRow.orderNumber,
      score: finalScore,
      level: classifyRiskLevel(finalScore),
      reasons: reasons.slice(0, 5),
      aiTip: null,
      aiPowered: false,
      computedAt: now.toISOString(),
    };
  }

  async scoreOrderRisk(
    orderId: string,
    includeAiTip = false,
  ): Promise<AdminOrderRiskDto> {
    const [orderRow] = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        phoneNormalized: orders.phoneNormalized,
        ipHash: orders.ipHash,
        grandTotal: orders.grandTotal,
        paymentMethod: orders.paymentMethod,
        riskScore: orders.riskScore,
        riskFlags: orders.riskFlags,
        shippingSnapshot: orders.shippingSnapshot,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!orderRow) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const base = await this.computeDeterministicOrderRisk(orderRow);
    if (!includeAiTip) {
      return base;
    }

    const defaultTip =
      base.level === 'HIGH'
        ? 'Call the customer to verify exact house/road landmark and confirm they are ready to pay cash on delivery before booking courier.'
        : base.level === 'MEDIUM'
          ? 'Send a quick confirmation call or WhatsApp check on delivery address and preferred delivery slot.'
          : 'Standard order signals look healthy. Ready for normal confirmation and courier dispatch.';

    const resolved = resolveAdminAiModel(this.config);
    if (!resolved) {
      return { ...base, aiTip: defaultTip, aiPowered: false };
    }

    try {
      const { object } = await generateObject({
        model: resolved.model,
        schema: z.object({
          tip: z.string().max(260),
        }),
        prompt: `You are an operations risk analyst for HeFly clothing store in Bangladesh.
Order ${base.orderNumber}, COD total ${formatBdtPaisa(orderRow.grandTotal)}, District: ${orderRow.shippingSnapshot?.district || 'Unknown'}, Risk Score: ${base.score}/100 (${base.level}).
Signals: ${base.reasons.join('; ')}.
Write 1 concise, practical verification instruction (max 2 sentences) for the Dhaka dispatch agent calling this customer.`,
        abortSignal: AbortSignal.timeout(10_000),
      });

      return {
        ...base,
        aiTip: sanitizeCopyText(object.tip) || defaultTip,
        aiPowered: true,
      };
    } catch (err) {
      this.logger.warn(
        `AI order tip fallback for ${orderRow.orderNumber}: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      return { ...base, aiTip: defaultTip, aiPowered: false };
    }
  }

  async scoreOrdersBatch(
    orderIds: string[],
  ): Promise<Record<string, AdminOrderRiskDto>> {
    const uniqueIds = Array.from(new Set(orderIds)).slice(0, 100);
    if (uniqueIds.length === 0) return {};

    const rows = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        phoneNormalized: orders.phoneNormalized,
        ipHash: orders.ipHash,
        grandTotal: orders.grandTotal,
        paymentMethod: orders.paymentMethod,
        riskScore: orders.riskScore,
        riskFlags: orders.riskFlags,
        shippingSnapshot: orders.shippingSnapshot,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(inArray(orders.id, uniqueIds));

    const results = await Promise.all(
      rows.map((row) => this.computeDeterministicOrderRisk(row)),
    );
    return Object.fromEntries(results.map((r) => [r.orderId, r]));
  }

  // ================= 2. AI DAILY EXECUTIVE BRIEFING =================

  async getExecutiveBriefing(forceRefresh = false): Promise<AdminAiBriefingDto> {
    const now = Date.now();
    if (!forceRefresh && this.briefingCache && this.briefingCache.expiresAt > now) {
      return { ...this.briefingCache.data, cached: true };
    }

    const nowDate = new Date();
    const h24Start = new Date(nowDate.getTime() - 24 * 60 * 60 * 1000);
    const d7Start = new Date(nowDate.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [
      [win24h],
      [win7d],
      [openStats],
      [lowStockRow],
      topCityRows,
      topProductRows,
    ] = await Promise.all([
      this.db
        .select({
          orderCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          revenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
        })
        .from(orders)
        .where(gte(orders.createdAt, h24Start)),
      this.db
        .select({
          total: sql<number>`count(*)::int`,
          orderCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          revenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          returnedCount: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
        })
        .from(orders)
        .where(gte(orders.createdAt, d7Start)),
      this.db
        .select({
          pendingDispatch: sql<number>`count(*) filter (where ${orders.status} in ('pending', 'confirmed'))::int`,
          highRiskPending: sql<number>`count(*) filter (where ${orders.status} = 'pending' and (${orders.needsReview} = true or ${orders.riskScore} >= 50))::int`,
        })
        .from(orders),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(productVariants)
        .innerJoin(products, eq(productVariants.productId, products.id))
        .where(
          and(
            isNull(products.deletedAt),
            lte(productVariants.stockQty, productVariants.lowStockThreshold),
          ),
        ),
      this.db
        .select({
          zone: orders.deliveryZone,
          city: sql<string>`coalesce(nullif(trim(${orders.shippingSnapshot}->>'district'), ''), 'Dhaka')`,
          count: sql<number>`count(*)::int`,
        })
        .from(orders)
        .where(gte(orders.createdAt, d7Start))
        .groupBy(
          orders.deliveryZone,
          sql`coalesce(nullif(trim(${orders.shippingSnapshot}->>'district'), ''), 'Dhaka')`,
        ),
      this.db
        .select({
          name: orderItems.nameSnapshot,
          units: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(and(gte(orders.createdAt, d7Start), ne(orders.status, 'cancelled')))
        .groupBy(orderItems.nameSnapshot)
        .orderBy(desc(sql`sum(${orderItems.qty})`))
        .limit(1),
    ]);

    const returnRate7dPct =
      (win7d?.total ?? 0) > 0
        ? Number((((win7d?.returnedCount ?? 0) / win7d.total) * 100).toFixed(1))
        : 0;

    let inside7d = 0;
    let outside7d = 0;
    for (const row of topCityRows) {
      if (normalizeDeliveryZone(row.zone, row.city) === 'Inside Dhaka') {
        inside7d += row.count;
      } else {
        outside7d += row.count;
      }
    }
    const topHub =
      inside7d === 0 && outside7d === 0
        ? null
        : inside7d >= outside7d
          ? 'Inside Dhaka'
          : 'Outside Dhaka';

    const metrics = {
      orders24h: win24h?.orderCount ?? 0,
      revenue24hPaisa: win24h?.revenuePaisa ?? 0,
      orders7d: win7d?.orderCount ?? 0,
      revenue7dPaisa: win7d?.revenuePaisa ?? 0,
      pendingDispatch: openStats?.pendingDispatch ?? 0,
      highRiskPending: openStats?.highRiskPending ?? 0,
      lowStockCount: lowStockRow?.count ?? 0,
      returnRate7dPct,
      topCity: topHub,
    };

    const topProduct = topProductRows[0];

    const buildFallbackBriefing = (): AdminAiBriefingDto => {
      const highlights: string[] = [
        `Last 24h: ${metrics.orders24h} active order(s) totaling ${formatBdtPaisa(metrics.revenue24hPaisa)}.`,
        `7-day pace: ${metrics.orders7d} orders worth ${formatBdtPaisa(metrics.revenue7dPaisa)}${metrics.topCity ? ` · Top hub: ${metrics.topCity}` : ''}.`,
      ];
      if (topProduct) {
        highlights.push(
          `Top mover this week: ${topProduct.name} (${topProduct.units} units sold).`,
        );
      }

      const warnings: string[] = [];
      if (metrics.highRiskPending > 0) {
        warnings.push(
          `${metrics.highRiskPending} high-risk COD order(s) waiting for confirmation call.`,
        );
      }
      if (metrics.lowStockCount > 0) {
        warnings.push(
          `${metrics.lowStockCount} SKU variant(s) are at or below low-stock threshold.`,
        );
      }
      if (metrics.returnRate7dPct >= 15) {
        warnings.push(
          `7-day return/failed rate is elevated at ${metrics.returnRate7dPct}%.`,
        );
      }
      if (warnings.length === 0) {
        warnings.push('No acute return spikes or high-risk bottlenecks detected.');
      }

      const recommendedActions: string[] = [];
      if (metrics.pendingDispatch > 0) {
        recommendedActions.push(
          `Review & dispatch ${metrics.pendingDispatch} pending/confirmed order(s) to courier.`,
        );
      }
      if (metrics.lowStockCount > 0) {
        recommendedActions.push(
          'Inspect low-stock runway and schedule factory restock on fast-moving sizes.',
        );
      }
      if (recommendedActions.length === 0) {
        recommendedActions.push(
          'Monitor incoming Facebook/UTM campaign orders and keep confirmation calls prompt.',
        );
      }

      return {
        headline:
          metrics.orders24h > 0
            ? `${metrics.orders24h} orders (${formatBdtPaisa(metrics.revenue24hPaisa)}) in the last 24 hours`
            : `7-day store pulse: ${metrics.orders7d} orders totaling ${formatBdtPaisa(metrics.revenue7dPaisa)}`,
        highlights,
        warnings,
        recommendedActions,
        aiPowered: false,
        generatedAt: nowDate.toISOString(),
        cached: false,
        metrics,
      };
    };

    const resolved = resolveAdminAiModel(this.config);
    let result: AdminAiBriefingDto;

    if (!resolved) {
      result = buildFallbackBriefing();
    } else {
      try {
        const { object } = await generateObject({
          model: resolved.model,
          schema: z.object({
            headline: z.string().max(120),
            highlights: z.array(z.string().max(180)).min(1).max(4),
            warnings: z.array(z.string().max(180)).min(1).max(3),
            recommendedActions: z.array(z.string().max(180)).min(1).max(3),
          }),
          prompt: `You are the Chief Operating Officer AI for HeFly, a premium clothing e-commerce brand in Bangladesh (currency BDT ৳, COD-first).
Analyze these live store metrics and produce a crisp executive briefing:
- Last 24h: ${metrics.orders24h} orders, ${formatBdtPaisa(metrics.revenue24hPaisa)}
- Last 7d: ${metrics.orders7d} orders, ${formatBdtPaisa(metrics.revenue7dPaisa)}
- Pending Dispatch: ${metrics.pendingDispatch}
- High-Risk Pending COD: ${metrics.highRiskPending}
- Low-Stock Variants: ${metrics.lowStockCount}
- 7d Return/Fail Rate: ${metrics.returnRate7dPct}%
- Top City (7d): ${metrics.topCity ?? 'N/A'}
- Top Product (7d): ${topProduct ? `${topProduct.name} (${topProduct.units} units)` : 'N/A'}
Keep tone sharp, operational, and specific to these numbers. Never invent data or mention "UP TO 30% OFF".`,
          abortSignal: AbortSignal.timeout(12_000),
        });

        result = {
          headline: sanitizeCopyText(object.headline),
          highlights: object.highlights.map(sanitizeCopyText),
          warnings: object.warnings.map(sanitizeCopyText),
          recommendedActions: object.recommendedActions.map(sanitizeCopyText),
          aiPowered: true,
          generatedAt: nowDate.toISOString(),
          cached: false,
          metrics,
        };
      } catch (err) {
        this.logger.warn(
          `AI briefing fallback: ${err instanceof Error ? err.message : 'unknown'}`,
        );
        result = buildFallbackBriefing();
      }
    }

    this.briefingCache = {
      data: result,
      expiresAt: now + BRIEFING_CACHE_TTL_MS,
    };
    return result;
  }

  // ================= 3. AI SMART RESTOCK & DEMAND FORECASTER =================

  async getRestockForecast(forceRefresh = false): Promise<AdminAiRestockDto> {
    const now = Date.now();
    if (!forceRefresh && this.restockCache && this.restockCache.expiresAt > now) {
      return this.restockCache.data;
    }

    const d30Start = new Date(now - 30 * 24 * 60 * 60 * 1000);
    const [variantRows, salesRows] = await Promise.all([
      this.db
        .select({
          variantId: productVariants.id,
          productId: products.id,
          productName: products.name,
          sku: productVariants.sku,
          size: productVariants.size,
          colour: productVariants.colour,
          currentStock: productVariants.stockQty,
          lowStockThreshold: productVariants.lowStockThreshold,
        })
        .from(productVariants)
        .innerJoin(products, eq(productVariants.productId, products.id))
        .where(and(isNull(products.deletedAt), ne(products.status, 'archived'))),
      this.db
        .select({
          variantId: orderItems.variantId,
          sold30d: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(and(gte(orders.createdAt, d30Start), ne(orders.status, 'cancelled')))
        .groupBy(orderItems.variantId),
    ]);

    const soldMap = new Map(salesRows.map((s) => [s.variantId, s.sold30d]));

    const items: AdminAiRestockItemDto[] = variantRows
      .map((v) => {
        const sold30d = soldMap.get(v.variantId) ?? 0;
        const avgDailySales = Number((sold30d / 30).toFixed(2));
        const daysLeft =
          avgDailySales > 0
            ? Math.max(0, Math.round(v.currentStock / avgDailySales))
            : null;
        const target30dStock = Math.max(v.lowStockThreshold * 3, Math.ceil(avgDailySales * 30));
        const recommendedReorderQty = Math.max(5, target30dStock - v.currentStock);

        let priority: 'URGENT' | 'SOON' | 'WATCH' = 'WATCH';
        if (
          v.currentStock === 0 ||
          (daysLeft !== null && daysLeft <= 7) ||
          v.currentStock <= v.lowStockThreshold
        ) {
          priority = 'URGENT';
        } else if (daysLeft !== null && daysLeft <= 18) {
          priority = 'SOON';
        }

        const reason =
          v.currentStock === 0
            ? `Out of stock (${sold30d} sold in 30d)`
            : daysLeft !== null
              ? `~${daysLeft} days of stock left at ${avgDailySales}/day pace`
              : `Below threshold (${v.currentStock} <= ${v.lowStockThreshold})`;

        return {
          ...v,
          sold30d,
          avgDailySales,
          daysLeft,
          recommendedReorderQty,
          priority,
          reason,
        };
      })
      .filter(
        (it) =>
          it.currentStock <= it.lowStockThreshold ||
          (it.daysLeft !== null && it.daysLeft <= 21) ||
          it.sold30d >= 3,
      )
      .sort((a, b) => {
        const pScore = (p: 'URGENT' | 'SOON' | 'WATCH') =>
          p === 'URGENT' ? 0 : p === 'SOON' ? 1 : 2;
        const diff = pScore(a.priority) - pScore(b.priority);
        if (diff !== 0) return diff;
        if (a.daysLeft !== null && b.daysLeft !== null) {
          return a.daysLeft - b.daysLeft;
        }
        return b.sold30d - a.sold30d;
      })
      .slice(0, 12);

    const urgentCount = items.filter((i) => i.priority === 'URGENT').length;
    const defaultSummary =
      items.length === 0
        ? 'All active SKUs have comfortable stock runway for the next 3 weeks.'
        : `${urgentCount} urgent SKU(s) and ${items.length - urgentCount} watch/soon SKU(s) identified from 30-day sales velocity.`;

    const resolved = resolveAdminAiModel(this.config);
    let result: AdminAiRestockDto = {
      aiPowered: false,
      generatedAt: new Date(now).toISOString(),
      summary: defaultSummary,
      items,
    };

    if (resolved && items.length > 0) {
      try {
        const topForAi = items.slice(0, 8).map((it) => ({
          sku: it.sku,
          name: `${it.productName} (${it.size} / ${it.colour})`,
          stock: it.currentStock,
          sold30d: it.sold30d,
          daysLeft: it.daysLeft,
          suggestedQty: it.recommendedReorderQty,
        }));

        const { object } = await generateObject({
          model: resolved.model,
          schema: z.object({
            summary: z.string().max(240),
            recommendations: z.array(
              z.object({
                sku: z.string(),
                recommendedReorderQty: z.number().int().min(1).max(2000),
                reason: z.string().max(160),
              }),
            ),
          }),
          prompt: `You are an inventory planner for HeFly apparel in Bangladesh.
Review these low-runway SKUs and refine 30-day restock quantities + concise reasons:
${JSON.stringify(topForAi)}`,
          abortSignal: AbortSignal.timeout(12_000),
        });

        const aiMap = new Map(
          object.recommendations.map((r) => [r.sku, r]),
        );

        result = {
          aiPowered: true,
          generatedAt: new Date(now).toISOString(),
          summary: sanitizeCopyText(object.summary) || defaultSummary,
          items: items.map((it) => {
            const match = aiMap.get(it.sku);
            if (!match) return it;
            return {
              ...it,
              recommendedReorderQty: match.recommendedReorderQty,
              reason: sanitizeCopyText(match.reason) || it.reason,
            };
          }),
        };
      } catch (err) {
        this.logger.warn(
          `AI restock fallback: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }

    this.restockCache = {
      data: result,
      expiresAt: now + RESTOCK_CACHE_TTL_MS,
    };
    return result;
  }

  // ================= 4. AI PRODUCT COPY & AD CAPTION GENERATOR =================

  async generateProductCopy(
    dto: ProductCopyRequestDto,
  ): Promise<AdminAiProductCopyDto> {
    const priceLabel = `৳${Math.round(dto.basePriceTaka).toLocaleString('en-US')}`;
    const fabricPart = dto.fabricGsm
      ? ` Crafted from ${dto.fabricGsm},`
      : ' Crafted for breathable everyday comfort,';
    const categoryPart = dto.category ? ` in our ${dto.category} line` : '';
    const notesPart = dto.notes ? ` ${dto.notes.trim()}` : '';

    const fallback: AdminAiProductCopyDto = {
      description: sanitizeCopyText(
        `${dto.name} is designed for sharp, effortless everyday wear${categoryPart}.${fabricPart} it delivers clean tailoring, durable stitching, and a confident drape suited for Bangladesh's climate.${notesPart}`,
      ),
      highlights: [
        dto.fabricGsm ? `Fabric: ${dto.fabricGsm}` : 'Breathable all-day fabric weight',
        'Clean tailored silhouette with reinforced seams',
        'Cash on Delivery across Bangladesh (Dhaka & nationwide)',
        '7-day easy size exchange support',
      ],
      seoTitle: sanitizeCopyText(`${dto.name} — ${priceLabel} | HeFly Bangladesh`).slice(0, 150),
      seoDescription: sanitizeCopyText(
        `Shop ${dto.name} at ${priceLabel} from HeFly.${dto.fabricGsm ? ` ${dto.fabricGsm}.` : ''} Fast COD delivery inside Dhaka and across Bangladesh.`,
      ).slice(0, 300),
      facebookAdEn: sanitizeCopyText(
        `Meet the ${dto.name} — sharp cut, lasting comfort, priced at ${priceLabel}. Cash on Delivery all over Bangladesh. Tap Order Now to lock your size before stock runs out.`,
      ),
      instagramAdEn: sanitizeCopyText(
        `${dto.name} | ${priceLabel}\nClean tailoring meets everyday durability.${dto.fabricGsm ? ` (${dto.fabricGsm})` : ''}\nNationwide COD delivery available. Order via link in bio.`,
      ),
      ...(dto.includeBangla
        ? {
            facebookAdBn: `${dto.name} — প্রিমিয়াম কোয়ালিটি ও স্মার্ট ফিট, মূল্য মাত্র ${priceLabel}। সারা বাংলাদেশে ক্যাশ অন ডেলিভারি সুবিধা। আপনার সাইজ স্টক শেষ হওয়ার আগেই এখনই অর্ডার করুন।`,
          }
        : {}),
      aiPowered: false,
    };

    const resolved = resolveAdminAiModel(this.config);
    if (!resolved) {
      return fallback;
    }

    try {
      const schema = z.object({
        description: z.string().max(1200),
        highlights: z.array(z.string().max(140)).min(3).max(5),
        seoTitle: z.string().max(150),
        seoDescription: z.string().max(300),
        facebookAdEn: z.string().max(600),
        instagramAdEn: z.string().max(600),
        ...(dto.includeBangla ? { facebookAdBn: z.string().max(600) } : {}),
      });

      const { object } = await generateObject({
        model: resolved.model,
        schema,
        prompt: `You are the senior brand copywriter for HeFly, a luxury-minimalist clothing brand in Bangladesh.
Write conversion-focused product copy & social ads for:
- Product Name: ${dto.name}
- Category: ${dto.category || 'Apparel'}
- Fabric / GSM: ${dto.fabricGsm || 'Not specified'}
- Price: ${priceLabel}
- Notes: ${dto.notes || 'None'}
Rules:
1. Never write "UP TO 30% OFF".
2. Keep English copy refined, concise, and tailored for Bangladesh shoppers (mention COD / nationwide delivery subtly in ads).
3. ${dto.includeBangla ? 'Also write a natural, high-converting Bangla Facebook ad caption in facebookAdBn using ৳ for price.' : 'All fields strictly in English.'}`,
        abortSignal: AbortSignal.timeout(15_000),
      });

      return {
        description: sanitizeCopyText(object.description),
        highlights: object.highlights.map(sanitizeCopyText),
        seoTitle: sanitizeCopyText(object.seoTitle),
        seoDescription: sanitizeCopyText(object.seoDescription),
        facebookAdEn: sanitizeCopyText(object.facebookAdEn),
        instagramAdEn: sanitizeCopyText(object.instagramAdEn),
        ...(dto.includeBangla && 'facebookAdBn' in object && typeof object.facebookAdBn === 'string'
          ? { facebookAdBn: sanitizeCopyText(object.facebookAdBn) }
          : {}),
        aiPowered: true,
      };
    } catch (err) {
      this.logger.warn(
        `AI product copy fallback: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      return fallback;
    }
  }

  // ================= 5. "ASK HEFLY AI" COPILOT STREAMING CHAT =================

  private async toolGetRevenueStats() {
    const now = new Date();
    const dhakaNow = new Date(now.getTime() + 6 * 60 * 60 * 1000);
    const todayStr = dhakaNow.toISOString().slice(0, 10);
    const todayStart = new Date(`${todayStr}T00:00:00.000+06:00`);
    const days7Start = new Date(now.getTime() - 7 * 86_400_000);
    const days30Start = new Date(now.getTime() - 30 * 86_400_000);

    const queryWin = (since: Date) =>
      this.db
        .select({
          orders: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          grossPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          deliveredPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
          returnedCount: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
        })
        .from(orders)
        .where(gte(orders.createdAt, since));

    const [[today], [last7d], [last30d]] = await Promise.all([
      queryWin(todayStart),
      queryWin(days7Start),
      queryWin(days30Start),
    ]);

    return {
      today: {
        orders: today?.orders ?? 0,
        grossBdt: formatBdtPaisa(today?.grossPaisa ?? 0),
        deliveredOrders: today?.deliveredCount ?? 0,
        deliveredBdt: formatBdtPaisa(today?.deliveredPaisa ?? 0),
      },
      last7Days: {
        orders: last7d?.orders ?? 0,
        grossBdt: formatBdtPaisa(last7d?.grossPaisa ?? 0),
        deliveredOrders: last7d?.deliveredCount ?? 0,
        deliveredBdt: formatBdtPaisa(last7d?.deliveredPaisa ?? 0),
        returnedOrFailed: last7d?.returnedCount ?? 0,
      },
      last30Days: {
        orders: last30d?.orders ?? 0,
        grossBdt: formatBdtPaisa(last30d?.grossPaisa ?? 0),
        deliveredOrders: last30d?.deliveredCount ?? 0,
        deliveredBdt: formatBdtPaisa(last30d?.deliveredPaisa ?? 0),
        returnedOrFailed: last30d?.returnedCount ?? 0,
      },
    };
  }

  private async toolGetPendingOrders(limit = 10) {
    const rows = await this.db
      .select({
        orderNumber: orders.orderNumber,
        status: orders.status,
        grandTotal: orders.grandTotal,
        paymentMethod: orders.paymentMethod,
        needsReview: orders.needsReview,
        riskScore: orders.riskScore,
        phoneNormalized: orders.phoneNormalized,
        shippingSnapshot: orders.shippingSnapshot,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(inArray(orders.status, ['pending', 'confirmed']))
      .orderBy(desc(orders.createdAt))
      .limit(Math.min(20, Math.max(1, limit)));

    return rows.map((r) => ({
      orderNumber: r.orderNumber,
      status: r.status,
      totalBdt: formatBdtPaisa(r.grandTotal),
      customer: r.shippingSnapshot?.recipientName,
      district: r.shippingSnapshot?.district,
      phone: r.phoneNormalized,
      needsReview: r.needsReview,
      riskScore: r.riskScore,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private async toolGetHighRiskOrders(limit = 10) {
    const rows = await this.db
      .select({
        orderNumber: orders.orderNumber,
        status: orders.status,
        grandTotal: orders.grandTotal,
        riskScore: orders.riskScore,
        riskFlags: orders.riskFlags,
        needsReview: orders.needsReview,
        phoneNormalized: orders.phoneNormalized,
        shippingSnapshot: orders.shippingSnapshot,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(
        and(
          inArray(orders.status, ['pending', 'confirmed']),
          or(eq(orders.needsReview, true), gte(orders.riskScore, 30)),
        ),
      )
      .orderBy(desc(orders.riskScore), desc(orders.createdAt))
      .limit(Math.min(20, Math.max(1, limit)));

    return rows.map((r) => ({
      orderNumber: r.orderNumber,
      status: r.status,
      totalBdt: formatBdtPaisa(r.grandTotal),
      riskScore: r.riskScore,
      flags: r.riskFlags,
      customer: r.shippingSnapshot?.recipientName,
      district: r.shippingSnapshot?.district,
      phone: r.phoneNormalized,
    }));
  }

  private async toolGetCourierPerformance() {
    const d30Start = new Date(Date.now() - 30 * 86_400_000);
    const courierExpr = sql<string>`coalesce(
      nullif(trim(${orders.courierName}), ''),
      case
        when ${orders.courierProvider} in ('steadfast', 'steadfast_api', 'steadfast_manual') then 'Steadfast'
        when ${orders.courierProvider} = 'pathao' then 'Pathao'
        when ${orders.courierProvider} = 'redx' then 'RedX'
        when ${orders.courierProvider} = 'paperfly' then 'Paperfly'
        when ${orders.courierProvider} = 'sundarban' then 'Sundarban'
        when ${orders.courierProvider} = 'manual' then 'Manual'
        else 'Unassigned'
      end
    )`;

    const rows = await this.db
      .select({
        courierName: courierExpr,
        dispatched: sql<number>`count(*)::int`,
        delivered: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
        returned: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
        inTransit: sql<number>`count(*) filter (where ${orders.status} = 'shipped')::int`,
      })
      .from(orders)
      .where(
        and(
          gte(orders.createdAt, d30Start),
          or(
            sql`${orders.courierName} is not null`,
            sql`${orders.courierProvider} is not null`,
            inArray(orders.status, ['shipped', 'delivered', 'returned', 'delivery_failed']),
          ),
        ),
      )
      .groupBy(courierExpr)
      .orderBy(desc(sql`count(*)`));

    return rows.map((r) => {
      const finished = r.delivered + r.returned;
      const successRatePct =
        finished > 0 ? Number(((r.delivered / finished) * 100).toFixed(1)) : 0;
      return { ...r, successRatePct };
    });
  }

  private async toolGetLowStockProducts() {
    const forecast = await this.getRestockForecast(false);
    return forecast.items.slice(0, 10).map((it) => ({
      productName: it.productName,
      sku: it.sku,
      size: it.size,
      colour: it.colour,
      currentStock: it.currentStock,
      sold30d: it.sold30d,
      daysLeft: it.daysLeft,
      priority: it.priority,
    }));
  }

  private async toolGetTopProducts() {
    const d30Start = new Date(Date.now() - 30 * 86_400_000);
    const rows = await this.db
      .select({
        name: orderItems.nameSnapshot,
        unitsSold: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
        revenuePaisa: sql<number>`coalesce(sum(${orderItems.lineTotal}), 0)::int`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(and(gte(orders.createdAt, d30Start), ne(orders.status, 'cancelled')))
      .groupBy(orderItems.nameSnapshot)
      .orderBy(desc(sql`sum(${orderItems.lineTotal})`))
      .limit(8);

    return rows.map((r) => ({
      name: r.name,
      unitsSold: r.unitsSold,
      revenueBdt: formatBdtPaisa(r.revenuePaisa),
    }));
  }

  private writeSseEvent(
    res: Response,
    event: 'meta' | 'tool' | 'text' | 'done' | 'error',
    payload: unknown,
  ) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  private async buildFallbackCopilotReply(lastMessage: string): Promise<{
    reply: string;
    toolsUsed: string[];
  }> {
    const q = lastMessage.toLowerCase();
    const toolsUsed: string[] = [];

    if (/(risk|fake|fraud|review|suspect|রিস্ক|ফেক|সন্দেহ)/.test(q)) {
      toolsUsed.push('getHighRiskOrders');
      const risky = await this.toolGetHighRiskOrders(8);
      if (risky.length === 0) {
        return {
          toolsUsed,
          reply:
            'No high-risk or flagged pending orders right now. All open pending orders look clear.',
        };
      }
      const lines = risky
        .map(
          (r) =>
            `• ${r.orderNumber} (${r.totalBdt}, ${r.district || 'Unknown'}) — Risk ${r.riskScore}/100${r.flags.length ? ` [${r.flags.join(', ')}]` : ''}`,
        )
        .join('\n');
      return {
        toolsUsed,
        reply: `Found ${risky.length} flagged/risky pending order(s):\n${lines}\n\nRecommendation: Log a confirmation call on each before dispatching courier.`,
      };
    }

    if (/(courier|steadfast|pathao|redx|deliver|success|কুরিয়ার|ডেলিভারি)/.test(q)) {
      toolsUsed.push('getCourierPerformance');
      const couriers = await this.toolGetCourierPerformance();
      if (couriers.length === 0) {
        return {
          toolsUsed,
          reply:
            'No courier dispatches recorded in the last 30 days yet. Assign Steadfast or manual couriers from Orders.',
        };
      }
      const lines = couriers
        .map(
          (c) =>
            `• ${c.courierName}: ${c.dispatched} dispatched, ${c.delivered} delivered, ${c.returned} returned (${c.successRatePct}% success)`,
        )
        .join('\n');
      return {
        toolsUsed,
        reply: `30-Day Courier Performance:\n${lines}`,
      };
    }

    if (/(stock|size|low|runway|restock|variant|স্টক|সাইজ|শেষ)/.test(q)) {
      toolsUsed.push('getLowStockProducts');
      const items = await this.toolGetLowStockProducts();
      if (items.length === 0) {
        return {
          toolsUsed,
          reply:
            'All active variants and sizes currently have healthy inventory levels.',
        };
      }
      const lines = items
        .slice(0, 8)
        .map(
          (i) =>
            `• ${i.productName} (${i.size}/${i.colour}, ${i.sku}): ${i.currentStock} left · ${i.sold30d} sold in 30d${i.daysLeft !== null ? ` (~${i.daysLeft}d left)` : ''} [${i.priority}]`,
        )
        .join('\n');
      return {
        toolsUsed,
        reply: `Low-stock & fast-moving size alerts:\n${lines}`,
      };
    }

    if (/(pending|dispatch|confirm|অর্ডার|পেন্ডিং)/.test(q)) {
      toolsUsed.push('getPendingOrders');
      const pending = await this.toolGetPendingOrders(8);
      if (pending.length === 0) {
        return {
          toolsUsed,
          reply: 'All caught up — zero pending or unshipped confirmed orders right now.',
        };
      }
      const lines = pending
        .map(
          (p) =>
            `• ${p.orderNumber} (${p.status.toUpperCase()}) — ${p.customer} · ${p.totalBdt}${p.needsReview ? ' [Needs Review]' : ''}`,
        )
        .join('\n');
      return {
        toolsUsed,
        reply: `Open orders awaiting dispatch (${pending.length}):\n${lines}`,
      };
    }

    if (/(top|best|product|seller|প্রোডাক্ট|বেস্ট)/.test(q)) {
      toolsUsed.push('getTopProducts');
      const top = await this.toolGetTopProducts();
      if (top.length === 0) {
        return {
          toolsUsed,
          reply: 'No product sales recorded in the last 30 days yet.',
        };
      }
      const lines = top
        .map((p, idx) => `${idx + 1}. ${p.name} — ${p.unitsSold} units (${p.revenueBdt})`)
        .join('\n');
      return {
        toolsUsed,
        reply: `Top-selling products (last 30 days):\n${lines}`,
      };
    }

    // Default: today's / executive summary
    toolsUsed.push('getRevenueStats', 'getPendingOrders', 'getLowStockProducts');
    const [rev, pending, lowStock] = await Promise.all([
      this.toolGetRevenueStats(),
      this.toolGetPendingOrders(5),
      this.toolGetLowStockProducts(),
    ]);
    return {
      toolsUsed,
      reply: `HeFly Live Store Summary:\n• Today: ${rev.today.orders} orders (${rev.today.grossBdt}) · ${rev.today.deliveredOrders} delivered (${rev.today.deliveredBdt})\n• Last 7 Days: ${rev.last7Days.orders} orders (${rev.last7Days.grossBdt})\n• Last 30 Days: ${rev.last30Days.orders} orders (${rev.last30Days.grossBdt})\n• Pending Dispatch: ${pending.length} open order(s)\n• Low-Stock Variants: ${lowStock.length} priority SKU(s) to watch.`,
    };
  }

  async streamCopilotChat(dto: AdminAiChatDto, res: Response): Promise<void> {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const resolved = resolveAdminAiModel(this.config);
    const lastUserMessage =
      [...dto.messages].reverse().find((m) => m.role === 'user')?.content ?? '';

    const streamFallback = async () => {
      this.writeSseEvent(res, 'meta', {
        aiPowered: false,
        provider: 'rules',
        model: 'deterministic-db',
      });
      const fb = await this.buildFallbackCopilotReply(lastUserMessage);
      for (const toolName of fb.toolsUsed) {
        this.writeSseEvent(res, 'tool', { name: toolName, status: 'done' });
      }
      const chunks = fb.reply.match(/.{1,36}/gs) ?? [fb.reply];
      for (const chunk of chunks) {
        this.writeSseEvent(res, 'text', { delta: chunk });
      }
      this.writeSseEvent(res, 'done', { ok: true });
      res.end();
    };

    if (!resolved) {
      await streamFallback();
      return;
    }

    try {
      this.writeSseEvent(res, 'meta', {
        aiPowered: true,
        provider: resolved.provider,
        model: resolved.modelName,
      });

      const result = streamText({
        model: resolved.model,
        system: `You are HeFly AI, an expert operations & analytics copilot for HeFly (Bangladesh COD-first clothing e-commerce).
- Always query the live read-only database tools before answering store performance questions.
- Support both English and Bangla queries seamlessly (reply in the same language the admin used; always format Taka with ৳).
- Be concise, structured with bullet points, and actionable. Never fabricate orders or metrics.`,
        messages: dto.messages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
        stopWhen: stepCountIs(5),
        tools: {
          getRevenueStats: tool({
            description: 'Get today, 7-day, and 30-day order counts, gross revenue, delivered revenue, and return counts.',
            inputSchema: z.object({}),
            execute: async () => this.toolGetRevenueStats(),
          }),
          getPendingOrders: tool({
            description: 'Get open pending or confirmed orders waiting for confirmation call or courier dispatch.',
            inputSchema: z.object({
              limit: z.number().int().min(1).max(20).optional(),
            }),
            execute: async ({ limit }) => this.toolGetPendingOrders(limit ?? 10),
          }),
          getHighRiskOrders: tool({
            description: 'Get pending/confirmed COD orders flagged as medium or high risk.',
            inputSchema: z.object({
              limit: z.number().int().min(1).max(20).optional(),
            }),
            execute: async ({ limit }) => this.toolGetHighRiskOrders(limit ?? 10),
          }),
          getCourierPerformance: tool({
            description: 'Get 30-day courier dispatch, delivered, returned, and success rate stats per courier.',
            inputSchema: z.object({}),
            execute: async () => this.toolGetCourierPerformance(),
          }),
          getLowStockProducts: tool({
            description: 'Get product variants and sizes running low on stock or with short days-left runway.',
            inputSchema: z.object({}),
            execute: async () => this.toolGetLowStockProducts(),
          }),
          getTopProducts: tool({
            description: 'Get top-selling products over the last 30 days by revenue and units sold.',
            inputSchema: z.object({}),
            execute: async () => this.toolGetTopProducts(),
          }),
        },
        abortSignal: AbortSignal.timeout(30_000),
      });

      let emittedText = false;
      for await (const part of result.fullStream) {
        if (part.type === 'tool-call') {
          this.writeSseEvent(res, 'tool', {
            name: part.toolName,
            status: 'calling',
          });
        } else if (part.type === 'tool-result') {
          this.writeSseEvent(res, 'tool', {
            name: part.toolName,
            status: 'done',
          });
        } else if (part.type === 'text-delta') {
          emittedText = true;
          this.writeSseEvent(res, 'text', { delta: part.text });
        } else if (part.type === 'error') {
          throw part.error instanceof Error
            ? part.error
            : new Error('AI stream error');
        }
      }

      if (!emittedText) {
        const fb = await this.buildFallbackCopilotReply(lastUserMessage);
        this.writeSseEvent(res, 'text', { delta: fb.reply });
      }
      this.writeSseEvent(res, 'done', { ok: true });
      res.end();
    } catch (err) {
      this.logger.warn(
        `AI copilot chat fallback: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      if (!res.writableEnded) {
        try {
          const fb = await this.buildFallbackCopilotReply(lastUserMessage);
          this.writeSseEvent(res, 'text', { delta: fb.reply });
          this.writeSseEvent(res, 'done', { ok: true });
          res.end();
        } catch {
          this.writeSseEvent(res, 'error', {
            message: 'Unable to complete AI response.',
          });
          res.end();
        }
      }
    }
  }
}
