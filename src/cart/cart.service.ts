import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { AbuseService } from '../abuse/abuse.service.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  cartItems,
  carts,
  productImages,
  products,
  productVariants,
} from '../db/schema/index.js';
import type {
  AddCartItemDto,
  MergeCartDto,
  UpdateCartItemDto,
} from './cart.schemas.js';

@Injectable()
export class CartService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly abuseService: AbuseService,
  ) {}

  private async getOrCreateCustomerCart(customerId: string) {
    const [existing] = await this.db
      .select()
      .from(carts)
      .where(eq(carts.customerId, customerId))
      .limit(1);

    if (existing) return existing;

    const [created] = await this.db
      .insert(carts)
      .values({ customerId })
      .returning();
    return created;
  }

  async getCustomerCart(customerId: string) {
    const cart = await this.getOrCreateCustomerCart(customerId);
    const rows = await this.db
      .select({
        itemId: cartItems.id,
        variantId: productVariants.id,
        qty: cartItems.qty,
        priceSnapshot: cartItems.priceSnapshot,
        size: productVariants.size,
        colour: productVariants.colour,
        sku: productVariants.sku,
        stockQty: productVariants.stockQty,
        priceOverride: productVariants.priceOverride,
        productId: products.id,
        productName: products.name,
        productSlug: products.slug,
        basePrice: products.basePrice,
        productStatus: products.status,
        productDeletedAt: products.deletedAt,
      })
      .from(cartItems)
      .innerJoin(productVariants, eq(cartItems.variantId, productVariants.id))
      .innerJoin(products, eq(productVariants.productId, products.id))
      .where(eq(cartItems.cartId, cart.id))
      .orderBy(asc(cartItems.createdAt));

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

    let subtotal = 0;
    const items = rows
      .filter((r) => r.productStatus === 'active' && !r.productDeletedAt)
      .map((r) => {
        const unitPrice = r.priceOverride ?? r.basePrice;
        const lineTotal = unitPrice * r.qty;
        subtotal += lineTotal;
        return {
          id: r.itemId,
          variantId: r.variantId,
          productId: r.productId,
          productName: r.productName,
          productSlug: r.productSlug,
          size: r.size,
          colour: r.colour,
          sku: r.sku,
          unitPrice,
          qty: r.qty,
          stockQty: r.stockQty,
          lineTotal,
          imageUrl: imageMap.get(r.productId) ?? null,
        };
      });

    return {
      id: cart.id,
      items,
      subtotal,
      totalItems: items.reduce((acc, i) => acc + i.qty, 0),
    };
  }

  async addItem(customerId: string, dto: AddCartItemDto) {
    const protection = await this.abuseService.getOrderProtectionConfig();
    const [variant] = await this.db
      .select({
        id: productVariants.id,
        stockQty: productVariants.stockQty,
        priceOverride: productVariants.priceOverride,
        basePrice: products.basePrice,
        status: products.status,
        deletedAt: products.deletedAt,
      })
      .from(productVariants)
      .innerJoin(products, eq(productVariants.productId, products.id))
      .where(eq(productVariants.id, dto.variantId))
      .limit(1);

    if (!variant || variant.status !== 'active' || variant.deletedAt) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product variant not found',
        code: 'VARIANT_NOT_FOUND',
      });
    }

    const cart = await this.getOrCreateCustomerCart(customerId);
    const [existingItem] = await this.db
      .select()
      .from(cartItems)
      .where(
        and(
          eq(cartItems.cartId, cart.id),
          eq(cartItems.variantId, dto.variantId),
        ),
      )
      .limit(1);

    const nextQty = (existingItem?.qty ?? 0) + dto.qty;
    if (nextQty > protection.maxQtyPerVariant) {
      throw new BadRequestException({
        statusCode: 400,
        message: `Maximum ${protection.maxQtyPerVariant} units allowed per item.`,
        code: 'MAX_QTY_EXCEEDED',
      });
    }
    if (nextQty > variant.stockQty) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Requested quantity exceeds available stock.',
        code: 'INSUFFICIENT_STOCK',
      });
    }

    const unitPrice = variant.priceOverride ?? variant.basePrice;
    if (existingItem) {
      await this.db
        .update(cartItems)
        .set({
          qty: nextQty,
          priceSnapshot: unitPrice,
          updatedAt: new Date(),
        })
        .where(eq(cartItems.id, existingItem.id));
    } else {
      await this.db.insert(cartItems).values({
        cartId: cart.id,
        variantId: dto.variantId,
        qty: nextQty,
        priceSnapshot: unitPrice,
      });
    }

    return this.getCustomerCart(customerId);
  }

  async updateItem(
    customerId: string,
    variantId: string,
    dto: UpdateCartItemDto,
  ) {
    const cart = await this.getOrCreateCustomerCart(customerId);

    if (dto.qty === 0) {
      await this.db
        .delete(cartItems)
        .where(
          and(
            eq(cartItems.cartId, cart.id),
            eq(cartItems.variantId, variantId),
          ),
        );
      return this.getCustomerCart(customerId);
    }

    const protection = await this.abuseService.getOrderProtectionConfig();
    if (dto.qty > protection.maxQtyPerVariant) {
      throw new BadRequestException({
        statusCode: 400,
        message: `Maximum ${protection.maxQtyPerVariant} units allowed per item.`,
        code: 'MAX_QTY_EXCEEDED',
      });
    }

    const [variant] = await this.db
      .select({
        stockQty: productVariants.stockQty,
        priceOverride: productVariants.priceOverride,
        basePrice: products.basePrice,
      })
      .from(productVariants)
      .innerJoin(products, eq(productVariants.productId, products.id))
      .where(
        and(
          eq(productVariants.id, variantId),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
        ),
      )
      .limit(1);

    if (!variant) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product variant not found',
        code: 'VARIANT_NOT_FOUND',
      });
    }
    if (dto.qty > variant.stockQty) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Requested quantity exceeds available stock.',
        code: 'INSUFFICIENT_STOCK',
      });
    }

    await this.db
      .update(cartItems)
      .set({
        qty: dto.qty,
        priceSnapshot: variant.priceOverride ?? variant.basePrice,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(cartItems.cartId, cart.id),
          eq(cartItems.variantId, variantId),
        ),
      );

    return this.getCustomerCart(customerId);
  }

  async removeItem(customerId: string, variantId: string) {
    const cart = await this.getOrCreateCustomerCart(customerId);
    await this.db
      .delete(cartItems)
      .where(
        and(eq(cartItems.cartId, cart.id), eq(cartItems.variantId, variantId)),
      );
    return this.getCustomerCart(customerId);
  }

  async clearCart(customerId: string) {
    const cart = await this.getOrCreateCustomerCart(customerId);
    await this.db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    return this.getCustomerCart(customerId);
  }

  async mergeGuestCart(customerId: string, dto: MergeCartDto) {
    const protection = await this.abuseService.getOrderProtectionConfig();
    const cart = await this.getOrCreateCustomerCart(customerId);

    if (dto.campaignSource) {
      await this.db
        .update(carts)
        .set({
          campaignSource: dto.campaignSource,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
    }

    for (const incoming of dto.items) {
      const [variant] = await this.db
        .select({
          id: productVariants.id,
          stockQty: productVariants.stockQty,
          priceOverride: productVariants.priceOverride,
          basePrice: products.basePrice,
        })
        .from(productVariants)
        .innerJoin(products, eq(productVariants.productId, products.id))
        .where(
          and(
            eq(productVariants.id, incoming.variantId),
            eq(products.status, 'active'),
            isNull(products.deletedAt),
          ),
        )
        .limit(1);

      if (!variant || variant.stockQty <= 0) continue;

      const [existing] = await this.db
        .select()
        .from(cartItems)
        .where(
          and(
            eq(cartItems.cartId, cart.id),
            eq(cartItems.variantId, incoming.variantId),
          ),
        )
        .limit(1);

      const mergedQty = Math.min(
        (existing?.qty ?? 0) + incoming.qty,
        variant.stockQty,
        protection.maxQtyPerVariant,
      );
      if (mergedQty <= 0) continue;

      const unitPrice = variant.priceOverride ?? variant.basePrice;
      if (existing) {
        await this.db
          .update(cartItems)
          .set({
            qty: mergedQty,
            priceSnapshot: unitPrice,
            updatedAt: new Date(),
          })
          .where(eq(cartItems.id, existing.id));
      } else {
        await this.db.insert(cartItems).values({
          cartId: cart.id,
          variantId: incoming.variantId,
          qty: mergedQty,
          priceSnapshot: unitPrice,
        });
      }
    }

    return this.getCustomerCart(customerId);
  }
}
