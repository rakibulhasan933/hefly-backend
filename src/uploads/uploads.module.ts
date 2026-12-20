import { Body, Controller, Inject, Module, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import type { AppEnv } from '../config/env.js';
import { R2StorageAdapter } from './r2-storage.adapter.js';
import type { StorageAdapter } from './storage.adapter.js';
import { SupabaseStorageAdapter } from './supabase-storage.adapter.js';

export const STORAGE_ADAPTER = Symbol('STORAGE_ADAPTER');

const signedUploadSchema = z.object({
  folder: z.enum(['products', 'categories', 'banners', 'misc']).default('products'),
  contentType: z.enum([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/avif',
  ]),
  maxSizeBytes: z.number().int().min(1).max(5 * 1024 * 1024).default(5 * 1024 * 1024),
});
type SignedUploadDto = z.infer<typeof signedUploadSchema>;

const EXT_BY_MIME: Record<SignedUploadDto['contentType'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

@Controller('admin/uploads')
export class UploadsController {
  constructor(
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Post('signed-url')
  createSignedUrl(
    @Body(new ZodValidationPipe(signedUploadSchema)) body: SignedUploadDto,
  ) {
    const ext = EXT_BY_MIME[body.contentType];
    const objectKey = `${body.folder}/${Date.now()}-${crypto.randomUUID()}.${ext}`;
    return this.storage.createSignedUploadUrl({
      objectKey,
      contentType: body.contentType,
      maxSizeBytes: body.maxSizeBytes,
    });
  }
}

@Module({
  controllers: [UploadsController],
  providers: [
    SupabaseStorageAdapter,
    R2StorageAdapter,
    {
      provide: STORAGE_ADAPTER,
      inject: [ConfigService, SupabaseStorageAdapter, R2StorageAdapter],
      useFactory: (
        config: ConfigService<AppEnv, true>,
        supabase: SupabaseStorageAdapter,
        r2: R2StorageAdapter,
      ): StorageAdapter => {
        const provider = config.get('STORAGE_PROVIDER', { infer: true });
        return provider === 'r2' ? r2 : supabase;
      },
    },
  ],
  exports: [STORAGE_ADAPTER],
})
export class UploadsModule {}
