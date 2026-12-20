import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env.js';
import { closeDbClient, getDbClient, type Database } from './client.js';

export const DRIZZLE_DB = Symbol('DRIZZLE_DB');

export function InjectDb() {
  return Inject(DRIZZLE_DB);
}

@Global()
@Module({
  providers: [
    {
      provide: DRIZZLE_DB,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnv, true>): Database => {
        const url = config.get('DATABASE_URL', { infer: true });
        const maxPool = config.get('DB_POOL_MAX', { infer: true });
        return getDbClient({ url, maxPool }).db;
      },
    },
  ],
  exports: [DRIZZLE_DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  async onApplicationShutdown() {
    await closeDbClient();
  }
}
