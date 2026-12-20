import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { OrderStatus } from '../common/contracts.js';
import type { AppEnv } from '../config/env.js';
import type {
  BookCourierInput,
  BookCourierResult,
  CourierProvider,
  CourierStatusResult,
} from './courier.adapter.js';

@Injectable()
export class SteadfastCourierAdapter implements CourierProvider {
  readonly providerName = 'steadfast' as const;
  private readonly logger = new Logger(SteadfastCourierAdapter.name);

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  private getCredentials() {
    const apiKey = this.config.get('STEADFAST_API_KEY', { infer: true });
    const secretKey = this.config.get('STEADFAST_SECRET_KEY', { infer: true });
    const baseUrl = this.config
      .get('STEADFAST_BASE_URL', { infer: true })
      .replace(/\/+$/, '');
    return { apiKey, secretKey, baseUrl };
  }

  private isLiveConfigured(): boolean {
    const { apiKey, secretKey } = this.getCredentials();
    return Boolean(apiKey && secretKey);
  }

  mapSteadfastStatus(rawStatus: string): OrderStatus | null {
    const normalized = rawStatus.trim().toLowerCase();
    if (normalized === 'delivered') return 'delivered';
    if (normalized === 'returned') return 'returned';
    if (
      normalized === 'cancelled' ||
      normalized === 'hold' ||
      normalized === 'delivery_failed' ||
      normalized === 'partial_delivered'
    ) {
      return 'delivery_failed';
    }
    return null;
  }

  async book(input: BookCourierInput): Promise<BookCourierResult> {
    if (!this.isLiveConfigured()) {
      this.logger.warn(
        `Steadfast API keys unset; booking ${input.orderNumber} in test/mock mode`,
      );
      return {
        provider: 'steadfast',
        consignmentId: `SF-MOCK-${input.orderNumber}`,
        trackingCode: `TRK-${input.orderNumber}`,
        rawPayload: {
          mock: true,
          invoice: input.orderNumber,
          cod_amount: input.codAmountTaka,
        },
      };
    }

    const { apiKey, secretKey, baseUrl } = this.getCredentials();
    const res = await fetch(`${baseUrl}/create_order`, {
      method: 'POST',
      headers: {
        'Api-Key': apiKey!,
        'Secret-Key': secretKey!,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        invoice: input.orderNumber,
        recipient_name: input.recipientName,
        recipient_phone: input.recipientPhone,
        recipient_address: input.recipientAddress,
        cod_amount: input.codAmountTaka,
        note: input.note ?? '',
      }),
    });

    const data = (await res.json()) as {
      status?: number;
      message?: string;
      consignment?: {
        consignment_id?: number | string;
        tracking_code?: string;
      };
    };

    if (!res.ok || !data.consignment?.consignment_id) {
      throw new InternalServerErrorException({
        statusCode: 502,
        message: data.message || 'Steadfast courier booking failed',
        code: 'COURIER_BOOK_FAILED',
      });
    }

    return {
      provider: 'steadfast',
      consignmentId: String(data.consignment.consignment_id),
      trackingCode: String(data.consignment.tracking_code ?? ''),
      rawPayload: data as unknown as Record<string, unknown>,
    };
  }

  async status(identifier: {
    consignmentId?: string;
    orderNumber?: string;
    trackingCode?: string;
  }): Promise<CourierStatusResult> {
    if (!this.isLiveConfigured()) {
      return {
        providerStatus: 'in_review',
        mappedOrderStatus: null,
        rawPayload: { mock: true, identifier },
      };
    }

    const { apiKey, secretKey, baseUrl } = this.getCredentials();
    const path = identifier.consignmentId
      ? `/status_by_cid/${encodeURIComponent(identifier.consignmentId)}`
      : identifier.orderNumber
        ? `/status_by_invoice/${encodeURIComponent(identifier.orderNumber)}`
        : `/status_by_trackingcode/${encodeURIComponent(identifier.trackingCode ?? '')}`;

    const res = await fetch(`${baseUrl}${path}`, {
      headers: {
        'Api-Key': apiKey!,
        'Secret-Key': secretKey!,
      },
    });
    const data = (await res.json()) as { delivery_status?: string };
    const providerStatus = data.delivery_status ?? 'unknown';
    return {
      providerStatus,
      mappedOrderStatus: this.mapSteadfastStatus(providerStatus),
      rawPayload: data as Record<string, unknown>,
    };
  }

  async cancel(consignmentId: string): Promise<void> {
    if (!this.isLiveConfigured()) {
      this.logger.warn(
        `Steadfast API keys unset; mock-cancelling consignment ${consignmentId}`,
      );
      return;
    }
    const { apiKey, secretKey, baseUrl } = this.getCredentials();
    await fetch(`${baseUrl}/cancel/${encodeURIComponent(consignmentId)}`, {
      method: 'POST',
      headers: {
        'Api-Key': apiKey!,
        'Secret-Key': secretKey!,
      },
    });
  }

  async balance(): Promise<{ balanceTaka: number }> {
    if (!this.isLiveConfigured()) {
      return { balanceTaka: 0 };
    }
    const { apiKey, secretKey, baseUrl } = this.getCredentials();
    const res = await fetch(`${baseUrl}/get_balance`, {
      headers: {
        'Api-Key': apiKey!,
        'Secret-Key': secretKey!,
      },
    });
    const data = (await res.json()) as { current_balance?: number };
    return { balanceTaka: Number(data.current_balance ?? 0) };
  }
}
