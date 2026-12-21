/**
 * Hefly Pre-Launch Demo Cleanup Script (`pnpm db:clean-demo`)
 *
 * Removes clearly marked `[DEMO]` catalog/banner/coupon rows inserted by
 * `pnpm db:seed -- --demo` without touching `admin_users`, `settings`, or
 * `homepage_sections`. Safe and idempotent.
 */

import 'dotenv/config';
import { eq, inArray, like, or } from 'drizzle-orm';
import { closeDbClient, getDbClient } from './client.js';
import {
  banners,
  categories,
  coupons,
  orderItems,
  orders,
  products,
  productVariants,
  stockMovements,
} from './schema/index.js';

const DEMO_CATEGORY_SLUGS = [
  'demo-jackets',
  'demo-panjabi',
  'demo-shirts',
  'demo-hoodies',
];

async function cleanDemoData() {
  const { db } = getDbClient({
    url: process.env.DIRECT_URL || process.env.DATABASE_URL,
    maxPool: 2,
  });

  // 1. Remove [DEMO] banners
  const removedBanners = await db
    .delete(banners)
    .where(like(banners.title, '[DEMO]%'))
    .returning({ id: banners.id });
  console.log(`[clean-demo] Removed ${removedBanners.length} [DEMO] banner(s).`);

  // 2. Remove or deactivate DEMO10 coupon
  const [demoCoupon] = await db
    .select()
    .from(coupons)
    .where(eq(coupons.code, 'DEMO10'))
    .limit(1);

  if (demoCoupon) {
    const referencedOrders = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.couponId, demoCoupon.id))
      .limit(1);

    if (referencedOrders.length === 0) {
      await db.delete(coupons).where(eq(coupons.id, demoCoupon.id));
      console.log('[clean-demo] Removed DEMO10 coupon.');
    } else {
      await db
        .update(coupons)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(coupons.id, demoCoupon.id));
      console.log(
        '[clean-demo] Deactivated DEMO10 coupon (kept for order history FK).',
      );
    }
  }

  // 3. Remove [DEMO] products (or archive if referenced by historical orders)
  const demoProducts = await db
    .select()
    .from(products)
    .where(
      or(
        eq(products.slug, 'demo-midnight-rider-jacket'),
        like(products.name, '[DEMO]%'),
      ),
    );

  for (const prod of demoProducts) {
    const hasOrders = await db
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(eq(orderItems.productId, prod.id))
      .limit(1);

    if (hasOrders.length === 0) {
      const variants = await db
        .select({ id: productVariants.id })
        .from(productVariants)
        .where(eq(productVariants.productId, prod.id));
      const variantIds = variants.map((v) => v.id);
      if (variantIds.length > 0) {
        await db
          .delete(stockMovements)
          .where(inArray(stockMovements.variantId, variantIds));
      }
      await db.delete(products).where(eq(products.id, prod.id));
      console.log(`[clean-demo] Removed [DEMO] product "${prod.slug}".`);
    } else {
      await db
        .update(products)
        .set({
          status: 'archived',
          deletedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(products.id, prod.id));
      console.log(
        `[clean-demo] Archived [DEMO] product "${prod.slug}" (referenced by orders).`,
      );
    }
  }

  // 4. Remove unreferenced demo-* categories
  const demoCats = await db
    .select()
    .from(categories)
    .where(inArray(categories.slug, DEMO_CATEGORY_SLUGS));

  let removedCatCount = 0;
  for (const cat of demoCats) {
    const referencingProducts = await db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.categoryId, cat.id))
      .limit(1);
    if (referencingProducts.length === 0) {
      await db.delete(categories).where(eq(categories.id, cat.id));
      removedCatCount += 1;
    } else {
      await db
        .update(categories)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(categories.id, cat.id));
      console.log(
        `[clean-demo] Deactivated demo category "${cat.slug}" (products still reference it).`,
      );
    }
  }
  console.log(`[clean-demo] Removed ${removedCatCount} demo category row(s).`);
}

async function main() {
  try {
    await cleanDemoData();
    console.log('[clean-demo] Completed cleanly without touching owner/settings.');
  } finally {
    await closeDbClient();
  }
}

await main();
