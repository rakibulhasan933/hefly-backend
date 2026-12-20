import { z } from 'zod';
import { COUPON_TYPES, DELIVERY_ZONES } from '../common/contracts.js';

export const validateCouponSchema = z.object({
  code: z.string().trim().min(1).max(64).transform((v) => v.toUpperCase()),
  subtotalPaisa: z.number().int().nonnegative(),
  deliveryZone: z.enum(DELIVERY_ZONES).optional(),
  phone: z.string().trim().max(30).optional(),
});
export type ValidateCouponDto = z.infer<typeof validateCouponSchema>;

export const createCouponSchema = z.object({
  code: z.string().trim().min(2).max(64).transform((v) => v.toUpperCase()),
  type: z.enum(COUPON_TYPES),
  value: z.number().int().positive(),
  minSubtotal: z.number().int().nonnegative().default(0),
  maxDiscount: z.number().int().positive().nullable().optional(),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
  usageLimit: z.number().int().positive().nullable().optional(),
  perCustomerLimit: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().default(true),
});
export type CreateCouponDto = z.infer<typeof createCouponSchema>;

export const updateCouponSchema = createCouponSchema.partial();
export type UpdateCouponDto = z.infer<typeof updateCouponSchema>;
