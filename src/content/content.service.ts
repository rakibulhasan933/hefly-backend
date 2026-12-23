import { Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, gte, isNull, lte, or } from 'drizzle-orm';
import { CatalogService, type ProductCardDto } from '../catalog/catalog.service.js';
import { HomeCacheService } from '../common/cache/home-cache.service.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  banners,
  homepageSections,
  productImages,
  products,
  reviews,
} from '../db/schema/index.js';
import type {
  CreateBannerDto,
  UpdateBannerDto,
  UpdateHomepageSectionsDto,
} from './content.schemas.js';

export type HomeContentResponse = {
  banners: Array<{
    id: string;
    title: string;
    subtitle: string | null;
    desktopImageUrl: string;
    mobileImageUrl: string;
    linkUrl: string;
    ctaLabel: string | null;
    pricePaisa: number | null;
    compareAtPricePaisa: number | null;
    sortOrder: number;
  }>;
  sections: Array<{
    key: string;
    sortOrder: number;
    isActive: boolean;
    config: Record<string, unknown>;
  }>;
  categories: Array<{
    id: string;
    name: string;
    slug: string;
    imageUrl: string | null;
    sortOrder: number;
    parentId: string | null;
  }>;
  newArrivals: ProductCardDto[];
  bestSellers: ProductCardDto[];
  hotDeals: ProductCardDto[];
  voices: Array<{
    id: string;
    reviewerName: string;
    rating: number;
    text: string;
    isVerifiedPurchase: boolean;
    product: {
      id: string;
      name: string;
      slug: string;
      basePrice: number;
      primaryImageUrl: string | null;
    };
  }>;
};

@Injectable()
export class ContentService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly catalogService: CatalogService,
    private readonly homeCache: HomeCacheService,
  ) {}

  async getHomeContent(): Promise<HomeContentResponse> {
    const cached = this.homeCache.get<HomeContentResponse>();
    if (cached) return cached;

    const now = new Date();

    const [
      activeBanners,
      sections,
      categoriesList,
      newArrivalRows,
      bestSellerRows,
      hotDealRows,
      voiceRows,
    ] = await Promise.all([
      this.db
        .select({
          id: banners.id,
          title: banners.title,
          subtitle: banners.subtitle,
          desktopImageUrl: banners.desktopImageUrl,
          mobileImageUrl: banners.mobileImageUrl,
          linkUrl: banners.linkUrl,
          ctaLabel: banners.ctaLabel,
          pricePaisa: banners.pricePaisa,
          compareAtPricePaisa: banners.compareAtPricePaisa,
          sortOrder: banners.sortOrder,
        })
        .from(banners)
        .where(
          and(
            eq(banners.isActive, true),
            or(isNull(banners.startsAt), lte(banners.startsAt, now)),
            or(isNull(banners.endsAt), gte(banners.endsAt, now)),
          ),
        )
        .orderBy(asc(banners.sortOrder)),
      this.db
        .select({
          key: homepageSections.key,
          sortOrder: homepageSections.sortOrder,
          isActive: homepageSections.isActive,
          config: homepageSections.config,
        })
        .from(homepageSections)
        .orderBy(asc(homepageSections.sortOrder)),
      this.catalogService.listPublicCategories(),
      this.db
        .select({
          id: products.id,
          name: products.name,
          slug: products.slug,
          basePrice: products.basePrice,
          compareAtPrice: products.compareAtPrice,
          isNewArrival: products.isNewArrival,
          isBestSeller: products.isBestSeller,
          isHotDeal: products.isHotDeal,
          hotDealEndsAt: products.hotDealEndsAt,
        })
        .from(products)
        .where(
          and(
            eq(products.status, 'active'),
            eq(products.isNewArrival, true),
            isNull(products.deletedAt),
          ),
        )
        .orderBy(desc(products.createdAt))
        .limit(8),
      this.db
        .select({
          id: products.id,
          name: products.name,
          slug: products.slug,
          basePrice: products.basePrice,
          compareAtPrice: products.compareAtPrice,
          isNewArrival: products.isNewArrival,
          isBestSeller: products.isBestSeller,
          isHotDeal: products.isHotDeal,
          hotDealEndsAt: products.hotDealEndsAt,
        })
        .from(products)
        .where(
          and(
            eq(products.status, 'active'),
            eq(products.isBestSeller, true),
            isNull(products.deletedAt),
          ),
        )
        .orderBy(desc(products.createdAt))
        .limit(8),
      this.db
        .select({
          id: products.id,
          name: products.name,
          slug: products.slug,
          basePrice: products.basePrice,
          compareAtPrice: products.compareAtPrice,
          isNewArrival: products.isNewArrival,
          isBestSeller: products.isBestSeller,
          isHotDeal: products.isHotDeal,
          hotDealEndsAt: products.hotDealEndsAt,
        })
        .from(products)
        .where(
          and(
            eq(products.status, 'active'),
            eq(products.isHotDeal, true),
            isNull(products.deletedAt),
          ),
        )
        .orderBy(desc(products.createdAt))
        .limit(4),
      this.db
        .select({
          id: reviews.id,
          reviewerName: reviews.reviewerName,
          rating: reviews.rating,
          text: reviews.text,
          isVerifiedPurchase: reviews.isVerifiedPurchase,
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
        .limit(6),
    ]);

    const [newArrivals, bestSellers, hotDeals] = await Promise.all([
      this.catalogService.hydrateProductCards(newArrivalRows),
      this.catalogService.hydrateProductCards(bestSellerRows),
      this.catalogService.hydrateProductCards(hotDealRows),
    ]);

    // Hydrate ordered product images for CUSTOMER VOICES
    const voiceProductIds = Array.from(
      new Set(voiceRows.map((v) => v.productId)),
    );
    const voiceImageMap = new Map<string, string>();
    if (voiceProductIds.length > 0) {
      const imgs = await this.db
        .select({
          productId: productImages.productId,
          url: productImages.url,
          isPrimary: productImages.isPrimary,
          sortOrder: productImages.sortOrder,
        })
        .from(productImages)
        .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder));
      for (const img of imgs) {
        if (
          voiceProductIds.includes(img.productId) &&
          !voiceImageMap.has(img.productId)
        ) {
          voiceImageMap.set(img.productId, img.url);
        }
      }
    }

    const seenSectionKeys = new Set<string>();
    const dedupedSections = sections.filter((sec) => {
      if (seenSectionKeys.has(sec.key)) return false;
      seenSectionKeys.add(sec.key);
      return true;
    });

    const result: HomeContentResponse = {
      banners: activeBanners,
      sections: dedupedSections,
      categories: categoriesList,
      newArrivals,
      bestSellers,
      hotDeals,
      voices: voiceRows.map((v) => ({
        id: v.id,
        reviewerName: v.reviewerName,
        rating: v.rating,
        text: v.text,
        isVerifiedPurchase: v.isVerifiedPurchase,
        product: {
          id: v.productId,
          name: v.productName,
          slug: v.productSlug,
          basePrice: v.productBasePrice,
          primaryImageUrl: voiceImageMap.get(v.productId) ?? null,
        },
      })),
    };

    this.homeCache.set(result);
    return result;
  }

  async listAdminBanners() {
    return this.db.select().from(banners).orderBy(asc(banners.sortOrder));
  }

  async createBanner(dto: CreateBannerDto) {
    const [created] = await this.db
      .insert(banners)
      .values({
        title: dto.title,
        subtitle: dto.subtitle ?? null,
        desktopImageUrl: dto.desktopImageUrl,
        mobileImageUrl: dto.mobileImageUrl,
        linkUrl: dto.linkUrl,
        ctaLabel: dto.ctaLabel ?? null,
        pricePaisa: dto.pricePaisa ?? null,
        compareAtPricePaisa: dto.compareAtPricePaisa ?? null,
        sortOrder: dto.sortOrder,
        isActive: dto.isActive,
        startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
        endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
      })
      .returning();

    this.homeCache.invalidate();
    return created;
  }

  async updateBanner(id: string, dto: UpdateBannerDto) {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.subtitle !== undefined) patch.subtitle = dto.subtitle;
    if (dto.desktopImageUrl !== undefined) {
      patch.desktopImageUrl = dto.desktopImageUrl;
    }
    if (dto.mobileImageUrl !== undefined) {
      patch.mobileImageUrl = dto.mobileImageUrl;
    }
    if (dto.linkUrl !== undefined) patch.linkUrl = dto.linkUrl;
    if (dto.ctaLabel !== undefined) patch.ctaLabel = dto.ctaLabel;
    if (dto.pricePaisa !== undefined) patch.pricePaisa = dto.pricePaisa;
    if (dto.compareAtPricePaisa !== undefined) {
      patch.compareAtPricePaisa = dto.compareAtPricePaisa;
    }
    if (dto.sortOrder !== undefined) patch.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) patch.isActive = dto.isActive;
    if (dto.startsAt !== undefined) {
      patch.startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    }
    if (dto.endsAt !== undefined) {
      patch.endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    }

    const [updated] = await this.db
      .update(banners)
      .set(patch)
      .where(eq(banners.id, id))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Banner not found',
        code: 'BANNER_NOT_FOUND',
      });
    }
    this.homeCache.invalidate();
    return updated;
  }

  async deleteBanner(id: string) {
    const [deleted] = await this.db
      .delete(banners)
      .where(eq(banners.id, id))
      .returning({ id: banners.id });

    if (!deleted) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Banner not found',
        code: 'BANNER_NOT_FOUND',
      });
    }
    this.homeCache.invalidate();
    return { deleted: true, id: deleted.id };
  }

  async listHomepageSections() {
    return this.db
      .select()
      .from(homepageSections)
      .orderBy(asc(homepageSections.sortOrder));
  }

  async updateHomepageSections(dto: UpdateHomepageSectionsDto) {
    await this.db.transaction(async (tx) => {
      for (const item of dto.sections) {
        await tx
          .insert(homepageSections)
          .values({
            key: item.key,
            sortOrder: item.sortOrder,
            isActive: item.isActive,
            config: item.config,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: homepageSections.key,
            set: {
              sortOrder: item.sortOrder,
              isActive: item.isActive,
              config: item.config,
              updatedAt: new Date(),
            },
          });
      }
    });

    this.homeCache.invalidate();
    return this.listHomepageSections();
  }
}
