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

export const shopContactSettingSchema = z.object({
  brandName: z.string().trim().min(1).max(80),
  hotline: z.string().trim().min(1).max(60),
  whatsappNumber: z.string().trim().min(1).max(40),
  email: z.string().trim().email(),
  address: z.string().trim().min(1).max(300),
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
    marketing: marketingSettingSchema.optional(),
    order_protection: orderProtectionSettingSchema.optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one setting group must be provided',
  });

export type UpdateSettingsDto = z.infer<typeof updateSettingsSchema>;
