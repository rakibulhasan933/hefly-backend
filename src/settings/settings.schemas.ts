import { z } from 'zod';

export const deliveryChargesSettingSchema = z.object({
  insideDhakaPaisa: z.number().int().nonnegative(),
  outsideDhakaPaisa: z.number().int().nonnegative(),
  freeDeliveryThresholdPaisa: z.number().int().positive().nullable(),
});

export const paymentMethodsSettingSchema = z.object({
  codEnabled: z.boolean(),
  bkashManualEnabled: z.boolean(),
  onlineEnabled: z.boolean(),
  bkashNumber: z.string().trim().min(1).max(60),
  bkashInstructions: z.string().trim().min(1).max(500),
});

export const courierSettingSchema = z.object({
  defaultProvider: z.enum(['steadfast', 'pathao', 'redx']),
  steadfastBaseUrl: z.string().trim().url(),
});

const optionalSocialUrlSchema = z
  .string()
  .trim()
  .max(300)
  .refine(
    (v) => v === '' || /^https?:\/\/.+/i.test(v),
    'Enter a valid http(s) URL or leave blank',
  )
  .default('');

export function sanitizeGoogleMapsEmbedInput(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  if (/<iframe/i.test(candidate)) {
    const srcMatch = candidate.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    if (!srcMatch) {
      throw new Error('Could not find a valid src attribute in the iframe code');
    }
    candidate = (srcMatch[1] || srcMatch[2] || '').trim();
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Enter a valid HTTPS Google Maps embed URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Google Maps embed URL must use HTTPS');
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  const allowedHosts = new Set([
    'www.google.com',
    'google.com',
    'maps.google.com',
  ]);
  if (!allowedHosts.has(host)) {
    throw new Error(
      'Only Google Maps embed URLs (www.google.com/maps/embed or maps.google.com) are allowed',
    );
  }

  if (path.startsWith('/maps/embed')) {
    return parsed.toString();
  }

  if (parsed.searchParams.get('output') === 'embed') {
    return parsed.toString();
  }

  // Convert standard Google Maps query/place share URLs safely to output=embed
  const qParam =
    parsed.searchParams.get('q') || parsed.searchParams.get('query');
  if (qParam) {
    return `https://www.google.com/maps?q=${encodeURIComponent(qParam)}&output=embed`;
  }

  const placeMatch = parsed.pathname.match(/\/maps\/place\/([^/]+)/i);
  if (placeMatch?.[1]) {
    const placeName = decodeURIComponent(placeMatch[1]).replace(/\+/g, ' ');
    return `https://www.google.com/maps?q=${encodeURIComponent(placeName)}&output=embed`;
  }

  const atMatch = parsed.pathname.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (atMatch) {
    return `https://www.google.com/maps?q=${atMatch[1]},${atMatch[2]}&output=embed`;
  }

  if (path.startsWith('/maps')) {
    parsed.searchParams.set('output', 'embed');
    return parsed.toString();
  }

  throw new Error(
    'Only Google Maps embed URLs (www.google.com/maps/embed or maps.google.com/maps) are allowed',
  );
}

export function sanitizeGoogleMapsDirectionsInput(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const candidate = raw.trim();
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Enter a valid HTTPS Google Maps directions URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Google Maps directions URL must use HTTPS');
  }

  const host = parsed.hostname.toLowerCase();
  const allowedHosts = new Set([
    'www.google.com',
    'maps.google.com',
    'google.com',
    'maps.app.goo.gl',
  ]);
  if (!allowedHosts.has(host)) {
    throw new Error('Directions URL must be a valid Google Maps HTTPS link');
  }

  return parsed.toString();
}

export const shopContactSettingSchema = z
  .object({
    brandName: z.string().trim().min(1).max(80),
    hotline: z.string().trim().min(1).max(60),
    whatsappNumber: z.string().trim().min(1).max(40),
    email: z.string().trim().email(),
    address: z.string().trim().min(1).max(300),
    businessHours: z
      .string()
      .trim()
      .max(120)
      .default('Daily, 10:00 AM – 10:00 PM'),
    facebookUrl: optionalSocialUrlSchema,
    instagramUrl: optionalSocialUrlSchema,
    tiktokUrl: optionalSocialUrlSchema,
    youtubeUrl: optionalSocialUrlSchema,
    whatsappUrl: optionalSocialUrlSchema,
    mapEnabled: z.boolean().default(false),
    mapTitle: z.string().trim().max(80).default('Visit HeFly'),
    mapAddressLabel: z.string().trim().max(240).default(''),
    mapEmbedUrl: z.string().max(2000).nullable().optional().default(null),
    mapDirectionsUrl: z.string().max(500).nullable().optional().default(null),
  })
  .transform((val, ctx) => {
    let cleanEmbed: string | null = null;
    try {
      cleanEmbed = sanitizeGoogleMapsEmbedInput(val.mapEmbedUrl);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        path: ['mapEmbedUrl'],
        message:
          err instanceof Error
            ? err.message
            : 'Invalid Google Maps embed URL',
      });
      return z.NEVER;
    }

    let cleanDirections: string | null = null;
    try {
      cleanDirections = sanitizeGoogleMapsDirectionsInput(val.mapDirectionsUrl);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        path: ['mapDirectionsUrl'],
        message:
          err instanceof Error
            ? err.message
            : 'Invalid Google Maps directions URL',
      });
      return z.NEVER;
    }

    if (val.mapEnabled && !cleanEmbed) {
      ctx.addIssue({
        code: 'custom',
        path: ['mapEmbedUrl'],
        message:
          'A valid HTTPS Google Maps embed URL is required when Show Map on Storefront is enabled',
      });
      return z.NEVER;
    }

    return {
      ...val,
      mapTitle: val.mapTitle || 'Visit HeFly',
      mapEmbedUrl: cleanEmbed,
      mapDirectionsUrl: cleanDirections,
    };
  });

export const inventorySettingSchema = z.object({
  defaultLowStockThreshold: z.number().int().min(0).max(500),
});

export const orderProtectionSettingSchema = z.object({
  turnstileEnabled: z.boolean(),
  maxQtyPerVariant: z.number().int().min(1).max(50),
  maxItemsPerOrder: z.number().int().min(1).max(100),
  maxOpenPendingPerPhone: z.number().int().min(1).max(20),
  pendingAutoCancelHours: z.number().int().min(1).max(168),
  riskReviewThreshold: z.number().int().min(1).max(100),
  requireAdvanceForFlagged: z.boolean(),
  rateLimits: z
    .object({
      ordersPerPhonePerHour: z.number().int().min(1).max(100),
      ordersPerIpPerHour: z.number().int().min(1).max(500),
      ordersCooldownSeconds: z.number().int().min(0).max(600),
    })
    .optional(),
});

export const aiAssistantSettingSchema = z.object({
  enabled: z.boolean(),
});

const optionalBrandAssetUrlSchema = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .optional()
  .transform((val, ctx) => {
    if (!val) return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('/brand/') || trimmed.startsWith('/demo/')) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') {
        ctx.addIssue({
          code: 'custom',
          message: 'Brand asset URL must use HTTPS or a /brand/ path',
        });
        return z.NEVER;
      }
      return parsed.toString();
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a valid HTTPS URL or /brand/ path',
      });
      return z.NEVER;
    }
  });

export const brandSettingSchema = z.object({
  siteName: z.string().trim().min(1).max(80).default('HeFly'),
  siteTagline: z
    .string()
    .trim()
    .max(160)
    .default('Everyday Menswear Built Right.'),
  headerLogoUrl: optionalBrandAssetUrlSchema.default(null),
  footerLogoUrl: optionalBrandAssetUrlSchema.default(null),
  faviconUrl: optionalBrandAssetUrlSchema.default(null),
  ogImageUrl: optionalBrandAssetUrlSchema.default(null),
  announcementText: z
    .string()
    .trim()
    .max(160)
    .default('')
    .transform((v) => v.replace(/up\s+to\s+30%\s+off/gi, '').trim()),
});

export const marketingSettingSchema = z.object({
  gtmContainerId: z.string().trim().max(40).default(''),
  metaPixelId: z.string().trim().max(40).default(''),
  metaCapiAccessToken: z.string().trim().max(500).optional(),
  clearMetaCapiToken: z.boolean().optional(),
  metaTestEventCode: z.string().trim().max(60).default(''),
  ga4MeasurementId: z.string().trim().max(40).default(''),
  googleSiteVerification: z.string().trim().max(120).default(''),
  whatsappCloudEnabled: z.boolean().default(false),
  abandonedCartEnabled: z.boolean().default(true),
  abandonedCartDelayMinutes: z.number().int().min(5).max(10080).default(60),
});

export const updateSettingsSchema = z
  .object({
    delivery_charges: deliveryChargesSettingSchema.optional(),
    payment_methods: paymentMethodsSettingSchema.optional(),
    courier: courierSettingSchema.optional(),
    shop_contact: shopContactSettingSchema.optional(),
    inventory: inventorySettingSchema.optional(),
    ai_assistant: aiAssistantSettingSchema.optional(),
    brand: brandSettingSchema.optional(),
    marketing: marketingSettingSchema.optional(),
    order_protection: orderProtectionSettingSchema.optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one setting group must be provided',
  });

export type UpdateSettingsDto = z.infer<typeof updateSettingsSchema>;
