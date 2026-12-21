import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../config/env.js';

@Injectable()
export class RevalidationService {
  private readonly logger = new Logger(RevalidationService.name);

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  revalidateShop(paths: string[] = ['/']): void {
    const shopUrl = this.config.get('SHOP_URL', { infer: true });
    const secret = this.config.get('REVALIDATE_SECRET', { infer: true });
    if (!shopUrl || !secret) {
      return;
    }

    const endpoint = `${shopUrl.replace(/\/+$/, '')}/api/revalidate`;
    void fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-hefly-revalidate-secret': secret,
      },
      body: JSON.stringify({ paths }),
      signal: AbortSignal.timeout(3000),
    })
      .then((res) => {
        if (!res.ok) {
          this.logger.warn(`Shop revalidation returned HTTP ${res.status}`);
        }
      })
      .catch((err) => {
        this.logger.debug(
          `Shop revalidation skipped (${err instanceof Error ? err.message : 'unreachable'})`,
        );
      });
  }
}
