import { Injectable } from '@nestjs/common';

/**
 * Lightweight in-memory TTL cache for public homepage payload.
 * Kept in common/ so CatalogModule and ContentModule can invalidate
 * without circular module dependencies.
 */
@Injectable()
export class HomeCacheService {
  private entry: { data: unknown; expiresAt: number } | null = null;
  private readonly ttlMs = 30_000;

  get<T>(): T | null {
    if (!this.entry) return null;
    if (Date.now() >= this.entry.expiresAt) {
      this.entry = null;
      return null;
    }
    return this.entry.data as T;
  }

  set<T>(data: T): void {
    this.entry = { data, expiresAt: Date.now() + this.ttlMs };
  }

  invalidate(): void {
    this.entry = null;
  }
}
