import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { AdminAiService } from '../ai/admin-ai.service.js';
import { AiModule } from '../ai/ai.module.js';
import {
  ANALYTICS_RANGES,
  normalizeDeliveryZone,
  ORDER_STATUSES,
  PURCHASE_ORDER_STATUSES,
  type AdminAiClearanceCopyDto,
  type AdminAiDigestDto,
  type AdminAiInventoryBriefDto,
  type AdminAiMonthlyAnalysisDto,
  type AdminAiPoGuardDto,
  type AdminAiReportAskDto,
  type AdminAiRestockItemDto,
  type AdminAnalyticsOverviewDto,
  type AdminCourierReconciliationDto,
  type AdminInventoryValuationDto,
  type AdminMonthlyReportDto,
  type AdminPurchaseOrderDto,
  type AnalyticsCityPoint,
  type AnalyticsCourierPoint,
  type AnalyticsDailySeriesPoint,
  type AnalyticsMonthlySeriesPoint,
  type AnalyticsPipelinePoint,
  type AnalyticsRange,
  type DeliveryZone,
  type OrderStatus,
  type PurchaseOrderStatus,
} from '../common/contracts.js';
import { ReportsAiService } from './reports-ai.service.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  categories,
  orderItems,
  orders,
  products,
  productVariants,
  purchaseOrders,
  type PurchaseOrderItemPayload,
} from '../db/schema/index.js';

const dateRangeQuerySchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  format: z.enum(['json', 'csv']).default('json'),
});
type DateRangeQueryDto = z.infer<typeof dateRangeQuerySchema>;

const analyticsOverviewQuerySchema = z.object({
  range: z.enum(ANALYTICS_RANGES).default('30d'),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  year: z.coerce.number().int().min(2020).max(2099).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
type AnalyticsOverviewQueryDto = z.infer<typeof analyticsOverviewQuerySchema>;

const aiInventoryBriefBodySchema = z.object({
  deadDays: z.coerce
    .number()
    .int()
    .refine((v) => v === 30 || v === 60 || v === 90)
    .default(30),
  language: z.enum(['en', 'bn']).default('en'),
  refresh: z.boolean().optional(),
});
type AiInventoryBriefBodyDto = z.infer<typeof aiInventoryBriefBodySchema>;

const aiClearanceCopyBodySchema = z.object({
  items: z
    .array(
      z.object({
        productName: z.string().trim().min(1).max(200),
        sku: z.string().trim().min(1).max(80),
        variantLabel: z.string().trim().min(1).max(120),
        currentStock: z.number().int().min(0),
        unitPricePaisa: z.number().int().min(0),
      }),
    )
    .min(1)
    .max(3),
  discountPct: z.coerce.number().int().min(5).max(80),
  tone: z.enum(['en', 'bn', 'banglish']).default('en'),
});
type AiClearanceCopyBodyDto = z.infer<typeof aiClearanceCopyBodySchema>;

const aiMonthlyAnalysisBodySchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  language: z.enum(['en', 'bn']).default('en'),
  refresh: z.boolean().optional(),
});
type AiMonthlyAnalysisBodyDto = z.infer<typeof aiMonthlyAnalysisBodySchema>;

const aiPoGuardBodySchema = z.object({
  items: z
    .array(
      z.object({
        variantId: z.string().uuid().nullable().optional(),
        sku: z.string().trim().min(1).max(80),
        productName: z.string().trim().min(1).max(200),
        variantLabel: z.string().trim().min(1).max(120),
        qty: z.number().int().min(1).max(100000),
      }),
    )
    .min(1)
    .max(200),
});
type AiPoGuardBodyDto = z.infer<typeof aiPoGuardBodySchema>;

const aiReportAskBodySchema = z.object({
  reportType: z.enum(['inventory_valuation', 'monthly_sales']),
  question: z.string().trim().min(3).max(500),
  deadDays: z.coerce
    .number()
    .int()
    .refine((v) => v === 30 || v === 60 || v === 90)
    .optional(),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  refresh: z.boolean().optional(),
});
type AiReportAskBodyDto = z.infer<typeof aiReportAskBodySchema>;

const monthlySummaryQuerySchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
});
type MonthlySummaryQueryDto = z.infer<typeof monthlySummaryQuerySchema>;

const courierReconciliationQuerySchema = z.object({
  courier: z.string().trim().max(60).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
type CourierReconciliationQueryDto = z.infer<
  typeof courierReconciliationQuerySchema
>;

const inventoryValuationQuerySchema = z.object({
  deadDays: z.coerce
    .number()
    .int()
    .refine((v) => v === 30 || v === 60 || v === 90, {
      message: 'deadDays must be 30, 60, or 90',
    })
    .default(30),
  categoryId: z.string().uuid().optional(),
});
type InventoryValuationQueryDto = z.infer<
  typeof inventoryValuationQuerySchema
>;

const createPurchaseOrderSchema = z.object({
  supplierName: z.string().trim().min(2).max(160),
  supplierPhone: z.string().trim().max(40).optional().nullable(),
  supplierAddress: z.string().trim().max(300).optional().nullable(),
  expectedDate: z.string().trim().max(40).optional().nullable(),
  shippingCost: z.number().int().min(0).default(0),
  terms: z.string().trim().max(500).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  status: z.enum(PURCHASE_ORDER_STATUSES).default('draft'),
  items: z
    .array(
      z.object({
        variantId: z.string().uuid().optional().nullable(),
        sku: z.string().trim().min(1).max(80),
        productName: z.string().trim().min(1).max(200),
        variantLabel: z.string().trim().min(1).max(120),
        size: z.string().trim().min(1).max(40),
        qty: z.number().int().positive().max(100000),
        unitCost: z.number().int().min(0),
      }),
    )
    .min(1)
    .max(200),
});
type CreatePurchaseOrderDto = z.infer<typeof createPurchaseOrderSchema>;

const updatePurchaseOrderSchema = z.object({
  status: z.enum(PURCHASE_ORDER_STATUSES).optional(),
  expectedDate: z.string().trim().max(40).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  terms: z.string().trim().max(500).optional().nullable(),
});
type UpdatePurchaseOrderDto = z.infer<typeof updatePurchaseOrderSchema>;

const uuidParamSchema = z.string().uuid();

const STATUS_LABELS: Record<OrderStatus, string> = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  shipped: 'In Courier',
  delivered: 'Delivered',
  returned: 'Returned',
  delivery_failed: 'Delivery Failed',
  cancelled: 'Cancelled',
};

function calcDeltaPct(current: number, previous: number): number {
  if (previous <= 0) {
    return current > 0 ? 100 : 0;
  }
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

function formatDhakaDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function csvCell(value: string | number): string {
  const s = String(value);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

@Injectable()
export class ReportsService {
  constructor(
    @InjectDb() private readonly db: Database,
    @Optional() private readonly adminAiService?: AdminAiService,
  ) {}

  private parseRange(query: DateRangeQueryDto) {
    const now = new Date();
    const toDate = query.to
      ? new Date(`${query.to}T23:59:59.999+06:00`)
      : now;
    const fromDate = query.from
      ? new Date(`${query.from}T00:00:00.000+06:00`)
      : new Date(toDate.getTime() - 29 * 24 * 60 * 60 * 1000);
    return { fromDate, toDate };
  }

  async getDashboardSnapshot() {
    const now = new Date();
    const dhakaNow = new Date(now.getTime() + 6 * 60 * 60 * 1000);
    const todayStr = dhakaNow.toISOString().slice(0, 10);
    const todayStart = new Date(`${todayStr}T00:00:00.000+06:00`);
    const days7Start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const days30Start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const salesWindow = (since: Date) =>
      this.db
        .select({
          orderCount: sql<number>`count(*)::int`,
          grandTotalPaisa: sql<number>`coalesce(sum(${orders.grandTotal}), 0)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, since), ne(orders.status, 'cancelled')));

    const [
      [today],
      [last7d],
      [last30d],
      statusCounts,
      [needsReviewRow],
      [lowStockRow],
    ] = await Promise.all([
      salesWindow(todayStart),
      salesWindow(days7Start),
      salesWindow(days30Start),
      this.db
        .select({
          status: orders.status,
          count: sql<number>`count(*)::int`,
        })
        .from(orders)
        .groupBy(orders.status),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(eq(orders.status, 'pending'), eq(orders.needsReview, true)),
        ),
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
    ]);

    return {
      sales: {
        today: today ?? { orderCount: 0, grandTotalPaisa: 0 },
        last7Days: last7d ?? { orderCount: 0, grandTotalPaisa: 0 },
        last30Days: last30d ?? { orderCount: 0, grandTotalPaisa: 0 },
      },
      ordersByStatus: statusCounts,
      needsReviewCount: needsReviewRow?.count ?? 0,
      lowStockCount: lowStockRow?.count ?? 0,
    };
  }

  async getSalesReport(query: DateRangeQueryDto) {
    const { fromDate, toDate } = this.parseRange(query);

    const dayExpr = sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')`;
    const rows = await this.db
      .select({
        date: dayExpr,
        orderCount: sql<number>`count(*)::int`,
        subtotalPaisa: sql<number>`coalesce(sum(${orders.subtotal}), 0)::int`,
        deliveryChargePaisa: sql<number>`coalesce(sum(${orders.deliveryCharge}), 0)::int`,
        discountTotalPaisa: sql<number>`coalesce(sum(${orders.discountTotal}), 0)::int`,
        grandTotalPaisa: sql<number>`coalesce(sum(${orders.grandTotal}), 0)::int`,
      })
      .from(orders)
      .where(
        and(
          gte(orders.createdAt, fromDate),
          lte(orders.createdAt, toDate),
          ne(orders.status, 'cancelled'),
        ),
      )
      .groupBy(dayExpr)
      .orderBy(dayExpr);

    const totals = rows.reduce(
      (acc, r) => ({
        orderCount: acc.orderCount + r.orderCount,
        subtotalPaisa: acc.subtotalPaisa + r.subtotalPaisa,
        deliveryChargePaisa: acc.deliveryChargePaisa + r.deliveryChargePaisa,
        discountTotalPaisa: acc.discountTotalPaisa + r.discountTotalPaisa,
        grandTotalPaisa: acc.grandTotalPaisa + r.grandTotalPaisa,
      }),
      {
        orderCount: 0,
        subtotalPaisa: 0,
        deliveryChargePaisa: 0,
        discountTotalPaisa: 0,
        grandTotalPaisa: 0,
      },
    );

    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      totals,
      rows,
    };
  }

  async getProductsReport(query: DateRangeQueryDto) {
    const { fromDate, toDate } = this.parseRange(query);

    const rows = await this.db
      .select({
        productId: orderItems.productId,
        productName: orderItems.nameSnapshot,
        unitsSold: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
        revenuePaisa: sql<number>`coalesce(sum(${orderItems.lineTotal}), 0)::int`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          gte(orders.createdAt, fromDate),
          lte(orders.createdAt, toDate),
          ne(orders.status, 'cancelled'),
        ),
      )
      .groupBy(orderItems.productId, orderItems.nameSnapshot)
      .orderBy(desc(sql`sum(${orderItems.lineTotal})`));

    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      rows,
    };
  }

  formatSalesCsv(report: Awaited<ReturnType<ReportsService['getSalesReport']>>) {
    const header =
      'Date,Orders,Subtotal (BDT),Delivery (BDT),Discount (BDT),Grand Total (BDT)';
    const lines = report.rows.map((r) =>
      [
        csvCell(r.date),
        csvCell(r.orderCount),
        csvCell((r.subtotalPaisa / 100).toFixed(2)),
        csvCell((r.deliveryChargePaisa / 100).toFixed(2)),
        csvCell((r.discountTotalPaisa / 100).toFixed(2)),
        csvCell((r.grandTotalPaisa / 100).toFixed(2)),
      ].join(','),
    );
    return [header, ...lines].join('\n');
  }

  formatProductsCsv(
    report: Awaited<ReturnType<ReportsService['getProductsReport']>>,
  ) {
    const header = 'Product ID,Product Name,Units Sold,Revenue (BDT)';
    const lines = report.rows.map((r) =>
      [
        csvCell(r.productId),
        csvCell(r.productName),
        csvCell(r.unitsSold),
        csvCell((r.revenuePaisa / 100).toFixed(2)),
      ].join(','),
    );
    return [header, ...lines].join('\n');
  }

  normalizeDeliveryZone(
    deliveryZone?: string | null,
    district?: string | null,
  ): 'Inside Dhaka' | 'Outside Dhaka' {
    return normalizeDeliveryZone(deliveryZone, district);
  }

  async getAnalyticsOverview(
    input:
      | AnalyticsRange
      | {
          range?: AnalyticsRange;
          month?: string;
          year?: number;
          from?: string;
          to?: string;
        },
  ): Promise<AdminAnalyticsOverviewDto> {
    const range: AnalyticsRange =
      typeof input === 'string' ? input : (input.range ?? '30d');
    const now = new Date();
    const dhakaOffsetMs = 6 * 60 * 60 * 1000;
    const dhakaNow = new Date(now.getTime() + dhakaOffsetMs);
    const currentDhakaYear = dhakaNow.getUTCFullYear();
    const currentDhakaMonth = dhakaNow.getUTCMonth() + 1;
    const todayYmd = dhakaNow.toISOString().slice(0, 10);
    const todayStartUtc = new Date(`${todayYmd}T00:00:00.000+06:00`);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const monthNamesShort = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    const formatMonthLabel = (y: number, m: number) =>
      `${monthNamesShort[m - 1] ?? m} ${y}`;

    const requestedMonth =
      typeof input === 'string' ? undefined : input.month;
    const requestedYear = typeof input === 'string' ? undefined : input.year;
    const requestedFrom = typeof input === 'string' ? undefined : input.from;
    const requestedTo = typeof input === 'string' ? undefined : input.to;

    const addMonths = (y: number, m: number, delta: number) => {
      const idx = y * 12 + (m - 1) + delta;
      const ny = Math.floor(idx / 12);
      const nm = (idx % 12) + 1;
      return { y: ny, m: nm };
    };
    const monthStartUtc = (y: number, m: number) =>
      new Date(`${y}-${pad2(m)}-01T00:00:00.000+06:00`);

    let currentStart: Date;
    let currentEnd: Date;
    let prevStart: Date;
    let prevEnd: Date;
    let days: number;
    let avgDays: number;
    let periodLabel: string;
    let comparisonLabel: string;
    let resolvedMonth: string | undefined;
    let resolvedYear: number = requestedYear ?? currentDhakaYear;

    if (range === 'this_month') {
      const y = currentDhakaYear;
      const m = currentDhakaMonth;
      resolvedYear = y;
      resolvedMonth = `${y}-${pad2(m)}`;
      currentStart = monthStartUtc(y, m);
      currentEnd = new Date(now.getTime() + 1000);
      const prev = addMonths(y, m, -1);
      prevStart = monthStartUtc(prev.y, prev.m);
      prevEnd = currentStart;
      days = Math.max(1, dhakaNow.getUTCDate());
      avgDays = days;
      periodLabel = `${formatMonthLabel(y, m)} (MTD)`;
      comparisonLabel = `vs ${formatMonthLabel(prev.y, prev.m)}`;
    } else if (range === 'last_month') {
      const tgt = addMonths(currentDhakaYear, currentDhakaMonth, -1);
      const prev = addMonths(tgt.y, tgt.m, -1);
      resolvedYear = tgt.y;
      resolvedMonth = `${tgt.y}-${pad2(tgt.m)}`;
      currentStart = monthStartUtc(tgt.y, tgt.m);
      currentEnd = monthStartUtc(currentDhakaYear, currentDhakaMonth);
      prevStart = monthStartUtc(prev.y, prev.m);
      prevEnd = currentStart;
      days = new Date(Date.UTC(tgt.y, tgt.m, 0)).getUTCDate();
      avgDays = days;
      periodLabel = formatMonthLabel(tgt.y, tgt.m);
      comparisonLabel = `vs ${formatMonthLabel(prev.y, prev.m)}`;
    } else if (range === 'month') {
      const rawMonth =
        requestedMonth ?? `${currentDhakaYear}-${pad2(currentDhakaMonth)}`;
      const [py, pm] = rawMonth.split('-').map(Number);
      const y = py && py >= 2020 ? py : currentDhakaYear;
      const m = pm && pm >= 1 && pm <= 12 ? pm : currentDhakaMonth;
      const next = addMonths(y, m, 1);
      const prev = addMonths(y, m, -1);
      resolvedYear = y;
      resolvedMonth = `${y}-${pad2(m)}`;
      currentStart = monthStartUtc(y, m);
      currentEnd = monthStartUtc(next.y, next.m);
      prevStart = monthStartUtc(prev.y, prev.m);
      prevEnd = currentStart;
      const totalDaysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (y === currentDhakaYear && m === currentDhakaMonth) {
        days = Math.max(1, dhakaNow.getUTCDate());
      } else {
        days = totalDaysInMonth;
      }
      avgDays = days;
      periodLabel = formatMonthLabel(y, m);
      comparisonLabel = `vs ${formatMonthLabel(prev.y, prev.m)}`;
    } else if (range === 'custom' && requestedFrom && requestedTo) {
      const startDate = new Date(`${requestedFrom}T00:00:00.000+06:00`);
      const endInclusive = new Date(`${requestedTo}T23:59:59.999+06:00`);
      const endExclusive = new Date(endInclusive.getTime() + 1);
      const spanDays = Math.max(
        1,
        Math.min(
          90,
          Math.round(
            (endExclusive.getTime() - startDate.getTime()) / 86_400_000,
          ),
        ),
      );
      currentStart = startDate;
      currentEnd = endExclusive;
      prevEnd = startDate;
      prevStart = new Date(startDate.getTime() - spanDays * 86_400_000);
      days = spanDays;
      avgDays = spanDays;
      resolvedYear = Number.parseInt(requestedFrom.slice(0, 4), 10) || currentDhakaYear;
      resolvedMonth = requestedFrom.slice(0, 7);
      periodLabel = `${formatDhakaDayLabel(requestedFrom)} – ${formatDhakaDayLabel(requestedTo)}`;
      comparisonLabel = `vs prev ${spanDays}d`;
    } else if (range === 'year') {
      const y = requestedYear ?? currentDhakaYear;
      resolvedYear = y;
      currentStart = monthStartUtc(y, 1);
      currentEnd = monthStartUtc(y + 1, 1);
      prevStart = monthStartUtc(y - 1, 1);
      prevEnd = currentStart;
      const effectiveEnd =
        now.getTime() < currentEnd.getTime() ? now.getTime() : currentEnd.getTime();
      const elapsedDays = Math.max(
        1,
        Math.ceil((effectiveEnd - currentStart.getTime()) / 86_400_000),
      );
      days = Math.min(31, elapsedDays);
      avgDays = elapsedDays;
      periodLabel = `Year ${y}`;
      comparisonLabel = `vs Year ${y - 1}`;
    } else {
      days = range === '7d' ? 7 : range === '90d' ? 90 : 30;
      avgDays = days;
      currentStart = new Date(todayStartUtc.getTime() - (days - 1) * 86_400_000);
      currentEnd = new Date(now.getTime() + 1000);
      prevStart = new Date(currentStart.getTime() - days * 86_400_000);
      prevEnd = currentStart;
      periodLabel = `Last ${days} Days`;
      comparisonLabel = `vs previous ${days}d`;
    }

    const seriesStart =
      range === 'year'
        ? new Date(
            Math.max(
              currentStart.getTime(),
              todayStartUtc.getTime() - (days - 1) * 86_400_000,
            ),
          )
        : currentStart;

    const yearStartUtc = monthStartUtc(resolvedYear, 1);
    const yearEndUtc = monthStartUtc(resolvedYear + 1, 1);
    const monthExpr = sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM')`;

    const dayExpr = sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')`;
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
    const districtExpr = sql<string>`coalesce(nullif(trim(${orders.shippingSnapshot}->>'district'), ''), 'Dhaka')`;
    const utmSourceExpr = sql<string>`coalesce(
      nullif(lower(trim(${orders.campaignSource}->>'utmSource')), ''),
      case
        when nullif(trim(${orders.campaignSource}->>'fbclid'), '') is not null then 'facebook'
        when nullif(trim(${orders.campaignSource}->>'gclid'), '') is not null then 'google'
        else 'direct'
      end
    )`;

    const summarizeWindow = (since: Date, until: Date) =>
      this.db
        .select({
          totalOrders: sql<number>`count(*)::int`,
          grossOrdersCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          grossOrderValuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          deliveredRevenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
          returnedOrFailedCount: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
          returnedOrCancelledCount: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed', 'cancelled'))::int`,
          highRiskInWindow: sql<number>`count(*) filter (where ${orders.needsReview} = true or ${orders.riskScore} >= 50)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, since), lt(orders.createdAt, until)));

    const [
      [currentWin],
      [prevWin],
      [openCounts],
      [lowStockRow],
      dailyRows,
      monthlyRows,
      pipelineRows,
      courierRows,
      cityRows,
      zoneRows,
      sizeSalesRows,
      sizeStockRows,
      categoryRows,
      variantSalesRows,
      activeVariants,
      campaignRows,
    ] = await Promise.all([
      summarizeWindow(currentStart, currentEnd),
      summarizeWindow(prevStart, prevEnd),
      this.db
        .select({
          pendingDispatchCount: sql<number>`count(*) filter (where ${orders.status} in ('pending', 'confirmed'))::int`,
          inCourierCount: sql<number>`count(*) filter (where ${orders.status} = 'shipped')::int`,
          highRiskOpenCount: sql<number>`count(*) filter (where ${orders.status} in ('pending', 'confirmed') and (${orders.needsReview} = true or ${orders.riskScore} >= 50))::int`,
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
          date: dayExpr,
          orderCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          orderedAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          deliveredAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
          returnedCount: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
          returnedAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} in ('returned', 'delivery_failed')), 0)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, seriesStart), lt(orders.createdAt, currentEnd)))
        .groupBy(dayExpr)
        .orderBy(dayExpr),
      this.db
        .select({
          month: monthExpr,
          orderCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          orderedAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          deliveredAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
          returnedAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} in ('returned', 'delivery_failed')), 0)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, yearStartUtc), lt(orders.createdAt, yearEndUtc)))
        .groupBy(monthExpr)
        .orderBy(monthExpr),
      this.db
        .select({
          status: orders.status,
          count: sql<number>`count(*)::int`,
          amountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}), 0)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, currentStart), lt(orders.createdAt, currentEnd)))
        .groupBy(orders.status),
      this.db
        .select({
          courierName: courierExpr,
          totalDispatched: sql<number>`count(*)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          returnedCount: sql<number>`count(*) filter (where ${orders.status} = 'returned')::int`,
          failedCount: sql<number>`count(*) filter (where ${orders.status} = 'delivery_failed')::int`,
          inTransitCount: sql<number>`count(*) filter (where ${orders.status} = 'shipped')::int`,
          codCollectedPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
        })
        .from(orders)
        .where(
          and(
            gte(orders.createdAt, currentStart),
            lt(orders.createdAt, currentEnd),
            or(
              sql`${orders.courierName} is not null`,
              sql`${orders.courierProvider} is not null`,
              inArray(orders.status, [
                'shipped',
                'delivered',
                'returned',
                'delivery_failed',
              ]),
            ),
          ),
        )
        .groupBy(courierExpr)
        .orderBy(desc(sql`count(*)`)),
      this.db
        .select({
          city: districtExpr,
          zone: orders.deliveryZone,
          orderCount: sql<number>`count(*)::int`,
          revenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          returnedCount: sql<number>`count(*) filter (where ${orders.status} in ('returned', 'delivery_failed'))::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, currentStart), lt(orders.createdAt, currentEnd)))
        .groupBy(districtExpr, orders.deliveryZone)
        .orderBy(desc(sql`count(*)`))
        .limit(10),
      this.db
        .select({
          zone: orders.deliveryZone,
          orderCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          revenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, currentStart), lt(orders.createdAt, currentEnd)))
        .groupBy(orders.deliveryZone),
      this.db
        .select({
          size: orderItems.size,
          unitsSold: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
          revenuePaisa: sql<number>`coalesce(sum(${orderItems.lineTotal}), 0)::int`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            gte(orders.createdAt, currentStart),
            lt(orders.createdAt, currentEnd),
            ne(orders.status, 'cancelled'),
          ),
        )
        .groupBy(orderItems.size)
        .orderBy(desc(sql`sum(${orderItems.qty})`)),
      this.db
        .select({
          size: productVariants.size,
          currentStock: sql<number>`coalesce(sum(${productVariants.stockQty}), 0)::int`,
        })
        .from(productVariants)
        .innerJoin(products, eq(productVariants.productId, products.id))
        .where(isNull(products.deletedAt))
        .groupBy(productVariants.size),
      this.db
        .select({
          categoryId: categories.id,
          categoryName: categories.name,
          unitsSold: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
          revenuePaisa: sql<number>`coalesce(sum(${orderItems.lineTotal}), 0)::int`,
          orderCount: sql<number>`count(distinct ${orders.id})::int`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .innerJoin(products, eq(orderItems.productId, products.id))
        .innerJoin(categories, eq(products.categoryId, categories.id))
        .where(
          and(
            gte(orders.createdAt, currentStart),
            lt(orders.createdAt, currentEnd),
            ne(orders.status, 'cancelled'),
          ),
        )
        .groupBy(categories.id, categories.name)
        .orderBy(desc(sql`sum(${orderItems.lineTotal})`))
        .limit(8),
      this.db
        .select({
          variantId: orderItems.variantId,
          soldQty: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            gte(orders.createdAt, currentStart),
            lt(orders.createdAt, currentEnd),
            ne(orders.status, 'cancelled'),
          ),
        )
        .groupBy(orderItems.variantId),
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
          source: utmSourceExpr,
          orders: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          deliveredRevenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
          totalRevenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
        })
        .from(orders)
        .where(and(gte(orders.createdAt, currentStart), lt(orders.createdAt, currentEnd)))
        .groupBy(utmSourceExpr)
        .orderBy(desc(sql`count(*)`))
        .limit(8),
    ]);

    // Continuous daily series across the selected window
    const dailyMap = new Map(dailyRows.map((r) => [r.date, r]));
    const dailySeries: AnalyticsDailySeriesPoint[] = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(seriesStart.getTime() + i * 86_400_000 + dhakaOffsetMs);
      const ymd = d.toISOString().slice(0, 10);
      const found = dailyMap.get(ymd);
      dailySeries.push({
        date: ymd,
        label: formatDhakaDayLabel(ymd),
        orderedAmountPaisa: found?.orderedAmountPaisa ?? 0,
        deliveredAmountPaisa: found?.deliveredAmountPaisa ?? 0,
        returnedAmountPaisa: found?.returnedAmountPaisa ?? 0,
        orderCount: found?.orderCount ?? 0,
        deliveredCount: found?.deliveredCount ?? 0,
        returnedCount: found?.returnedCount ?? 0,
      });
    }

    const monthlyMap = new Map(monthlyRows.map((r) => [r.month, r]));
    const monthlySeries: AnalyticsMonthlySeriesPoint[] = Array.from(
      { length: 12 },
      (_, idx) => {
        const mNum = idx + 1;
        const ym = `${resolvedYear}-${pad2(mNum)}`;
        const found = monthlyMap.get(ym);
        return {
          month: ym,
          label: monthNamesShort[idx] ?? ym,
          orderedAmountPaisa: found?.orderedAmountPaisa ?? 0,
          deliveredAmountPaisa: found?.deliveredAmountPaisa ?? 0,
          returnedAmountPaisa: found?.returnedAmountPaisa ?? 0,
          orderCount: found?.orderCount ?? 0,
          deliveredCount: found?.deliveredCount ?? 0,
        };
      },
    );

    const pipelineMap = new Map(pipelineRows.map((p) => [p.status, p]));
    const pipeline: AnalyticsPipelinePoint[] = ORDER_STATUSES.map((st) => {
      const row = pipelineMap.get(st);
      return {
        status: st,
        label: STATUS_LABELS[st],
        count: row?.count ?? 0,
        amountPaisa: row?.amountPaisa ?? 0,
      };
    });

    const couriers: AnalyticsCourierPoint[] = courierRows.map((c) => {
      const completed = c.deliveredCount + c.returnedCount + c.failedCount;
      const denom = completed > 0 ? completed : c.totalDispatched;
      return {
        courierName: c.courierName,
        totalDispatched: c.totalDispatched,
        deliveredCount: c.deliveredCount,
        returnedCount: c.returnedCount,
        failedCount: c.failedCount,
        inTransitCount: c.inTransitCount,
        successRatePct:
          denom > 0 ? Number(((c.deliveredCount / denom) * 100).toFixed(1)) : 0,
        codCollectedPaisa: c.codCollectedPaisa,
      };
    });

    const zoneBuckets = new Map<
      'Inside Dhaka' | 'Outside Dhaka',
      {
        zone: DeliveryZone;
        orderCount: number;
        revenuePaisa: number;
        deliveredCount: number;
        returnedCount: number;
      }
    >();
    for (const c of cityRows) {
      const label = this.normalizeDeliveryZone(c.zone, c.city);
      const zone: DeliveryZone =
        label === 'Inside Dhaka' ? 'inside_dhaka' : 'outside_dhaka';
      const prev = zoneBuckets.get(label);
      if (prev) {
        prev.orderCount += c.orderCount;
        prev.revenuePaisa += c.revenuePaisa;
        prev.deliveredCount += c.deliveredCount;
        prev.returnedCount += c.returnedCount;
      } else {
        zoneBuckets.set(label, {
          zone,
          orderCount: c.orderCount,
          revenuePaisa: c.revenuePaisa,
          deliveredCount: c.deliveredCount,
          returnedCount: c.returnedCount,
        });
      }
    }
    const cities: AnalyticsCityPoint[] = Array.from(zoneBuckets.entries())
      .map(([label, agg]) => ({
        city: label,
        zone: agg.zone,
        orderCount: agg.orderCount,
        revenuePaisa: agg.revenuePaisa,
        deliveredCount: agg.deliveredCount,
        returnedCount: agg.returnedCount,
        returnRatePct:
          agg.orderCount > 0
            ? Number(((agg.returnedCount / agg.orderCount) * 100).toFixed(1))
            : 0,
      }))
      .sort((a, b) => b.orderCount - a.orderCount);

    const insideZone = zoneRows.find((z) => z.zone === 'inside_dhaka');
    const outsideZone = zoneRows.find((z) => z.zone === 'outside_dhaka');

    const stockBySize = new Map(
      sizeStockRows.map((s) => [s.size.toUpperCase(), s.currentStock]),
    );
    const sizeOrder = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
    const sizeMap = new Map(
      sizeSalesRows.map((s) => [s.size.toUpperCase(), s]),
    );
    const allSizes = Array.from(
      new Set([...sizeMap.keys(), ...stockBySize.keys()]),
    ).sort((a, b) => {
      const ia = sizeOrder.indexOf(a);
      const ib = sizeOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    const sizes = allSizes.map((sz) => ({
      size: sz,
      unitsSold: sizeMap.get(sz)?.unitsSold ?? 0,
      revenuePaisa: sizeMap.get(sz)?.revenuePaisa ?? 0,
      currentStock: stockBySize.get(sz) ?? 0,
    }));

    const soldMap = new Map(
      variantSalesRows.map((v) => [v.variantId, v.soldQty]),
    );
    const lowStockRunway = activeVariants
      .map((v) => {
        const soldInWindow = soldMap.get(v.variantId) ?? 0;
        const avgDailySales = Number((soldInWindow / avgDays).toFixed(2));
        const daysLeft =
          avgDailySales > 0
            ? Math.max(0, Math.round(v.currentStock / avgDailySales))
            : null;
        return {
          ...v,
          soldInWindow,
          avgDailySales,
          daysLeft,
        };
      })
      .filter(
        (v) =>
          v.currentStock <= v.lowStockThreshold ||
          (v.daysLeft !== null && v.daysLeft <= 14),
      )
      .sort((a, b) => {
        if (a.daysLeft !== null && b.daysLeft !== null) {
          return a.daysLeft - b.daysLeft;
        }
        if (a.daysLeft !== null) return -1;
        if (b.daysLeft !== null) return 1;
        return a.currentStock - b.currentStock;
      })
      .slice(0, 12);

    const campaigns = campaignRows.map((c) => ({
      source: c.source,
      orders: c.orders,
      deliveredCount: c.deliveredCount,
      deliveredRevenuePaisa: c.deliveredRevenuePaisa,
      totalRevenuePaisa: c.totalRevenuePaisa,
      deliveryRatePct:
        c.orders > 0
          ? Number(((c.deliveredCount / c.orders) * 100).toFixed(1))
          : 0,
    }));

    const curDelivered = currentWin?.deliveredCount ?? 0;
    const curOutcomeTotal =
      curDelivered + (currentWin?.returnedOrFailedCount ?? 0);
    const curSuccessRate =
      curOutcomeTotal > 0
        ? Number(((curDelivered / curOutcomeTotal) * 100).toFixed(1))
        : 0;

    const curTotalOrders = currentWin?.totalOrders ?? 0;
    const curReturnCancelRate =
      curTotalOrders > 0
        ? Number(
            (
              ((currentWin?.returnedOrCancelledCount ?? 0) / curTotalOrders) *
              100
            ).toFixed(1),
          )
        : 0;

    const prevTotalOrders = prevWin?.totalOrders ?? 0;
    const prevReturnCancelRate =
      prevTotalOrders > 0
        ? Number(
            (
              ((prevWin?.returnedOrCancelledCount ?? 0) / prevTotalOrders) *
              100
            ).toFixed(1),
          )
        : 0;

    const sparkSlice = dailySeries.slice(-14);

    return {
      range,
      periodLabel,
      comparisonLabel,
      ...(resolvedMonth ? { month: resolvedMonth } : {}),
      year: resolvedYear,
      from: currentStart.toISOString(),
      to: currentEnd.toISOString(),
      kpis: {
        grossOrdersCount: currentWin?.grossOrdersCount ?? 0,
        grossOrderValuePaisa: currentWin?.grossOrderValuePaisa ?? 0,
        grossOrdersDeltaPct: calcDeltaPct(
          currentWin?.grossOrdersCount ?? 0,
          prevWin?.grossOrdersCount ?? 0,
        ),
        grossValueDeltaPct: calcDeltaPct(
          currentWin?.grossOrderValuePaisa ?? 0,
          prevWin?.grossOrderValuePaisa ?? 0,
        ),
        deliveredRevenuePaisa: currentWin?.deliveredRevenuePaisa ?? 0,
        deliveredCount: curDelivered,
        deliveredDeltaPct: calcDeltaPct(
          currentWin?.deliveredRevenuePaisa ?? 0,
          prevWin?.deliveredRevenuePaisa ?? 0,
        ),
        deliverySuccessRatePct: curSuccessRate,
        pendingDispatchCount: openCounts?.pendingDispatchCount ?? 0,
        inCourierCount: openCounts?.inCourierCount ?? 0,
        returnCancelRatePct: curReturnCancelRate,
        returnCancelDeltaPct: Number(
          (curReturnCancelRate - prevReturnCancelRate).toFixed(1),
        ),
        highRiskCount:
          openCounts?.highRiskOpenCount ?? currentWin?.highRiskInWindow ?? 0,
        lowStockVariantsCount: lowStockRow?.count ?? 0,
        sparklines: {
          orders: sparkSlice.map((d) => d.orderCount),
          delivered: sparkSlice.map((d) => Math.round(d.deliveredAmountPaisa / 100)),
          pending: sparkSlice.map((d) =>
            Math.max(0, d.orderCount - d.deliveredCount - d.returnedCount),
          ),
          returns: sparkSlice.map((d) => d.returnedCount),
        },
      },
      dailySeries,
      monthlySeries,
      pipeline,
      couriers,
      cities,
      dhakaVsOutside: {
        insideDhakaOrders: insideZone?.orderCount ?? 0,
        outsideDhakaOrders: outsideZone?.orderCount ?? 0,
        insideDhakaRevenuePaisa: insideZone?.revenuePaisa ?? 0,
        outsideDhakaRevenuePaisa: outsideZone?.revenuePaisa ?? 0,
      },
      sizes,
      categories: categoryRows,
      lowStockRunway,
      campaigns,
    };
  }

  async getMonthlySummaryReport(
    monthParam?: string,
  ): Promise<AdminMonthlyReportDto> {
    const now = new Date();
    const dhakaNow = new Date(now.getTime() + 6 * 60 * 60 * 1000);
    const month = monthParam || dhakaNow.toISOString().slice(0, 7);
    const [yearNum, monthNum] = month.split('-').map(Number);
    const y = yearNum || dhakaNow.getUTCFullYear();
    const m = monthNum || dhakaNow.getUTCMonth() + 1;

    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const fromDate = new Date(`${y}-${pad2(m)}-01T00:00:00.000+06:00`);
    const toDate = new Date(
      `${y}-${pad2(m)}-${pad2(lastDay)}T23:59:59.999+06:00`,
    );

    const dayExpr = sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')`;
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
    const d30Start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [
      [summaryRow],
      dailyRows,
      courierRows,
      topProducts,
      variantRows,
      sales30dRows,
    ] = await Promise.all([
      this.db
        .select({
          totalOrders: sql<number>`count(*)::int`,
          nonCancelledOrders: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          cancelledOrders: sql<number>`count(*) filter (where ${orders.status} = 'cancelled')::int`,
          deliveredOrders: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          grossOrderValuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          subtotalPaisa: sql<number>`coalesce(sum(${orders.subtotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveryChargePaisa: sql<number>`coalesce(sum(${orders.deliveryCharge}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          discountTotalPaisa: sql<number>`coalesce(sum(${orders.discountTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveredRevenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
          codOrdersCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled' and ${orders.paymentMethod} = 'cod')::int`,
          codAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled' and ${orders.paymentMethod} = 'cod'), 0)::int`,
          bkashOrdersCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled' and ${orders.paymentMethod} = 'bkash_manual')::int`,
          bkashAmountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled' and ${orders.paymentMethod} = 'bkash_manual'), 0)::int`,
          insideDhakaCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled' and ${orders.deliveryZone} = 'inside_dhaka')::int`,
          outsideDhakaCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled' and ${orders.deliveryZone} = 'outside_dhaka')::int`,
        })
        .from(orders)
        .where(
          and(gte(orders.createdAt, fromDate), lte(orders.createdAt, toDate)),
        ),
      this.db
        .select({
          date: dayExpr,
          orderCount: sql<number>`count(*) filter (where ${orders.status} <> 'cancelled')::int`,
          subtotalPaisa: sql<number>`coalesce(sum(${orders.subtotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveryChargePaisa: sql<number>`coalesce(sum(${orders.deliveryCharge}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          discountTotalPaisa: sql<number>`coalesce(sum(${orders.discountTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          grandTotalPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} <> 'cancelled'), 0)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          deliveredRevenuePaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
        })
        .from(orders)
        .where(
          and(gte(orders.createdAt, fromDate), lte(orders.createdAt, toDate)),
        )
        .groupBy(dayExpr)
        .orderBy(dayExpr),
      this.db
        .select({
          courierName: courierExpr,
          totalDispatched: sql<number>`count(*)::int`,
          deliveredCount: sql<number>`count(*) filter (where ${orders.status} = 'delivered')::int`,
          returnedCount: sql<number>`count(*) filter (where ${orders.status} = 'returned')::int`,
          failedCount: sql<number>`count(*) filter (where ${orders.status} = 'delivery_failed')::int`,
          inTransitCount: sql<number>`count(*) filter (where ${orders.status} = 'shipped')::int`,
          codCollectedPaisa: sql<number>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'delivered'), 0)::int`,
        })
        .from(orders)
        .where(
          and(
            gte(orders.createdAt, fromDate),
            lte(orders.createdAt, toDate),
            or(
              sql`${orders.courierName} is not null`,
              sql`${orders.courierProvider} is not null`,
              inArray(orders.status, [
                'shipped',
                'delivered',
                'returned',
                'delivery_failed',
              ]),
            ),
          ),
        )
        .groupBy(courierExpr)
        .orderBy(desc(sql`count(*)`)),
      this.db
        .select({
          productId: orderItems.productId,
          productName: orderItems.nameSnapshot,
          unitsSold: sql<number>`coalesce(sum(${orderItems.qty}), 0)::int`,
          revenuePaisa: sql<number>`coalesce(sum(${orderItems.lineTotal}), 0)::int`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            gte(orders.createdAt, fromDate),
            lte(orders.createdAt, toDate),
            ne(orders.status, 'cancelled'),
          ),
        )
        .groupBy(orderItems.productId, orderItems.nameSnapshot)
        .orderBy(desc(sql`sum(${orderItems.lineTotal})`))
        .limit(20),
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

    const courierSummary: AnalyticsCourierPoint[] = courierRows.map((c) => {
      const completed = c.deliveredCount + c.returnedCount + c.failedCount;
      const denom = completed > 0 ? completed : c.totalDispatched;
      return {
        courierName: c.courierName,
        totalDispatched: c.totalDispatched,
        deliveredCount: c.deliveredCount,
        returnedCount: c.returnedCount,
        failedCount: c.failedCount,
        inTransitCount: c.inTransitCount,
        successRatePct:
          denom > 0 ? Number(((c.deliveredCount / denom) * 100).toFixed(1)) : 0,
        codCollectedPaisa: c.codCollectedPaisa,
      };
    });

    const soldMap = new Map(sales30dRows.map((s) => [s.variantId, s.sold30d]));
    const restockList: AdminAiRestockItemDto[] = variantRows
      .map((v) => {
        const sold30d = soldMap.get(v.variantId) ?? 0;
        const avgDailySales = Number((sold30d / 30).toFixed(2));
        const daysLeft =
          avgDailySales > 0
            ? Math.max(0, Math.round(v.currentStock / avgDailySales))
            : null;
        const target30dStock = Math.max(
          v.lowStockThreshold * 3,
          Math.ceil(avgDailySales * 30),
        );
        const recommendedReorderQty = Math.max(
          5,
          target30dStock - v.currentStock,
        );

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
              ? `~${daysLeft} days left at ${avgDailySales}/day pace`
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
        const rank = (p: 'URGENT' | 'SOON' | 'WATCH') =>
          p === 'URGENT' ? 0 : p === 'SOON' ? 1 : 2;
        const diff = rank(a.priority) - rank(b.priority);
        if (diff !== 0) return diff;
        if (a.daysLeft !== null && b.daysLeft !== null) {
          return a.daysLeft - b.daysLeft;
        }
        return b.sold30d - a.sold30d;
      })
      .slice(0, 30);

    return {
      month: `${y}-${pad2(m)}`,
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      generatedAt: now.toISOString(),
      salesSummary: summaryRow ?? {
        totalOrders: 0,
        nonCancelledOrders: 0,
        cancelledOrders: 0,
        deliveredOrders: 0,
        grossOrderValuePaisa: 0,
        subtotalPaisa: 0,
        deliveryChargePaisa: 0,
        discountTotalPaisa: 0,
        deliveredRevenuePaisa: 0,
        codOrdersCount: 0,
        codAmountPaisa: 0,
        bkashOrdersCount: 0,
        bkashAmountPaisa: 0,
        insideDhakaCount: 0,
        outsideDhakaCount: 0,
      },
      dailyRows,
      courierSummary,
      topProducts,
      restockList,
    };
  }

  async getCourierReconciliation(query: {
    courier?: string;
    from?: string;
    to?: string;
  }): Promise<AdminCourierReconciliationDto> {
    const now = new Date();
    const dhakaNow = new Date(now.getTime() + 6 * 60 * 60 * 1000);
    const todayYmd = dhakaNow.toISOString().slice(0, 10);
    const monthStartYmd = `${todayYmd.slice(0, 7)}-01`;
    const fromYmd = query.from || monthStartYmd;
    const toYmd = query.to || todayYmd;
    const fromDate = new Date(`${fromYmd}T00:00:00.000+06:00`);
    const toDate = new Date(`${toYmd}T23:59:59.999+06:00`);

    const courierFilter = query.courier?.trim() || 'All';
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

    const rowsRaw = await this.db
      .select({
        orderId: orders.id,
        orderNumber: orders.orderNumber,
        trackingCode: orders.trackingCode,
        courierTrackingCode: orders.courierTrackingCode,
        courierName: courierExpr,
        shippingSnapshot: orders.shippingSnapshot,
        deliveryZone: orders.deliveryZone,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        paymentStatus: orders.paymentStatus,
        grandTotal: orders.grandTotal,
        codAmount: orders.codAmount,
        createdAt: orders.createdAt,
        updatedAt: orders.updatedAt,
      })
      .from(orders)
      .where(
        and(
          gte(orders.createdAt, fromDate),
          lte(orders.createdAt, toDate),
          ne(orders.status, 'cancelled'),
          or(
            sql`${orders.courierName} is not null`,
            sql`${orders.courierProvider} is not null`,
            inArray(orders.status, [
              'shipped',
              'delivered',
              'returned',
              'delivery_failed',
            ]),
          ),
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(500);

    const normalizedFilter = courierFilter.toLowerCase();
    const filtered =
      normalizedFilter === 'all' || normalizedFilter === ''
        ? rowsRaw
        : rowsRaw.filter(
            (r) => r.courierName.toLowerCase() === normalizedFilter,
          );

    const rows = filtered.map((r) => {
      const codPaisa =
        r.paymentStatus === 'paid'
          ? 0
          : r.codAmount > 0
            ? r.codAmount
            : r.paymentMethod === 'cod'
              ? r.grandTotal
              : r.grandTotal;
      return {
        orderId: r.orderId,
        orderNumber: r.orderNumber,
        trackingCode: r.courierTrackingCode ?? r.trackingCode ?? null,
        courierName: r.courierName,
        customerName: r.shippingSnapshot?.recipientName ?? 'Customer',
        phone: r.shippingSnapshot?.phone ?? '',
        city: this.normalizeDeliveryZone(
          r.deliveryZone,
          r.shippingSnapshot?.district,
        ),
        deliveryZone: r.deliveryZone as DeliveryZone,
        deliveredAt:
          r.status === 'delivered' ? r.updatedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        codAmountPaisa: codPaisa,
        grandTotalPaisa: r.grandTotal,
        orderStatus: r.status as OrderStatus,
      };
    });

    const deliveredCount = rows.filter(
      (r) => r.orderStatus === 'delivered',
    ).length;
    const totalCodPaisa = rows.reduce((sum, r) => sum + r.codAmountPaisa, 0);
    const totalOrderValuePaisa = rows.reduce(
      (sum, r) => sum + r.grandTotalPaisa,
      0,
    );

    return {
      courier: courierFilter,
      from: fromYmd,
      to: toYmd,
      generatedAt: now.toISOString(),
      rows,
      totals: {
        parcelCount: rows.length,
        deliveredCount,
        totalCodPaisa,
        totalOrderValuePaisa,
      },
    };
  }

  private mapPurchaseOrderRow(
    row: typeof purchaseOrders.$inferSelect,
  ): AdminPurchaseOrderDto {
    return {
      id: row.id,
      poNumber: row.poNumber,
      supplierName: row.supplierName,
      supplierPhone: row.supplierPhone ?? null,
      supplierAddress: row.supplierAddress ?? null,
      expectedDate: row.expectedDate ? row.expectedDate.toISOString() : null,
      items: row.items ?? [],
      subtotal: row.subtotal,
      shippingCost: row.shippingCost,
      grandTotal: row.grandTotal,
      terms: row.terms ?? null,
      note: row.note ?? null,
      status: row.status as PurchaseOrderStatus,
      createdBy: row.createdBy ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listPurchaseOrders(): Promise<AdminPurchaseOrderDto[]> {
    const rows = await this.db
      .select()
      .from(purchaseOrders)
      .orderBy(desc(purchaseOrders.createdAt))
      .limit(100);
    return rows.map((r) => this.mapPurchaseOrderRow(r));
  }

  async createPurchaseOrder(
    dto: CreatePurchaseOrderDto,
    actorId?: string,
  ): Promise<AdminPurchaseOrderDto> {
    const items: PurchaseOrderItemPayload[] = dto.items.map((item) => ({
      variantId: item.variantId ?? null,
      sku: item.sku,
      productName: item.productName,
      variantLabel: item.variantLabel,
      size: item.size,
      qty: item.qty,
      unitCost: item.unitCost,
      lineTotal: item.qty * item.unitCost,
    }));
    const subtotal = items.reduce((s, it) => s + it.lineTotal, 0);
    const grandTotal = subtotal + dto.shippingCost;
    const expectedDate = dto.expectedDate ? new Date(dto.expectedDate) : null;

    const [created] = await this.db
      .insert(purchaseOrders)
      .values({
        supplierName: dto.supplierName,
        supplierPhone: dto.supplierPhone ?? null,
        supplierAddress: dto.supplierAddress ?? null,
        expectedDate:
          expectedDate && !Number.isNaN(expectedDate.getTime())
            ? expectedDate
            : null,
        items,
        subtotal,
        shippingCost: dto.shippingCost,
        grandTotal,
        terms: dto.terms ?? null,
        note: dto.note ?? null,
        status: dto.status,
        createdBy: actorId ?? null,
      })
      .returning();

    return this.mapPurchaseOrderRow(created);
  }

  async updatePurchaseOrder(
    id: string,
    dto: UpdatePurchaseOrderDto,
  ): Promise<AdminPurchaseOrderDto> {
    const [existing] = await this.db
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, id))
      .limit(1);
    if (!existing) {
      throw new NotFoundException('Purchase order not found.');
    }

    const expectedDate =
      dto.expectedDate === undefined
        ? existing.expectedDate
        : dto.expectedDate
          ? new Date(dto.expectedDate)
          : null;

    const [updated] = await this.db
      .update(purchaseOrders)
      .set({
        status: dto.status ?? existing.status,
        expectedDate:
          expectedDate && !Number.isNaN(expectedDate.getTime())
            ? expectedDate
            : null,
        note: dto.note === undefined ? existing.note : dto.note,
        terms: dto.terms === undefined ? existing.terms : dto.terms,
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrders.id, id))
      .returning();

    return this.mapPurchaseOrderRow(updated);
  }

  async getInventoryValuation(query: {
    deadDays?: number;
    categoryId?: string;
  }): Promise<AdminInventoryValuationDto> {
    const deadDays = query.deadDays ?? 30;
    const now = new Date();
    const d30Start = new Date(now.getTime() - 30 * 86_400_000);
    const windowStart = new Date(now.getTime() - deadDays * 86_400_000);

    const variantConds = [
      isNull(products.deletedAt),
      ne(products.status, 'archived'),
    ];
    if (query.categoryId) {
      variantConds.push(eq(products.categoryId, query.categoryId));
    }

    const [variants, salesRows] = await Promise.all([
      this.db
        .select({
          variantId: productVariants.id,
          productId: products.id,
          sku: productVariants.sku,
          productName: products.name,
          categoryId: categories.id,
          categoryName: categories.name,
          size: productVariants.size,
          colour: productVariants.colour,
          currentStock: productVariants.stockQty,
          lowStockThreshold: productVariants.lowStockThreshold,
          basePrice: products.basePrice,
          priceOverride: productVariants.priceOverride,
        })
        .from(productVariants)
        .innerJoin(products, eq(productVariants.productId, products.id))
        .innerJoin(categories, eq(products.categoryId, categories.id))
        .where(and(...variantConds))
        .orderBy(products.name, productVariants.sku),
      this.db
        .select({
          variantId: orderItems.variantId,
          soldLast30d: sql<number>`coalesce(sum(${orderItems.qty}) filter (where ${orders.createdAt} >= ${d30Start}), 0)::int`,
          soldInWindow: sql<number>`coalesce(sum(${orderItems.qty}) filter (where ${orders.createdAt} >= ${windowStart}), 0)::int`,
          lastSaleAt: sql<Date | null>`max(${orders.createdAt})`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(ne(orders.status, 'cancelled'))
        .groupBy(orderItems.variantId),
    ]);

    const salesMap = new Map(salesRows.map((s) => [s.variantId, s]));
    const items = variants.map((v) => {
      const s = salesMap.get(v.variantId);
      const soldLast30d = s?.soldLast30d ?? 0;
      const soldInWindow = s?.soldInWindow ?? 0;
      const lastSaleDate = s?.lastSaleAt ? new Date(s.lastSaleAt) : null;
      const daysSinceLastSale = lastSaleDate
        ? Math.max(0, Math.floor((now.getTime() - lastSaleDate.getTime()) / 86_400_000))
        : null;

      let status: 'dead' | 'slow' | 'healthy' | 'low_stock' | 'out_of_stock' =
        'healthy';
      if (v.currentStock <= 0) {
        status = 'out_of_stock';
      } else if (
        soldInWindow === 0 &&
        (daysSinceLastSale === null || daysSinceLastSale >= deadDays)
      ) {
        status = 'dead';
      } else if (v.currentStock <= v.lowStockThreshold) {
        status = 'low_stock';
      } else if (soldInWindow <= 2) {
        status = 'slow';
      }

      const unitSellingPricePaisa = v.priceOverride ?? v.basePrice;
      const stockValuePaisa = v.currentStock * unitSellingPricePaisa;

      return {
        variantId: v.variantId,
        productId: v.productId,
        sku: v.sku,
        productName: v.productName,
        categoryId: v.categoryId,
        categoryName: v.categoryName,
        variantLabel: `${v.size} / ${v.colour}`,
        size: v.size,
        colour: v.colour,
        currentStock: v.currentStock,
        lowStockThreshold: v.lowStockThreshold,
        soldLast30d,
        soldInWindow,
        daysSinceLastSale,
        status,
        unitSellingPricePaisa,
        unitCostPricePaisa: null,
        stockValuePaisa,
      };
    });

    items.sort((a, b) => {
      const rank = (st: typeof a.status) =>
        st === 'dead'
          ? 0
          : st === 'out_of_stock'
            ? 1
            : st === 'low_stock'
              ? 2
              : st === 'slow'
                ? 3
                : 4;
      const rDiff = rank(a.status) - rank(b.status);
      if (rDiff !== 0) return rDiff;
      return b.stockValuePaisa - a.stockValuePaisa;
    });

    const totalUnits = items.reduce((s, i) => s + i.currentStock, 0);
    const deadItems = items.filter((i) => i.status === 'dead');
    const deadStockUnits = deadItems.reduce((s, i) => s + i.currentStock, 0);
    const deadStockValuePaisa = deadItems.reduce(
      (s, i) => s + i.stockValuePaisa,
      0,
    );
    const totalRetailValuePaisa = items.reduce(
      (s, i) => s + i.stockValuePaisa,
      0,
    );

    return {
      deadDays,
      basis: 'retail_price',
      generatedAt: now.toISOString(),
      summary: {
        totalSkus: items.length,
        totalUnits,
        deadStockSkus: deadItems.length,
        deadStockUnits,
        deadStockValuePaisa,
        totalRetailValuePaisa,
      },
      items,
    };
  }

  async getAiDigest(input: {
    range?: AnalyticsRange;
    month?: string;
    year?: number;
  }): Promise<AdminAiDigestDto> {
    const [overview, briefing] = await Promise.all([
      this.getAnalyticsOverview(input),
      this.adminAiService
        ? this.adminAiService.getExecutiveBriefing(false).catch(() => null)
        : Promise.resolve(null),
    ]);

    const flaggedRows = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        shippingSnapshot: orders.shippingSnapshot,
        status: orders.status,
        riskScore: orders.riskScore,
        riskFlags: orders.riskFlags,
        grandTotal: orders.grandTotal,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(
        and(
          gte(orders.createdAt, new Date(overview.from)),
          lt(orders.createdAt, new Date(overview.to)),
          or(
            eq(orders.needsReview, true),
            gte(orders.riskScore, 50),
            inArray(orders.status, ['returned', 'delivery_failed']),
          ),
        ),
      )
      .orderBy(desc(orders.riskScore), desc(orders.createdAt))
      .limit(15);

    const flaggedOrders = flaggedRows.map((row) => ({
      id: row.id,
      orderNumber: row.orderNumber,
      customerName: row.shippingSnapshot?.recipientName ?? 'Customer',
      phone: row.shippingSnapshot?.phone ?? '',
      status: row.status as OrderStatus,
      riskScore: row.riskScore,
      riskFlags: row.riskFlags ?? [],
      grandTotalPaisa: row.grandTotal,
      createdAt: row.createdAt.toISOString(),
    }));

    return {
      aiPowered: briefing?.aiPowered ?? false,
      periodLabel: overview.periodLabel,
      generatedAt: new Date().toISOString(),
      headline:
        briefing?.headline ??
        `${overview.periodLabel}: ${overview.kpis.grossOrdersCount} orders, ${overview.kpis.deliveredCount} delivered (${overview.kpis.deliverySuccessRatePct}%).`,
      highlights:
        briefing?.highlights?.length
          ? briefing.highlights
          : [
              `Gross order value in ${overview.periodLabel}: Tk. ${Math.round(overview.kpis.grossOrderValuePaisa / 100).toLocaleString('en-US')}`,
              `Delivered revenue: Tk. ${Math.round(overview.kpis.deliveredRevenuePaisa / 100).toLocaleString('en-US')} across ${overview.kpis.deliveredCount} orders`,
            ],
      warnings:
        briefing?.warnings?.length
          ? briefing.warnings
          : [
              `${overview.kpis.highRiskCount} high-risk / review orders flagged`,
              `${overview.kpis.lowStockVariantsCount} SKU variants at or below low-stock threshold`,
            ],
      recommendedActions:
        briefing?.recommendedActions?.length
          ? briefing.recommendedActions
          : [
              'Review pending COD orders flagged for confirmation call before courier dispatch.',
              'Restock urgent low-stock SKUs shown in the Inventory Runway list.',
            ],
      kpis: {
        ordersCount: overview.kpis.grossOrdersCount,
        revenuePaisa: overview.kpis.grossOrderValuePaisa,
        deliveredRevenuePaisa: overview.kpis.deliveredRevenuePaisa,
        pendingDispatch: overview.kpis.pendingDispatchCount,
        highRiskPending: overview.kpis.highRiskCount,
        lowStockCount: overview.kpis.lowStockVariantsCount,
        returnRatePct: overview.kpis.returnCancelRatePct,
      },
      flaggedOrders,
    };
  }
}

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager')
@Controller('admin')
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly reportsAiService: ReportsAiService,
  ) {}

  @Get('dashboard')
  getDashboard() {
    return this.reportsService.getDashboardSnapshot();
  }

  @Get('analytics/overview')
  getAnalyticsOverview(
    @Query(new ZodValidationPipe(analyticsOverviewQuerySchema))
    query: AnalyticsOverviewQueryDto,
  ) {
    return this.reportsService.getAnalyticsOverview(query);
  }

  @Get('reports/monthly-summary')
  getMonthlySummary(
    @Query(new ZodValidationPipe(monthlySummaryQuerySchema))
    query: MonthlySummaryQueryDto,
  ) {
    return this.reportsService.getMonthlySummaryReport(query.month);
  }

  @Get('reports/courier-reconciliation')
  getCourierReconciliation(
    @Query(new ZodValidationPipe(courierReconciliationQuerySchema))
    query: CourierReconciliationQueryDto,
  ) {
    return this.reportsService.getCourierReconciliation(query);
  }

  @Get('reports/inventory-valuation')
  getInventoryValuation(
    @Query(new ZodValidationPipe(inventoryValuationQuerySchema))
    query: InventoryValuationQueryDto,
  ) {
    return this.reportsService.getInventoryValuation(query);
  }

  @Get('reports/ai-digest')
  getAiDigest(
    @Query(new ZodValidationPipe(analyticsOverviewQuerySchema))
    query: AnalyticsOverviewQueryDto,
  ) {
    return this.reportsService.getAiDigest(query);
  }

  @Post('reports/ai-inventory-brief')
  async getAiInventoryBrief(
    @Body(new ZodValidationPipe(aiInventoryBriefBodySchema))
    body: AiInventoryBriefBodyDto,
    @Query('refresh') refreshQuery?: string,
  ): Promise<AdminAiInventoryBriefDto> {
    const valuation = await this.reportsService.getInventoryValuation({
      deadDays: body.deadDays,
    });
    return this.reportsAiService.generateInventoryBrief({
      valuation,
      language: body.language,
      refresh: body.refresh || refreshQuery === '1' || refreshQuery === 'true',
    });
  }

  @Post('reports/ai-clearance-copy')
  generateClearanceCopy(
    @Body(new ZodValidationPipe(aiClearanceCopyBodySchema))
    body: AiClearanceCopyBodyDto,
  ): Promise<AdminAiClearanceCopyDto> {
    return this.reportsAiService.generateClearanceCopy(body);
  }

  @Post('reports/ai-monthly-analysis')
  async getAiMonthlyAnalysis(
    @Body(new ZodValidationPipe(aiMonthlyAnalysisBodySchema))
    body: AiMonthlyAnalysisBodyDto,
    @Query('refresh') refreshQuery?: string,
  ): Promise<AdminAiMonthlyAnalysisDto> {
    const monthly = await this.reportsService.getMonthlySummaryReport(
      body.month,
    );
    return this.reportsAiService.generateMonthlyAnalysis({
      monthly,
      language: body.language,
      refresh: body.refresh || refreshQuery === '1' || refreshQuery === 'true',
    });
  }

  @Post('reports/ai-po-guard')
  checkPoGuard(
    @Body(new ZodValidationPipe(aiPoGuardBodySchema))
    body: AiPoGuardBodyDto,
  ): Promise<AdminAiPoGuardDto> {
    return this.reportsAiService.checkPoGuard(body);
  }

  @Post('reports/ai-ask')
  async askReportAi(
    @Body(new ZodValidationPipe(aiReportAskBodySchema))
    body: AiReportAskBodyDto,
    @Query('refresh') refreshQuery?: string,
  ): Promise<AdminAiReportAskDto> {
    const refresh =
      body.refresh || refreshQuery === '1' || refreshQuery === 'true';
    if (body.reportType === 'inventory_valuation') {
      const valuation = await this.reportsService.getInventoryValuation({
        deadDays: body.deadDays ?? 30,
      });
      return this.reportsAiService.askReportQuestion({
        reportType: 'inventory_valuation',
        question: body.question,
        valuation,
        refresh,
      });
    }
    const monthly = await this.reportsService.getMonthlySummaryReport(
      body.month,
    );
    return this.reportsAiService.askReportQuestion({
      reportType: 'monthly_sales',
      question: body.question,
      monthly,
      refresh,
    });
  }

  @Get('purchase-orders')
  listPurchaseOrders() {
    return this.reportsService.listPurchaseOrders();
  }

  @Post('purchase-orders')
  createPurchaseOrder(
    @Body(new ZodValidationPipe(createPurchaseOrderSchema))
    body: CreatePurchaseOrderDto,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ) {
    return this.reportsService.createPurchaseOrder(body, user?.id);
  }

  @Patch('purchase-orders/:id')
  updatePurchaseOrder(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(updatePurchaseOrderSchema))
    body: UpdatePurchaseOrderDto,
  ) {
    return this.reportsService.updatePurchaseOrder(id, body);
  }

  @Get('reports/sales')
  async getSalesReport(
    @Query(new ZodValidationPipe(dateRangeQuerySchema))
    query: DateRangeQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const report = await this.reportsService.getSalesReport(query);
    if (query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="hefly-sales-report.csv"',
      );
      return this.reportsService.formatSalesCsv(report);
    }
    return report;
  }

  @Get('reports/products')
  async getProductsReport(
    @Query(new ZodValidationPipe(dateRangeQuerySchema))
    query: DateRangeQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const report = await this.reportsService.getProductsReport(query);
    if (query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="hefly-products-report.csv"',
      );
      return this.reportsService.formatProductsCsv(report);
    }
    return report;
  }
}

@Module({
  imports: [AiModule],
  controllers: [ReportsController],
  providers: [ReportsService, ReportsAiService],
})
export class ReportsModule {}
