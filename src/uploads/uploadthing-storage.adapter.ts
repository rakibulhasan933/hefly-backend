import {
  Injectable,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'node:crypto';
import SQIds, { defaultOptions } from 'sqids';
import { UTApi, UTFile } from 'uploadthing/server';
import type { AppEnv } from '../config/env.js';
import type {
  CreateSignedUploadInput,
  DirectUploadInput,
  DirectUploadResult,
  SignedUploadResult,
  StorageAdapter,
} from './storage.adapter.js';

interface DecodedUploadThingToken {
  apiKey: string;
  appId: string;
  regions: string[];
  ingestHost?: string;
}

function djb2(value: string): number {
  let hash = 5381;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    hash = (hash * 33) ^ value.charCodeAt(index);
  }
  return (hash & 0xbfffffff) | ((hash >>> 1) & 0x40000000);
}

function shuffleAlphabet(alphabet: string, seed: string): string {
  const chars = alphabet.split('');
  const seedNumber = djb2(seed);
  for (let index = 0; index < chars.length; index += 1) {
    const swapIndex = ((seedNumber % (index + 1)) + index) % chars.length;
    [chars[index], chars[swapIndex]] = [chars[swapIndex], chars[index]];
  }
  return chars.join('');
}

function generateUploadThingKey(appId: string, fileSeed: string): string {
  const alphabet = shuffleAlphabet(defaultOptions.alphabet, appId);
  const encodedAppId = new SQIds({ alphabet, minLength: 12 }).encode([
    Math.abs(djb2(appId)),
  ]);
  const encodedFileSeed = Buffer.from(fileSeed).toString('base64url');
  return `${encodedAppId}${encodedFileSeed}`;
}

@Injectable()
export class UploadThingStorageAdapter implements StorageAdapter {
  readonly providerName = 'uploadthing' as const;

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  private getTokenOrThrow(): {
    rawToken: string;
    decoded: DecodedUploadThingToken;
  } {
    const rawToken = this.config.get('UPLOADTHING_TOKEN', { infer: true });
    if (!rawToken) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: 'UploadThing storage is not configured',
        code: 'STORAGE_NOT_CONFIGURED',
      });
    }

    try {
      const normalizedToken = rawToken
        .trim()
        .replace(/^['"]|['"]$/g, '')
        .replace(/-/g, '+')
        .replace(/_/g, '/');
      const paddedToken = normalizedToken.padEnd(
        normalizedToken.length + ((4 - (normalizedToken.length % 4)) % 4),
        '=',
      );
      const json = Buffer.from(paddedToken, 'base64').toString('utf8');
      const parsed = JSON.parse(json) as Partial<DecodedUploadThingToken>;
      if (
        !parsed.apiKey ||
        !parsed.appId ||
        !Array.isArray(parsed.regions) ||
        parsed.regions.length === 0
      ) {
        throw new Error('Missing fields in UPLOADTHING_TOKEN');
      }
      return {
        rawToken,
        decoded: {
          apiKey: parsed.apiKey,
          appId: parsed.appId,
          regions: parsed.regions,
          ingestHost: parsed.ingestHost ?? 'ingest.uploadthing.com',
        },
      };
    } catch {
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: 'UPLOADTHING_TOKEN is invalid',
        code: 'STORAGE_NOT_CONFIGURED',
      });
    }
  }

  private getClient(): UTApi {
    const { rawToken } = this.getTokenOrThrow();
    return new UTApi({ token: rawToken });
  }

  getPublicUrl(objectKey: string): string {
    const cleanKey = objectKey.replace(/^\/+/, '');
    const rawToken = this.config.get('UPLOADTHING_TOKEN', { infer: true });
    if (rawToken) {
      try {
        const parsed = JSON.parse(
          Buffer.from(rawToken, 'base64').toString('utf8'),
        ) as Partial<DecodedUploadThingToken>;
        if (parsed.appId) {
          return `https://${parsed.appId}.ufs.sh/f/${cleanKey}`;
        }
      } catch {
        // Fallback to utfs.io if token is unreadable here
      }
    }
    return `https://utfs.io/f/${cleanKey}`;
  }

  async createSignedUploadUrl(
    input: CreateSignedUploadInput,
  ): Promise<SignedUploadResult> {
    const { decoded } = this.getTokenOrThrow();
    const region = decoded.regions[0];
    const cleanKey = generateUploadThingKey(
      decoded.appId,
      `${input.objectKey}-${crypto.randomUUID()}`,
    );
    const ingestBase = `https://${region}.${decoded.ingestHost}/${cleanKey}`;
    const expiresMs = Date.now() + 5 * 60 * 1000;

    const url = new URL(ingestBase);
    url.searchParams.append('expires', expiresMs.toString());
    url.searchParams.append('x-ut-identifier', encodeURIComponent(decoded.appId));
    url.searchParams.append('x-ut-file-name', encodeURIComponent(cleanKey));
    url.searchParams.append(
      'x-ut-file-size',
      encodeURIComponent(input.maxSizeBytes.toString()),
    );
    url.searchParams.append(
      'x-ut-file-type',
      encodeURIComponent(input.contentType),
    );
    url.searchParams.append('x-ut-content-disposition', 'inline');
    url.searchParams.append('x-ut-acl', 'public-read');

    const signature = crypto
      .createHmac('sha256', decoded.apiKey)
      .update(url.toString())
      .digest('hex');
    url.searchParams.append('signature', `hmac-sha256=${signature}`);

    return {
      uploadUrl: url.href,
      publicUrl: this.getPublicUrl(cleanKey),
      objectKey: cleanKey,
      expiresAt: new Date(expiresMs).toISOString(),
      uploadMethod: 'PUT',
      uploadBody: 'form',
    };
  }

  async uploadFile(input: DirectUploadInput): Promise<DirectUploadResult> {
    const utapi = this.getClient();
    const utFile = new UTFile([new Uint8Array(input.data)], input.fileName, {
      type: input.contentType,
    });
    const uploaded = await utapi.uploadFiles(utFile);

    if (uploaded.error || !uploaded.data) {
      throw new InternalServerErrorException({
        statusCode: 500,
        message: uploaded.error?.message ?? 'UploadThing upload failed',
        code: 'STORAGE_UPLOAD_FAILED',
      });
    }

    return {
      objectKey: uploaded.data.key,
      publicUrl: uploaded.data.ufsUrl,
    };
  }

  async deleteObject(objectKey: string): Promise<void> {
    const utapi = this.getClient();
    const res = await utapi.deleteFiles(objectKey.replace(/^\/+/, ''));
    if (!res.success) {
      throw new InternalServerErrorException({
        statusCode: 500,
        message: 'Failed to delete object from UploadThing',
        code: 'STORAGE_DELETE_FAILED',
      });
    }
  }
}
