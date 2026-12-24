import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { sha256Hex } from '../src/common/utils/security.js';
import type { Database } from '../src/db/client.js';
import { DRIZZLE_DB } from '../src/db/database.module.js';
import {
  adminPasswordResetTokens,
  adminUsers,
  customerAddresses,
  customerDismissedAddresses,
  orders,
  refreshTokens,
} from '../src/db/schema/index.js';
import { AppModule } from './../src/app.module.js';

describe('Step 2 API (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      process.env.DATABASE_URL =
        'postgresql://postgres:postgres@127.0.0.1:5432/hefly_test';
    }

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  it('/api/v1/health (GET)', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('hefly-backend');
  });

  it('rejects unauthenticated admin settings access with 401', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/settings')
      .expect(401);
  });

  it('enforces admin JWT across all new fulfillment, report, and review endpoints', async () => {
    const server = app.getHttpServer();
    const dummyId = '00000000-0000-4000-8000-000000000001';

    await request(server)
      .post('/api/v1/admin/orders/pick-list')
      .send({ limit: 50 })
      .expect(401);
    await request(server)
      .post('/api/v1/admin/orders/manual')
      .send({})
      .expect(401);
    await request(server)
      .get(`/api/v1/admin/orders/${dummyId}/exchanges`)
      .expect(401);
    await request(server)
      .post(`/api/v1/admin/orders/${dummyId}/exchanges`)
      .send({})
      .expect(401);
    await request(server)
      .patch(`/api/v1/admin/exchanges/${dummyId}`)
      .send({})
      .expect(401);
    await request(server)
      .get(`/api/v1/admin/orders/${dummyId}/refund-vouchers`)
      .expect(401);
    await request(server)
      .post(`/api/v1/admin/orders/${dummyId}/refund-vouchers`)
      .send({})
      .expect(401);
    await request(server)
      .get('/api/v1/admin/refund-vouchers')
      .expect(401);
    await request(server)
      .get('/api/v1/admin/reports/courier-reconciliation')
      .expect(401);
    await request(server)
      .get('/api/v1/admin/purchase-orders')
      .expect(401);
    await request(server)
      .post('/api/v1/admin/purchase-orders')
      .send({})
      .expect(401);
    await request(server)
      .get('/api/v1/admin/reports/inventory-valuation')
      .expect(401);
    await request(server)
      .get('/api/v1/admin/reports/ai-digest')
      .expect(401);
    await request(server)
      .post('/api/v1/admin/reports/ai-inventory-brief')
      .send({})
      .expect(401);
    await request(server)
      .post('/api/v1/admin/reports/ai-clearance-copy')
      .send({})
      .expect(401);
    await request(server)
      .post('/api/v1/admin/reports/ai-monthly-analysis')
      .send({})
      .expect(401);
    await request(server)
      .post('/api/v1/admin/reports/ai-po-guard')
      .send({})
      .expect(401);
    await request(server)
      .post('/api/v1/admin/reports/ai-ask')
      .send({})
      .expect(401);
    await request(server)
      .post('/api/v1/admin/reviews')
      .send({})
      .expect(401);
    await request(server)
      .patch(`/api/v1/admin/reviews/${dummyId}`)
      .send({})
      .expect(401);
    await request(server)
      .delete(`/api/v1/admin/reviews/${dummyId}`)
      .expect(401);
    await request(server)
      .post('/api/v1/admin/auth/change-password')
      .send({})
      .expect(401);
    await request(server)
      .post(`/api/v1/admin/customers/${dummyId}/addresses`)
      .send({})
      .expect(401);
    await request(server)
      .patch(`/api/v1/admin/customers/${dummyId}/addresses/${dummyId}`)
      .send({})
      .expect(401);
    await request(server)
      .delete(`/api/v1/admin/customers/${dummyId}/addresses/${dummyId}`)
      .expect(401);
  });

  it('supports admin forgot/reset/change-password with SHA-256 hashing and session revocation', async () => {
    const server = app.getHttpServer();
    const db = app.get<Database>(DRIZZLE_DB);
    const email = `e2e-admin-pw-${Date.now()}@hefly.example`;
    const passwordHash = await bcrypt.hash('InitialPass123', 10);

    const [createdAdmin] = await db
      .insert(adminUsers)
      .values({
        name: 'E2E Pw Admin',
        email,
        passwordHash,
        role: 'owner',
        isActive: true,
      })
      .returning();

    try {
      const unknownRes = await request(server)
        .post('/api/v1/admin/auth/forgot-password')
        .send({ email: 'does-not-exist@hefly.example' })
        .expect(200);
      const knownRes = await request(server)
        .post('/api/v1/admin/auth/forgot-password')
        .send({ email })
        .expect(200);

      expect(unknownRes.body.message).toBe(knownRes.body.message);
      expect(JSON.stringify(knownRes.body)).not.toContain('reset-password');

      // Login to create an active refresh token session
      const loginRes = await request(server)
        .post('/api/v1/admin/auth/login')
        .send({ email, password: 'InitialPass123' })
        .expect(200);
      const oldRefreshToken = loginRes.body.refreshToken as string;

      // Insert deterministic reset token via SHA-256 to exercise verify + reset
      const rawToken = crypto.randomBytes(32).toString('hex');
      await db.insert(adminPasswordResetTokens).values({
        adminUserId: createdAdmin.id,
        tokenHash: sha256Hex(rawToken),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      });

      const verifyOk = await request(server)
        .get(`/api/v1/admin/auth/reset-password/verify?token=${rawToken}`)
        .expect(200);
      expect(verifyOk.body.valid).toBe(true);

      const verifyBad = await request(server)
        .get(`/api/v1/admin/auth/reset-password/verify?token=${'f'.repeat(64)}`)
        .expect(200);
      expect(verifyBad.body.valid).toBe(false);

      await request(server)
        .post('/api/v1/admin/auth/reset-password')
        .send({
          token: rawToken,
          newPassword: 'ResetPassword123',
          confirmPassword: 'ResetPassword123',
        })
        .expect(200);

      // Reusing same token fails
      await request(server)
        .post('/api/v1/admin/auth/reset-password')
        .send({
          token: rawToken,
          newPassword: 'AnotherPassword123',
          confirmPassword: 'AnotherPassword123',
        })
        .expect(400);

      // Prior refresh token must have been revoked
      await request(server)
        .post('/api/v1/admin/auth/refresh')
        .send({ refreshToken: oldRefreshToken })
        .expect(401);

      // Login with new password & exercise authenticated change-password
      const login2 = await request(server)
        .post('/api/v1/admin/auth/login')
        .send({ email, password: 'ResetPassword123' })
        .expect(200);
      const accessToken = login2.body.accessToken as string;

      await request(server)
        .post('/api/v1/admin/auth/change-password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          currentPassword: 'WrongCurrent1',
          newPassword: 'FinalPassword99',
          confirmPassword: 'FinalPassword99',
        })
        .expect(400);

      await request(server)
        .post('/api/v1/admin/auth/change-password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          currentPassword: 'ResetPassword123',
          newPassword: 'ResetPassword123',
          confirmPassword: 'ResetPassword123',
        })
        .expect(400);

      await request(server)
        .post('/api/v1/admin/auth/change-password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          currentPassword: 'ResetPassword123',
          newPassword: 'FinalPassword99',
          confirmPassword: 'FinalPassword99',
        })
        .expect(200);

      // Confirm previous login2 refresh token was revoked
      await request(server)
        .post('/api/v1/admin/auth/refresh')
        .send({ refreshToken: login2.body.refreshToken as string })
        .expect(401);

      // Login works with final password
      await request(server)
        .post('/api/v1/admin/auth/login')
        .send({ email, password: 'FinalPassword99' })
        .expect(200);
    } finally {
      await db
        .delete(refreshTokens)
        .where(eq(refreshTokens.userId, createdAdmin.id));
      await db
        .delete(adminUsers)
        .where(eq(adminUsers.id, createdAdmin.id));
    }
  }, 30_000);

  it('manages /admin/customers/:key/addresses CRUD without modifying historical order rows', async () => {
    const server = app.getHttpServer();
    const db = app.get<Database>(DRIZZLE_DB);
    const email = `e2e-cust-addr-${Date.now()}@hefly.example`;
    const passwordHash = await bcrypt.hash('AddrAdmin123', 10);
    const rand7 = String(Math.floor(1000000 + Math.random() * 8999999));
    const localPhone = `0179${rand7}`;
    const testPhone = `+88${localPhone}`;

    const [adminRow] = await db
      .insert(adminUsers)
      .values({
        name: 'E2E Cust Admin',
        email,
        passwordHash,
        role: 'owner',
        isActive: true,
      })
      .returning();

    const [orderRow] = await db
      .insert(orders)
      .values({
        subtotal: 120000,
        deliveryCharge: 6000,
        discountTotal: 0,
        grandTotal: 126000,
        paymentMethod: 'cod',
        paymentStatus: 'unpaid',
        deliveryZone: 'inside_dhaka',
        shippingSnapshot: {
          recipientName: 'E2E Address Buyer',
          phone: localPhone,
          addressLine: 'Flat 4B, House 22, Banani',
          area: 'Banani',
          district: 'Dhaka',
          zone: 'inside_dhaka',
        },
        phoneNormalized: testPhone,
      })
      .returning();

    try {
      const loginRes = await request(server)
        .post('/api/v1/admin/auth/login')
        .send({ email, password: 'AddrAdmin123' })
        .expect(200);
      const token = loginRes.body.accessToken as string;
      const encodedKey = encodeURIComponent(testPhone);

      const listBefore = await request(server)
        .get(`/api/v1/admin/customers/${encodedKey}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(listBefore.body.addresses).toHaveLength(1);
      expect(listBefore.body.addresses[0].zoneLabel).toBe('Inside Dhaka');
      const orderAddrId = listBefore.body.addresses[0].id as string;

      // Add a new default Outside Dhaka address
      const createdRes = await request(server)
        .post(`/api/v1/admin/customers/${encodedKey}/addresses`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          label: 'Office',
          recipientName: 'E2E Address Buyer',
          recipientPhone: localPhone,
          address: 'Station Road, Agrabad, Chattogram',
          zone: 'Outside Dhaka',
          isDefault: true,
        })
        .expect(201);
      expect(createdRes.body.zoneLabel).toBe('Outside Dhaka');
      expect(createdRes.body.isDefault).toBe(true);
      const manualId = createdRes.body.id as string;

      // Delete both saved and order-derived addresses
      await request(server)
        .delete(
          `/api/v1/admin/customers/${encodedKey}/addresses/${encodeURIComponent(manualId)}`,
        )
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      await request(server)
        .delete(
          `/api/v1/admin/customers/${encodedKey}/addresses/${encodeURIComponent(orderAddrId)}`,
        )
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const afterDelete = await request(server)
        .get(`/api/v1/admin/customers/${encodedKey}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(afterDelete.body.addresses).toHaveLength(0);

      // Historical order row and shippingSnapshot must remain 100% intact
      const [dbOrder] = await db
        .select()
        .from(orders)
        .where(eq(orders.id, orderRow.id))
        .limit(1);
      expect(dbOrder?.shippingSnapshot.addressLine).toBe(
        'Flat 4B, House 22, Banani',
      );
    } finally {
      await db
        .delete(customerAddresses)
        .where(eq(customerAddresses.customerKey, testPhone));
      await db
        .delete(customerDismissedAddresses)
        .where(eq(customerDismissedAddresses.customerKey, testPhone));
      await db.delete(orders).where(eq(orders.id, orderRow.id));
      await db
        .delete(refreshTokens)
        .where(eq(refreshTokens.userId, adminRow.id));
      await db.delete(adminUsers).where(eq(adminUsers.id, adminRow.id));
    }
  }, 30_000);

  it('rejects disallowed price sort on /api/v1/products with 400', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/products?sort=price_asc')
      .expect(400);
    expect(res.body.statusCode).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('returns signed form token from /api/v1/auth/form-token', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/auth/form-token')
      .expect(200);
    expect(typeof res.body.formToken).toBe('string');
    expect(res.body.formToken).toContain('.');
  });

  it('exposes mapEnabled and map fields cleanly on GET /api/v1/settings/public', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/settings/public')
      .expect(200);
    expect(res.body.shopContact).toBeDefined();
    expect(typeof res.body.shopContact.mapEnabled).toBe('boolean');
    expect('mapEmbedUrl' in res.body.shopContact).toBe(true);
    expect('mapTitle' in res.body.shopContact).toBe(true);
    expect('mapAddressLabel' in res.body.shopContact).toBe(true);
    expect('mapDirectionsUrl' in res.body.shopContact).toBe(true);
  });

  afterEach(async () => {
    await app.close();
  });
});
