import { z } from 'zod';

export const orderRiskBatchSchema = z.object({
  orderIds: z.array(z.string().uuid()).min(1).max(100),
});
export type OrderRiskBatchDto = z.infer<typeof orderRiskBatchSchema>;

export const productCopyRequestSchema = z.object({
  name: z.string().trim().min(2).max(160),
  category: z.string().trim().max(100).optional(),
  fabricGsm: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(600).optional(),
  basePriceTaka: z.coerce.number().positive().max(500_000),
  includeBangla: z.boolean().default(false),
});
export type ProductCopyRequestDto = z.infer<typeof productCopyRequestSchema>;

export const copilotChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(2000),
});

export const adminAiChatSchema = z.object({
  messages: z.array(copilotChatMessageSchema).min(1).max(20),
});
export type AdminAiChatDto = z.infer<typeof adminAiChatSchema>;
