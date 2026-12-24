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
  brandName: 'HeFly',
  hotline: '+8809612-345678',
  whatsappNumber: '+8801700000000',
  email: 'support@hefly.shop',
  address: 'House 12, Road 11, Banani, Dhaka 1213, Bangladesh',
  businessHours: 'Daily, 10:00 AM – 10:00 PM',
  facebookUrl: 'https://facebook.com/heflybd',
  instagramUrl: 'https://instagram.com/heflybd',
  tiktokUrl: 'https://tiktok.com/@heflybd',
  youtubeUrl: 'https://youtube.com/@heflybd',
  whatsappUrl: 'https://wa.me/8801700000000',
  mapEnabled: false,
  mapTitle: 'Visit HeFly',
  mapAddressLabel: '',
  mapEmbedUrl: null as string | null,
  mapDirectionsUrl: null as string | null,
};

function mergeShopContact(
  raw: Partial<typeof DEFAULT_SHOP_CONTACT> | undefined,
): typeof DEFAULT_SHOP_CONTACT {
  return {
    brandName: raw?.brandName ?? DEFAULT_SHOP_CONTACT.brandName,
    hotline: raw?.hotline ?? DEFAULT_SHOP_CONTACT.hotline,
    whatsappNumber: raw?.whatsappNumber ?? DEFAULT_SHOP_CONTACT.whatsappNumber,
    email: raw?.email ?? DEFAULT_SHOP_CONTACT.email,
    address: raw?.address ?? DEFAULT_SHOP_CONTACT.address,
    businessHours: raw?.businessHours ?? DEFAULT_SHOP_CONTACT.businessHours,
    facebookUrl: raw?.facebookUrl ?? DEFAULT_SHOP_CONTACT.facebookUrl,
    instagramUrl: raw?.instagramUrl ?? DEFAULT_SHOP_CONTACT.instagramUrl,
    tiktokUrl: raw?.tiktokUrl ?? DEFAULT_SHOP_CONTACT.tiktokUrl,
    youtubeUrl: raw?.youtubeUrl ?? DEFAULT_SHOP_CONTACT.youtubeUrl,
    whatsappUrl: raw?.whatsappUrl ?? DEFAULT_SHOP_CONTACT.whatsappUrl,
    mapEnabled: Boolean(raw?.mapEnabled ?? DEFAULT_SHOP_CONTACT.mapEnabled),
    mapTitle: raw?.mapTitle ?? DEFAULT_SHOP_CONTACT.mapTitle,
    mapAddressLabel: raw?.mapAddressLabel ?? DEFAULT_SHOP_CONTACT.mapAddressLabel,
    mapEmbedUrl: raw?.mapEmbedUrl ?? DEFAULT_SHOP_CONTACT.mapEmbedUrl,
    mapDirectionsUrl:
      raw?.mapDirectionsUrl ?? DEFAULT_SHOP_CONTACT.mapDirectionsUrl,
  };
}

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

const DEFAULT_BRAND = {
  siteName: 'HeFly',
  siteTagline: 'Everyday Menswear Built Right.',
  headerLogoUrl: null as string | null,
  footerLogoUrl: null as string | null,
  faviconUrl: null as string | null,
  ogImageUrl: null as string | null,
  announcementText: '',
};

function mergeBrand(
  raw: Partial<typeof DEFAULT_BRAND> | undefined,
): typeof DEFAULT_BRAND {
  return {
    siteName: raw?.siteName?.trim() || DEFAULT_BRAND.siteName,
    siteTagline: raw?.siteTagline?.trim() ?? DEFAULT_BRAND.siteTagline,
    headerLogoUrl: raw?.headerLogoUrl ?? null,
    footerLogoUrl: raw?.footerLogoUrl ?? null,
    faviconUrl: raw?.faviconUrl ?? null,
    ogImageUrl: raw?.ogImageUrl ?? null,
    announcementText: raw?.announcementText ?? '',
  };
}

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
    const shopContact = mergeShopContact(
      map.get('shop_contact') as Partial<typeof DEFAULT_SHOP_CONTACT> | undefined,
    );
    const orderProtection =
      (map.get('order_protection') as typeof DEFAULT_ORDER_PROTECTION) ??
      DEFAULT_ORDER_PROTECTION;
    const aiAssistant =
      (map.get('ai_assistant') as typeof DEFAULT_AI_ASSISTANT) ??
      DEFAULT_AI_ASSISTANT;
    const brand = mergeBrand(
      map.get('brand') as Partial<typeof DEFAULT_BRAND> | undefined,
    );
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
      brand,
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
      } else if (
        row.key === 'shop_contact' &&
        row.value &&
        typeof row.value === 'object'
      ) {
        result[row.key] = mergeShopContact(
          row.value as Partial<typeof DEFAULT_SHOP_CONTACT>,
        );
      } else if (
        row.key === 'brand' &&
        row.value &&
        typeof row.value === 'object'
      ) {
        result[row.key] = mergeBrand(
          row.value as Partial<typeof DEFAULT_BRAND>,
        );
      } else {
        result[row.key] = row.value;
      }
    }
    if (!result.brand) {
      result.brand = DEFAULT_BRAND;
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
    this.revalidation?.revalidateShop([
      '/',
      '/shop',
      '/cart',
      '/checkout',
      '/contact',
      '/track-order',
      '/order-success',
    ]);
    return this.getAllSettings();
  }
}
