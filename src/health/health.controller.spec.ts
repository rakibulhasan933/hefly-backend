import { Test, TestingModule } from '@nestjs/testing';
import { DRIZZLE_DB } from '../db/database.module.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  let healthController: HealthController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: DRIZZLE_DB,
          useValue: {
            execute: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
          },
        },
      ],
    }).compile();

    healthController = app.get<HealthController>(HealthController);
  });

  it('returns ok health payload', () => {
    const res = healthController.getHealth();
    expect(res.status).toBe('ok');
    expect(res.service).toBe('hefly-backend');
    expect(typeof res.timestamp).toBe('string');
  });

  it('returns readiness payload when DB responds', async () => {
    const res = await healthController.getReadiness();
    expect(res.status).toBe('ready');
    expect(res.database).toBe('up');
  });
});
