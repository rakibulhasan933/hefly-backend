import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import type { PublicSettingsDto } from '../common/contracts.js';
import type { AppEnv } from '../config/env.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import { settings } from '../db/schema/index.js';
import type { UpdateSettingsDto } from './settings.schemas.js';

const DEFAULT_DELIVERY_CHARGES = {
  insideDhakaPaisa: 6000,
  outsideDhakaPaisa: 12000,
  freeDeliveryThresholdPaisa: null as number | null,
};

const DEFAULT_PAYMENT_METHODS = {
  codEnabled: true,
  bkashManualEnabled: true,
  onlineEnabled: false,
  bkashNumber: '01700-000000 (DEMO)',
  bkashInstructions:
    'Send Money via bKash to the shop number and submit your Transaction ID.',
};

const DEFAULT_SHOP_CONTACT = {
  brandName: 'Hefly',
  hotline: '+8809612-345678 (DEMO)',
  whatsappNumber: '+8801700000000',
  email: 'support@hefly.example',
  address: 'Dhaka, Bangladesh (DEMO)',
};

const DEFAULT_ORDER_PROTECTION = {
  turnstileEnabled: false,
  maxQtyPerVariant: 5,
  maxItemsPerOrder: 10,
  maxOpenPendingPerPhone: 2,
  pendingAutoCancelHours: 24,
  riskReviewThreshold: 50,
  requireAdvanceForFlagged: false,
};

const DEFAULT_AI_ASSISTANT = {
  enabled: true,
};

const PUBLIC_CACHE_TTL_MS = 30_000;

@Injectable()
export class SettingsService {
  private publicCache: { value: PublicSettingsDto; expiresAt: number } | null =
    null;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  invalidateCache(): void {
    this.publicCache = null;
  }

  async getSetting<T>(key: string, fallback: T): Promise<T> {
    const [row] = await this.db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, key))
      .limit(1);

    if (!row || row.value === null || row.value === undefined) {
      return fallback;
    }
    return row.value as T;
  }

  async getPublicSettings(): Promise<PublicSettingsDto> {
    const now = Date.now();
    if (this.publicCache && this.publicCache.expiresAt > now) {
      return this.publicCache.value;
    }

    const rows = await this.db.select().from(settings);
    const map = new Map<string, unknown>(rows.map((r) => [r.key, r.value]));

    const deliveryCharges =
      (map.get('delivery_charges') as typeof DEFAULT_DELIVERY_CHARGES) ??
      DEFAULT_DELIVERY_CHARGES;
    const paymentMethods =
      (map.get('payment_methods') as typeof DEFAULT_PAYMENT_METHODS) ??
      DEFAULT_PAYMENT_METHODS;
    const shopContact =
      (map.get('shop_contact') as typeof DEFAULT_SHOP_CONTACT) ??
      DEFAULT_SHOP_CONTACT;
    const orderProtection =
      (map.get('order_protection') as typeof DEFAULT_ORDER_PROTECTION) ??
      DEFAULT_ORDER_PROTECTION;
    const aiAssistant =
      (map.get('ai_assistant') as typeof DEFAULT_AI_ASSISTANT) ??
      DEFAULT_AI_ASSISTANT;

    const envTurnstile = this.config.get('TURNSTILE_ENABLED', { infer: true });
    const value: PublicSettingsDto = {
      deliveryCharges,
      paymentMethods,
      shopContact,
      turnstileEnabled: Boolean(
        envTurnstile && orderProtection.turnstileEnabled,
      ),
      aiAssistantEnabled: aiAssistant.enabled ?? true,
    };

    this.publicCache = { value, expiresAt: now + PUBLIC_CACHE_TTL_MS };
    return value;
  }

  async getAllSettings(): Promise<Record<string, unknown>> {
    const rows = await this.db.select().from(settings);
    const result: Record<string, unknown> = {};
    for (const row of rows) {
      result[row.key] = row.value;
    }
    return result;
  }

  async updateSettings(
    adminId: string,
    patch: UpdateSettingsDto,
  ): Promise<Record<string, unknown>> {
    const entries = Object.entries(patch).filter(
      ([, v]) => v !== undefined,
    ) as Array<[string, unknown]>;

    await this.db.transaction(async (tx) => {
      for (const [key, value] of entries) {
        await tx
          .insert(settings)
          .values({
            key,
            value,
            updatedBy: adminId,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: settings.key,
            set: {
              value,
              updatedBy: adminId,
              updatedAt: new Date(),
            },
          });
      }
    });

    this.invalidateCache();
    return this.getAllSettings();
  }
}
