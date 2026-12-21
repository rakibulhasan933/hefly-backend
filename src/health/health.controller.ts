import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SkipThrottle } from '../common/guards/hefly-throttler.guard.js';
import { sql } from 'drizzle-orm';
import type { HealthResponse } from '../common/contracts.js';
import { Public } from '../common/decorators/public.decorator.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';

@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(@InjectDb() private readonly db: Database) {}

  @Get()
  getHealth(): HealthResponse {
    return {
      status: 'ok',
      service: 'hefly-backend',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ready')
  async getReadiness() {
    try {
      await this.db.execute(sql`select 1`);
      return {
        status: 'ready',
        database: 'up',
        timestamp: new Date().toISOString(),
      };
    } catch {
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: 'Database unavailable',
        code: 'DB_UNAVAILABLE',
      });
    }
  }
}
