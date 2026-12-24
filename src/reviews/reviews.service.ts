import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { AbuseService } from '../abuse/abuse.service.js';
import { HomeCacheService } from '../common/cache/home-cache.service.js';
import { RevalidationService } from '../common/cache/revalidation.service.js';
import { REVIEW_SOURCES, REVIEW_STATUSES } from '../common/contracts.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  orderItems,
  orders,
  productImages,
  products,
  reviews,
} from '../db/schema/index.js';

const PUBLISHED_STATUSES = ['approved', 'published'] as const;

export const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().min(4).max(1000),
});
export type CreateReviewDto = z.infer<typeof createReviewSchema>;

export const adminCreateReviewSchema = z.object({
  productId: z.string().uuid(),
  reviewerName: z.string().trim().min(2).max(120),
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().min(3).max(1200),
  source: z.enum(REVIEW_SOURCES).default('facebook'),
  customerCity: z.string().trim().max(80).nullable().optional(),
  imageUrls: z.array(z.string().trim().min(1).max(500)).max(6).default([]),
  isPinned: z.boolean().default(false),
  isVerifiedPurchase: z.boolean().default(true),
  status: z.enum(REVIEW_STATUSES).default('published'),
  reviewedAt: z.string().datetime({ offset: true }).optional(),
});
export type AdminCreateReviewDto = z.infer<typeof adminCreateReviewSchema>;

export const adminUpdateReviewSchema = z.object({
  productId: z.string().uuid().optional(),
  reviewerName: z.string().trim().min(2).max(120).optional(),
  rating: z.number().int().min(1).max(5).optional(),
  text: z.string().trim().min(3).max(1200).optional(),
  source: z.enum(REVIEW_SOURCES).optional(),
  customerCity: z.string().trim().max(80).nullable().optional(),
  imageUrls: z.array(z.string().trim().min(1).max(500)).max(6).optional(),
  isPinned: z.boolean().optional(),
  isVerifiedPurchase: z.boolean().optional(),
  status: z.enum(REVIEW_STATUSES).optional(),
  reviewedAt: z.string().datetime({ offset: true }).optional(),
});
export type AdminUpdateReviewDto = z.infer<typeof adminUpdateReviewSchema>;

export const listAdminReviewsQuerySchema = z.object({
  status: z.enum(REVIEW_STATUSES).optional(),
  source: z.enum(REVIEW_SOURCES).optional(),
  q: z.string().trim().max(120).optional(),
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
    @Optional() private readonly revalidation?: RevalidationService,
  ) {}

  private revalidateStorefront(productSlug?: string | null) {
    this.homeCache.invalidate();
    const paths = ['/'];
    if (productSlug) paths.push(`/product/${productSlug}`);
    this.revalidation?.revalidateShop(paths);
  }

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
      inArray(reviews.status, [...PUBLISHED_STATUSES]),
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
          source: reviews.source,
          customerCity: reviews.customerCity,
          imageUrls: reviews.imageUrls,
          isPinned: reviews.isPinned,
          reviewedAt: reviews.reviewedAt,
          isVerifiedPurchase: reviews.isVerifiedPurchase,
          createdAt: reviews.createdAt,
        })
        .from(reviews)
        .where(whereClause)
        .orderBy(
          desc(reviews.isPinned),
          desc(reviews.isVerifiedPurchase),
          desc(reviews.reviewedAt),
          desc(reviews.createdAt),
        )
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
        reviewedAt: r.reviewedAt.toISOString(),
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
        source: 'website',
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
        source: reviews.source,
        customerCity: reviews.customerCity,
        imageUrls: reviews.imageUrls,
        isPinned: reviews.isPinned,
        reviewedAt: reviews.reviewedAt,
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
          inArray(reviews.status, [...PUBLISHED_STATUSES]),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
        ),
      )
      .orderBy(
        desc(reviews.isPinned),
        desc(reviews.isVerifiedPurchase),
        desc(reviews.reviewedAt),
        desc(reviews.createdAt),
      )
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
      source: r.source,
      customerCity: r.customerCity,
      imageUrls: r.imageUrls,
      isPinned: r.isPinned,
      reviewedAt: r.reviewedAt.toISOString(),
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
    const conditions = [];
    if (query.status) conditions.push(eq(reviews.status, query.status));
    if (query.source) conditions.push(eq(reviews.source, query.source));
    if (query.q) {
      const term = `%${query.q}%`;
      conditions.push(
        or(
          ilike(reviews.reviewerName, term),
          ilike(reviews.text, term),
          ilike(products.name, term),
        )!,
      );
    }

    const whereClause = conditions.length ? and(...conditions) : undefined;

    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(reviews)
      .innerJoin(products, eq(reviews.productId, products.id))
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
        source: reviews.source,
        customerCity: reviews.customerCity,
        imageUrls: reviews.imageUrls,
        isPinned: reviews.isPinned,
        reviewedAt: reviews.reviewedAt,
        status: reviews.status,
        isVerifiedPurchase: reviews.isVerifiedPurchase,
        createdAt: reviews.createdAt,
      })
      .from(reviews)
      .innerJoin(products, eq(reviews.productId, products.id))
      .where(whereClause)
      .orderBy(desc(reviews.isPinned), desc(reviews.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    return {
      items: items.map((r) => ({
        ...r,
        reviewedAt: r.reviewedAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async createAdminReview(dto: AdminCreateReviewDto) {
    const [product] = await this.db
      .select({ id: products.id, name: products.name, slug: products.slug })
      .from(products)
      .where(and(eq(products.id, dto.productId), isNull(products.deletedAt)))
      .limit(1);

    if (!product) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Selected product was not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    const [created] = await this.db
      .insert(reviews)
      .values({
        productId: product.id,
        customerId: null,
        orderId: null,
        reviewerName: dto.reviewerName,
        rating: dto.rating,
        text: dto.text,
        source: dto.source,
        customerCity: dto.customerCity?.trim() || null,
        imageUrls: dto.imageUrls,
        isPinned: dto.isPinned,
        isVerifiedPurchase: dto.isVerifiedPurchase,
        status: dto.status,
        reviewedAt: dto.reviewedAt ? new Date(dto.reviewedAt) : new Date(),
      })
      .returning();

    this.revalidateStorefront(product.slug);

    return {
      ...created,
      productName: product.name,
      productSlug: product.slug,
      reviewedAt: created.reviewedAt.toISOString(),
      createdAt: created.createdAt.toISOString(),
    };
  }

  async updateAdminReview(id: string, dto: AdminUpdateReviewDto) {
    let targetSlug: string | null = null;
    if (dto.productId) {
      const [product] = await this.db
        .select({ id: products.id, slug: products.slug })
        .from(products)
        .where(and(eq(products.id, dto.productId), isNull(products.deletedAt)))
        .limit(1);
      if (!product) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Product not found',
          code: 'PRODUCT_NOT_FOUND',
        });
      }
      targetSlug = product.slug;
    }

    const [updated] = await this.db
      .update(reviews)
      .set({
        ...(dto.productId !== undefined ? { productId: dto.productId } : {}),
        ...(dto.reviewerName !== undefined
          ? { reviewerName: dto.reviewerName }
          : {}),
        ...(dto.rating !== undefined ? { rating: dto.rating } : {}),
        ...(dto.text !== undefined ? { text: dto.text } : {}),
        ...(dto.source !== undefined ? { source: dto.source } : {}),
        ...(dto.customerCity !== undefined
          ? { customerCity: dto.customerCity?.trim() || null }
          : {}),
        ...(dto.imageUrls !== undefined ? { imageUrls: dto.imageUrls } : {}),
        ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
        ...(dto.isVerifiedPurchase !== undefined
          ? { isVerifiedPurchase: dto.isVerifiedPurchase }
          : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.reviewedAt !== undefined
          ? { reviewedAt: new Date(dto.reviewedAt) }
          : {}),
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

    if (!targetSlug) {
      const [prod] = await this.db
        .select({ slug: products.slug })
        .from(products)
        .where(eq(products.id, updated.productId))
        .limit(1);
      targetSlug = prod?.slug ?? null;
    }

    this.revalidateStorefront(targetSlug);
    return {
      ...updated,
      reviewedAt: updated.reviewedAt.toISOString(),
      createdAt: updated.createdAt.toISOString(),
    };
  }

  async deleteAdminReview(id: string) {
    const [deleted] = await this.db
      .delete(reviews)
      .where(eq(reviews.id, id))
      .returning();

    if (!deleted) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Review not found',
        code: 'REVIEW_NOT_FOUND',
      });
    }

    const [prod] = await this.db
      .select({ slug: products.slug })
      .from(products)
      .where(eq(products.id, deleted.productId))
      .limit(1);

    this.revalidateStorefront(prod?.slug ?? null);
    return { deleted: true, id: deleted.id };
  }
}
