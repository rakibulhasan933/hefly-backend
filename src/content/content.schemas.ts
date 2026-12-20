import { z } from 'zod';
import { HOMEPAGE_SECTION_KEYS } from '../common/contracts.js';

export const createBannerSchema = z.object({
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(240).nullable().optional(),
  desktopImageUrl: z.string().trim().min(1).max(500),
  mobileImageUrl: z.string().trim().min(1).max(500),
  linkUrl: z.string().trim().min(1).max(500),
  ctaLabel: z.string().trim().max(60).nullable().optional(),
  pricePaisa: z.number().int().positive().nullable().optional(),
  compareAtPricePaisa: z.number().int().positive().nullable().optional(),
  sortOrder: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
});
export type CreateBannerDto = z.infer<typeof createBannerSchema>;

export const updateBannerSchema = createBannerSchema.partial();
export type UpdateBannerDto = z.infer<typeof updateBannerSchema>;

export const updateHomepageSectionsSchema = z.object({
  sections: z
    .array(
      z.object({
        key: z.enum(HOMEPAGE_SECTION_KEYS),
        sortOrder: z.number().int().min(1).max(50),
        isActive: z.boolean(),
        config: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .min(1),
});
export type UpdateHomepageSectionsDto = z.infer<
  typeof updateHomepageSectionsSchema
>;
