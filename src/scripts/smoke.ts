/**
 * Hefly Phase 1 End-to-End Smoke Verification (`pnpm smoke`)
 *
 * Exercises live HTTP routes against the real configured PostgreSQL database,
 * prints PASS/FAIL per item, and cleans up all synthetic test rows in `finally`.
 */
import 'dotenv/config';
process.env.CRON_SECRET ||= 'smoke-cron-secret-test';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { eq, inArray } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { AppModule } from '../app.module.js';
import { closeCachedHandler } from '../vercel.js';
import { sha256Hex, signCheckoutToken } from '../common/utils/security.js';
import { closeDbClient, getDbClient } from '../db/client.js';
import {
  adminUsers,
  blocklist,
  campaignEvents,
  carts,
  coupons,
  customers,
  emailVerificationTokens,
  homepageSections,
  notificationLog,
  orders,
  productVariants,
  reviews,
  settings,
  stockMovements,
} from '../db/schema/index.js';

type SmokeResult = { name: string; pass: boolean; detail?: string };

async function main() {
  const results: SmokeResult[] = [];
  const check = (name: string, pass: boolean, detail?: string) => {
    results.push({ name, pass, detail });
    const tag = pass ? 'PASS' : 'FAIL';
    console.log(`${tag} | ${name}${detail ? ` (${detail})` : ''}`);
  };

  const { db } = getDbClient({ maxPool: 5 });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn'],
  });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer() as Server;
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 3095;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const proxySecret = process.env.SHOP_PROXY_SHARED_SECRET || '';
  const formSecret =
    process.env.FORM_TOKEN_SECRET || 'dev-ephemeral-form-token-secret';

  const runSuffix = crypto.randomBytes(4).toString('hex');
  const testCustomerEmail = `smoke-${runSuffix}@hefly.example`;
  const testPhone1 = `01799${String(Math.floor(100000 + Math.random() * 899999))}`;
  const testPhone2 = `01899${String(Math.floor(100000 + Math.random() * 899999))}`;
  const testPhoneBkashDup = `01699${String(Math.floor(100000 + Math.random() * 899999))}`;
  const testPhoneBlocked = `01999${String(Math.floor(100000 + Math.random() * 899999))}`;
  const testPhoneGuest = `01399${String(Math.floor(100000 + Math.random() * 899999))}`;
  const testCouponCode = `SMOKE${runSuffix.toUpperCase()}`;

  const createdOrderIds: string[] = [];
  const createdOrderNumbers: string[] = [];
  let createdCustomerId: string | null = null;
  let createdSmokeAdminId: string | null = null;
  let createdCouponId: string | null = null;
  let createdReviewId: string | null = null;
  let createdBlocklistId: string | null = null;
  let targetVariantId: string | null = null;
  let initialVariantStock = 0;
  let originalMarketingRow: unknown = null;
  let originalPaymentMethodsRow: unknown = null;
  let originalShopContactRow: unknown = null;
  let originalTrustSection: typeof homepageSections.$inferSelect | null = null;
  const createdCartIds: string[] = [];
  const createdEventIds: string[] = [];
  const createdNotifRecipients: string[] = [];

  const apiFetch = async (
    path: string,
    init?: RequestInit & { clientIp?: string; token?: string },
  ) => {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    if (init?.token) {
      headers.set('authorization', `Bearer ${init.token}`);
    }
    if (proxySecret && init?.clientIp) {
      headers.set('x-hefly-proxy-secret', proxySecret);
      headers.set('x-hefly-client-ip', init.clientIp);
    }
    return fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(20_000),
    });
  };

  try {
    // 1. Health & Readiness
    const healthRes = await apiFetch('/health');
    check('API health liveness', healthRes.status === 200);

    const readyRes = await apiFetch('/health/ready');
    const readyBody = (await readyRes.json()) as { database?: string };
    check(
      'API readiness (Postgres)',
      readyRes.status === 200 && readyBody.database === 'up',
    );

    // 2. Public settings + Content + Catalog
    const settingsRes = await apiFetch('/settings/public');
    const settingsBody = (await settingsRes.json()) as {
      deliveryCharges?: { insideDhakaPaisa?: number; outsideDhakaPaisa?: number };
    };
    check(
      'Public settings (৳60 / ৳120)',
      settingsRes.status === 200 &&
        settingsBody.deliveryCharges?.insideDhakaPaisa === 6000 &&
        settingsBody.deliveryCharges?.outsideDhakaPaisa === 12000,
    );

    const homeRes = await apiFetch('/content/home');
    check('Home content', homeRes.status === 200);

    const productsRes = await apiFetch('/products?sort=newest');
    const productsBody = (await productsRes.json()) as {
      items: Array<{ slug: string }>;
    };
    const firstSlug = productsBody.items[0]?.slug;
    check(
      'Catalog products list',
      productsRes.status === 200 && Boolean(firstSlug),
      `slug=${firstSlug}`,
    );

    const badSortRes = await apiFetch('/products?sort=price');
    check('Rejects price sort (400)', badSortRes.status === 400);

    if (!firstSlug) {
      throw new Error('No active seeded product found for smoke checkout');
    }

    const detailRes = await apiFetch(`/products/${firstSlug}`);
    const detailBody = (await detailRes.json()) as {
      variants: Array<{ id: string; stockQty: number }>;
    };
    const usableVariant =
      detailBody.variants.find((v) => v.stockQty >= 8) ??
      detailBody.variants.find((v) => v.stockQty >= 6);
    if (!usableVariant) {
      throw new Error('No variant with >= 6 stock found for smoke test');
    }
    targetVariantId = usableVariant.id;
    initialVariantStock = usableVariant.stockQty;
    check('Product detail & variants', detailRes.status === 200);

    // 3. Admin Auth
    let adminEmail = process.env.SEED_OWNER_EMAIL?.trim();
    let adminPassword = process.env.SEED_OWNER_PASSWORD?.trim();
    if (!adminEmail || !adminPassword) {
      adminEmail = `smoke-owner-${runSuffix}@hefly.example`;
      adminPassword = `SmokeOwner!${runSuffix}99`;
      const hash = await bcrypt.hash(adminPassword, 10);
      const [insertedAdmin] = await db
        .insert(adminUsers)
        .values({
          name: 'Smoke Owner',
          email: adminEmail,
          phone: `+88017${String(Math.floor(10000000 + Math.random() * 89999999))}`,
          passwordHash: hash,
          role: 'owner',
          isActive: true,
        })
        .returning({ id: adminUsers.id });
      createdSmokeAdminId = insertedAdmin?.id ?? null;
    }
    const adminLoginRes = await apiFetch('/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: adminEmail, password: adminPassword }),
      clientIp: '198.51.100.1',
    });
    const adminLoginBody = (await adminLoginRes.json()) as {
      accessToken: string;
    };
    const adminToken = adminLoginBody.accessToken;
    check(
      'Admin login',
      adminLoginRes.status === 200 && Boolean(adminToken),
    );

    // 4. Customer Auth: Register -> Verify -> Login -> Refresh
    const regRes = await apiFetch('/auth/register', {
      method: 'POST',
      clientIp: '198.51.100.2',
      body: JSON.stringify({
        name: 'Smoke Tester',
        email: testCustomerEmail,
        password: 'SmokePassword123!',
      }),
    });
    check('Customer register', regRes.status === 200);

    const [custRow] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.email, testCustomerEmail))
      .limit(1);
    createdCustomerId = custRow?.id ?? null;

    // Issue a known single-use verification token for smoke verification
    const rawVerifyToken = crypto.randomBytes(24).toString('base64url');
    if (createdCustomerId) {
      await db.insert(emailVerificationTokens).values({
        customerId: createdCustomerId,
        tokenHash: sha256Hex(rawVerifyToken),
        expiresAt: new Date(Date.now() + 3600_000),
      });
    }

    const verifyRes = await apiFetch('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token: rawVerifyToken }),
    });
    check('Customer verify email', verifyRes.status === 200);

    const custLoginRes = await apiFetch('/auth/login', {
      method: 'POST',
      clientIp: '198.51.100.2',
      body: JSON.stringify({
        email: testCustomerEmail,
        password: 'SmokePassword123!',
      }),
    });
    const custLoginBody = (await custLoginRes.json()) as {
      accessToken: string;
      refreshToken: string;
    };
    const customerToken = custLoginBody.accessToken;
    check(
      'Customer login',
      custLoginRes.status === 200 && Boolean(customerToken),
    );

    const custRefreshRes = await apiFetch('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: custLoginBody.refreshToken }),
    });
    check('Customer refresh token rotation', custRefreshRes.status === 200);

    // 5. Coupon create & validate
    const couponCreateRes = await apiFetch('/admin/coupons', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        code: testCouponCode,
        type: 'fixed',
        value: 5000,
        minSubtotal: 10000,
        usageLimit: 10,
      }),
    });
    const couponCreateBody = (await couponCreateRes.json()) as { id: string };
    createdCouponId = couponCreateBody.id;

    const couponValRes = await apiFetch('/coupons/validate', {
      method: 'POST',
      clientIp: '198.51.100.3',
      body: JSON.stringify({
        code: testCouponCode,
        subtotalPaisa: 499000,
        deliveryZone: 'inside_dhaka',
      }),
    });
    const couponValBody = (await couponValRes.json()) as {
      discountTotalPaisa?: number;
    };
    check(
      'Coupon validate',
      couponValRes.status === 200 && couponValBody.discountTotalPaisa === 5000,
    );

    // 6. §13.5 Guest checkout + 5-layer anti-bot checks + signed order receipt
    const freshCheckoutToken = () =>
      signCheckoutToken(formSecret, Date.now() - 5000);

    const tokenIssueRes = await apiFetch('/abuse/checkout-token', {
      clientIp: '198.51.100.19',
    });
    const tokenIssueBody = (await tokenIssueRes.json()) as {
      formToken?: string;
    };
    check(
      'GET /abuse/checkout-token returns signed 3-part token',
      tokenIssueRes.status === 200 &&
        Boolean(tokenIssueBody.formToken) &&
        tokenIssueBody.formToken!.split('.').length === 3,
    );

    const guestConsumedToken = freshCheckoutToken();
    const guestIdemKey = `smoke-guest-${runSuffix}`;
    const guestOrderRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.20',
      headers: { 'Idempotency-Key': guestIdemKey },
      body: JSON.stringify({
        recipientName: 'Guest COD Buyer',
        phone: testPhoneGuest,
        addressLine: 'House 10 Road 4 Dhanmondi',
        area: 'Dhanmondi',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: guestConsumedToken,
      }),
    });
    const guestOrderBody = (await guestOrderRes.json()) as {
      id?: string;
      orderNumber?: string;
      receiptToken?: string;
    };
    if (guestOrderBody.id) createdOrderIds.push(guestOrderBody.id);
    if (guestOrderBody.orderNumber) {
      createdOrderNumbers.push(guestOrderBody.orderNumber);
      createdEventIds.push(guestOrderBody.orderNumber);
    }
    check(
      'Guest POST /orders succeeds (201) + signed receiptToken',
      guestOrderRes.status === 201 &&
        Boolean(guestOrderBody.orderNumber) &&
        Boolean(guestOrderBody.receiptToken),
    );

    const receiptOkRes = await apiFetch(
      `/orders/receipt?order=${encodeURIComponent(guestOrderBody.orderNumber ?? '')}&receipt=${encodeURIComponent(guestOrderBody.receiptToken ?? '')}`,
    );
    const receiptBadRes = await apiFetch(
      `/orders/receipt?order=${encodeURIComponent(guestOrderBody.orderNumber ?? '')}&receipt=tampered.token`,
    );
    check(
      'Signed order receipt GET /orders/receipt (200 valid, 401 tampered)',
      receiptOkRes.status === 200 && receiptBadRes.status === 401,
    );

    const idemReplayRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.20',
      headers: { 'Idempotency-Key': guestIdemKey },
      body: JSON.stringify({
        recipientName: 'Guest COD Buyer',
        phone: testPhoneGuest,
        addressLine: 'House 10 Road 4 Dhanmondi',
        area: 'Dhanmondi',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: guestConsumedToken,
      }),
    });
    const idemReplayBody = (await idemReplayRes.json()) as { id?: string };
    check(
      'Idempotency-Key returns same order without duplicate creation',
      (idemReplayRes.status === 200 || idemReplayRes.status === 201) &&
        idemReplayBody.id === guestOrderBody.id,
    );

    const dupCooldownRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.21',
      headers: { 'Idempotency-Key': `smoke-dupcd-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Guest COD Buyer',
        phone: testPhoneGuest,
        addressLine: 'House 10 Road 4 Dhanmondi',
        area: 'Dhanmondi',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    check(
      'Abuse: 5-min duplicate phone + total cooldown rejected (409)',
      dupCooldownRes.status === 409,
    );

    // 6b. Streamlined 4-field guest checkout (recipientName, phone, addressLine, city) + Manual Courier assignment
    const testPhoneFourField = `01499${String(Math.floor(100000 + Math.random() * 899999))}`;
    const fourFieldRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.26',
      headers: { 'Idempotency-Key': `smoke-4field-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Streamlined Guest',
        phone: testPhoneFourField,
        addressLine: 'House 22 CDA Avenue GEC Circle',
        city: 'Chattogram',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    const fourFieldBody = (await fourFieldRes.json()) as {
      id?: string;
      orderNumber?: string;
      deliveryZone?: string;
      deliveryCharge?: number;
      receiptToken?: string;
    };
    if (fourFieldBody.id) createdOrderIds.push(fourFieldBody.id);
    if (fourFieldBody.orderNumber) {
      createdOrderNumbers.push(fourFieldBody.orderNumber);
      createdEventIds.push(fourFieldBody.orderNumber);
    }
    check(
      '4-field guest checkout auto-calculates outside_dhaka (৳120)',
      fourFieldRes.status === 201 &&
        fourFieldBody.deliveryZone === 'outside_dhaka' &&
        fourFieldBody.deliveryCharge === 12000,
    );

    const manualCourierRes = await apiFetch(
      `/admin/orders/${fourFieldBody.id}/courier`,
      {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          courierProvider: 'pathao',
          trackingCode: `PATHAO-${runSuffix.toUpperCase()}`,
          note: 'Picked up from studio',
          markAsShipped: true,
        }),
      },
    );
    const manualCourierBody = (await manualCourierRes.json()) as {
      status?: string;
      courierName?: string;
      courierMode?: string;
      courierTrackingCode?: string;
    };
    const trackManualRes = await apiFetch(
      `/orders/track?orderNumber=${fourFieldBody.orderNumber}&phone=${testPhoneFourField}`,
      { clientIp: '198.51.100.27' },
    );
    const trackManualBody = (await trackManualRes.json()) as {
      courierName?: string;
      courierTrackingCode?: string;
    };
    check(
      'Manual courier assignment (Pathao) + exposed on /orders/track',
      manualCourierRes.status === 200 &&
        manualCourierBody.status === 'shipped' &&
        manualCourierBody.courierName === 'Pathao' &&
        manualCourierBody.courierMode === 'manual' &&
        trackManualRes.status === 200 &&
        trackManualBody.courierName === 'Pathao' &&
        trackManualBody.courierTrackingCode === `PATHAO-${runSuffix.toUpperCase()}`,
    );

    // 6c. Social & Contact settings persistence
    const [existingContactSetting] = await db
      .select()
      .from(settings)
      .where(eq(settings.key, 'shop_contact'))
      .limit(1);
    originalShopContactRow = existingContactSetting?.value ?? null;
    const contactSaveRes = await apiFetch('/admin/settings', {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        shop_contact: {
          brandName: 'HeFly',
          hotline: '+8809612-345678',
          whatsappNumber: '+8801700000000',
          email: 'support@hefly.shop',
          address: 'Banani, Dhaka',
          businessHours: 'Daily, 10am-10pm',
          facebookUrl: 'https://facebook.com/heflybd',
          instagramUrl: 'https://instagram.com/heflybd',
          tiktokUrl: 'https://tiktok.com/@heflybd',
          youtubeUrl: 'https://youtube.com/@heflybd',
          whatsappUrl: 'https://wa.me/8801700000000',
        },
      }),
    });
    const pubContactRes = await apiFetch('/settings/public');
    const pubContactBody = (await pubContactRes.json()) as {
      shopContact?: { facebookUrl?: string; businessHours?: string };
    };
    check(
      'Store & social contact settings save & expose publicly',
      contactSaveRes.status === 200 &&
        pubContactRes.status === 200 &&
        pubContactBody.shopContact?.facebookUrl === 'https://facebook.com/heflybd' &&
        pubContactBody.shopContact?.businessHours === 'Daily, 10am-10pm',
    );

    const [badMapJsRes, badMapDomainRes, goodMapRes] = await Promise.all([
      apiFetch('/admin/settings', {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          shop_contact: {
            brandName: 'HeFly',
            hotline: '+8809612-345678',
            whatsappNumber: '+8801700000000',
            email: 'support@hefly.shop',
            address: 'Banani, Dhaka',
            mapEnabled: true,
            mapEmbedUrl: 'javascript:alert(1)',
          },
        }),
      }),
      apiFetch('/admin/settings', {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          shop_contact: {
            brandName: 'HeFly',
            hotline: '+8809612-345678',
            whatsappNumber: '+8801700000000',
            email: 'support@hefly.shop',
            address: 'Banani, Dhaka',
            mapEnabled: true,
            mapEmbedUrl: 'https://evil.example.com/maps/embed',
          },
        }),
      }),
      apiFetch('/admin/settings', {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          shop_contact: {
            brandName: 'HeFly',
            hotline: '+8809612-345678',
            whatsappNumber: '+8801700000000',
            email: 'support@hefly.shop',
            address: 'Banani, Dhaka',
            mapEnabled: true,
            mapTitle: 'Visit HeFly Dhaka',
            mapAddressLabel: 'Banani Road 11, Dhaka',
            mapEmbedUrl:
              '<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3650!2d90.4!3d23.79" width="600" height="450"></iframe>',
            mapDirectionsUrl: 'https://maps.google.com/?q=Banani+Dhaka',
          },
        }),
      }),
    ]);
    const pubMapRes = await apiFetch('/settings/public');
    const pubMapBody = (await pubMapRes.json()) as {
      shopContact?: {
        mapEnabled?: boolean;
        mapEmbedUrl?: string | null;
        mapDirectionsUrl?: string | null;
      };
    };
    check(
      'Google Maps embed sanitization (rejects non-Google/JS 400, extracts iframe 200)',
      badMapJsRes.status === 400 &&
        badMapDomainRes.status === 400 &&
        goodMapRes.status === 200 &&
        pubMapBody.shopContact?.mapEnabled === true &&
        pubMapBody.shopContact?.mapEmbedUrl ===
          'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3650!2d90.4!3d23.79' &&
        pubMapBody.shopContact?.mapDirectionsUrl ===
          'https://maps.google.com/?q=Banani+Dhaka',
    );

    const honeypotRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.22',
      headers: { 'Idempotency-Key': `smoke-hp-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Honeypot Bot',
        phone: testPhone1,
        addressLine: 'House 10 Road 4 Dhanmondi',
        area: 'Dhanmondi',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        companyWebsite: 'http://spam.example',
        formToken: freshCheckoutToken(),
      }),
    });
    check('Abuse: honeypot companyWebsite rejected (400)', honeypotRes.status === 400);

    const badPhoneRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.23',
      headers: { 'Idempotency-Key': `smoke-badph-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Bad Phone Buyer',
        phone: '01234567890',
        addressLine: 'House 10 Road 4 Dhanmondi',
        area: 'Dhanmondi',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    check('Abuse: invalid BD phone rejected (400)', badPhoneRes.status === 400);

    const fastFormToken = signCheckoutToken(formSecret, Date.now() - 300);
    const fastRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.24',
      headers: { 'Idempotency-Key': `smoke-fast-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Fast Bot',
        phone: testPhone1,
        addressLine: 'House 10 Road 4 Dhanmondi',
        area: 'Dhanmondi',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: fastFormToken,
      }),
    });
    check('Abuse: <2s formToken rejected (400)', fastRes.status === 400);

    const replayNonceRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.25',
      headers: { 'Idempotency-Key': `smoke-replay-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Replay Bot',
        phone: testPhone1,
        addressLine: 'House 10 Road 4 Dhanmondi',
        area: 'Dhanmondi',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: guestConsumedToken,
      }),
    });
    check('Abuse: replayed formToken nonce rejected (400)', replayNonceRes.status === 400);

    // 7. Blocklist enforcement
    const blkCreateRes = await apiFetch('/admin/blocklist', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        type: 'phone',
        value: testPhoneBlocked,
        reason: 'Smoke test block',
      }),
    });
    const blkBody = (await blkCreateRes.json()) as { id: string };
    createdBlocklistId = blkBody.id;

    const blockedOrderRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.5',
      headers: { 'Idempotency-Key': `smoke-blk-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Blocked Buyer',
        phone: testPhoneBlocked,
        addressLine: 'House 12 Road 5 Banani',
        area: 'Banani',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    const blockedBody = (await blockedOrderRes.json()) as { message?: string };
    check(
      'Abuse: blocked phone generic rejection',
      blockedOrderRes.status === 403 &&
        Boolean(blockedBody.message?.includes("couldn't place this order online")),
    );

    // 8. Checkout (COD + Coupon) -> Stock Decrement -> Admin confirm -> Courier book -> Track
    const order1Res = await apiFetch('/orders', {
      method: 'POST',
      token: customerToken,
      clientIp: '198.51.100.10',
      headers: { 'Idempotency-Key': `smoke-ord1-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Smoke Buyer One',
        phone: testPhone1,
        email: testCustomerEmail,
        addressLine: 'House 14 Road 7 Uttara Sector 11',
        area: 'Uttara',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        couponCode: testCouponCode,
        items: [{ variantId: targetVariantId, qty: 1 }],
        campaignSource: { utmSource: 'facebook', fbclid: 'smoke-fbclid' },
        formToken: freshCheckoutToken(),
      }),
    });
    const order1Body = (await order1Res.json()) as {
      id: string;
      orderNumber: string;
      discountTotal: number;
    };
    if (order1Body.id) createdOrderIds.push(order1Body.id);
    if (order1Body.orderNumber) createdOrderNumbers.push(order1Body.orderNumber);

    const [afterOrd1Variant] = await db
      .select({ stockQty: productVariants.stockQty })
      .from(productVariants)
      .where(eq(productVariants.id, targetVariantId));
    const [couponAfterOrd1] = await db
      .select({ usedCount: coupons.usedCount })
      .from(coupons)
      .where(eq(coupons.id, createdCouponId));
    check(
      'Checkout COD + coupon + stock decrement',
      order1Res.status === 201 &&
        order1Body.discountTotal === 5000 &&
        afterOrd1Variant?.stockQty === initialVariantStock - 3 &&
        couponAfterOrd1?.usedCount === 1,
    );

    // Confirm call -> Confirm -> Book courier (mock mode)
    const callRes = await apiFetch(
      `/admin/orders/${order1Body.id}/confirm-call`,
      {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          note: 'Confirmed with customer on phone',
          confirmOrder: true,
        }),
      },
    );
    const bookRes = await apiFetch(
      `/admin/orders/${order1Body.id}/book-courier`,
      {
        method: 'POST',
        token: adminToken,
      },
    );
    const bookBody = (await bookRes.json()) as {
      status: string;
      trackingCode: string | null;
    };
    check(
      'Admin confirm call + courier book (test mode)',
      callRes.status === 200 &&
        bookRes.status === 200 &&
        bookBody.status === 'shipped' &&
        Boolean(bookBody.trackingCode),
    );

    // Track order + identical reply check
    const trackOkRes = await apiFetch(
      `/orders/track?orderNumber=${order1Body.orderNumber}&phone=${testPhone1}`,
      { clientIp: '198.51.100.11' },
    );
    const trackMissingRes = await apiFetch(
      `/orders/track?orderNumber=HF-999999&phone=${testPhone1}`,
      { clientIp: '198.51.100.11' },
    );
    const trackMismatchRes = await apiFetch(
      `/orders/track?orderNumber=${order1Body.orderNumber}&phone=${testPhone2}`,
      { clientIp: '198.51.100.11' },
    );
    const missingText = await trackMissingRes.text();
    const mismatchText = await trackMismatchRes.text();
    check(
      'Track order + identical missing/mismatch reply',
      trackOkRes.status === 200 &&
        trackMissingRes.status === 404 &&
        trackMismatchRes.status === 404 &&
        missingText === mismatchText,
    );

    // 9. bKash Manual + duplicate txn ID rejection (ensure bkashManualEnabled=true temporarily if disabled)
    const [existingPmSetting] = await db
      .select()
      .from(settings)
      .where(eq(settings.key, 'payment_methods'))
      .limit(1);
    const pmVal = (existingPmSetting?.value ?? {}) as {
      codEnabled?: boolean;
      bkashManualEnabled?: boolean;
      onlineEnabled?: boolean;
      bkashNumber?: string;
      bkashInstructions?: string;
    };
    if (!pmVal.bkashManualEnabled) {
      originalPaymentMethodsRow = existingPmSetting?.value ?? null;
      await apiFetch('/admin/settings', {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          payment_methods: {
            codEnabled: pmVal.codEnabled ?? true,
            bkashManualEnabled: true,
            onlineEnabled: pmVal.onlineEnabled ?? false,
            bkashNumber: pmVal.bkashNumber || '01700-000000 (DEMO)',
            bkashInstructions: pmVal.bkashInstructions || 'Send Money via bKash.',
          },
        }),
      });
    }

    const bkashTxn = `TXN${runSuffix.toUpperCase()}`;
    const bkash1Res = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.12',
      headers: { 'Idempotency-Key': `smoke-bk1-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Bkash Buyer',
        phone: testPhone2,
        addressLine: 'House 20 Road 3 Mirpur 10',
        area: 'Mirpur',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'bkash_manual',
        bkashTxnId: bkashTxn,
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    const bkash1Body = (await bkash1Res.json()) as {
      id: string;
      orderNumber: string;
      paymentStatus: string;
    };
    if (bkash1Body.id) createdOrderIds.push(bkash1Body.id);
    if (bkash1Body.orderNumber) createdOrderNumbers.push(bkash1Body.orderNumber);

    const bkashDupRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.13',
      headers: { 'Idempotency-Key': `smoke-bk2-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Bkash Dup Buyer',
        phone: testPhoneBkashDup,
        addressLine: 'House 21 Road 3 Mirpur 10',
        area: 'Mirpur',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'bkash_manual',
        bkashTxnId: bkashTxn,
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    const bkashDupText = await bkashDupRes.text();
    check(
      'bKash manual + duplicate txn rejected (409)',
      bkash1Res.status === 201 &&
        bkash1Body.paymentStatus === 'pending_verification' &&
        bkashDupRes.status === 409,
      bkashDupRes.status !== 409 || bkash1Res.status !== 201
        ? `bkash1=${bkash1Res.status}:${bkash1Body.paymentStatus}, dup=${bkashDupRes.status}:${bkashDupText}`
        : undefined,
    );

    // Confirm bkash1 so testPhone2 has 0 open pending orders, then test mark-fake restock + 4th order 429
    await apiFetch(`/admin/orders/${bkash1Body.id}/mark-fake`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ reason: 'Smoke restock check', blockPhone: false }),
    });

    // 10. Needs-review gate: place a flagged order (high value >= ৳8,000 -> +20, plus force needsReview)
    const ordFlagRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.14',
      headers: { 'Idempotency-Key': `smoke-flag-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Flagged Buyer',
        phone: testPhone2,
        addressLine: 'House 30 Road 9 Gulshan 2',
        area: 'Gulshan',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 2 }],
        formToken: freshCheckoutToken(),
      }),
    });
    const ordFlagBody = (await ordFlagRes.json()) as {
      id: string;
      orderNumber: string;
    };
    if (ordFlagBody.id) createdOrderIds.push(ordFlagBody.id);
    if (ordFlagBody.orderNumber) {
      createdOrderNumbers.push(ordFlagBody.orderNumber);
    }

    // Explicitly mark needsReview=true to deterministically test the gate
    await db
      .update(orders)
      .set({ needsReview: true, riskScore: 60, riskFlags: ['smoke_flagged'] })
      .where(eq(orders.id, ordFlagBody.id));

    const blockedConfirmRes = await apiFetch(
      `/admin/orders/${ordFlagBody.id}/status`,
      {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({ status: 'confirmed' }),
      },
    );
    await apiFetch(`/admin/orders/${ordFlagBody.id}/confirm-call`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ note: 'Called flagged buyer', confirmOrder: true }),
    });
    const afterConfirmRes = await apiFetch(`/admin/orders/${ordFlagBody.id}`, {
      token: adminToken,
    });
    const afterConfirmBody = (await afterConfirmRes.json()) as {
      status: string;
    };
    check(
      'Abuse: needs_review blocked until call logged',
      blockedConfirmRes.status === 400 && afterConfirmBody.status === 'confirmed',
    );

    // 11. 4th order from same phone within 1h rejected (testPhone2 now has 2 prior orders in 1h: bkash1 + ordFlag)
    const ord3Res = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.15',
      headers: { 'Idempotency-Key': `smoke-p3-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Phone Limit Buyer 3',
        phone: testPhone2,
        addressLine: 'House 31 Road 9 Gulshan 2',
        area: 'Gulshan',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    const ord3Body = (await ord3Res.json()) as {
      id: string;
      orderNumber: string;
    };
    if (ord3Body.id) createdOrderIds.push(ord3Body.id);
    if (ord3Body.orderNumber) createdOrderNumbers.push(ord3Body.orderNumber);

    const ord4Res = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.16',
      headers: { 'Idempotency-Key': `smoke-p4-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Phone Limit Buyer 4',
        phone: testPhone2,
        addressLine: 'House 32 Road 9 Gulshan 2',
        area: 'Gulshan',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    check(
      'Abuse: 4th order from same phone in 1h rejected (429)',
      ord3Res.status === 201 && ord4Res.status === 429,
    );

    // 12. Expired unconfirmed pending order auto-cancels and restocks
    const [stockBeforeExpire] = await db
      .select({ stockQty: productVariants.stockQty })
      .from(productVariants)
      .where(eq(productVariants.id, targetVariantId));

    await db
      .update(orders)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(orders.id, ord3Body.id));

    const expireRes = await apiFetch('/admin/orders/expire-pending', {
      method: 'POST',
      token: adminToken,
    });
    const expireBody = (await expireRes.json()) as {
      expiredOrderNumbers: string[];
    };
    const [stockAfterExpire] = await db
      .select({ stockQty: productVariants.stockQty })
      .from(productVariants)
      .where(eq(productVariants.id, targetVariantId));
    check(
      'Abuse: expired pending order auto-cancels & restocks',
      expireRes.status === 200 &&
        expireBody.expiredOrderNumbers.includes(ord3Body.orderNumber) &&
        stockAfterExpire?.stockQty === (stockBeforeExpire?.stockQty ?? 0) + 1,
    );

    // 13. Review submit (pending) -> admin approve -> visible in /reviews/voices
    const revSubRes = await apiFetch(`/products/${firstSlug}/reviews`, {
      method: 'POST',
      token: customerToken,
      body: JSON.stringify({
        rating: 5,
        text: `Smoke verified review ${runSuffix}`,
      }),
    });
    const revSubBody = (await revSubRes.json()) as {
      id: string;
      status: string;
      isVerifiedPurchase: boolean;
    };
    createdReviewId = revSubBody.id;

    const revModRes = await apiFetch(`/admin/reviews/${createdReviewId}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ status: 'approved' }),
    });
    const voicesRes = await apiFetch('/reviews/voices');
    const voicesBody = (await voicesRes.json()) as Array<{ id: string }>;
    check(
      'Review submit -> approve -> CUSTOMER VOICES',
      revSubRes.status === 201 &&
        revSubBody.status === 'pending' &&
        revSubBody.isVerifiedPurchase === true &&
        revModRes.status === 200 &&
        voicesBody.some((v) => v.id === createdReviewId),
    );

    // 14. AI Assistant Chat + Recommendations + AI Rate Limit
    const aiRecsRes = await apiFetch(
      `/ai/recommendations?productSlug=${encodeURIComponent(firstSlug)}&limit=4`,
    );
    const aiRecsBody = (await aiRecsRes.json()) as {
      items?: Array<{ slug: string }>;
      strategy?: string;
    };
    check(
      'AI recommendations (grounded)',
      aiRecsRes.status === 200 && Array.isArray(aiRecsBody.items),
    );

    const aiChatRes = await apiFetch('/ai/chat', {
      method: 'POST',
      clientIp: '198.51.100.77',
      body: JSON.stringify({
        message: 'Tell me about delivery charges and jackets in stock',
        currentProductSlug: firstSlug,
      }),
    });
    const aiChatBody = (await aiChatRes.json()) as {
      reply?: string;
      products?: Array<{ slug: string }>;
      provider?: string;
    };
    check(
      'AI chat (grounded English reply + products)',
      aiChatRes.status === 200 &&
        typeof aiChatBody.reply === 'string' &&
        aiChatBody.reply.length > 10 &&
        !/up\s+to\s+30%\s+off/i.test(aiChatBody.reply) &&
        Array.isArray(aiChatBody.products) &&
        aiChatBody.products.length > 0,
    );

    let aiTripped429 = false;
    let aiRetryAfter = false;
    for (let i = 0; i < 18; i++) {
      const r = await apiFetch('/ai/chat', {
        method: 'POST',
        clientIp: '198.51.100.78',
        body: JSON.stringify({ message: 'Best sellers?' }),
      });
      if (r.status === 429) {
        aiTripped429 = true;
        aiRetryAfter = Boolean(r.headers.get('retry-after'));
        break;
      }
    }
    check('AI chat rate limit trips 429 with Retry-After', aiTripped429 && aiRetryAfter);

    // 14b. Step 9 Marketing settings masking + public tracking non-leakage
    const [existingMkSetting] = await db
      .select()
      .from(settings)
      .where(eq(settings.key, 'marketing'))
      .limit(1);
    originalMarketingRow = existingMkSetting?.value ?? null;

    const mkSaveRes = await apiFetch('/admin/settings', {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        marketing: {
          gtmContainerId: 'GTM-SMOKE12',
          metaPixelId: '987654321098',
          metaCapiAccessToken: 'smoke-secret-capi-token-999',
          metaTestEventCode: 'TEST_SMOKE',
          ga4MeasurementId: 'G-SMOKE1234',
          googleSiteVerification: 'smoke-gsc-verify',
          whatsappCloudEnabled: false,
          abandonedCartEnabled: true,
          abandonedCartDelayMinutes: 60,
        },
      }),
    });
    const mkSaveBody = (await mkSaveRes.json()) as {
      marketing?: {
        gtmContainerId?: string;
        metaCapiAccessToken?: string;
        metaCapiAccessTokenSet?: boolean;
      };
    };
    const pubSettingsRes = await apiFetch('/settings/public');
    const pubSettingsText = await pubSettingsRes.text();
    const pubSettingsJson = JSON.parse(pubSettingsText) as {
      tracking?: {
        gtmContainerId?: string;
        metaPixelId?: string;
        ga4MeasurementId?: string;
        googleSiteVerification?: string;
      };
    };
    check(
      'Marketing settings mask CAPI token & never leak publicly',
      mkSaveRes.status === 200 &&
        mkSaveBody.marketing?.metaCapiAccessTokenSet === true &&
        !mkSaveBody.marketing?.metaCapiAccessToken &&
        pubSettingsRes.status === 200 &&
        pubSettingsJson.tracking?.gtmContainerId === 'GTM-SMOKE12' &&
        !pubSettingsText.includes('smoke-secret-capi-token-999') &&
        !pubSettingsText.includes('metaCapiAccessToken'),
    );

    // 14c. CAPI Purchase event deduplication (eventId = orderNumber) & ViewContent
    const vcEventId = `smoke-vc-${runSuffix}`;
    createdEventIds.push(vcEventId);
    const vcRes = await apiFetch('/marketing/events', {
      method: 'POST',
      clientIp: '198.51.100.80',
      body: JSON.stringify({
        eventName: 'ViewContent',
        eventId: vcEventId,
        contentIds: ['prod-1'],
        valuePaisa: 499000,
      }),
    });
    const vcDupRes = await apiFetch('/marketing/events', {
      method: 'POST',
      clientIp: '198.51.100.80',
      body: JSON.stringify({
        eventName: 'ViewContent',
        eventId: vcEventId,
        contentIds: ['prod-1'],
        valuePaisa: 499000,
      }),
    });
    const vcDupBody = (await vcDupRes.json()) as { deduplicated?: boolean };

    if (order1Body.orderNumber) createdEventIds.push(order1Body.orderNumber);
    const [purchaseEvt] = await db
      .select()
      .from(campaignEvents)
      .where(eq(campaignEvents.eventId, order1Body.orderNumber))
      .limit(1);

    check(
      'CAPI Purchase dedup (eventId=HF-...) & ViewContent dedup',
      vcRes.status === 200 &&
        vcDupRes.status === 200 &&
        vcDupBody.deduplicated === true &&
        Boolean(purchaseEvt && purchaseEvt.eventName === 'Purchase'),
    );

    // 14d. WhatsApp template notification log on order confirm + ship
    const waTarget = `+88${testPhone1}`;
    createdNotifRecipients.push(waTarget);
    const waRows = await db
      .select()
      .from(notificationLog)
      .where(eq(notificationLog.recipient, waTarget));
    check(
      'WhatsApp notifications logged on confirm & ship',
      waRows.some((r) => r.channel === 'whatsapp' && r.template === 'hefly_order_confirmed') &&
        waRows.some((r) => r.channel === 'whatsapp' && r.template === 'hefly_order_shipped'),
    );

    // 14e. Abandoned cart capture lead -> stale trigger -> stop on order
    const smokeGuestToken = `smoke-guest-${runSuffix}`;
    const smokeLeadPhone = `01599${String(Math.floor(100000 + Math.random() * 899999))}`;
    createdNotifRecipients.push(`+88${smokeLeadPhone}`);
    const leadRes = await apiFetch('/cart/capture-lead', {
      method: 'POST',
      body: JSON.stringify({
        guestToken: smokeGuestToken,
        name: 'Smoke Abandoned',
        phone: smokeLeadPhone,
        marketingConsent: true,
        items: [{ variantId: targetVariantId, qty: 1 }],
      }),
    });
    const leadBody = (await leadRes.json()) as { cartId?: string };
    if (leadBody.cartId) {
      createdCartIds.push(leadBody.cartId);
      createdEventIds.push(`abandoned-${leadBody.cartId}`);
    }
    const runAbandonedRes = await apiFetch(
      '/admin/marketing/abandoned-carts/run?delayMinutes=0',
      { method: 'POST', token: adminToken },
    );
    const runAbandonedBody = (await runAbandonedRes.json()) as {
      processedCount?: number;
    };
    const [abandonedCartRow] = leadBody.cartId
      ? await db
          .select()
          .from(carts)
          .where(eq(carts.id, leadBody.cartId))
          .limit(1)
      : [];

    // Now convert the cart by placing a guest order with same guestToken (unused phone + freshCheckoutToken)
    const convOrderRes = await apiFetch('/orders', {
      method: 'POST',
      clientIp: '198.51.100.81',
      headers: { 'Idempotency-Key': `smoke-conv-${runSuffix}` },
      body: JSON.stringify({
        recipientName: 'Smoke Converted Buyer',
        phone: smokeLeadPhone,
        addressLine: 'House 5 Road 2 Gulshan 1',
        area: 'Gulshan',
        district: 'Dhaka',
        deliveryZone: 'inside_dhaka',
        paymentMethod: 'cod',
        guestToken: smokeGuestToken,
        items: [{ variantId: targetVariantId, qty: 1 }],
        formToken: freshCheckoutToken(),
      }),
    });
    const convOrderBody = (await convOrderRes.json()) as {
      id?: string;
      orderNumber?: string;
    };
    if (convOrderBody.id) createdOrderIds.push(convOrderBody.id);
    if (convOrderBody.orderNumber) {
      createdOrderNumbers.push(convOrderBody.orderNumber);
      createdEventIds.push(convOrderBody.orderNumber);
    }
    const [convertedCartRow] = leadBody.cartId
      ? await db
          .select()
          .from(carts)
          .where(eq(carts.id, leadBody.cartId))
          .limit(1)
      : [];

    check(
      'Abandoned cart lead capture -> reminder -> converted on order',
      leadRes.status === 200 &&
        runAbandonedRes.status === 200 &&
        (runAbandonedBody.processedCount ?? 0) >= 1 &&
        Boolean(abandonedCartRow?.abandonedNotifiedAt) &&
        convOrderRes.status === 201 &&
        Boolean(convertedCartRow?.convertedOrderId === convOrderBody.id),
    );

    // 14f. Homepage section config CMS update
    const [trustRow] = await db
      .select()
      .from(homepageSections)
      .where(eq(homepageSections.key, 'trust'))
      .limit(1);
    originalTrustSection = trustRow ?? null;

    const allSectionsRes = await apiFetch('/admin/homepage-sections', {
      token: adminToken,
    });
    const allSections = (await allSectionsRes.json()) as Array<{
      key: string;
      sortOrder: number;
      isActive: boolean;
      config: Record<string, unknown>;
    }>;
    const patchedSections = allSections.map((s) =>
      s.key === 'trust'
        ? {
            ...s,
            config: {
              items: [{ icon: 'banknote', label: 'Smoke COD Verified' }],
            },
          }
        : s,
    );
    const secPatchRes = await apiFetch('/admin/homepage-sections', {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({ sections: patchedSections }),
    });
    const secPatchBody = (await secPatchRes.json()) as Array<{
      key: string;
      config: { items?: Array<{ label: string }> };
    }>;
    const updatedTrust = secPatchBody.find((s) => s.key === 'trust');
    check(
      'Homepage section config update',
      secPatchRes.status === 200 &&
        updatedTrust?.config?.items?.[0]?.label === 'Smoke COD Verified',
    );

    // 14f. Vercel cron endpoints (401 without valid CRON_SECRET, 200 with valid Bearer)
    const cronExpireUnauth = await apiFetch('/cron/expire-pending');
    const cronAbandonUnauth = await apiFetch('/cron/abandoned-carts');
    const cronExpireBad = await apiFetch('/cron/expire-pending', {
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    const cronExpireOk = await apiFetch('/cron/expire-pending', {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    const cronAbandonOk = await apiFetch('/cron/abandoned-carts', {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    check(
      'Vercel cron endpoints enforce CRON_SECRET (401/200)',
      cronExpireUnauth.status === 401 &&
        cronAbandonUnauth.status === 401 &&
        cronExpireBad.status === 401 &&
        cronExpireOk.status === 200 &&
        cronAbandonOk.status === 200,
    );

    // 14g. Vercel serverless handler responds 200 on GET /api/v1/health
    const { default: vercelHandler } = await import('../vercel.js');
    const httpMod = await import('node:http');
    const vServer = httpMod.createServer((req, res) => {
      void vercelHandler(req, res);
    });
    await new Promise<void>((resolve) => vServer.listen(0, '127.0.0.1', resolve));
    const vAddr = vServer.address() as { port: number };
    const vHealthRes = await fetch(`http://127.0.0.1:${vAddr.port}/api/v1/health`);
    vServer.close();
    check('Vercel serverless handler GET /api/v1/health (200)', vHealthRes.status === 200);

    // 14h. Pagination checks (coupons & marketing notifications)
    const [couponsPagRes, mktNotifPagRes, mktOvPagRes] = await Promise.all([
      apiFetch('/admin/coupons?page=1&limit=5', { token: adminToken }),
      apiFetch('/admin/marketing/notifications?page=1&limit=5', { token: adminToken }),
      apiFetch('/admin/marketing/overview?sourcesPage=1&sourcesLimit=5&eventsPage=1&eventsLimit=5', {
        token: adminToken,
      }),
    ]);
    const couponsPagBody = (await couponsPagRes.json()) as {
      items?: unknown[];
      meta?: { page?: number; limit?: number; total?: number };
    };
    const mktNotifPagBody = (await mktNotifPagRes.json()) as {
      items?: unknown[];
      meta?: { page?: number; limit?: number; total?: number };
    };
    const mktOvPagBody = (await mktOvPagRes.json()) as {
      sources?: unknown[];
      sourcesMeta?: { page?: number; limit?: number };
      eventsMeta?: { page?: number; limit?: number };
    };
    check(
      'Pagination metadata on coupons & marketing endpoints',
      couponsPagRes.status === 200 &&
        Array.isArray(couponsPagBody.items) &&
        couponsPagBody.meta?.page === 1 &&
        mktNotifPagRes.status === 200 &&
        Array.isArray(mktNotifPagBody.items) &&
        mktNotifPagBody.meta?.page === 1 &&
        mktOvPagRes.status === 200 &&
        Boolean(mktOvPagBody.sourcesMeta) &&
        Boolean(mktOvPagBody.eventsMeta),
    );

    // 14i. Admin Analytics Overview & Vercel AI SDK Suite
    const [anaRes, briefRes, restockRes, copyRes] = await Promise.all([
      apiFetch('/admin/analytics/overview?range=30d', { token: adminToken }),
      apiFetch('/admin/ai/briefing', { token: adminToken }),
      apiFetch('/admin/ai/restock', { token: adminToken }),
      apiFetch('/admin/ai/product-copy', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          name: 'Smoke Heritage Hoodie',
          category: 'Hoodies',
          fabricGsm: '380 GSM French Terry',
          basePriceTaka: 1890,
          includeBangla: true,
        }),
      }),
    ]);
    const anaBody = (await anaRes.json()) as {
      kpis?: { grossOrdersCount?: number };
      dailySeries?: unknown[];
      pipeline?: unknown[];
    };
    const briefBody = (await briefRes.json()) as {
      headline?: string;
      highlights?: unknown[];
    };
    const restockBody = (await restockRes.json()) as {
      summary?: string;
      items?: unknown[];
    };
    const copyBody = (await copyRes.json()) as {
      description?: string;
      facebookAdEn?: string;
      facebookAdBn?: string;
    };

    check(
      'Admin analytics overview & AI briefing/restock/product-copy',
      anaRes.status === 200 &&
        Boolean(anaBody.kpis) &&
        Array.isArray(anaBody.dailySeries) &&
        anaBody.dailySeries.length === 30 &&
        briefRes.status === 200 &&
        Boolean(briefBody.headline) &&
        restockRes.status === 200 &&
        Array.isArray(restockBody.items) &&
        copyRes.status === 200 &&
        Boolean(copyBody.description) &&
        Boolean(copyBody.facebookAdBn),
    );

    const riskTargetOrderId = createdOrderIds[0];
    if (riskTargetOrderId) {
      const [riskGetRes, riskBatchRes] = await Promise.all([
        apiFetch(`/admin/ai/order-risk/${riskTargetOrderId}`, {
          token: adminToken,
        }),
        apiFetch('/admin/ai/order-risk/batch', {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ orderIds: [riskTargetOrderId] }),
        }),
      ]);
      const riskGetBody = (await riskGetRes.json()) as {
        score?: number;
        level?: string;
      };
      const riskBatchBody = (await riskBatchRes.json()) as Record<
        string,
        { score?: number }
      >;
      check(
        'Admin AI order risk scorer (single & batch)',
        riskGetRes.status === 200 &&
          typeof riskGetBody.score === 'number' &&
          Boolean(riskGetBody.level) &&
          riskBatchRes.status === 200 &&
          typeof riskBatchBody[riskTargetOrderId]?.score === 'number',
      );
    }

    const adminAiChatRes = await apiFetch('/admin/ai/chat', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        messages: [{ role: 'user', content: "Today's summary" }],
      }),
    });
    const adminAiChatText = await adminAiChatRes.text();
    check(
      'Admin AI copilot SSE chat stream',
      adminAiChatRes.status === 200 &&
        adminAiChatText.includes('event: text') &&
        adminAiChatText.includes('event: done'),
    );

    // 15. Rate limit trips 429 with Retry-After header
    let tripped429 = false;
    let hasRetryAfter = false;
    for (let i = 0; i < 12; i++) {
      const r = await apiFetch('/coupons/validate', {
        method: 'POST',
        clientIp: '198.51.100.99',
        body: JSON.stringify({
          code: testCouponCode,
          subtotalPaisa: 499000,
        }),
      });
      if (r.status === 429) {
        tripped429 = true;
        hasRetryAfter = Boolean(r.headers.get('retry-after'));
        break;
      }
    }
    check(
      'Rate limit trips 429 with Retry-After',
      tripped429 && hasRetryAfter,
    );

    const failed = results.filter((r) => !r.pass);
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    // Cleanup synthetic test records and restore variant stock
    if (createdReviewId) {
      await db.delete(reviews).where(eq(reviews.id, createdReviewId));
    }
    if (createdBlocklistId) {
      await db.delete(blocklist).where(eq(blocklist.id, createdBlocklistId));
    }
    if (createdOrderNumbers.length > 0) {
      await db
        .delete(stockMovements)
        .where(inArray(stockMovements.refId, createdOrderNumbers));
    }
    if (createdOrderIds.length > 0) {
      await db.delete(orders).where(inArray(orders.id, createdOrderIds));
    }
    if (createdCouponId) {
      await db.delete(coupons).where(eq(coupons.id, createdCouponId));
    }
    if (createdCustomerId) {
      await db
        .delete(customers)
        .where(eq(customers.id, createdCustomerId));
    }
    if (createdSmokeAdminId) {
      await db
        .delete(adminUsers)
        .where(eq(adminUsers.id, createdSmokeAdminId));
    }
    if (targetVariantId) {
      await db
        .update(productVariants)
        .set({ stockQty: initialVariantStock })
        .where(eq(productVariants.id, targetVariantId));
    }
    if (createdEventIds.length > 0) {
      await db
        .delete(campaignEvents)
        .where(inArray(campaignEvents.eventId, createdEventIds));
    }
    if (createdCartIds.length > 0) {
      await db.delete(carts).where(inArray(carts.id, createdCartIds));
    }
    if (createdNotifRecipients.length > 0) {
      await db
        .delete(notificationLog)
        .where(inArray(notificationLog.recipient, createdNotifRecipients));
    }
    if (originalMarketingRow !== null) {
      await db
        .update(settings)
        .set({ value: originalMarketingRow })
        .where(eq(settings.key, 'marketing'));
    }
    if (originalPaymentMethodsRow !== null) {
      await db
        .update(settings)
        .set({ value: originalPaymentMethodsRow })
        .where(eq(settings.key, 'payment_methods'));
    }
    if (originalShopContactRow !== null) {
      await db
        .update(settings)
        .set({ value: originalShopContactRow })
        .where(eq(settings.key, 'shop_contact'));
    }
    if (originalTrustSection) {
      await db
        .update(homepageSections)
        .set({
          sortOrder: originalTrustSection.sortOrder,
          isActive: originalTrustSection.isActive,
          config: originalTrustSection.config,
        })
        .where(eq(homepageSections.key, 'trust'));
    }

    await app.close();
    await closeCachedHandler();
    await closeDbClient();
  }
}

await main();
