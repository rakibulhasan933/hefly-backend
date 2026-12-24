import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import {
  formatBdtPaisa,
  normalizeDeliveryZone,
} from '../common/contracts.js';
import { OrdersService } from './orders.service.js';
import { ReportsAiService } from '../reports/reports-ai.service.js';
import { ReportsService } from '../reports/reports.module.js';
import { ReviewsService } from '../reviews/reviews.service.js';

describe('Fulfillment, Reports & Reviews Logic', () => {
  it('groups Pick List line items by SKU across multiple orders and totals pieces accurately', async () => {
    const orderRows = [
      { id: 'o1', orderNumber: 'HF-1001', status: 'confirmed' },
      { id: 'o2', orderNumber: 'HF-1002', status: 'pending' },
    ];
    const itemRows = [
      {
        orderId: 'o1',
        sku: 'HF-TEE-BLK-M',
        productName: 'Heavyweight Oversized Tee',
        size: 'M',
        colour: 'Black',
        qty: 2,
        currentStock: 14,
      },
      {
        orderId: 'o2',
        sku: 'HF-TEE-BLK-M',
        productName: 'Heavyweight Oversized Tee',
        size: 'M',
        colour: 'Black',
        qty: 3,
        currentStock: 14,
      },
      {
        orderId: 'o2',
        sku: 'HF-HOOD-OLV-L',
        productName: 'Boxy Fleece Hoodie',
        size: 'L',
        colour: 'Olive',
        qty: 1,
        currentStock: 6,
      },
    ];

    let selectCount = 0;
    const mockDb = {
      select: vi.fn(() => {
        selectCount += 1;
        if (selectCount === 1) {
          return {
            from: () => ({
              where: () => ({
                orderBy: () => ({
                  limit: async () => orderRows,
                }),
              }),
            }),
          };
        }
        return {
          from: () => ({
            leftJoin: () => ({
              where: async () => itemRows,
            }),
          }),
        };
      }),
    };

    const service = new OrdersService(
      mockDb as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const pickList = await service.getOrdersPickList({ limit: 50 });
    expect(pickList.totalOrders).toBe(2);
    expect(pickList.totalPieces).toBe(6);
    expect(pickList.items).toHaveLength(2);
    const tee = pickList.items.find((i) => i.sku === 'HF-TEE-BLK-M');
    expect(tee).toBeDefined();
    expect(tee?.totalQty).toBe(5);
    expect(tee?.orderCount).toBe(2);
    expect(tee?.orderNumbers).toEqual(['HF-1001', 'HF-1002']);
  });

  it('computes server delivery fee and deducts stock atomically on Manual Orders', async () => {
    const insertedOrders: Array<Record<string, unknown>> = [];
    const stockUpdates: number[] = [];

    let selectCall = 0;
    const mockDb = {
      select: vi.fn(() => {
        selectCall += 1;
        if (selectCall === 1) {
          return {
            from: () => ({
              innerJoin: () => ({
                where: async () => [
                  {
                    variantId: '11111111-1111-4111-8111-111111111111',
                    size: 'L',
                    colour: 'Black',
                    priceOverride: null,
                    stockQty: 10,
                    productId: '22222222-2222-4222-8222-222222222222',
                    productName: 'Signature Tee',
                    basePrice: 120000, // Tk. 1,200
                    status: 'active',
                    deletedAt: null,
                  },
                ],
              }),
            }),
          };
        }
        return {
          from: () => ({
            where: () => ({
              orderBy: async () => [],
            }),
          }),
        };
      }),
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          update: () => ({
            set: () => ({
              where: () => ({
                returning: async () => {
                  stockUpdates.push(1);
                  return [{ id: '11111111-1111-4111-8111-111111111111', stockQty: 8 }];
                },
              }),
            }),
          }),
          insert: () => ({
            values: (vals: Record<string, unknown>) => {
              if ('orderNumber' in vals || 'grandTotal' in vals) {
                insertedOrders.push(vals);
              }
              return {
                returning: async () => [
                  {
                    id: '33333333-3333-4333-8333-333333333333',
                    orderNumber: 'HF-10099',
                    ...vals,
                  },
                ],
              };
            },
          }),
        };
        return cb(tx);
      }),
    };

    const mockSettings = {
      getPublicSettings: vi.fn(async () => ({
        deliveryCharges: {
          insideDhakaPaisa: 6000,
          outsideDhakaPaisa: 12000,
          freeDeliveryThresholdPaisa: null,
        },
      })),
    };

    const service = new OrdersService(
      mockDb as never,
      { get: () => 'test-secret-key-at-least-32-chars!!' } as never,
      {} as never,
      mockSettings as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    vi.spyOn(service, 'getAdminOrderById').mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      orderNumber: 'HF-10099',
      grandTotal: 232000,
    } as never);

    await service.createManualOrder(
      {
        customerName: 'Arif Hasan',
        customerPhone: '01712345678',
        customerAddress: 'Road 12, Banani, Dhaka',
        city: 'Outside Dhaka',
        orderSource: 'whatsapp',
        paymentMethod: 'cod',
        discountAmountPaisa: 20000,
        status: 'confirmed',
        items: [
          { variantId: '11111111-1111-4111-8111-111111111111', qty: 2 },
        ],
      },
      'admin-1',
    );

    expect(stockUpdates).toHaveLength(1);
    expect(insertedOrders[0]?.subtotal).toBe(240000);
    expect(insertedOrders[0]?.deliveryCharge).toBe(12000); // Outside Dhaka server-computed
    expect(insertedOrders[0]?.discountTotal).toBe(20000);
    expect(insertedOrders[0]?.grandTotal).toBe(232000); // 2400 - 200 + 120
    expect(insertedOrders[0]?.orderSource).toBe('whatsapp');
  });

  it('flags dead stock vs healthy stock accurately across 30/60/90 day windows', async () => {
    const oldSaleDate = new Date(Date.now() - 45 * 86_400_000);
    const recentSaleDate = new Date(Date.now() - 5 * 86_400_000);

    let selectIdx = 0;
    const mockDb = {
      select: vi.fn(() => {
        selectIdx += 1;
        if (selectIdx === 1) {
          return {
            from: () => ({
              innerJoin: () => ({
                innerJoin: () => ({
                  where: () => ({
                    orderBy: async () => [
                      {
                        variantId: 'v-dead',
                        productId: 'p1',
                        sku: 'SKU-DEAD',
                        productName: 'Winter Jacket',
                        categoryId: 'c1',
                        categoryName: 'Outerwear',
                        size: 'L',
                        colour: 'Navy',
                        currentStock: 10,
                        lowStockThreshold: 3,
                        basePrice: 250000,
                        priceOverride: null,
                      },
                      {
                        variantId: 'v-hot',
                        productId: 'p2',
                        sku: 'SKU-HOT',
                        productName: 'Essential Tee',
                        categoryId: 'c1',
                        categoryName: 'Tees',
                        size: 'M',
                        colour: 'Black',
                        currentStock: 20,
                        lowStockThreshold: 5,
                        basePrice: 100000,
                        priceOverride: null,
                      },
                    ],
                  }),
                }),
              }),
            }),
          };
        }
        return {
          from: () => ({
            innerJoin: () => ({
              where: () => ({
                groupBy: async () => [
                  {
                    variantId: 'v-dead',
                    soldLast30d: 0,
                    soldInWindow: 0,
                    lastSaleAt: oldSaleDate,
                  },
                  {
                    variantId: 'v-hot',
                    soldLast30d: 12,
                    soldInWindow: 12,
                    lastSaleAt: recentSaleDate,
                  },
                ],
              }),
            }),
          }),
        };
      }),
    };

    const reports = new ReportsService(mockDb as never);
    const val = await reports.getInventoryValuation({ deadDays: 30 });
    expect(val.basis).toBe('retail_price');
    expect(val.summary.deadStockSkus).toBe(1);
    expect(val.summary.deadStockUnits).toBe(10);
    expect(val.summary.deadStockValuePaisa).toBe(2500000);
    expect(val.summary.totalRetailValuePaisa).toBe(4500000);
    const dead = val.items.find((i) => i.sku === 'SKU-DEAD');
    const hot = val.items.find((i) => i.sku === 'SKU-HOT');
    expect(dead?.status).toBe('dead');
    expect(hot?.status).toBe('healthy');
  });

  it('filters public product reviews strictly to published/approved statuses', async () => {
    let capturedWhereStr = '';
    let selectCall = 0;
    const mockDb = {
      select: vi.fn(() => {
        selectCall += 1;
        if (selectCall === 1) {
          return {
            from: () => ({
              where: () => ({
                limit: async () => [{ id: 'prod-1' }],
              }),
            }),
          };
        }
        if (selectCall === 2) {
          return {
            from: () => ({
              where: (w: unknown) => {
                capturedWhereStr = inspect(w, { depth: 6 });
                return Promise.resolve([{ total: 1, average: 5 }]);
              },
            }),
          };
        }
        return {
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: () => ({
                  offset: async () => [
                    {
                      id: 'rev-1',
                      reviewerName: 'Nadia',
                      rating: 5,
                      text: 'Great GSM cotton!',
                      source: 'facebook',
                      customerCity: 'Dhaka',
                      imageUrls: [],
                      isPinned: true,
                      reviewedAt: new Date(),
                      isVerifiedPurchase: true,
                      createdAt: new Date(),
                    },
                  ],
                }),
              }),
            }),
          }),
        };
      }),
    };

    const reviewsService = new ReviewsService(
      mockDb as never,
      {} as never,
      { invalidate: vi.fn() } as never,
    );
    const res = await reviewsService.listProductReviews('heavy-tee', 1, 10);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.source).toBe('facebook');
    expect(capturedWhereStr).toContain('published');
    expect(capturedWhereStr).toContain('approved');
  });

  it('computes Asia/Dhaka month boundaries and 12-month Jan-Dec series cleanly', async () => {
    let call = 0;
    const mockDb = {
      select: vi.fn(() => {
        call += 1;
        const emptyList = Promise.resolve([]);
        if (call === 6) {
          const mRows = Promise.resolve([
            {
              month: '2026-03',
              orderCount: 15,
              orderedAmountPaisa: 3000000,
              deliveredCount: 12,
              deliveredAmountPaisa: 2400000,
              returnedAmountPaisa: 150000,
            },
          ]);
          return {
            from: () => ({
              where: () => ({
                groupBy: () => ({
                  orderBy: () => mRows,
                }),
              }),
            }),
          };
        }
        const makeAwaitable = () => {
          const p = emptyList;
          return Object.assign(p, {
            from: () => makeAwaitable(),
            innerJoin: () => makeAwaitable(),
            where: () => makeAwaitable(),
            groupBy: () => makeAwaitable(),
            orderBy: () => makeAwaitable(),
            limit: () => emptyList,
          });
        };
        return makeAwaitable();
      }),
    };

    const reports = new ReportsService(mockDb as never);
    const overview = await reports.getAnalyticsOverview({
      range: 'month',
      month: '2026-03',
      year: 2026,
    });
    expect(overview.month).toBe('2026-03');
    expect(overview.year).toBe(2026);
    expect(overview.periodLabel).toBe('Mar 2026');
    expect(overview.comparisonLabel).toBe('vs Feb 2026');
    expect(overview.from).toBe('2026-02-28T18:00:00.000Z'); // 2026-03-01 00:00 Asia/Dhaka
    expect(overview.to).toBe('2026-03-31T18:00:00.000Z'); // 2026-04-01 00:00 Asia/Dhaka
    expect(overview.monthlySeries).toHaveLength(12);
    const mar = overview.monthlySeries.find((m) => m.month === '2026-03');
    expect(mar?.deliveredAmountPaisa).toBe(2400000);
    expect(mar?.orderCount).toBe(15);
  });

  it('normalizes delivery zones strictly to Inside Dhaka / Outside Dhaka and formats BDT with en-US commas', () => {
    expect(normalizeDeliveryZone('inside_dhaka', 'Chattogram')).toBe('Inside Dhaka');
    expect(normalizeDeliveryZone('outside_dhaka', 'Dhaka')).toBe('Outside Dhaka');
    expect(normalizeDeliveryZone(null, 'Dhaka')).toBe('Inside Dhaka');
    expect(normalizeDeliveryZone(null, 'dhaka city')).toBe('Inside Dhaka');
    expect(normalizeDeliveryZone(null, 'Brahmanbaria')).toBe('Outside Dhaka');
    expect(normalizeDeliveryZone(null, 'Sylhet')).toBe('Outside Dhaka');

    expect(formatBdtPaisa(189000)).toBe('৳1,890');
    expect(formatBdtPaisa(1170000)).toBe('৳11,700');
  });

  it('falls back gracefully without AI keys and computes deterministic discount recovery math', async () => {
    const mockConfig = {
      get: vi.fn(() => undefined),
    };
    const aiService = new ReportsAiService({} as never, mockConfig as never);

    const valuation = {
      deadDays: 30,
      basis: 'retail_price' as const,
      generatedAt: new Date().toISOString(),
      summary: {
        totalSkus: 2,
        totalUnits: 12,
        deadStockSkus: 1,
        deadStockUnits: 10,
        deadStockValuePaisa: 2500000,
        totalRetailValuePaisa: 2900000,
      },
      items: [
        {
          variantId: 'v1',
          productId: 'p1',
          sku: 'HF-MRJ-BLK-XL',
          productName: 'Midnight Rider Faux-Leather Jacket',
          categoryId: 'c1',
          categoryName: 'Jackets',
          variantLabel: 'XL / Black',
          size: 'XL',
          colour: 'Black',
          currentStock: 10,
          lowStockThreshold: 3,
          soldLast30d: 0,
          soldInWindow: 0,
          daysSinceLastSale: 45,
          status: 'dead' as const,
          unitSellingPricePaisa: 250000,
          unitCostPricePaisa: null,
          stockValuePaisa: 2500000,
        },
        {
          variantId: 'v2',
          productId: 'p2',
          sku: 'HF-IJ-IND-30',
          productName: 'Indigo Jeans',
          categoryId: 'c2',
          categoryName: 'Denim',
          variantLabel: '30 / Indigo',
          size: '30',
          colour: 'Indigo',
          currentStock: 2,
          lowStockThreshold: 4,
          soldLast30d: 15,
          soldInWindow: 15,
          daysSinceLastSale: 0,
          status: 'low_stock' as const,
          unitSellingPricePaisa: 200000,
          unitCostPricePaisa: null,
          stockValuePaisa: 400000,
        },
      ],
    };

    const brief = await aiService.generateInventoryBrief({
      valuation,
      language: 'en',
    });
    expect(brief.aiPowered).toBe(false);
    expect(brief.stats.deadCapitalPct).toBeCloseTo(86.2, 1);
    expect(brief.clearancePlaybook[0]?.productName).toBe(
      'Midnight Rider Faux-Leather Jacket',
    );
    expect(brief.restockAlerts[0]?.sku).toBe('HF-IJ-IND-30');

    const ask = await aiService.askReportQuestion({
      reportType: 'inventory_valuation',
      question: 'Estimated recovery at 20% off XL dead stock?',
      valuation,
    });
    expect(ask.aiPowered).toBe(false);
    expect(ask.deterministicMathSummary).toContain('৳25,000');
    expect(ask.deterministicMathSummary).toContain('৳20,000');

    const copy = await aiService.generateClearanceCopy({
      items: [
        {
          productName: 'Midnight Rider Faux-Leather Jacket',
          sku: 'HF-MRJ-BLK-XL',
          variantLabel: 'XL / Black',
          currentStock: 10,
          unitPricePaisa: 250000,
        },
      ],
      discountPct: 20,
      tone: 'en',
    });
    expect(copy.aiPowered).toBe(false);
    expect(copy.items[0]?.discountedPricePaisa).toBe(200000);
    expect(copy.facebookCopy).toContain('৳2,000');
    expect(copy.facebookCopy.toLowerCase()).not.toContain('up to 30% off');
  });

  it('never exposes customerHistory or internal risk notes on public signed receipt', async () => {
    const orderRow = {
      id: '11111111-1111-4111-8111-111111111111',
      orderNumber: 'HF-10123',
      status: 'confirmed',
      subtotal: 189000,
      deliveryCharge: 6000,
      discountTotal: 0,
      grandTotal: 195000,
      paymentMethod: 'cod',
      paymentStatus: 'unpaid',
      deliveryZone: 'inside_dhaka',
      phoneNormalized: '+8801712345678',
      riskScore: 85,
      riskFlags: ['high_value_first_order'],
      needsReview: true,
      shippingSnapshot: {
        recipientName: 'Tariq',
        phone: '01712345678',
        addressLine: 'Banani Road 11',
        area: 'Banani',
        district: 'Dhaka',
      },
      courierProvider: null,
      courierName: null,
      courierMode: null,
      courierTrackingCode: null,
      trackingCode: null,
      createdAt: new Date(),
    };

    let call = 0;
    const mockDb = {
      select: vi.fn(() => {
        call += 1;
        if (call === 1) {
          return {
            from: () => ({
              where: () => ({
                limit: async () => [orderRow],
              }),
            }),
          };
        }
        return {
          from: () => ({
            leftJoin: () => ({
              where: async () => [],
            }),
          }),
        };
      }),
    };

    const secret = 'test-secret-key-at-least-32-chars!!';
    const { signOrderReceiptToken } = await import(
      '../common/utils/security.js'
    );
    const token = signOrderReceiptToken(secret, 'HF-10123');
    const service = new OrdersService(
      mockDb as never,
      { get: () => secret } as never,
      { getFormSecret: () => secret } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const receipt = await service.getSignedOrderReceipt('HF-10123', token);
    expect(receipt.orderNumber).toBe('HF-10123');
    expect('customerHistory' in receipt).toBe(false);
    expect('riskScore' in receipt).toBe(false);
    expect('riskFlags' in receipt).toBe(false);
  });
});
