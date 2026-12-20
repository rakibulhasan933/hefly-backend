import { z } from 'zod';
import { BLOCKLIST_TYPES, BD_PHONE_REGEX } from '../common/contracts.js';

export const createBlocklistSchema = z
  .object({
    type: z.enum(BLOCKLIST_TYPES),
    value: z.string().trim().min(2).max(255),
    reason: z.string().trim().max(300).optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === 'ip_hash' && !val.expiresAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiresAt'],
        message: 'IP blocklist entries must include an expiration timestamp',
      });
    }
    if (val.type === 'phone' && !BD_PHONE_REGEX.test(val.value.replace(/[^\d+]/g, ''))) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'Phone blocklist entry must be a valid Bangladesh mobile number',
      });
    }
  });
export type CreateBlocklistDto = z.infer<typeof createBlocklistSchema>;

export const listBlocklistQuerySchema = z.object({
  type: z.enum(BLOCKLIST_TYPES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type ListBlocklistQueryDto = z.infer<typeof listBlocklistQuerySchema>;
