import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  Module,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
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
import { UploadThingStorageAdapter } from './uploadthing-storage.adapter.js';

export const STORAGE_ADAPTER = Symbol('STORAGE_ADAPTER');
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 256;

const signedUploadSchema = z.object({
  folder: z
    .enum(['products', 'categories', 'banners', 'brand', 'misc'])
    .default('products'),
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  maxSizeBytes: z
    .number()
    .int()
    .min(1)
    .max(MAX_UPLOAD_BYTES)
    .default(MAX_UPLOAD_BYTES),
});
type SignedUploadDto = z.infer<typeof signedUploadSchema>;

const directUploadSchema = z.object({
  folder: z
    .enum(['products', 'categories', 'banners', 'brand', 'misc'])
    .default('products'),
  fileName: z.string().trim().min(1).max(120),
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  dataBase64: z.string().min(1).max(MAX_BASE64_LENGTH),
});
type DirectUploadDto = z.infer<typeof directUploadSchema>;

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

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Post('direct')
  uploadDirect(
    @Body(new ZodValidationPipe(directUploadSchema)) body: DirectUploadDto,
  ) {
    if (!this.storage.uploadFile) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: `Direct upload is not supported for ${this.storage.providerName}`,
        code: 'STORAGE_DIRECT_UNSUPPORTED',
      });
    }

    const base64Payload = body.dataBase64.includes(',')
      ? (body.dataBase64.split(',')[1] ?? '')
      : body.dataBase64;
    const buffer = Buffer.from(base64Payload, 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_UPLOAD_BYTES) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Image must be between 1 byte and 200 MB',
        code: 'INVALID_IMAGE_SIZE',
      });
    }

    const ext = EXT_BY_MIME[body.contentType];
    const safeName = `${body.folder}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    return this.storage.uploadFile({
      fileName: safeName,
      contentType: body.contentType,
      data: buffer,
    });
  }
}

@Module({
  controllers: [UploadsController],
  providers: [
    UploadThingStorageAdapter,
    SupabaseStorageAdapter,
    R2StorageAdapter,
    {
      provide: STORAGE_ADAPTER,
      inject: [
        ConfigService,
        UploadThingStorageAdapter,
        SupabaseStorageAdapter,
        R2StorageAdapter,
      ],
      useFactory: (
        config: ConfigService<AppEnv, true>,
        uploadthing: UploadThingStorageAdapter,
        supabase: SupabaseStorageAdapter,
        r2: R2StorageAdapter,
      ): StorageAdapter => {
        const provider = config.get('STORAGE_PROVIDER', { infer: true });
        if (provider === 'r2') return r2;
        if (provider === 'supabase') return supabase;
        return uploadthing;
      },
    },
  ],
  exports: [STORAGE_ADAPTER],
})
export class UploadsModule {}
