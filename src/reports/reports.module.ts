import {
  Controller,
  Get,
  Injectable,
  Module,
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
import {
  ANALYTICS_RANGES,
  ORDER_STATUSES,
  type AdminAnalyticsOverviewDto,
  type AnalyticsCityPoint,
  type AnalyticsCourierPoint,
  type AnalyticsDailySeriesPoint,
  type AnalyticsPipelinePoint,
  type AnalyticsRange,
  type DeliveryZone,
  type OrderStatus,
} from '../common/contracts.js';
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
});
type AnalyticsOverviewQueryDto = z.infer<typeof analyticsOverviewQuerySchema>;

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
  constructor(@InjectDb() private readonly db: Database) {}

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

  async getAnalyticsOverview(
    range: AnalyticsRange,
  ): Promise<AdminAnalyticsOverviewDto> {
    const days = range === '7d' ? 7 : range === '90d' ? 90 : 30;
    const now = new Date();
    const dhakaOffsetMs = 6 * 60 * 60 * 1000;
    const dhakaNow = new Date(now.getTime() + dhakaOffsetMs);
    const todayYmd = dhakaNow.toISOString().slice(0, 10);
    const todayStartUtc = new Date(`${todayYmd}T00:00:00.000+06:00`);
    const currentStart = new Date(
      todayStartUtc.getTime() - (days - 1) * 86_400_000,
    );
    const prevStart = new Date(currentStart.getTime() - days * 86_400_000);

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
      summarizeWindow(currentStart, new Date(now.getTime() + 1000)),
      summarizeWindow(prevStart, currentStart),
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
        .where(gte(orders.createdAt, currentStart))
        .groupBy(dayExpr)
        .orderBy(dayExpr),
      this.db
        .select({
          status: orders.status,
          count: sql<number>`count(*)::int`,
          amountPaisa: sql<number>`coalesce(sum(${orders.grandTotal}), 0)::int`,
        })
        .from(orders)
        .where(gte(orders.createdAt, currentStart))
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
        .where(gte(orders.createdAt, currentStart))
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
        .where(gte(orders.createdAt, currentStart))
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
        .where(gte(orders.createdAt, currentStart))
        .groupBy(utmSourceExpr)
        .orderBy(desc(sql`count(*)`)).limit(8),
    ]);

    // Continuous daily series across the selected window
    const dailyMap = new Map(dailyRows.map((r) => [r.date, r]));
    const dailySeries: AnalyticsDailySeriesPoint[] = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(currentStart.getTime() + i * 86_400_000 + dhakaOffsetMs);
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

    const cities: AnalyticsCityPoint[] = cityRows.map((c) => ({
      city: c.city,
      zone: c.zone as DeliveryZone,
      orderCount: c.orderCount,
      revenuePaisa: c.revenuePaisa,
      deliveredCount: c.deliveredCount,
      returnedCount: c.returnedCount,
      returnRatePct:
        c.orderCount > 0
          ? Number(((c.returnedCount / c.orderCount) * 100).toFixed(1))
          : 0,
    }));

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
        const avgDailySales = Number((soldInWindow / days).toFixed(2));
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
      from: currentStart.toISOString(),
      to: now.toISOString(),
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
}

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager')
@Controller('admin')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('dashboard')
  getDashboard() {
    return this.reportsService.getDashboardSnapshot();
  }

  @Get('analytics/overview')
  getAnalyticsOverview(
    @Query(new ZodValidationPipe(analyticsOverviewQuerySchema))
    query: AnalyticsOverviewQueryDto,
  ) {
    return this.reportsService.getAnalyticsOverview(query.range);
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
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
