import {
  Injectable,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env.js';
import type {
  CreateSignedUploadInput,
  SignedUploadResult,
  StorageAdapter,
} from './storage.adapter.js';

@Injectable()
export class SupabaseStorageAdapter implements StorageAdapter {
  readonly providerName = 'supabase' as const;

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  private getConfigOrThrow() {
    const supabaseUrl = this.config.get('SUPABASE_URL', { infer: true });
    const serviceKey = this.config.get('SUPABASE_SERVICE_ROLE_KEY', {
      infer: true,
    });
    const bucket = this.config.get('SUPABASE_STORAGE_BUCKET', { infer: true });

    if (!supabaseUrl || !serviceKey) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: 'Supabase Storage is not configured',
        code: 'STORAGE_NOT_CONFIGURED',
      });
    }

    return {
      supabaseUrl: supabaseUrl.replace(/\/+$/, ''),
      serviceKey,
      bucket,
    };
  }

  getPublicUrl(objectKey: string): string {
    const supabaseUrl =
      this.config.get('SUPABASE_URL', { infer: true })?.replace(/\/+$/, '') ||
      '';
    const bucket = this.config.get('SUPABASE_STORAGE_BUCKET', { infer: true });
    const cleanKey = objectKey.replace(/^\/+/, '');
    return `${supabaseUrl}/storage/v1/object/public/${bucket}/${cleanKey}`;
  }

  async createSignedUploadUrl(
    input: CreateSignedUploadInput,
  ): Promise<SignedUploadResult> {
    const { supabaseUrl, serviceKey, bucket } = this.getConfigOrThrow();
    const cleanKey = input.objectKey.replace(/^\/+/, '');
    const endpoint = `${supabaseUrl}/storage/v1/object/upload/sign/${bucket}/${cleanKey}`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ upsert: false }),
    });

    if (!res.ok) {
      throw new InternalServerErrorException({
        statusCode: 500,
        message: 'Failed to create signed upload URL',
        code: 'STORAGE_SIGN_FAILED',
      });
    }

    const data = (await res.json()) as { url?: string; signedURL?: string };
    const rawSigned = data.url || data.signedURL;
    if (!rawSigned) {
      throw new InternalServerErrorException({
        statusCode: 500,
        message: 'Invalid signed URL response from storage provider',
        code: 'STORAGE_SIGN_FAILED',
      });
    }

    const uploadUrl = rawSigned.startsWith('http')
      ? rawSigned
      : `${supabaseUrl}/storage/v1${rawSigned.startsWith('/') ? '' : '/'}${rawSigned}`;

    return {
      uploadUrl,
      publicUrl: this.getPublicUrl(cleanKey),
      objectKey: cleanKey,
      expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
      uploadMethod: 'POST',
      uploadBody: 'raw',
    };
  }

  async deleteObject(objectKey: string): Promise<void> {
    const { supabaseUrl, serviceKey, bucket } = this.getConfigOrThrow();
    const cleanKey = objectKey.replace(/^\/+/, '');
    const endpoint = `${supabaseUrl}/storage/v1/object/${bucket}/${cleanKey}`;

    const res = await fetch(endpoint, {
      method: 'DELETE',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
    });

    if (!res.ok && res.status !== 404) {
      throw new InternalServerErrorException({
        statusCode: 500,
        message: 'Failed to delete storage object',
        code: 'STORAGE_DELETE_FAILED',
      });
    }
  }
}
