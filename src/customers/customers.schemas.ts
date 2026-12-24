import { z } from 'zod';
import {
  DELIVERY_ZONES,
  RETURN_TYPES,
} from '../common/contracts.js';

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().min(6).max(30).nullable().optional(),
  preferredSize: z.string().trim().max(20).nullable().optional(),
  notificationPrefs: z
    .object({
      orderEmail: z.boolean(),
      promoEmail: z.boolean(),
      smsUpdates: z.boolean(),
    })
    .optional(),
});
export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;

export const createAddressSchema = z.object({
  label: z.string().trim().min(1).max(40).default('Home'),
  recipientName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(6).max(30),
  addressLine: z.string().trim().min(4).max(400),
  area: z.string().trim().min(2).max(120),
  district: z.string().trim().min(2).max(120).default('Dhaka'),
  zone: z.enum(DELIVERY_ZONES).default('inside_dhaka'),
  isDefault: z.boolean().default(false),
});
export type CreateAddressDto = z.infer<typeof createAddressSchema>;

export const updateAddressSchema = createAddressSchema.partial();
export type UpdateAddressDto = z.infer<typeof updateAddressSchema>;

export const addWishlistSchema = z.object({
  productId: z.string().uuid(),
});
export type AddWishlistDto = z.infer<typeof addWishlistSchema>;

export const createReturnRequestSchema = z.object({
  orderId: z.string().uuid(),
  type: z.enum(RETURN_TYPES),
  reason: z.string().trim().min(4).max(500),
  items: z
    .array(
      z.object({
        orderItemId: z.string().uuid(),
        variantId: z.string().uuid(),
        qty: z.number().int().min(1).max(20),
        desiredSize: z.string().trim().max(32).optional(),
        desiredColour: z.string().trim().max(64).optional(),
      }),
    )
    .min(1),
});
export type CreateReturnRequestDto = z.infer<typeof createReturnRequestSchema>;

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type PaginationQueryDto = z.infer<typeof paginationQuerySchema>;

export const adminCustomersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type AdminCustomersQueryDto = z.infer<typeof adminCustomersQuerySchema>;

export const adminDeliveryZoneInputSchema = z
  .enum(['inside_dhaka', 'outside_dhaka', 'Inside Dhaka', 'Outside Dhaka'])
  .transform((val): 'inside_dhaka' | 'outside_dhaka' =>
    val === 'Inside Dhaka' || val === 'inside_dhaka'
      ? 'inside_dhaka'
      : 'outside_dhaka',
  );

export const customerKeyParamSchema = z.string().trim().min(4).max(64);
export const adminAddressIdParamSchema = z.string().trim().min(4).max(80);

export const adminCreateCustomerAddressSchema = z
  .object({
    label: z.string().trim().min(1).max(40).default('Home'),
    recipientName: z.string().trim().min(2).max(120),
    recipientPhone: z.string().trim().min(6).max(30).optional(),
    phone: z.string().trim().min(6).max(30).optional(),
    address: z.string().trim().min(4).max(400).optional(),
    addressLine: z.string().trim().min(4).max(400).optional(),
    area: z.string().trim().max(120).optional(),
    district: z.string().trim().max(120).optional(),
    zone: adminDeliveryZoneInputSchema.default('inside_dhaka'),
    isDefault: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (!val.recipientPhone && !val.phone) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recipientPhone'],
        message: 'Recipient phone number is required.',
      });
    }
    if (!val.address && !val.addressLine) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['address'],
        message: 'Full address is required.',
      });
    }
  });
export type AdminCreateCustomerAddressDto = z.infer<
  typeof adminCreateCustomerAddressSchema
>;

export const adminUpdateCustomerAddressSchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  recipientName: z.string().trim().min(2).max(120).optional(),
  recipientPhone: z.string().trim().min(6).max(30).optional(),
  phone: z.string().trim().min(6).max(30).optional(),
  address: z.string().trim().min(4).max(400).optional(),
  addressLine: z.string().trim().min(4).max(400).optional(),
  area: z.string().trim().max(120).optional(),
  district: z.string().trim().max(120).optional(),
  zone: adminDeliveryZoneInputSchema.optional(),
  isDefault: z.boolean().optional(),
});
export type AdminUpdateCustomerAddressDto = z.infer<
  typeof adminUpdateCustomerAddressSchema
>;
