import { z } from 'zod';
import { campaignSourceSchema } from '../common/contracts.js';

export const addCartItemSchema = z.object({
  variantId: z.string().uuid(),
  qty: z.number().int().min(1).max(20).default(1),
});
export type AddCartItemDto = z.infer<typeof addCartItemSchema>;

export const updateCartItemSchema = z.object({
  qty: z.number().int().min(0).max(20),
});
export type UpdateCartItemDto = z.infer<typeof updateCartItemSchema>;

export const mergeCartSchema = z.object({
  items: z
    .array(
      z.object({
        variantId: z.string().uuid(),
        qty: z.number().int().min(1).max(20),
      }),
    )
    .max(50),
  campaignSource: campaignSourceSchema.optional(),
});
export type MergeCartDto = z.infer<typeof mergeCartSchema>;
