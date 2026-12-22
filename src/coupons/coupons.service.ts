import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { normalizeBdPhone } from '../common/contracts.js';
import { isPgUniqueViolation } from '../common/utils/security.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import { coupons, orders } from '../db/schema/index.js';
import { SettingsService } from '../settings/settings.service.js';
import type {
  CreateCouponDto,
  UpdateCouponDto,
  ValidateCouponDto,
} from './coupons.schemas.js';

export type CouponEvaluationResult = {
  couponId: string;
  code: string;
  type: 'percent' | 'fixed' | 'free_delivery';
  discountTotalPaisa: number;
  freeDelivery: boolean;
};

@Injectable()
export class CouponsService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly settingsService: SettingsService,
  ) {}

  async evaluateCoupon(
    dto: ValidateCouponDto,
  ): Promise<CouponEvaluationResult> {
    const now = new Date();
    const code = dto.code.trim().toUpperCase();

    const [coupon] = await this.db
      .select()
      .from(coupons)
      .where(eq(coupons.code, code))
      .limit(1);

    if (!coupon || !coupon.isActive) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Coupon code is invalid or inactive.',
        code: 'INVALID_COUPON',
      });
    }

    if (coupon.startsAt && coupon.startsAt > now) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'This coupon is not active yet.',
        code: 'COUPON_NOT_STARTED',
      });
    }

    if (coupon.endsAt && coupon.endsAt <= now) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'This coupon has expired.',
        code: 'COUPON_EXPIRED',
      });
    }

    if (dto.subtotalPaisa < coupon.minSubtotal) {
      throw new BadRequestException({
        statusCode: 400,
        message: `Minimum order subtotal for this coupon is ৳${Math.round(coupon.minSubtotal / 100)}.`,
        code: 'COUPON_MIN_SUBTOTAL',
      });
    }

    if (
      coupon.usageLimit !== null &&
      coupon.usedCount >= coupon.usageLimit
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'This coupon has reached its usage limit.',
        code: 'COUPON_LIMIT_REACHED',
      });
    }

    if (coupon.perCustomerLimit !== null && dto.phone) {
      let phoneNormalized: string;
      try {
        phoneNormalized = normalizeBdPhone(dto.phone);
      } catch {
        phoneNormalized = dto.phone.trim();
      }
      const [usageRow] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            eq(orders.couponId, coupon.id),
            eq(orders.phoneNormalized, phoneNormalized),
            ne(orders.status, 'cancelled'),
          ),
        );
      if ((usageRow?.count ?? 0) >= coupon.perCustomerLimit) {
        throw new BadRequestException({
          statusCode: 400,
          message: 'You have already used this coupon.',
          code: 'COUPON_CUSTOMER_LIMIT',
        });
      }
    }

    let discountTotalPaisa = 0;
    let freeDelivery = false;

    if (coupon.type === 'percent') {
      discountTotalPaisa = Math.floor((dto.subtotalPaisa * coupon.value) / 100);
      if (coupon.maxDiscount !== null) {
        discountTotalPaisa = Math.min(discountTotalPaisa, coupon.maxDiscount);
      }
      discountTotalPaisa = Math.min(discountTotalPaisa, dto.subtotalPaisa);
    } else if (coupon.type === 'fixed') {
      discountTotalPaisa = Math.min(coupon.value, dto.subtotalPaisa);
    } else if (coupon.type === 'free_delivery') {
      freeDelivery = true;
      if (dto.deliveryZone) {
        const publicSettings = await this.settingsService.getPublicSettings();
        const zoneCharge =
          dto.deliveryZone === 'inside_dhaka'
            ? publicSettings.deliveryCharges.insideDhakaPaisa
            : publicSettings.deliveryCharges.outsideDhakaPaisa;
        discountTotalPaisa = zoneCharge;
      }
    }

    return {
      couponId: coupon.id,
      code: coupon.code,
      type: coupon.type,
      discountTotalPaisa,
      freeDelivery,
    };
  }

  async listAdminCoupons(page = 1, limit = 20) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const [[{ total }], items] = await Promise.all([
      this.db.select({ total: sql<number>`count(*)::int` }).from(coupons),
      this.db
        .select()
        .from(coupons)
        .orderBy(desc(coupons.createdAt))
        .limit(safeLimit)
        .offset((safePage - 1) * safeLimit),
    ]);

    return {
      items,
      meta: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / safeLimit),
      },
    };
  }

  async createCoupon(dto: CreateCouponDto) {
    try {
      const [created] = await this.db
        .insert(coupons)
        .values({
          code: dto.code.toUpperCase(),
          type: dto.type,
          value: dto.value,
          minSubtotal: dto.minSubtotal,
          maxDiscount: dto.maxDiscount ?? null,
          startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
          endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          usageLimit: dto.usageLimit ?? null,
          perCustomerLimit: dto.perCustomerLimit ?? null,
          isActive: dto.isActive,
        })
        .returning();
      return created;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'A coupon with this code already exists',
          code: 'DUPLICATE_COUPON',
        });
      }
      throw error;
    }
  }

  async updateCoupon(id: string, dto: UpdateCouponDto) {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.code !== undefined) patch.code = dto.code.toUpperCase();
    if (dto.type !== undefined) patch.type = dto.type;
    if (dto.value !== undefined) patch.value = dto.value;
    if (dto.minSubtotal !== undefined) patch.minSubtotal = dto.minSubtotal;
    if (dto.maxDiscount !== undefined) patch.maxDiscount = dto.maxDiscount;
    if (dto.startsAt !== undefined) {
      patch.startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    }
    if (dto.endsAt !== undefined) {
      patch.endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    }
    if (dto.usageLimit !== undefined) patch.usageLimit = dto.usageLimit;
    if (dto.perCustomerLimit !== undefined) {
      patch.perCustomerLimit = dto.perCustomerLimit;
    }
    if (dto.isActive !== undefined) patch.isActive = dto.isActive;

    try {
      const [updated] = await this.db
        .update(coupons)
        .set(patch)
        .where(eq(coupons.id, id))
        .returning();
      if (!updated) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Coupon not found',
          code: 'COUPON_NOT_FOUND',
        });
      }
      return updated;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'A coupon with this code already exists',
          code: 'DUPLICATE_COUPON',
        });
      }
      throw error;
    }
  }

  async deleteCoupon(id: string) {
    const [deleted] = await this.db
      .delete(coupons)
      .where(eq(coupons.id, id))
      .returning({ id: coupons.id });
    if (!deleted) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Coupon not found',
        code: 'COUPON_NOT_FOUND',
      });
    }
    return { deleted: true, id: deleted.id };
  }
}
