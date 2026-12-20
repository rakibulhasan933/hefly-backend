export interface SignedUploadResult {
  uploadUrl: string;
  publicUrl: string;
  objectKey: string;
  expiresAt: string;
}

export interface CreateSignedUploadInput {
  objectKey: string;
  contentType: string;
  maxSizeBytes: number;
}

/**
 * StorageAdapter abstracts object storage so Supabase Storage can be
 * swapped to Cloudflare R2 later without changing upload callers.
 */
export interface StorageAdapter {
  readonly providerName: 'supabase' | 'r2';
  createSignedUploadUrl(
    input: CreateSignedUploadInput,
  ): Promise<SignedUploadResult>;
  deleteObject(objectKey: string): Promise<void>;
  getPublicUrl(objectKey: string): string;
}
