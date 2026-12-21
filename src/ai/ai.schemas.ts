import { z } from 'zod';
import { aiChatRequestSchema } from '../common/contracts.js';

export { aiChatRequestSchema, type AiChatRequestDto } from '../common/contracts.js';

export const aiRecommendationsQuerySchema = z.object({
  productSlug: z.string().trim().max(180).optional(),
  limit: z.coerce.number().int().min(1).max(8).default(4),
});

export type AiRecommendationsQueryDto = z.infer<
  typeof aiRecommendationsQuerySchema
>;

export type AiChatBodyDto = z.infer<typeof aiChatRequestSchema>;
