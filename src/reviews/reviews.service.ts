import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  sql,
} from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { AbuseService } from '../abuse/abuse.service.js';
import { HomeCacheService } from '../common/cache/home-cache.service.js';
import { REVIEW_STATUSES } from '../common/contracts.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  orderItems,
  orders,
  productImages,
  products,
  reviews,
} from '../db/schema/index.js';

export const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().min(4).max(1000),
});
export type CreateReviewDto = z.infer<typeof createReviewSchema>;

export const moderateReviewSchema = z.object({
  status: z.enum(['approved', 'rejected']),
});
export type ModerateReviewDto = z.infer<typeof moderateReviewSchema>;

export const listAdminReviewsQuerySchema = z.object({
  status: z.enum(REVIEW_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListAdminReviewsQueryDto = z.infer<
  typeof listAdminReviewsQuerySchema
>;

@Injectable()
export class ReviewsService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly abuseService: AbuseService,
    private readonly homeCache: HomeCacheService,
  ) {}

  async listProductReviews(slug: string, page = 1, limit = 20) {
    const [product] = await this.db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.slug, slug),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
        ),
      )
      .limit(1);

    if (!product) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    const whereClause = and(
      eq(reviews.productId, product.id),
      eq(reviews.status, 'approved'),
    );

    const [[summary], items] = await Promise.all([
      this.db
        .select({
          total: sql<number>`count(*)::int`,
          average: sql<number>`coalesce(round(avg(${reviews.rating})::numeric, 1)::float, 0)`,
        })
        .from(reviews)
        .where(whereClause),
      this.db
        .select({
          id: reviews.id,
          reviewerName: reviews.reviewerName,
          rating: reviews.rating,
          text: reviews.text,
          isVerifiedPurchase: reviews.isVerifiedPurchase,
          createdAt: reviews.createdAt,
        })
        .from(reviews)
        .where(whereClause)
        .orderBy(desc(reviews.isVerifiedPurchase), desc(reviews.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    const total = summary?.total ?? 0;
    return {
      summary: {
        average: summary?.average ?? 0,
        count: total,
      },
      items: items.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
      })),
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async submitProductReview(params: {
    slug: string;
    customerId: string;
    customerName: string;
    dto: CreateReviewDto;
    res?: Response;
  }) {
    await this.abuseService.consumeRateBucket({
      key: `reviews:customer:${params.customerId}`,
      limit: 5,
      windowMs: 24 * 60 * 60 * 1000,
      route: `/api/v1/products/${params.slug}/reviews`,
      res: params.res,
    });

    const [product] = await this.db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.slug, params.slug),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
        ),
      )
      .limit(1);

    if (!product) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    // Verified buyer check from customer's non-cancelled order history
    const [matchedOrder] = await this.db
      .select({ orderId: orders.id })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.customerId, params.customerId),
          eq(orderItems.productId, product.id),
          ne(orders.status, 'cancelled'),
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(1);

    const [created] = await this.db
      .insert(reviews)
      .values({
        productId: product.id,
        customerId: params.customerId,
        orderId: matchedOrder?.orderId ?? null,
        reviewerName: params.customerName,
        rating: params.dto.rating,
        text: params.dto.text,
        status: 'pending',
        isVerifiedPurchase: Boolean(matchedOrder),
      })
      .returning();

    return created;
  }

  async listVoices(limit = 6) {
    const rows = await this.db
      .select({
        id: reviews.id,
        reviewerName: reviews.reviewerName,
        rating: reviews.rating,
        text: reviews.text,
        isVerifiedPurchase: reviews.isVerifiedPurchase,
        createdAt: reviews.createdAt,
        productId: products.id,
        productName: products.name,
        productSlug: products.slug,
        productBasePrice: products.basePrice,
      })
      .from(reviews)
      .innerJoin(products, eq(reviews.productId, products.id))
      .where(
        and(
          eq(reviews.status, 'approved'),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
        ),
      )
      .orderBy(desc(reviews.isVerifiedPurchase), desc(reviews.createdAt))
      .limit(limit);

    const productIds = Array.from(new Set(rows.map((r) => r.productId)));
    const imageMap = new Map<string, string>();
    if (productIds.length > 0) {
      const imgs = await this.db
        .select({
          productId: productImages.productId,
          url: productImages.url,
        })
        .from(productImages)
        .where(inArray(productImages.productId, productIds))
        .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder));
      for (const img of imgs) {
        if (!imageMap.has(img.productId)) {
          imageMap.set(img.productId, img.url);
        }
      }
    }

    return rows.map((r) => ({
      id: r.id,
      reviewerName: r.reviewerName,
      rating: r.rating,
      text: r.text,
      isVerifiedPurchase: r.isVerifiedPurchase,
      createdAt: r.createdAt.toISOString(),
      product: {
        id: r.productId,
        name: r.productName,
        slug: r.productSlug,
        basePrice: r.productBasePrice,
        primaryImageUrl: imageMap.get(r.productId) ?? null,
      },
    }));
  }

  async listAdminReviews(query: ListAdminReviewsQueryDto) {
    const whereClause = query.status
      ? eq(reviews.status, query.status)
      : undefined;

    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(reviews)
      .where(whereClause);

    const items = await this.db
      .select({
        id: reviews.id,
        productId: reviews.productId,
        productName: products.name,
        productSlug: products.slug,
        customerId: reviews.customerId,
        orderId: reviews.orderId,
        reviewerName: reviews.reviewerName,
        rating: reviews.rating,
        text: reviews.text,
        status: reviews.status,
        isVerifiedPurchase: reviews.isVerifiedPurchase,
        createdAt: reviews.createdAt,
      })
      .from(reviews)
      .innerJoin(products, eq(reviews.productId, products.id))
      .where(whereClause)
      .orderBy(desc(reviews.createdAt))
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

  async moderateReview(id: string, dto: ModerateReviewDto) {
    const [updated] = await this.db
      .update(reviews)
      .set({
        status: dto.status,
        updatedAt: new Date(),
      })
      .where(eq(reviews.id, id))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Review not found',
        code: 'REVIEW_NOT_FOUND',
      });
    }

    this.homeCache.invalidate();
    return updated;
  }
}
