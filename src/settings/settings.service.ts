import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { RevalidationService } from '../common/cache/revalidation.service.js';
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

export type StoredMarketingSetting = {
  gtmContainerId: string;
  metaPixelId: string;
  metaCapiAccessToken?: string;
  metaTestEventCode: string;
  ga4MeasurementId: string;
  googleSiteVerification: string;
  whatsappCloudEnabled: boolean;
  abandonedCartEnabled: boolean;
  abandonedCartDelayMinutes: number;
};

const DEFAULT_MARKETING_SETTING: StoredMarketingSetting = {
  gtmContainerId: '',
  metaPixelId: '',
  metaCapiAccessToken: '',
  metaTestEventCode: '',
  ga4MeasurementId: '',
  googleSiteVerification: '',
  whatsappCloudEnabled: false,
  abandonedCartEnabled: true,
  abandonedCartDelayMinutes: 60,
};

const PUBLIC_CACHE_TTL_MS = 30_000;

@Injectable()
export class SettingsService {
  private publicCache: { value: PublicSettingsDto; expiresAt: number } | null =
    null;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
    @Optional() private readonly revalidation?: RevalidationService,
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
    const marketing = {
      ...DEFAULT_MARKETING_SETTING,
      ...(map.get('marketing') as Partial<StoredMarketingSetting> | undefined),
    };

    const envTurnstile = this.config.get('TURNSTILE_ENABLED', { infer: true });
    const value: PublicSettingsDto = {
      deliveryCharges,
      paymentMethods,
      shopContact,
      turnstileEnabled: Boolean(
        envTurnstile && orderProtection.turnstileEnabled,
      ),
      aiAssistantEnabled: aiAssistant.enabled ?? true,
      tracking: {
        gtmContainerId: marketing.gtmContainerId || '',
        metaPixelId: marketing.metaPixelId || '',
        ga4MeasurementId: marketing.ga4MeasurementId || '',
        googleSiteVerification: marketing.googleSiteVerification || '',
      },
    };

    this.publicCache = { value, expiresAt: now + PUBLIC_CACHE_TTL_MS };
    return value;
  }

  async getMarketingSettingInternal(): Promise<StoredMarketingSetting> {
    const stored = await this.getSetting<Partial<StoredMarketingSetting>>(
      'marketing',
      {},
    );
    return {
      ...DEFAULT_MARKETING_SETTING,
      ...stored,
    };
  }

  async getAllSettings(): Promise<Record<string, unknown>> {
    const rows = await this.db.select().from(settings);
    const result: Record<string, unknown> = {};
    for (const row of rows) {
      if (row.key === 'marketing' && row.value && typeof row.value === 'object') {
        const raw = row.value as Partial<StoredMarketingSetting>;
        result[row.key] = {
          gtmContainerId: raw.gtmContainerId ?? '',
          metaPixelId: raw.metaPixelId ?? '',
          metaCapiAccessTokenSet: Boolean(raw.metaCapiAccessToken),
          metaTestEventCode: raw.metaTestEventCode ?? '',
          ga4MeasurementId: raw.ga4MeasurementId ?? '',
          googleSiteVerification: raw.googleSiteVerification ?? '',
          whatsappCloudEnabled: raw.whatsappCloudEnabled ?? false,
          abandonedCartEnabled: raw.abandonedCartEnabled ?? true,
          abandonedCartDelayMinutes: raw.abandonedCartDelayMinutes ?? 60,
        };
      } else {
        result[row.key] = row.value;
      }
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

    const existingMarketing =
      patch.marketing !== undefined
        ? await this.getMarketingSettingInternal()
        : null;

    await this.db.transaction(async (tx) => {
      for (const [key, rawValue] of entries) {
        let value = rawValue;
        if (key === 'marketing' && rawValue && typeof rawValue === 'object') {
          const incoming = rawValue as Record<string, unknown>;
          const str = (v: unknown) => (typeof v === 'string' ? v : '');
          const incomingToken = str(incoming.metaCapiAccessToken).trim();
          const clearToken = incoming.clearMetaCapiToken === true;
          const nextToken = clearToken
            ? ''
            : incomingToken || existingMarketing?.metaCapiAccessToken || '';

          value = {
            gtmContainerId: str(incoming.gtmContainerId),
            metaPixelId: str(incoming.metaPixelId),
            metaCapiAccessToken: nextToken,
            metaTestEventCode: str(incoming.metaTestEventCode),
            ga4MeasurementId: str(incoming.ga4MeasurementId),
            googleSiteVerification: str(incoming.googleSiteVerification),
            whatsappCloudEnabled: Boolean(incoming.whatsappCloudEnabled),
            abandonedCartEnabled:
              incoming.abandonedCartEnabled !== undefined
                ? Boolean(incoming.abandonedCartEnabled)
                : true,
            abandonedCartDelayMinutes: Number(
              incoming.abandonedCartDelayMinutes ?? 60,
            ),
          } satisfies StoredMarketingSetting;
        }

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
    this.revalidation?.revalidateShop(['/', '/shop', '/cart', '/checkout']);
    return this.getAllSettings();
  }
}
