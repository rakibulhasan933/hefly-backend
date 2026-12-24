import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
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
  });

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
