import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateObject } from 'ai';
import { and, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { z } from 'zod';
import { resolveAdminAiModel } from '../ai/ai-provider.js';
import {
  formatBdtPaisa,
  normalizeDeliveryZone,
  type AdminAiClearanceCopyDto,
  type AdminAiInventoryBriefDto,
  type AdminAiMonthlyAnalysisDto,
  type AdminAiPoGuardDto,
  type AdminAiReportAskDto,
  type AdminInventoryValuationDto,
  type AdminMonthlyReportDto,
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

const CACHE_TTL_MS = 15 * 60 * 1000;
const FORBIDDEN_PROMO_REGEX = /up\s+to\s+30%\s+off/gi;

function sanitizeAiCopy(val: string): string {
  return val.replace(FORBIDDEN_PROMO_REGEX, 'limited seasonal offer').trim();
}

function addMonthsYm(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const y = Number.parseInt(yStr || '2026', 10);
  const m = Number.parseInt(mStr || '1', 10);
  const idx = y * 12 + (m - 1) + delta;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

@Injectable()
export class ReportsAiService {
  private readonly logger = new Logger(ReportsAiService.name);
  private readonly cache = new Map<
    string,
    { expiresAt: number; payload: unknown }
  >();

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  private buildCacheKey(
    reportType: string,
    filterHash: string,
    dataFingerprint: string,
    language: string,
  ): string {
    return `${reportType}|${filterHash}|${dataFingerprint}|${language}`;
  }

  private getCached<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    return entry.payload as T;
  }

  private setCached(key: string, payload: unknown): void {
    if (this.cache.size >= 100) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey) this.cache.delete(firstKey);
    }
    this.cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
  }

  private fingerprint(obj: unknown): string {
    return crypto
      .createHash('sha1')
      .update(JSON.stringify(obj))
      .digest('hex')
      .slice(0, 12);
  }

  // 1. Inventory Valuation AI Strategy Brief
  async generateInventoryBrief(params: {
    valuation: AdminInventoryValuationDto;
    language: 'en' | 'bn';
    refresh?: boolean;
  }): Promise<AdminAiInventoryBriefDto> {
    const { valuation, language, refresh } = params;
    const fp = this.fingerprint({
      total: valuation.summary.totalRetailValuePaisa,
      dead: valuation.summary.deadStockValuePaisa,
      skus: valuation.summary.totalSkus,
    });
    const cacheKey = this.buildCacheKey(
      'inventory_brief',
      `deadDays=${valuation.deadDays}`,
      fp,
      language,
    );

    if (!refresh) {
      const hit = this.getCached<AdminAiInventoryBriefDto>(cacheKey);
      if (hit) return { ...hit, cached: true };
    }

    const totalVal = Math.max(1, valuation.summary.totalRetailValuePaisa);
    let deadVal = 0;
    let slowVal = 0;

    const deadFamilyMap = new Map<
      string,
      { productName: string; sku: string; deadUnits: number; deadValuePaisa: number }
    >();

    for (const item of valuation.items) {
      if (item.status === 'dead') {
        deadVal += item.stockValuePaisa;
        const prev = deadFamilyMap.get(item.productName);
        if (prev) {
          prev.deadUnits += item.currentStock;
          prev.deadValuePaisa += item.stockValuePaisa;
        } else {
          deadFamilyMap.set(item.productName, {
            productName: item.productName,
            sku: item.sku,
            deadUnits: item.currentStock,
            deadValuePaisa: item.stockValuePaisa,
          });
        }
      } else if (item.status === 'slow') {
        slowVal += item.stockValuePaisa;
      }
    }

    const deadCapitalPct = Number(((deadVal / totalVal) * 100).toFixed(1));
    const slowCapitalPct = Number(((slowVal / totalVal) * 100).toFixed(1));
    const healthyCapitalPct = Number(
      Math.max(0, 100 - deadCapitalPct - slowCapitalPct).toFixed(1),
    );

    const topDeadFamilies = Array.from(deadFamilyMap.values())
      .sort((a, b) => b.deadValuePaisa - a.deadValuePaisa)
      .slice(0, 4);

    const fastMovers = valuation.items
      .filter((i) => i.soldLast30d >= 2 && i.currentStock > 0)
      .map((i) => {
        const daily = i.soldLast30d / 30;
        const daysOfCover =
          daily > 0 ? Number((i.currentStock / daily).toFixed(1)) : null;
        return {
          productName: i.productName,
          sku: i.sku,
          currentStock: i.currentStock,
          sold30d: i.soldLast30d,
          daysOfCover,
          suggestedReorderQty: Math.max(5, Math.ceil(daily * 30) - i.currentStock),
          rationale:
            daysOfCover !== null
              ? `${daysOfCover}d cover at ${i.soldLast30d} units/30d pace`
              : `${i.soldLast30d} sold in 30d`,
        };
      })
      .filter((i) => i.daysOfCover === null || i.daysOfCover <= 25)
      .sort((a, b) => (a.daysOfCover ?? 999) - (b.daysOfCover ?? 999))
      .slice(0, 4);

    const fastMoverTop = fastMovers[0]?.productName ?? 'Best Sellers';

    const defaultPlaybook = topDeadFamilies.map((f, idx) => ({
      productName: f.productName,
      sku: f.sku,
      deadUnits: f.deadUnits,
      deadValuePaisa: f.deadValuePaisa,
      suggestedDiscountBand: idx === 0 ? '20–25% off' : '15–20% off',
      bundleIdea: `Bundle with ${fastMoverTop} for higher AOV`,
      rationale: `${f.deadUnits} pcs (${formatBdtPaisa(f.deadValuePaisa)}) had 0 sales in ${valuation.deadDays} days`,
    }));

    const fallbackSummary =
      language === 'bn'
        ? `মোট ইনভেন্টরি মূল্য ${formatBdtPaisa(valuation.summary.totalRetailValuePaisa)} (${valuation.summary.totalUnits} পিস), যার ${deadCapitalPct}% (${formatBdtPaisa(valuation.summary.deadStockValuePaisa)}) গত ${valuation.deadDays} দিনে বিক্রি হয়নি। ${topDeadFamilies[0] ? `শীর্ষ ডেড স্টক: ${topDeadFamilies[0].productName}।` : ''} দ্রুত মুভিং SKU রিস্টক ও ক্লিয়ারেন্স ক্যাম্পেইন চালানোর পরামর্শ দেওয়া হলো।`
        : `${deadCapitalPct}% of retail inventory capital (${formatBdtPaisa(valuation.summary.deadStockValuePaisa)} across ${valuation.summary.deadStockUnits} pcs) has 0 sales in ${valuation.deadDays} days. ${topDeadFamilies[0] ? `Highest dead capital sits in ${topDeadFamilies[0].productName} (${formatBdtPaisa(topDeadFamilies[0].deadValuePaisa)}).` : ''} Pair slow SKUs with fast movers and trigger targeted clearance offers.`;

    const defaultActions =
      language === 'bn'
        ? [
            `শীর্ষ ডেড-স্টক আইটেমে ১৫–২৫% ক্লিয়ারেন্স অফার চালু করুন (${formatBdtPaisa(valuation.summary.deadStockValuePaisa)} রিকভারি লক্ষ্য)।`,
            fastMovers[0]
              ? `দ্রুত বিক্রি হওয়া ${fastMovers[0].sku} (${fastMovers[0].currentStock} পিস বাকি) দ্রুত রিস্টক করুন।`
              : 'নিয়মিত বিক্রি হওয়া সাইজগুলোর স্টক লেভেল পর্যবেক্ষণ করুন।',
            'ফ্ল্যাগশিপ বেস্ট-সেলারের সাথে কম মুভিং সাইজ বান্ডেল অফারে যুক্ত করুন।',
          ]
        : [
            `Run a targeted 15–25% clearance campaign on ${topDeadFamilies[0]?.productName ?? 'dead-stock SKUs'} to unlock ${formatBdtPaisa(valuation.summary.deadStockValuePaisa)}.`,
            fastMovers[0]
              ? `Reorder fast-mover ${fastMovers[0].sku} (${fastMovers[0].currentStock} left, ${fastMovers[0].daysOfCover ?? '?'}d cover) before stockout.`
              : 'Maintain buffer stock on high-velocity core sizes (M/L).',
            'Avoid reordering dead-stock sizes until existing stock drops below 5 pcs.',
          ];

    let result: AdminAiInventoryBriefDto = {
      aiPowered: false,
      cached: false,
      generatedAt: new Date().toISOString(),
      language,
      deadDays: valuation.deadDays,
      stats: {
        totalSkus: valuation.summary.totalSkus,
        totalUnits: valuation.summary.totalUnits,
        totalRetailValuePaisa: valuation.summary.totalRetailValuePaisa,
        deadStockSkus: valuation.summary.deadStockSkus,
        deadStockUnits: valuation.summary.deadStockUnits,
        deadStockValuePaisa: valuation.summary.deadStockValuePaisa,
        deadCapitalPct,
        healthyCapitalPct,
        slowCapitalPct,
      },
      executiveSummary: fallbackSummary,
      clearancePlaybook: defaultPlaybook,
      restockAlerts: fastMovers,
      topThreeActions: defaultActions,
    };

    const resolved = resolveAdminAiModel(this.config);
    if (resolved) {
      try {
        const { object } = await generateObject({
          model: resolved.model,
          schema: z.object({
            executiveSummary: z.string().max(480),
            clearanceSuggestions: z
              .array(
                z.object({
                  productName: z.string(),
                  suggestedDiscountBand: z.string().max(40),
                  bundleIdea: z.string().max(120),
                  rationale: z.string().max(180),
                }),
              )
              .max(4),
            topThreeActions: z.array(z.string().max(180)).min(1).max(3),
          }),
          prompt: `You are the merchandising strategist for HeFly clothing store in Bangladesh.
Language: ${language === 'bn' ? 'Bangla (keep SKU codes in English and Taka as ৳)' : 'Concise executive English'}.
Verified deterministic inventory metrics (${valuation.deadDays}D window):
- Total Retail Value: ${formatBdtPaisa(valuation.summary.totalRetailValuePaisa)} (${valuation.summary.totalUnits} pcs, ${valuation.summary.totalSkus} SKUs)
- Dead Stock Value: ${formatBdtPaisa(valuation.summary.deadStockValuePaisa)} (${deadCapitalPct}% of capital, ${valuation.summary.deadStockUnits} pcs)
- Top Dead Families: ${JSON.stringify(topDeadFamilies)}
- Fast Movers at Risk: ${JSON.stringify(fastMovers)}
Never alter any numbers or mention "UP TO 30% OFF". Provide 3–4 crisp executive lines, clearance discount bands/bundles, and top 3 operational actions.`,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(8_000),
        });

        const sugMap = new Map(
          object.clearanceSuggestions.map((s) => [s.productName.toLowerCase(), s]),
        );

        result = {
          ...result,
          aiPowered: true,
          executiveSummary: sanitizeAiCopy(object.executiveSummary) || fallbackSummary,
          clearancePlaybook: defaultPlaybook.map((item) => {
            const match = sugMap.get(item.productName.toLowerCase());
            if (!match) return item;
            return {
              ...item,
              suggestedDiscountBand:
                sanitizeAiCopy(match.suggestedDiscountBand) ||
                item.suggestedDiscountBand,
              bundleIdea: sanitizeAiCopy(match.bundleIdea) || item.bundleIdea,
              rationale: sanitizeAiCopy(match.rationale) || item.rationale,
            };
          }),
          topThreeActions: object.topThreeActions.map(sanitizeAiCopy),
        };
      } catch (err) {
        this.logger.warn(
          `AI inventory brief fallback: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }

    this.setCached(cacheKey, result);
    return result;
  }

  // 1b. Clearance Copy Generator
  async generateClearanceCopy(params: {
    items: Array<{
      productName: string;
      sku: string;
      variantLabel: string;
      currentStock: number;
      unitPricePaisa: number;
    }>;
    discountPct: number;
    tone: 'en' | 'bn' | 'banglish';
  }): Promise<AdminAiClearanceCopyDto> {
    const computedItems = params.items.slice(0, 3).map((item) => ({
      productName: item.productName,
      sku: item.sku,
      variantLabel: item.variantLabel,
      originalPricePaisa: item.unitPricePaisa,
      discountedPricePaisa: Math.round(
        (item.unitPricePaisa * (100 - params.discountPct)) / 100,
      ),
    }));

    const lineSummaries = computedItems
      .map(
        (it) =>
          `${it.productName} (${it.variantLabel}): ${formatBdtPaisa(it.discountedPricePaisa)} (was ${formatBdtPaisa(it.originalPricePaisa)})`,
      )
      .join('\n');

    const fallbackHeadline =
      params.tone === 'bn'
        ? `হেল্পফুল ক্লিয়ারেন্স অফার: ${params.discountPct}% ছাড়ে লিমিটেড স্টক!`
        : params.tone === 'banglish'
          ? `Clearance Drop: Flat ${params.discountPct}% Off on Limited Stock!`
          : `Archive Clearance: ${params.discountPct}% Off Selected Pieces`;

    const fallbackFacebook =
      params.tone === 'bn'
        ? `হীফ্লাই স্টক ক্লিয়ারেন্স! পছন্দের প্রিমিয়াম পিসগুলোতে এখন ফ্ল্যাট ${params.discountPct}% ছাড়:\n${lineSummaries}\n\nসারা বাংলাদেশে ক্যাশ অন ডেলিভারি (COD)। স্টক শেষ হওয়ার আগেই ইনবক্স বা ওয়েবসাইট থেকে অর্ডার করুন!`
        : params.tone === 'banglish'
          ? `HeFly Limited Stock Clearance! Selected pieces-e ekhon flat ${params.discountPct}% OFF:\n${lineSummaries}\n\nDhaka & all over Bangladesh Cash on Delivery available. Size thakte thakte ekhoni ORDER NOW korun!`
          : `HeFly Limited Clearance — Enjoy ${params.discountPct}% off selected archive pieces while sizes last:\n${lineSummaries}\n\nNationwide Cash on Delivery across Bangladesh. Order directly on hefly.shop before final pieces sell out.`;

    const fallbackInstagram =
      params.tone === 'bn'
        ? `${fallbackHeadline}\n${lineSummaries}\nক্যাশ অন ডেলিভারি · অর্ডার করতে বায়ো লিংকে ক্লিক করুন।`
        : `${fallbackHeadline}\n${lineSummaries}\nNationwide COD · Tap link in bio to order.`;

    const resolved = resolveAdminAiModel(this.config);
    if (!resolved) {
      return {
        aiPowered: false,
        generatedAt: new Date().toISOString(),
        tone: params.tone,
        discountPct: params.discountPct,
        items: computedItems,
        headline: sanitizeAiCopy(fallbackHeadline),
        facebookCopy: sanitizeAiCopy(fallbackFacebook),
        instagramCopy: sanitizeAiCopy(fallbackInstagram),
      };
    }

    try {
      const { object } = await generateObject({
        model: resolved.model,
        schema: z.object({
          headline: z.string().max(120),
          facebookCopy: z.string().max(700),
          instagramCopy: z.string().max(500),
        }),
        prompt: `You are HeFly's brand copywriter in Bangladesh.
Write social clearance offer copy in tone="${params.tone}" (${params.tone === 'bn' ? 'natural Bangla script with ৳ prices' : params.tone === 'banglish' ? 'natural Bangladeshi Romanized Banglish' : 'clean luxury-minimalist English'}).
STRICT: Use ONLY these verified deterministic prices (Flat ${params.discountPct}% OFF). Never invent discounts or write "UP TO 30% OFF".
Items:
${JSON.stringify(computedItems.map((i) => ({ product: i.productName, variant: i.variantLabel, original: formatBdtPaisa(i.originalPricePaisa), offer: formatBdtPaisa(i.discountedPricePaisa) })))}
Mention Cash on Delivery across Bangladesh.`,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(8_000),
      });

      return {
        aiPowered: true,
        generatedAt: new Date().toISOString(),
        tone: params.tone,
        discountPct: params.discountPct,
        items: computedItems,
        headline: sanitizeAiCopy(object.headline) || fallbackHeadline,
        facebookCopy: sanitizeAiCopy(object.facebookCopy) || fallbackFacebook,
        instagramCopy: sanitizeAiCopy(object.instagramCopy) || fallbackInstagram,
      };
    } catch (err) {
      this.logger.warn(
        `AI clearance copy fallback: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      return {
        aiPowered: false,
        generatedAt: new Date().toISOString(),
        tone: params.tone,
        discountPct: params.discountPct,
        items: computedItems,
        headline: sanitizeAiCopy(fallbackHeadline),
        facebookCopy: sanitizeAiCopy(fallbackFacebook),
        instagramCopy: sanitizeAiCopy(fallbackInstagram),
      };
    }
  }

  // 2. Monthly Sales & Courier AI Analysis
  async generateMonthlyAnalysis(params: {
    monthly: AdminMonthlyReportDto;
    language: 'en' | 'bn';
    refresh?: boolean;
  }): Promise<AdminAiMonthlyAnalysisDto> {
    const { monthly, language, refresh } = params;
    const prevMonth = addMonthsYm(monthly.month, -1);

    const [pyStr, pmStr] = prevMonth.split('-');
    const py = Number(pyStr);
    const pm = Number(pmStr);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const prevLastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const prevFrom = new Date(`${py}-${pad2(pm)}-01T00:00:00.000+06:00`);
    const prevTo = new Date(
      `${py}-${pad2(pm)}-${pad2(prevLastDay)}T23:59:59.999+06:00`,
    );

    const curFrom = new Date(monthly.from);
    const curTo = new Date(monthly.to);

    const [prevRow, curZoneRows] = await Promise.all([
      this.db
        .select({
          nonCancelled: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          delivered: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          deliveredRev: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
          grossRev: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, prevFrom), lte(orders.createdAt, prevTo)))
        .then((r) => r[0]),
      this.db
        .select({
          zone: orders.deliveryZone,
          district: sql<string>`coalesce(nullif(trim(${orders.shippingSnapshot}->>'district'), ''), 'Dhaka')`,
          total: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          returned: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, curFrom), lte(orders.createdAt, curTo)))
        .groupBy(
          orders.deliveryZone,
          sql`coalesce(nullif(trim(${orders.shippingSnapshot}->>'district'), ''), 'Dhaka')`,
        ),
    ]);

    let insideOrders = 0;
    let insideReturned = 0;
    let outsideOrders = 0;
    let outsideReturned = 0;
    for (const row of curZoneRows) {
      if (normalizeDeliveryZone(row.zone, row.district) === 'Inside Dhaka') {
        insideOrders += row.total;
        insideReturned += row.returned;
      } else {
        outsideOrders += row.total;
        outsideReturned += row.returned;
      }
    }

    const insideDhakaReturnPct =
      insideOrders > 0
        ? Number(((insideReturned / insideOrders) * 100).toFixed(1))
        : 0;
    const outsideDhakaReturnPct =
      outsideOrders > 0
        ? Number(((outsideReturned / outsideOrders) * 100).toFixed(1))
        : 0;

    const curRevenue = monthly.salesSummary.grossOrderValuePaisa;
    const prevRevenue = prevRow?.grossRev ?? 0;
    const revenueDeltaPct =
      prevRevenue > 0
        ? Number((((curRevenue - prevRevenue) / prevRevenue) * 100).toFixed(1))
        : curRevenue > 0
          ? 100
          : 0;

    const deliveryRatePct =
      monthly.salesSummary.nonCancelledOrders > 0
        ? Number(
            (
              (monthly.salesSummary.deliveredOrders /
                monthly.salesSummary.nonCancelledOrders) *
              100
            ).toFixed(1),
          )
        : 0;

    const prevDeliveryRatePct =
      (prevRow?.nonCancelled ?? 0) > 0
        ? Number(
            (((prevRow?.delivered ?? 0) / prevRow!.nonCancelled) * 100).toFixed(
              1,
            ),
          )
        : 0;

    const deterministicMetrics = {
      month: monthly.month,
      prevMonth,
      revenuePaisa: curRevenue,
      prevRevenuePaisa: prevRevenue,
      revenueDeltaPct,
      deliveryRatePct,
      prevDeliveryRatePct,
      insideDhakaOrders: insideOrders,
      insideDhakaReturnPct,
      outsideDhakaOrders: outsideOrders,
      outsideDhakaReturnPct,
    };

    const fp = this.fingerprint({ deterministicMetrics, couriers: monthly.courierSummary });
    const cacheKey = this.buildCacheKey(
      'monthly_analysis',
      `month=${monthly.month}`,
      fp,
      language,
    );
    if (!refresh) {
      const hit = this.getCached<AdminAiMonthlyAnalysisDto>(cacheKey);
      if (hit) return { ...hit, cached: true };
    }

    const sortedCouriers = [...monthly.courierSummary].sort(
      (a, b) => b.successRatePct - a.successRatePct,
    );
    const topCourier = sortedCouriers[0];
    const lagCourier =
      sortedCouriers.length > 1
        ? sortedCouriers[sortedCouriers.length - 1]
        : null;

    const fallback: AdminAiMonthlyAnalysisDto = {
      aiPowered: false,
      cached: false,
      generatedAt: new Date().toISOString(),
      month: monthly.month,
      language,
      takeawayHeadline:
        language === 'bn'
          ? `${monthly.month}: ${formatBdtPaisa(curRevenue)} গ্রস সেলস (${deliveryRatePct}% ডেলিভারি সফল)`
          : `${monthly.month}: ${formatBdtPaisa(curRevenue)} gross orders · ${deliveryRatePct}% delivery success`,
      momShiftSummary:
        prevRevenue > 0
          ? `Gross order value shifted ${revenueDeltaPct >= 0 ? '+' : ''}${revenueDeltaPct}% vs ${prevMonth} (${formatBdtPaisa(prevRevenue)} -> ${formatBdtPaisa(curRevenue)}), with delivery rate at ${deliveryRatePct}% vs ${prevDeliveryRatePct}%.`
          : `Recorded ${monthly.salesSummary.nonCancelledOrders} active orders (${formatBdtPaisa(curRevenue)}) and ${formatBdtPaisa(monthly.salesSummary.deliveredRevenuePaisa)} delivered revenue in ${monthly.month}.`,
      zoneVarianceNote: `Inside Dhaka: ${insideOrders} orders (${insideDhakaReturnPct}% return rate) vs Outside Dhaka: ${outsideOrders} orders (${outsideDhakaReturnPct}% return rate).`,
      courierInsight: topCourier
        ? `${topCourier.courierName} leads at ${topCourier.successRatePct}% delivery success (${topCourier.deliveredCount}/${topCourier.totalDispatched})${lagCourier ? `; monitor ${lagCourier.courierName} (${lagCourier.successRatePct}%).` : '.'}`
        : 'No courier dispatches recorded yet in this period.',
      nextMonthActions: [
        outsideDhakaReturnPct > insideDhakaReturnPct + 5
          ? `Require confirmation calls on Outside Dhaka COD parcels (${outsideDhakaReturnPct}% return rate).`
          : 'Maintain 24h confirmation calls for new COD buyers.',
        topCourier
          ? `Prioritize ${topCourier.courierName} for high-value COD shipments.`
          : 'Assign primary Steadfast / courier tracking on all confirmed parcels.',
        monthly.restockList[0]
          ? `Issue restock PO for ${monthly.restockList[0].sku} (${monthly.restockList[0].currentStock} left).`
          : 'Audit 30-day fast-moving SKUs ahead of next month.',
      ],
      deterministicMetrics,
    };

    const resolved = resolveAdminAiModel(this.config);
    let result = fallback;
    if (resolved) {
      try {
        const { object } = await generateObject({
          model: resolved.model,
          schema: z.object({
            takeawayHeadline: z.string().max(130),
            momShiftSummary: z.string().max(320),
            zoneVarianceNote: z.string().max(260),
            courierInsight: z.string().max(260),
            nextMonthActions: z.array(z.string().max(180)).min(2).max(3),
          }),
          prompt: `You are the COO analyst for HeFly (Bangladesh clothing e-commerce, BDT ৳).
Language: ${language === 'bn' ? 'Bangla (keep courier names/months clear)' : 'Concise executive English'}.
Verified metrics:
- Metrics: ${JSON.stringify(deterministicMetrics)}
- Couriers: ${JSON.stringify(monthly.courierSummary)}
- Top Products: ${JSON.stringify(monthly.topProducts.slice(0, 5))}
Explain MoM delivery-rate & revenue shifts, Inside Dhaka vs Outside Dhaka return-rate variance, top/lagging couriers, and 3 concrete next-month actions. Never alter numbers or write "UP TO 30% OFF".`,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(8_000),
        });

        result = {
          ...fallback,
          aiPowered: true,
          takeawayHeadline: sanitizeAiCopy(object.takeawayHeadline) || fallback.takeawayHeadline,
          momShiftSummary: sanitizeAiCopy(object.momShiftSummary) || fallback.momShiftSummary,
          zoneVarianceNote: sanitizeAiCopy(object.zoneVarianceNote) || fallback.zoneVarianceNote,
          courierInsight: sanitizeAiCopy(object.courierInsight) || fallback.courierInsight,
          nextMonthActions: object.nextMonthActions.map(sanitizeAiCopy),
        };
      } catch (err) {
        this.logger.warn(
          `AI monthly analysis fallback: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }

    this.setCached(cacheKey, result);
    return result;
  }

  // 3. Admin-Only Pre-Send Supplier PO Guard
  async checkPoGuard(params: {
    items: Array<{
      variantId?: string | null;
      sku: string;
      productName: string;
      variantLabel: string;
      qty: number;
    }>;
  }): Promise<AdminAiPoGuardDto> {
    const skus = Array.from(
      new Set(params.items.map((i) => i.sku.trim()).filter(Boolean)),
    );
    const d30Start = new Date(Date.now() - 30 * 86_400_000);

    const variantRows =
      skus.length > 0
        ? await this.db
            .select({
              variantId: productVariants.id,
              sku: productVariants.sku,
              stockQty: productVariants.stockQty,
              lowStockThreshold: productVariants.lowStockThreshold,
            })
            .from(productVariants)
            .innerJoin(products, eq(productVariants.productId, products.id))
            .where(
              and(isNull(products.deletedAt), inArray(productVariants.sku, skus)),
            )
        : [];

    const variantIds = variantRows.map((v) => v.variantId);
    const salesRows =
      variantIds.length > 0
        ? await this.db
            .select({
              variantId: orderItems.variantId,
              sold30d: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
            })
            .from(orderItems)
            .innerJoin(orders, eq(orderItems.orderId, orders.id))
            .where(
              and(
                inArray(orderItems.variantId, variantIds),
                gte(orders.createdAt, d30Start),
                ne(orders.status, 'cancelled'),
              ),
            )
            .groupBy(orderItems.variantId)
        : [];

    const variantBySku = new Map(variantRows.map((v) => [v.sku, v]));
    const soldMap = new Map(salesRows.map((s) => [s.variantId, s.sold30d]));

    const warnings: AdminAiPoGuardDto['warnings'] = [];

    for (const item of params.items) {
      const v = variantBySku.get(item.sku.trim());
      const currentStock = v?.stockQty ?? 0;
      const sold30d = v ? (soldMap.get(v.variantId) ?? 0) : 0;

      if (sold30d === 0 && currentStock > 0) {
        warnings.push({
          sku: item.sku,
          productName: item.productName,
          variantLabel: item.variantLabel,
          requestedQty: item.qty,
          currentStock,
          sold30d,
          severity: 'critical',
          reason: `${item.variantLabel} had 0 sales in 30 days with ${currentStock} pcs already in stock — double check before ordering.`,
        });
      } else if (sold30d > 0) {
        const daily = sold30d / 30;
        const projectedCoverDays = Math.round((currentStock + item.qty) / daily);
        if (projectedCoverDays > 90 && item.qty >= 10) {
          warnings.push({
            sku: item.sku,
            productName: item.productName,
            variantLabel: item.variantLabel,
            requestedQty: item.qty,
            currentStock,
            sold30d,
            severity: 'warn',
            reason: `Ordering +${item.qty} pcs on top of ${currentStock} in stock gives ~${projectedCoverDays} days cover (${sold30d} sold in 30d). Consider reducing qty.`,
          });
        }
      }
    }

    const defaultOverall =
      warnings.length === 0
        ? 'All PO line items match healthy 30-day sales velocity.'
        : `${warnings.length} line item(s) flagged for slow velocity or excess cover — review before sending to supplier.`;

    const resolved = resolveAdminAiModel(this.config);
    if (!resolved || warnings.length === 0) {
      return {
        aiPowered: false,
        generatedAt: new Date().toISOString(),
        flaggedCount: warnings.length,
        overallNote: defaultOverall,
        warnings,
      };
    }

    try {
      const { object } = await generateObject({
        model: resolved.model,
        schema: z.object({
          overallNote: z.string().max(240),
        }),
        prompt: `You are HeFly's internal inventory buyer guard. Summarize these deterministic PO flags in 1–2 crisp sentences for the admin only:
${JSON.stringify(warnings)}`,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(6_000),
      });
      return {
        aiPowered: true,
        generatedAt: new Date().toISOString(),
        flaggedCount: warnings.length,
        overallNote: sanitizeAiCopy(object.overallNote) || defaultOverall,
        warnings,
      };
    } catch {
      return {
        aiPowered: false,
        generatedAt: new Date().toISOString(),
        flaggedCount: warnings.length,
        overallNote: defaultOverall,
        warnings,
      };
    }
  }

  // 5. Report-Specific "Ask AI" Preview Scenario Q&A
  async askReportQuestion(params: {
    reportType: 'inventory_valuation' | 'monthly_sales';
    question: string;
    valuation?: AdminInventoryValuationDto;
    monthly?: AdminMonthlyReportDto;
    refresh?: boolean;
  }): Promise<AdminAiReportAskDto> {
    const cleanQ = params.question.trim();
    const fp = this.fingerprint({
      q: cleanQ.toLowerCase(),
      val: params.valuation?.summary,
      mon: params.monthly?.salesSummary,
    });
    const cacheKey = this.buildCacheKey(
      `ask_${params.reportType}`,
      fp,
      cleanQ.slice(0, 40),
      'en',
    );
    if (!params.refresh) {
      const hit = this.getCached<AdminAiReportAskDto>(cacheKey);
      if (hit) return { ...hit, cached: true };
    }

    let deterministicMathSummary: string | null = null;
    let verifiedContext: Record<string, unknown> = {};

    if (params.reportType === 'inventory_valuation' && params.valuation) {
      const qLower = cleanQ.toLowerCase();
      const pctMatch = qLower.match(/(\d{1,2})\s*%/);
      const discountPct = pctMatch
        ? Math.min(90, Math.max(5, Number.parseInt(pctMatch[1]!, 10)))
        : null;

      const sizeTokens = Array.from(
        qLower.matchAll(/\b(xs|s|m|l|xl|xxl|3xl)\b/gi),
      ).map((m) => m[1]!.toUpperCase());

      const wantDead = /\bdead\b/.test(qLower);
      const wantSlow = /\bslow\b/.test(qLower);

      let matched = params.valuation.items.filter((i) => i.currentStock > 0);
      if (wantDead && !wantSlow) {
        matched = matched.filter((i) => i.status === 'dead');
      } else if (wantDead && wantSlow) {
        matched = matched.filter(
          (i) => i.status === 'dead' || i.status === 'slow',
        );
      } else if (wantSlow) {
        matched = matched.filter((i) => i.status === 'slow');
      }

      if (sizeTokens.length > 0) {
        const sizeSet = new Set(sizeTokens);
        matched = matched.filter((i) => sizeSet.has(i.size.toUpperCase()));
      }

      const matchedUnits = matched.reduce((s, i) => s + i.currentStock, 0);
      const matchedRetailPaisa = matched.reduce(
        (s, i) => s + i.stockValuePaisa,
        0,
      );

      if (discountPct !== null) {
        const recoveredPaisa = Math.round(
          (matchedRetailPaisa * (100 - discountPct)) / 100,
        );
        const markdownPaisa = matchedRetailPaisa - recoveredPaisa;
        deterministicMathSummary = `${matched.length} SKU(s) (${matchedUnits} pcs${sizeTokens.length ? `, sizes ${sizeTokens.join('/')}` : ''}${wantDead ? ', dead stock' : ''}): Retail ${formatBdtPaisa(matchedRetailPaisa)} -> At ${discountPct}% off, projected recovery is ${formatBdtPaisa(recoveredPaisa)} (markdown ${formatBdtPaisa(markdownPaisa)}).`;
      } else {
        deterministicMathSummary = `Matched ${matched.length} SKU(s), ${matchedUnits} pcs, retail value ${formatBdtPaisa(matchedRetailPaisa)}.`;
      }

      verifiedContext = {
        summary: params.valuation.summary,
        deadDays: params.valuation.deadDays,
        deterministicMathSummary,
        topDeadItems: params.valuation.items
          .filter((i) => i.status === 'dead')
          .slice(0, 6)
          .map((i) => ({
            sku: i.sku,
            name: i.productName,
            size: i.size,
            colour: i.colour,
            stock: i.currentStock,
            retailValue: formatBdtPaisa(i.stockValuePaisa),
          })),
      };
    } else if (params.reportType === 'monthly_sales' && params.monthly) {
      const s = params.monthly.salesSummary;
      const delRate =
        s.nonCancelledOrders > 0
          ? Number(((s.deliveredOrders / s.nonCancelledOrders) * 100).toFixed(1))
          : 0;
      deterministicMathSummary = `${params.monthly.month}: ${s.nonCancelledOrders} active orders (${formatBdtPaisa(s.grossOrderValuePaisa)}), ${s.deliveredOrders} delivered (${delRate}%, ${formatBdtPaisa(s.deliveredRevenuePaisa)}), Inside Dhaka ${s.insideDhakaCount} / Outside Dhaka ${s.outsideDhakaCount}.`;
      verifiedContext = {
        month: params.monthly.month,
        salesSummary: s,
        couriers: params.monthly.courierSummary,
        topProducts: params.monthly.topProducts.slice(0, 6),
        restockTop: params.monthly.restockList.slice(0, 5),
      };
    }

    const fallbackAnswer =
      deterministicMathSummary ||
      'Review the verified report totals above for exact SKU and order metrics.';

    const resolved = resolveAdminAiModel(this.config);
    let result: AdminAiReportAskDto = {
      aiPowered: false,
      cached: false,
      generatedAt: new Date().toISOString(),
      reportType: params.reportType,
      question: cleanQ,
      answer: fallbackAnswer,
      deterministicMathSummary,
    };

    if (resolved) {
      try {
        const { object } = await generateObject({
          model: resolved.model,
          schema: z.object({
            answer: z.string().max(480),
          }),
          prompt: `You are HeFly's financial & operations analyst in Bangladesh.
Answer the admin's question in 2–4 crisp lines using ONLY these verified deterministic numbers. Never invent prices, counts, or percentages, and never write "UP TO 30% OFF".
Question: ${cleanQ}
Verified Deterministic Data: ${JSON.stringify(verifiedContext)}`,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(8_000),
        });
        result = {
          ...result,
          aiPowered: true,
          answer: sanitizeAiCopy(object.answer) || fallbackAnswer,
        };
      } catch (err) {
        this.logger.warn(
          `AI ask report fallback: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }

    this.setCached(cacheKey, result);
    return result;
  }
}
