import type { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../config/env.js';

export function getAccessSecretKey(config: ConfigService<AppEnv, true>): Uint8Array {
  const secret =
    config.get('JWT_ACCESS_SECRET', { infer: true }) ||
    (config.get('NODE_ENV', { infer: true }) === 'test'
      ? 'test-only-access-secret-minimum-32-chars!!'
      : undefined);

  if (!secret) {
    throw new Error('JWT_ACCESS_SECRET is not configured');
  }
  return new TextEncoder().encode(secret);
}

export function getRefreshSecretKey(config: ConfigService<AppEnv, true>): Uint8Array {
  const secret =
    config.get('JWT_REFRESH_SECRET', { infer: true }) ||
    (config.get('NODE_ENV', { infer: true }) === 'test'
      ? 'test-only-refresh-secret-minimum-32-chars!'
      : undefined);

  if (!secret) {
    throw new Error('JWT_REFRESH_SECRET is not configured');
  }
  return new TextEncoder().encode(secret);
}
