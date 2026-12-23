export interface SignedUploadResult {
  uploadUrl: string;
  publicUrl: string;
  objectKey: string;
  expiresAt: string;
  uploadMethod: 'PUT' | 'POST';
  uploadBody: 'form' | 'raw';
}

export interface CreateSignedUploadInput {
  objectKey: string;
  contentType: string;
  maxSizeBytes: number;
}

export interface DirectUploadInput {
  fileName: string;
  contentType: string;
  data: Buffer;
}

export interface DirectUploadResult {
  objectKey: string;
  publicUrl: string;
}

/**
 * StorageAdapter abstracts object storage so UploadThing can be
 * swapped to Cloudflare R2 or Supabase Storage without changing callers.
 */
export interface StorageAdapter {
  readonly providerName: 'uploadthing' | 'supabase' | 'r2';
  createSignedUploadUrl(
    input: CreateSignedUploadInput,
  ): Promise<SignedUploadResult>;
  uploadFile?(input: DirectUploadInput): Promise<DirectUploadResult>;
  deleteObject(objectKey: string): Promise<void>;
  getPublicUrl(objectKey: string): string;
}
