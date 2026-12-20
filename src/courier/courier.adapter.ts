import type { CourierProviderName, OrderStatus } from '../common/contracts.js';

export interface BookCourierInput {
  orderNumber: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmountTaka: number;
  note?: string;
}

export interface BookCourierResult {
  provider: CourierProviderName;
  consignmentId: string;
  trackingCode: string;
  rawPayload: Record<string, unknown>;
}

export interface CourierStatusResult {
  providerStatus: string;
  mappedOrderStatus: OrderStatus | null;
  rawPayload: Record<string, unknown>;
}

/**
 * CourierProvider adapter interface (Steadfast default; Pathao/RedX swappable).
 */
export interface CourierProvider {
  readonly providerName: CourierProviderName;
  book(input: BookCourierInput): Promise<BookCourierResult>;
  status(identifier: {
    consignmentId?: string;
    orderNumber?: string;
    trackingCode?: string;
  }): Promise<CourierStatusResult>;
  cancel(consignmentId: string): Promise<void>;
  balance(): Promise<{ balanceTaka: number }>;
}
