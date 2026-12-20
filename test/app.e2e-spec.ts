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

  afterEach(async () => {
    await app.close();
  });
});
