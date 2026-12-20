import {
  Controller,
  Get,
  Injectable,
  Module,
  Query,
  Res,
} from '@nestjs/common';
import { and, desc, eq, gte, isNull, lte, ne, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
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
