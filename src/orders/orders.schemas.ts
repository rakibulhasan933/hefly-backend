import { z } from 'zod';
import {
  campaignSourceSchema,
  COURIER_ASSIGN_PROVIDERS,
  DELIVERY_ZONES,
  EXCHANGE_NOTE_STATUSES,
  ORDER_SOURCES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  REFUND_VOUCHER_METHODS,
  RETURN_TYPES,
} from '../common/contracts.js';

export const createOrderSchema = z
  .object({
    recipientName: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(6).max(30),
    email: z
      .string()
      .trim()
      .email()
      .max(254)
      .transform((v) => v.toLowerCase())
      .optional(),
    addressLine: z.string().trim().min(4).max(400),
    city: z.string().trim().min(2).max(120).optional(),
    area: z.string().trim().max(120).optional(),
    district: z.string().trim().max(120).optional(),
    deliveryZone: z.enum(DELIVERY_ZONES).optional(),
    paymentMethod: z.enum(['cod', 'bkash_manual']).default('cod'),
    bkashTxnId: z.string().trim().min(4).max(80).optional(),
    couponCode: z
      .string()
      .trim()
      .max(64)
      .transform((v) => v.toUpperCase())
      .optional(),
    items: z
      .array(
        z.object({
          variantId: z.string().uuid(),
          qty: z.number().int().min(1).max(50),
        }),
      )
      .min(1)
      .max(50),
    campaignSource: campaignSourceSchema.optional(),
    guestToken: z.string().trim().max(120).optional(),
    fbp: z.string().trim().max(180).optional(),
    fbc: z.string().trim().max(255).optional(),
    /** Honeypot fields — must remain empty */
    website: z.string().max(200).optional(),
    companyWebsite: z.string().max(200).optional(),
    formToken: z.string().trim().min(5).max(256).optional(),
    turnstileToken: z.string().max(2048).optional(),
  })
  .superRefine((val, ctx) => {
    const cityVal = (val.city ?? val.district ?? '').trim();
    if (cityVal.length < 2 && !val.deliveryZone) {
      ctx.addIssue({
        code: 'custom',
        path: ['city'],
        message: 'Delivery area is required',
      });
    }
    if (val.paymentMethod === 'bkash_manual' && !val.bkashTxnId) {
      ctx.addIssue({
        code: 'custom',
        path: ['bkashTxnId'],
        message: 'bKash Transaction ID is required for bKash Manual payment',
      });
    }
  });
export type CreateOrderDto = z.infer<typeof createOrderSchema>;

export const receiptQuerySchema = z.object({
  order: z.string().trim().min(3).max(40),
  receipt: z.string().trim().min(10).max(512),
});
export type ReceiptQueryDto = z.infer<typeof receiptQuerySchema>;

export const trackOrderQuerySchema = z.object({
  orderNumber: z.string().trim().min(3).max(40),
  phone: z.string().trim().min(6).max(30),
});
export type TrackOrderQueryDto = z.infer<typeof trackOrderQuerySchema>;

export const adminOrdersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  q: z.string().trim().max(120).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  needsReview: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type AdminOrdersQueryDto = z.infer<typeof adminOrdersQuerySchema>;

export const confirmCallSchema = z.object({
  note: z.string().trim().min(2).max(500),
  confirmOrder: z.boolean().default(false),
});
export type ConfirmCallDto = z.infer<typeof confirmCallSchema>;

export const updateOrderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  note: z.string().trim().max(500).optional(),
});
export type UpdateOrderStatusDto = z.infer<typeof updateOrderStatusSchema>;

export const verifyBkashSchema = z.object({
  action: z.enum(['approve', 'reject']),
  note: z.string().trim().max(300).optional(),
});
export type VerifyBkashDto = z.infer<typeof verifyBkashSchema>;

export const markFakeSchema = z.object({
  reason: z.string().trim().min(2).max(300).default('Fake or unreachable order'),
  blockPhone: z.boolean().default(false),
});
export type MarkFakeDto = z.infer<typeof markFakeSchema>;

export const assignCourierSchema = z
  .object({
    courierProvider: z.enum(COURIER_ASSIGN_PROVIDERS),
    courierName: z.string().trim().max(120).optional(),
    trackingCode: z.string().trim().max(120).optional(),
    note: z.string().trim().max(500).optional(),
    markAsShipped: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (
      val.courierProvider === 'manual' &&
      (!val.courierName || val.courierName.trim().length < 2)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['courierName'],
        message: 'Courier name is required for Other / Manual courier',
      });
    }
  });
export type AssignCourierDto = z.infer<typeof assignCourierSchema>;

export const printBatchOrdersSchema = z.object({
  orderIds: z.array(z.string().uuid()).max(100).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  courier: z.string().trim().max(80).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  q: z.string().trim().max(120).optional(),
  needsReview: z.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});
export type PrintBatchOrdersDto = z.infer<typeof printBatchOrdersSchema>;

export const pickListOrdersSchema = z.object({
  orderIds: z.array(z.string().uuid()).max(200).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  courier: z.string().trim().max(80).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  q: z.string().trim().max(120).optional(),
  needsReview: z.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});
export type PickListOrdersDto = z.infer<typeof pickListOrdersSchema>;

export const createManualOrderSchema = z.object({
  customerName: z.string().trim().min(2).max(120),
  customerPhone: z.string().trim().min(6).max(30),
  customerAddress: z.string().trim().min(4).max(400),
  city: z.enum(['Inside Dhaka', 'Outside Dhaka']),
  orderSource: z
    .enum(ORDER_SOURCES)
    .refine((v) => v !== 'website', 'Select a manual order source')
    .default('phone'),
  paymentMethod: z.enum(PAYMENT_METHODS).default('cod'),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  discountAmountPaisa: z.number().int().min(0).default(0),
  paidAmountPaisa: z.number().int().min(0).optional(),
  status: z.enum(['pending', 'confirmed']).default('confirmed'),
  note: z.string().trim().max(500).optional(),
  items: z
    .array(
      z.object({
        variantId: z.string().uuid(),
        qty: z.number().int().min(1).max(50),
      }),
    )
    .min(1)
    .max(50),
});
export type CreateManualOrderDto = z.infer<typeof createManualOrderSchema>;

const exchangeNoteItemSchema = z.object({
  sku: z.string().trim().max(80).nullable().optional(),
  productName: z.string().trim().min(1).max(200),
  variantLabel: z.string().trim().min(1).max(120),
  qty: z.number().int().min(1).max(50),
  unitPrice: z.number().int().min(0),
});

export const createExchangeNoteSchema = z.object({
  type: z.enum(RETURN_TYPES).default('exchange'),
  reason: z.string().trim().min(2).max(400),
  returnedItems: z.array(exchangeNoteItemSchema).min(1).max(30),
  replacementItems: z.array(exchangeNoteItemSchema).max(30).default([]),
  extraDeliveryFee: z.number().int().min(0).default(0),
  adjustmentAmount: z.number().int().default(0),
  note: z.string().trim().max(500).optional(),
});
export type CreateExchangeNoteDto = z.infer<typeof createExchangeNoteSchema>;

export const updateExchangeNoteSchema = z.object({
  status: z.enum(EXCHANGE_NOTE_STATUSES).optional(),
  note: z.string().trim().max(500).optional(),
});
export type UpdateExchangeNoteDto = z.infer<typeof updateExchangeNoteSchema>;

export const createRefundVoucherSchema = z.object({
  method: z.enum(REFUND_VOUCHER_METHODS),
  accountRef: z.string().trim().min(2).max(140),
  transactionId: z.string().trim().max(120).optional(),
  amount: z.number().int().min(100),
  reason: z.string().trim().min(2).max(300),
  note: z.string().trim().max(500).optional(),
});
export type CreateRefundVoucherDto = z.infer<typeof createRefundVoucherSchema>;

export const listRefundVouchersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListRefundVouchersQueryDto = z.infer<
  typeof listRefundVouchersQuerySchema
>;

export const courierWebhookBodySchema = z.object({
  consignment_id: z.union([z.string(), z.number()]).optional(),
  invoice: z.string().optional(),
  tracking_code: z.string().optional(),
  status: z.string().trim().min(1),
});
export type CourierWebhookBodyDto = z.infer<typeof courierWebhookBodySchema>;
