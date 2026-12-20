import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env.js';
import type {
  CreateSignedUploadInput,
  SignedUploadResult,
  StorageAdapter,
} from './storage.adapter.js';

/**
 * Cloudflare R2 adapter placeholder so STORAGE_PROVIDER=r2 can be wired
 * without changing upload controllers or service interfaces.
 */
@Injectable()
export class R2StorageAdapter implements StorageAdapter {
  readonly providerName = 'r2' as const;

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  getPublicUrl(objectKey: string): string {
    const publicUrl =
      this.config.get('R2_PUBLIC_URL', { infer: true })?.replace(/\/+$/, '') ||
      '';
    return `${publicUrl}/${objectKey.replace(/^\/+/, '')}`;
  }

  createSignedUploadUrl(
    _input: CreateSignedUploadInput,
  ): Promise<SignedUploadResult> {
    return Promise.reject(
      new ServiceUnavailableException({
        statusCode: 503,
        message: 'Cloudflare R2 adapter is not configured yet',
        code: 'STORAGE_NOT_CONFIGURED',
      }),
    );
  }

  deleteObject(_objectKey: string): Promise<void> {
    return Promise.reject(
      new ServiceUnavailableException({
        statusCode: 503,
        message: 'Cloudflare R2 adapter is not configured yet',
        code: 'STORAGE_NOT_CONFIGURED',
      }),
    );
  }
}
