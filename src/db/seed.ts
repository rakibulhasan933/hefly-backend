/**
 * Hefly Phase 1 Seed Script
 *
 * Seeds:
 * 1. Core defaults (idempotent): owner admin account, default `settings`
 *    (delivery charges ৳60/৳120, COD + bKash Manual, Steadfast default,
 *    order-protection defaults), and locked `homepage_sections` order.
 * 2. Clearly marked removable DEMO catalog data (`seedDemoCatalog()`):
 *    only inserted when SEED_DEMO=true (or --demo flag is passed).
 *    All demo records are prefixed/tagged so they can be cleanly removed
 *    before production launch.
 */

import 'dotenv/config';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { closeDbClient, getDbClient } from './client.js';
import {
  adminUsers,
  banners,
  categories,
  coupons,
  homepageSections,
  productImages,
  products,
  productVariants,
  settings,
  stockMovements,
} from './schema/index.js';

async function seedCoreDefaults() {
  const { db } = getDbClient({
    url: process.env.DIRECT_URL || process.env.DATABASE_URL,
    maxPool: 2,
  });

  // 1. Owner admin account (no hardcoded password in repo)
  const ownerEmail =
    process.env.SEED_OWNER_EMAIL?.trim() || 'owner@hefly.example';
  const ownerName = process.env.SEED_OWNER_NAME?.trim() || 'Hefly Owner';
  const ownerPhone = process.env.SEED_OWNER_PHONE?.trim() || '+8801700000000';

  let ownerPassword = process.env.SEED_OWNER_PASSWORD?.trim();
  let generatedDevPassword = false;
  if (!ownerPassword) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'SEED_OWNER_PASSWORD is required when running seed in production.',
      );
    }
    ownerPassword = crypto.randomBytes(12).toString('base64url');
    generatedDevPassword = true;
  }

  const passwordHash = await bcrypt.hash(ownerPassword, 12);

  await db
    .insert(adminUsers)
    .values({
      name: ownerName,
      email: ownerEmail,
      phone: ownerPhone,
      passwordHash,
      role: 'owner',
      isActive: true,
    })
    .onConflictDoNothing({ target: adminUsers.email });

  if (generatedDevPassword) {
    console.log(
      `[seed] Created/verified dev owner (${ownerEmail}). Generated one-time dev password: ${ownerPassword}`,
    );
  } else {
    console.log(`[seed] Created/verified owner admin (${ownerEmail}).`);
  }

  // 2. Default settings (money stored in integer paisa: ৳60 = 6000, ৳120 = 12000)
  const defaultSettings: Array<{ key: string; value: unknown }> = [
    {
      key: 'delivery_charges',
      value: {
        insideDhakaPaisa: 6000,
        outsideDhakaPaisa: 12000,
        freeDeliveryThresholdPaisa: null,
      },
    },
    {
      key: 'payment_methods',
      value: {
        codEnabled: true,
        bkashManualEnabled: true,
        onlineEnabled: false,
        bkashNumber: '01700-000000 (DEMO)',
        bkashInstructions:
          'Send Money via bKash to the shop number and submit your Transaction ID.',
      },
    },
    {
      key: 'courier',
      value: {
        defaultProvider: 'steadfast',
        steadfastBaseUrl: 'https://portal.packzy.com/api/v1',
      },
    },
    {
      key: 'shop_contact',
      value: {
        brandName: 'HeFly',
        hotline: '+8809612-345678',
        whatsappNumber: '+8801700000000',
        email: 'support@hefly.shop',
        address: 'House 12, Road 11, Banani, Dhaka 1213, Bangladesh',
        businessHours: 'Daily, 10:00 AM – 10:00 PM',
        facebookUrl: 'https://facebook.com/heflybd',
        instagramUrl: 'https://instagram.com/heflybd',
        tiktokUrl: 'https://tiktok.com/@heflybd',
        youtubeUrl: 'https://youtube.com/@heflybd',
        whatsappUrl: 'https://wa.me/8801700000000',
      },
    },
    {
      key: 'inventory',
      value: {
        defaultLowStockThreshold: 5,
      },
    },
    {
      key: 'ai_assistant',
      value: {
        enabled: true,
      },
    },
    {
      key: 'brand',
      value: {
        siteName: 'HeFly',
        siteTagline: 'Everyday Menswear Built Right.',
        headerLogoUrl: null,
        footerLogoUrl: null,
        faviconUrl: null,
        ogImageUrl: null,
        announcementText: '',
      },
    },
    {
      key: 'marketing',
      value: {
        gtmContainerId: '',
        metaPixelId: '',
        metaCapiAccessToken: '',
        metaTestEventCode: '',
        ga4MeasurementId: '',
        googleSiteVerification: '',
        whatsappCloudEnabled: false,
        abandonedCartEnabled: true,
        abandonedCartDelayMinutes: 60,
      },
    },
    {
      key: 'order_protection',
      value: {
        turnstileEnabled: false,
        maxQtyPerVariant: 5,
        maxItemsPerOrder: 10,
        maxOpenPendingPerPhone: 2,
        pendingAutoCancelHours: 24,
        riskReviewThreshold: 50,
        requireAdvanceForFlagged: false,
        rateLimits: {
          ordersPerPhonePerHour: 3,
          ordersPerIpPerHour: 10,
          ordersCooldownSeconds: 30,
        },
      },
    },
  ];

  for (const entry of defaultSettings) {
    await db
      .insert(settings)
      .values({ key: entry.key, value: entry.value })
      .onConflictDoNothing({ target: settings.key });
  }
  console.log(`[seed] Verified ${defaultSettings.length} default settings.`);

  // 3. Default homepage section order (design-system.md §7.3)
  const defaultSections = [
    { key: 'new_arrivals' as const, sortOrder: 1, isActive: true },
    { key: 'categories' as const, sortOrder: 2, isActive: true },
    { key: 'best_sellers' as const, sortOrder: 3, isActive: true },
    { key: 'hot_deals' as const, sortOrder: 4, isActive: true },
    { key: 'trust' as const, sortOrder: 5, isActive: true },
    { key: 'collection_banner' as const, sortOrder: 6, isActive: true },
    { key: 'story' as const, sortOrder: 7, isActive: true },
    { key: 'voices' as const, sortOrder: 8, isActive: true },
    { key: 'gallery' as const, sortOrder: 9, isActive: true },
  ];

  for (const section of defaultSections) {
    await db
      .insert(homepageSections)
      .values({
        key: section.key,
        sortOrder: section.sortOrder,
        isActive: section.isActive,
        config: {},
      })
      .onConflictDoNothing({ target: homepageSections.key });
  }
  console.log('[seed] Verified default homepage_sections order.');
}

/**
 * REMOVABLE DEMO DATA — only runs when `--demo` or `SEED_DEMO=true` is passed.
 * Replace or delete these rows before production launch.
 */
async function seedDemoCatalog() {
  const { db } = getDbClient({
    url: process.env.DIRECT_URL || process.env.DATABASE_URL,
    maxPool: 2,
  });

  const demoCategories = [
    { name: 'Jackets', slug: 'demo-jackets', sortOrder: 1 },
    { name: 'Panjabi', slug: 'demo-panjabi', sortOrder: 2 },
    { name: 'Shirts', slug: 'demo-shirts', sortOrder: 3 },
    { name: 'Hoodies', slug: 'demo-hoodies', sortOrder: 4 },
  ];

  for (const cat of demoCategories) {
    await db
      .insert(categories)
      .values({
        name: cat.name,
        slug: cat.slug,
        sortOrder: cat.sortOrder,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: categories.slug,
        set: {
          isActive: true,
          deletedAt: null,
          updatedAt: new Date(),
        },
      });
  }

  const allCats = await db.select().from(categories);
  const jacketCat = allCats.find((c) => c.slug === 'demo-jackets');
  if (!jacketCat) return;

  const [insertedProduct] = await db
    .insert(products)
    .values({
      name: '[DEMO] Midnight Rider Faux-Leather Jacket',
      slug: 'demo-midnight-rider-jacket',
      categoryId: jacketCat.id,
      description:
        'Demo product for local verification. Remove before production launch.',
      fabricGsm: '380 GSM Faux-Leather',
      basePrice: 499000,
      compareAtPrice: 649000,
      status: 'active',
      isNewArrival: true,
      isBestSeller: true,
      isHotDeal: true,
      sizeChart: [
        { size: 'M', chest: '40"', length: '26"' },
        { size: 'L', chest: '42"', length: '27"' },
        { size: 'XL', chest: '44"', length: '28"' },
      ],
    })
    .onConflictDoNothing({ target: products.slug })
    .returning();

  if (insertedProduct) {
    await db.insert(productImages).values({
      productId: insertedProduct.id,
      url: '/demo/jacket-placeholder.webp',
      alt: 'Demo Midnight Rider Jacket',
      sortOrder: 0,
      isPrimary: true,
    });

    for (const size of ['M', 'L', 'XL']) {
      const [variant] = await db
        .insert(productVariants)
        .values({
          productId: insertedProduct.id,
          size,
          colour: 'Black',
          colourHex: '#000000',
          sku: `DEMO-JKT-BLK-${size}`,
          stockQty: 12,
          lowStockThreshold: 5,
        })
        .onConflictDoNothing({ target: productVariants.sku })
        .returning();

      if (variant) {
        await db.insert(stockMovements).values({
          variantId: variant.id,
          delta: 12,
          reason: 'import',
          note: 'DEMO initial stock seed',
        });
      }
    }
  }

  await db
    .insert(banners)
    .values({
      title: '[DEMO] Wear the Night',
      subtitle: 'Demo winter jacket collection',
      desktopImageUrl: '/demo/banner-desktop.webp',
      mobileImageUrl: '/demo/banner-mobile.webp',
      linkUrl: '/shop?category=demo-jackets',
      ctaLabel: 'SHOP THE JACKET',
      pricePaisa: 499000,
      compareAtPricePaisa: 649000,
      sortOrder: 1,
      isActive: true,
    })
    .onConflictDoNothing();

  await db
    .insert(coupons)
    .values({
      code: 'DEMO10',
      type: 'percent',
      value: 10,
      minSubtotal: 100000,
      maxDiscount: 50000,
      isActive: true,
    })
    .onConflictDoNothing({ target: coupons.code });

  console.log('[seed] Inserted clearly marked [DEMO] catalog/banner/coupon rows.');
}

async function main() {
  try {
    await seedCoreDefaults();
    const shouldSeedDemo =
      process.argv.includes('--demo') || process.env.SEED_DEMO === 'true';
    if (shouldSeedDemo) {
      await seedDemoCatalog();
    } else {
      console.log(
        '[seed] Demo catalog skipped (pass --demo or SEED_DEMO=true to seed demo items).',
      );
    }
  } finally {
    await closeDbClient();
  }
}

await main();
