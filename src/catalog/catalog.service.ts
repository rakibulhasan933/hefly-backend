import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { HomeCacheService } from '../common/cache/home-cache.service.js';
import { isPgUniqueViolation, slugify } from '../common/utils/security.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  categories,
  orderItems,
  productImages,
  products,
  productVariants,
  reviews,
  stockMovements,
} from '../db/schema/index.js';
import type {
  AdjustInventoryDto,
  AdminInventoryQueryDto,
  AdminProductsQueryDto,
  CreateCategoryDto,
  CreateProductDto,
  CreateVariantDto,
  PublicProductsQueryDto,
  ReplaceProductImagesDto,
  SearchSuggestQueryDto,
  UpdateCategoryDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './catalog.schemas.js';

export type ProductCardVariantDto = {
  id: string;
  size: string;
  colour: string;
  priceOverride: number | null;
  stockQty: number;
};

export type ProductCardDto = {
  id: string;
  name: string;
  slug: string;
  basePrice: number;
  compareAtPrice: number | null;
  discountPercent: number;
  primaryImageUrl: string | null;
  primaryImageAlt: string;
  secondaryImageUrl: string | null;
  isNewArrival: boolean;
  isBestSeller: boolean;
  isHotDeal: boolean;
  hotDealEndsAt: string | null;
  inStock: boolean;
  variants: ProductCardVariantDto[];
};

@Injectable()
export class CatalogService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly homeCache: HomeCacheService,
  ) {}

  private computeDiscountPercent(
    basePrice: number,
    compareAtPrice: number | null,
  ): number {
    if (!compareAtPrice || compareAtPrice <= basePrice) return 0;
    return Math.round(((compareAtPrice - basePrice) / compareAtPrice) * 100);
  }

  async hydrateProductCards(
    productRows: Array<{
      id: string;
      name: string;
      slug: string;
      basePrice: number;
      compareAtPrice: number | null;
      isNewArrival: boolean;
      isBestSeller: boolean;
      isHotDeal: boolean;
      hotDealEndsAt: Date | null;
    }>,
  ): Promise<ProductCardDto[]> {
    if (productRows.length === 0) return [];
    const ids = productRows.map((p) => p.id);

    const [imageRows, variantRows] = await Promise.all([
      this.db
        .select({
          productId: productImages.productId,
          url: productImages.url,
          alt: productImages.alt,
          isPrimary: productImages.isPrimary,
          sortOrder: productImages.sortOrder,
        })
        .from(productImages)
        .where(inArray(productImages.productId, ids))
        .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder)),
      this.db
        .select({
          id: productVariants.id,
          productId: productVariants.productId,
          size: productVariants.size,
          colour: productVariants.colour,
          priceOverride: productVariants.priceOverride,
          stockQty: productVariants.stockQty,
        })
        .from(productVariants)
        .where(inArray(productVariants.productId, ids))
        .orderBy(asc(productVariants.size), asc(productVariants.colour)),
    ]);

    const primaryImgMap = new Map<string, { url: string; alt: string }>();
    const secondaryImgMap = new Map<string, string>();
    for (const img of imageRows) {
      const existingPrimary = primaryImgMap.get(img.productId);
      if (!existingPrimary) {
        primaryImgMap.set(img.productId, { url: img.url, alt: img.alt });
      } else if (
        !secondaryImgMap.has(img.productId) &&
        img.url !== existingPrimary.url
      ) {
        secondaryImgMap.set(img.productId, img.url);
      }
    }

    const inStockMap = new Map<string, boolean>();
    const variantsMap = new Map<string, ProductCardVariantDto[]>();
    for (const row of variantRows) {
      const list = variantsMap.get(row.productId) ?? [];
      list.push({
        id: row.id,
        size: row.size,
        colour: row.colour,
        priceOverride: row.priceOverride,
        stockQty: row.stockQty,
      });
      variantsMap.set(row.productId, list);
      if (row.stockQty > 0) {
        inStockMap.set(row.productId, true);
      }
    }

    return productRows.map((p) => {
      const img = primaryImgMap.get(p.id);
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        basePrice: p.basePrice,
        compareAtPrice: p.compareAtPrice,
        discountPercent: this.computeDiscountPercent(
          p.basePrice,
          p.compareAtPrice,
        ),
        primaryImageUrl: img?.url ?? null,
        primaryImageAlt: img?.alt || p.name,
        secondaryImageUrl: secondaryImgMap.get(p.id) ?? null,
        isNewArrival: p.isNewArrival,
        isBestSeller: p.isBestSeller,
        isHotDeal: p.isHotDeal,
        hotDealEndsAt: p.hotDealEndsAt ? p.hotDealEndsAt.toISOString() : null,
        inStock: inStockMap.get(p.id) ?? false,
        variants: variantsMap.get(p.id) ?? [],
      };
    });
  }

  async listPublicCategories() {
    return this.db
      .select({
        id: categories.id,
        name: categories.name,
        slug: categories.slug,
        imageUrl: categories.imageUrl,
        sortOrder: categories.sortOrder,
        parentId: categories.parentId,
      })
      .from(categories)
      .where(and(eq(categories.isActive, true), isNull(categories.deletedAt)))
      .orderBy(asc(categories.sortOrder), asc(categories.name));
  }

  async listPublicProducts(query: PublicProductsQueryDto) {
    const conditions = [
      eq(products.status, 'active'),
      isNull(products.deletedAt),
    ];

    if (query.category) {
      const [cat] = await this.db
        .select({ id: categories.id })
        .from(categories)
        .where(
          and(
            eq(categories.slug, query.category),
            eq(categories.isActive, true),
            isNull(categories.deletedAt),
          ),
        )
        .limit(1);

      if (!cat) {
        return {
          items: [],
          meta: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
        };
      }
      conditions.push(eq(products.categoryId, cat.id));
    }

    if (query.size || query.colour || query.inStock) {
      const variantConds = [eq(productVariants.productId, products.id)];
      if (query.size) {
        variantConds.push(eq(productVariants.size, query.size));
      }
      if (query.colour) {
        variantConds.push(ilike(productVariants.colour, query.colour));
      }
      if (query.inStock) {
        variantConds.push(gt(productVariants.stockQty, 0));
      }
      conditions.push(
        sql`exists (select 1 from ${productVariants} where ${and(...variantConds)})`,
      );
    }

    if (query.q && query.q.length > 0) {
      const term = `%${query.q}%`;
      conditions.push(
        or(
          ilike(products.name, term),
          sql`similarity(${products.name}, ${query.q}) > 0.15`,
        )!,
      );
    }

    const whereClause = and(...conditions);

    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(products)
      .where(whereClause);

    const offset = (query.page - 1) * query.limit;

    let orderByClause = [desc(products.createdAt)];
    if (query.q && query.q.length > 0) {
      orderByClause = [
        desc(sql`similarity(${products.name}, ${query.q})`),
        desc(products.createdAt),
      ];
    } else if (query.sort === 'best_selling') {
      orderByClause = [
        desc(products.isBestSeller),
        desc(
          sql`coalesce((select sum(${orderItems.qty}) from ${orderItems} where ${orderItems.productId} = ${products.id}), 0)`,
        ),
        desc(products.createdAt),
      ];
    } else if (query.sort === 'top_rated') {
      orderByClause = [
        desc(
          sql`coalesce((select avg(${reviews.rating}) from ${reviews} where ${reviews.productId} = ${products.id} and ${reviews.status} = 'approved'), 0)`,
        ),
        desc(products.createdAt),
      ];
    } else if (query.sort === 'biggest_discount') {
      orderByClause = [
        desc(
          sql`case when ${products.compareAtPrice} > ${products.basePrice} then ((${products.compareAtPrice} - ${products.basePrice})::float / ${products.compareAtPrice}) else 0 end`,
        ),
        desc(products.createdAt),
      ];
    }

    const rows = await this.db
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
      .where(whereClause)
      .orderBy(...orderByClause)
      .limit(query.limit)
      .offset(offset);

    const items = await this.hydrateProductCards(rows);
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

  async searchSuggest(query: SearchSuggestQueryDto) {
    const conditions = [
      eq(products.status, 'active'),
      isNull(products.deletedAt),
    ];

    if (query.category) {
      const [cat] = await this.db
        .select({ id: categories.id })
        .from(categories)
        .where(
          and(
            eq(categories.slug, query.category),
            eq(categories.isActive, true),
            isNull(categories.deletedAt),
          ),
        )
        .limit(1);
      if (cat) {
        conditions.push(eq(products.categoryId, cat.id));
      }
    }

    if (query.inStock) {
      conditions.push(
        sql`exists (select 1 from ${productVariants} where ${productVariants.productId} = ${products.id} and ${productVariants.stockQty} > 0)`,
      );
    }

    if (query.q.length > 0) {
      const term = `%${query.q}%`;
      conditions.push(
        or(
          ilike(products.name, term),
          sql`similarity(${products.name}, ${query.q}) > 0.15`,
        )!,
      );
    }

    const orderBy =
      query.q.length > 0
        ? [desc(sql`similarity(${products.name}, ${query.q})`), desc(products.isBestSeller)]
        : [desc(products.isBestSeller), desc(products.createdAt)];

    const rows = await this.db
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
      .where(and(...conditions))
      .orderBy(...orderBy)
      .limit(query.limit);

    const items = await this.hydrateProductCards(rows);
    return {
      items,
      popularQueries: ['Jacket', 'Panjabi', 'Shirt', 'Hoodie', 'Blazer', 'Tee'],
    };
  }

  async getPublicProductBySlug(slug: string) {
    const [product] = await this.db
      .select()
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

    const [[category], images, variants, [ratingRow]] = await Promise.all([
      this.db
        .select({
          id: categories.id,
          name: categories.name,
          slug: categories.slug,
        })
        .from(categories)
        .where(eq(categories.id, product.categoryId))
        .limit(1),
      this.db
        .select({
          id: productImages.id,
          url: productImages.url,
          alt: productImages.alt,
          sortOrder: productImages.sortOrder,
          isPrimary: productImages.isPrimary,
        })
        .from(productImages)
        .where(eq(productImages.productId, product.id))
        .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder)),
      this.db
        .select({
          id: productVariants.id,
          size: productVariants.size,
          colour: productVariants.colour,
          colourHex: productVariants.colourHex,
          sku: productVariants.sku,
          priceOverride: productVariants.priceOverride,
          stockQty: productVariants.stockQty,
          lowStockThreshold: productVariants.lowStockThreshold,
        })
        .from(productVariants)
        .where(eq(productVariants.productId, product.id))
        .orderBy(asc(productVariants.size), asc(productVariants.colour)),
      this.db
        .select({
          average: sql<number>`coalesce(round(avg(${reviews.rating})::numeric, 1)::float, 0)`,
          count: sql<number>`count(*)::int`,
        })
        .from(reviews)
        .where(
          and(
            eq(reviews.productId, product.id),
            eq(reviews.status, 'approved'),
          ),
        ),
    ]);

    return {
      id: product.id,
      name: product.name,
      slug: product.slug,
      description: product.description,
      fabricGsm: product.fabricGsm,
      basePrice: product.basePrice,
      compareAtPrice: product.compareAtPrice,
      discountPercent: this.computeDiscountPercent(
        product.basePrice,
        product.compareAtPrice,
      ),
      isNewArrival: product.isNewArrival,
      isBestSeller: product.isBestSeller,
      isHotDeal: product.isHotDeal,
      hotDealEndsAt: product.hotDealEndsAt
        ? product.hotDealEndsAt.toISOString()
        : null,
      sizeChart: product.sizeChart,
      seoTitle: product.seoTitle,
      seoDescription: product.seoDescription,
      category: category ?? null,
      images,
      variants,
      ratingSummary: {
        average: ratingRow?.average ?? 0,
        count: ratingRow?.count ?? 0,
      },
    };
  }

  // ================= ADMIN CATALOG =================

  async listAdminCategories() {
    return this.db
      .select()
      .from(categories)
      .where(isNull(categories.deletedAt))
      .orderBy(asc(categories.sortOrder), asc(categories.name));
  }

  async createCategory(dto: CreateCategoryDto) {
    const slug = dto.slug ? slugify(dto.slug) : slugify(dto.name);
    if (!slug) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Category slug is required',
        code: 'INVALID_SLUG',
      });
    }

    try {
      const [created] = await this.db
        .insert(categories)
        .values({
          name: dto.name,
          slug,
          imageUrl: dto.imageUrl ?? null,
          sortOrder: dto.sortOrder,
          isActive: dto.isActive,
          parentId: dto.parentId ?? null,
        })
        .returning();
      this.homeCache.invalidate();
      return created;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'A category with this slug already exists',
          code: 'DUPLICATE_SLUG',
        });
      }
      throw error;
    }
  }

  async updateCategory(id: string, dto: UpdateCategoryDto) {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.slug !== undefined) patch.slug = slugify(dto.slug);
    if (dto.imageUrl !== undefined) patch.imageUrl = dto.imageUrl;
    if (dto.sortOrder !== undefined) patch.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) patch.isActive = dto.isActive;
    if (dto.parentId !== undefined) patch.parentId = dto.parentId;

    try {
      const [updated] = await this.db
        .update(categories)
        .set(patch)
        .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
        .returning();

      if (!updated) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Category not found',
          code: 'CATEGORY_NOT_FOUND',
        });
      }
      this.homeCache.invalidate();
      return updated;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'A category with this slug already exists',
          code: 'DUPLICATE_SLUG',
        });
      }
      throw error;
    }
  }

  async deleteCategory(id: string) {
    const [updated] = await this.db
      .update(categories)
      .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
      .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
      .returning({ id: categories.id });

    if (!updated) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Category not found',
        code: 'CATEGORY_NOT_FOUND',
      });
    }
    this.homeCache.invalidate();
    return { deleted: true, id: updated.id };
  }

  async listAdminProducts(query: AdminProductsQueryDto) {
    const conditions = [isNull(products.deletedAt)];
    if (query.status) conditions.push(eq(products.status, query.status));
    if (query.categoryId) {
      conditions.push(eq(products.categoryId, query.categoryId));
    }
    if (query.q) {
      conditions.push(ilike(products.name, `%${query.q}%`));
    }

    const whereClause = and(...conditions);
    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(products)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(products)
      .where(whereClause)
      .orderBy(desc(products.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    return {
      items: rows,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async getAdminProductById(id: string) {
    const [product] = await this.db
      .select()
      .from(products)
      .where(and(eq(products.id, id), isNull(products.deletedAt)))
      .limit(1);

    if (!product) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    const [images, variants] = await Promise.all([
      this.db
        .select()
        .from(productImages)
        .where(eq(productImages.productId, product.id))
        .orderBy(asc(productImages.sortOrder)),
      this.db
        .select()
        .from(productVariants)
        .where(eq(productVariants.productId, product.id))
        .orderBy(asc(productVariants.size), asc(productVariants.colour)),
    ]);

    return { ...product, images, variants };
  }

  async createProduct(dto: CreateProductDto, adminId: string) {
    const slug = dto.slug ? slugify(dto.slug) : slugify(dto.name);
    if (!slug) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Product slug is required',
        code: 'INVALID_SLUG',
      });
    }

    try {
      const created = await this.db.transaction(async (tx) => {
        const [product] = await tx
          .insert(products)
          .values({
            name: dto.name,
            slug,
            categoryId: dto.categoryId,
            description: dto.description,
            fabricGsm: dto.fabricGsm ?? null,
            basePrice: dto.basePrice,
            compareAtPrice: dto.compareAtPrice ?? null,
            status: dto.status,
            isNewArrival: dto.isNewArrival,
            isBestSeller: dto.isBestSeller,
            isHotDeal: dto.isHotDeal,
            hotDealEndsAt: dto.hotDealEndsAt
              ? new Date(dto.hotDealEndsAt)
              : null,
            sizeChart: dto.sizeChart ?? null,
            seoTitle: dto.seoTitle ?? null,
            seoDescription: dto.seoDescription ?? null,
          })
          .returning();

        if (dto.images?.length) {
          await tx.insert(productImages).values(
            dto.images.map((img, idx) => ({
              productId: product.id,
              url: img.url,
              alt: img.alt,
              sortOrder: img.sortOrder ?? idx,
              isPrimary: img.isPrimary,
            })),
          );
        }

        if (dto.variants?.length) {
          for (const v of dto.variants) {
            const [variant] = await tx
              .insert(productVariants)
              .values({
                productId: product.id,
                size: v.size,
                colour: v.colour,
                colourHex: v.colourHex ?? null,
                sku: v.sku,
                priceOverride: v.priceOverride ?? null,
                stockQty: v.stockQty,
                lowStockThreshold: v.lowStockThreshold,
              })
              .returning();

            if (variant.stockQty > 0) {
              await tx.insert(stockMovements).values({
                variantId: variant.id,
                delta: variant.stockQty,
                reason: 'import',
                adminId,
                note: 'Initial variant stock on product creation',
              });
            }
          }
        }

        return product;
      });

      this.homeCache.invalidate();
      return this.getAdminProductById(created.id);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'Duplicate product slug, SKU, or variant combination',
          code: 'CONFLICT',
        });
      }
      throw error;
    }
  }

  async updateProduct(id: string, dto: UpdateProductDto) {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.slug !== undefined) patch.slug = slugify(dto.slug);
    if (dto.categoryId !== undefined) patch.categoryId = dto.categoryId;
    if (dto.description !== undefined) patch.description = dto.description;
    if (dto.fabricGsm !== undefined) patch.fabricGsm = dto.fabricGsm;
    if (dto.basePrice !== undefined) patch.basePrice = dto.basePrice;
    if (dto.compareAtPrice !== undefined) {
      patch.compareAtPrice = dto.compareAtPrice;
    }
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.isNewArrival !== undefined) patch.isNewArrival = dto.isNewArrival;
    if (dto.isBestSeller !== undefined) patch.isBestSeller = dto.isBestSeller;
    if (dto.isHotDeal !== undefined) patch.isHotDeal = dto.isHotDeal;
    if (dto.hotDealEndsAt !== undefined) {
      patch.hotDealEndsAt = dto.hotDealEndsAt
        ? new Date(dto.hotDealEndsAt)
        : null;
    }
    if (dto.sizeChart !== undefined) patch.sizeChart = dto.sizeChart;
    if (dto.seoTitle !== undefined) patch.seoTitle = dto.seoTitle;
    if (dto.seoDescription !== undefined) {
      patch.seoDescription = dto.seoDescription;
    }

    try {
      const [updated] = await this.db
        .update(products)
        .set(patch)
        .where(and(eq(products.id, id), isNull(products.deletedAt)))
        .returning();

      if (!updated) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Product not found',
          code: 'PRODUCT_NOT_FOUND',
        });
      }
      this.homeCache.invalidate();
      return this.getAdminProductById(updated.id);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'A product with this slug already exists',
          code: 'DUPLICATE_SLUG',
        });
      }
      throw error;
    }
  }

  async deleteProduct(id: string) {
    const [updated] = await this.db
      .update(products)
      .set({
        deletedAt: new Date(),
        status: 'archived',
        updatedAt: new Date(),
      })
      .where(and(eq(products.id, id), isNull(products.deletedAt)))
      .returning({ id: products.id });

    if (!updated) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }
    this.homeCache.invalidate();
    return { deleted: true, id: updated.id };
  }

  async replaceProductImages(productId: string, dto: ReplaceProductImagesDto) {
    const [exists] = await this.db
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.id, productId), isNull(products.deletedAt)))
      .limit(1);
    if (!exists) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    await this.db.transaction(async (tx) => {
      await tx
        .delete(productImages)
        .where(eq(productImages.productId, productId));
      if (dto.images.length > 0) {
        await tx.insert(productImages).values(
          dto.images.map((img, idx) => ({
            productId,
            url: img.url,
            alt: img.alt,
            sortOrder: img.sortOrder ?? idx,
            isPrimary: img.isPrimary,
          })),
        );
      }
    });

    this.homeCache.invalidate();
    return this.getAdminProductById(productId);
  }

  async createVariant(
    productId: string,
    dto: CreateVariantDto,
    adminId: string,
  ) {
    const [exists] = await this.db
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.id, productId), isNull(products.deletedAt)))
      .limit(1);
    if (!exists) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    try {
      const variant = await this.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(productVariants)
          .values({
            productId,
            size: dto.size,
            colour: dto.colour,
            colourHex: dto.colourHex ?? null,
            sku: dto.sku,
            priceOverride: dto.priceOverride ?? null,
            stockQty: dto.stockQty,
            lowStockThreshold: dto.lowStockThreshold,
          })
          .returning();

        if (created.stockQty > 0) {
          await tx.insert(stockMovements).values({
            variantId: created.id,
            delta: created.stockQty,
            reason: 'import',
            adminId,
            note: 'Initial variant stock',
          });
        }
        return created;
      });

      this.homeCache.invalidate();
      return variant;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'Duplicate SKU or variant size/colour combination',
          code: 'DUPLICATE_VARIANT',
        });
      }
      throw error;
    }
  }

  async updateVariant(variantId: string, dto: UpdateVariantDto) {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.size !== undefined) patch.size = dto.size;
    if (dto.colour !== undefined) patch.colour = dto.colour;
    if (dto.colourHex !== undefined) patch.colourHex = dto.colourHex;
    if (dto.sku !== undefined) patch.sku = dto.sku;
    if (dto.priceOverride !== undefined) patch.priceOverride = dto.priceOverride;
    if (dto.lowStockThreshold !== undefined) {
      patch.lowStockThreshold = dto.lowStockThreshold;
    }

    try {
      const [updated] = await this.db
        .update(productVariants)
        .set(patch)
        .where(eq(productVariants.id, variantId))
        .returning();

      if (!updated) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Variant not found',
          code: 'VARIANT_NOT_FOUND',
        });
      }
      this.homeCache.invalidate();
      return updated;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'Duplicate SKU or variant size/colour combination',
          code: 'DUPLICATE_VARIANT',
        });
      }
      throw error;
    }
  }

  async listAdminInventory(query: AdminInventoryQueryDto) {
    const conditions = [isNull(products.deletedAt)];
    if (query.lowStock) {
      conditions.push(
        lte(productVariants.stockQty, productVariants.lowStockThreshold),
      );
    }
    if (query.q) {
      const term = `%${query.q}%`;
      conditions.push(
        or(ilike(products.name, term), ilike(productVariants.sku, term))!,
      );
    }

    const whereClause = and(...conditions);

    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(productVariants)
      .innerJoin(products, eq(productVariants.productId, products.id))
      .where(whereClause);

    const items = await this.db
      .select({
        variantId: productVariants.id,
        productId: products.id,
        productName: products.name,
        productSlug: products.slug,
        sku: productVariants.sku,
        size: productVariants.size,
        colour: productVariants.colour,
        stockQty: productVariants.stockQty,
        lowStockThreshold: productVariants.lowStockThreshold,
        updatedAt: productVariants.updatedAt,
      })
      .from(productVariants)
      .innerJoin(products, eq(productVariants.productId, products.id))
      .where(whereClause)
      .orderBy(asc(productVariants.stockQty), asc(products.name))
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

  async adjustInventory(dto: AdjustInventoryDto, adminId: string) {
    const updated = await this.db.transaction(async (tx) => {
      const [variant] = await tx
        .update(productVariants)
        .set({
          stockQty: sql`${productVariants.stockQty} + ${dto.delta}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(productVariants.id, dto.variantId),
            sql`${productVariants.stockQty} + ${dto.delta} >= 0`,
          ),
        )
        .returning();

      if (!variant) {
        const [exists] = await tx
          .select({ id: productVariants.id })
          .from(productVariants)
          .where(eq(productVariants.id, dto.variantId))
          .limit(1);

        if (!exists) {
          throw new NotFoundException({
            statusCode: 404,
            message: 'Variant not found',
            code: 'VARIANT_NOT_FOUND',
          });
        }
        throw new BadRequestException({
          statusCode: 400,
          message: 'Stock cannot go below zero',
          code: 'INSUFFICIENT_STOCK',
        });
      }

      await tx.insert(stockMovements).values({
        variantId: variant.id,
        delta: dto.delta,
        reason: dto.reason,
        adminId,
        note: dto.note ?? null,
      });

      return variant;
    });

    this.homeCache.invalidate();
    return updated;
  }
}
