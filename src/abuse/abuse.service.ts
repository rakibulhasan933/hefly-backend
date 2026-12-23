import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { Response } from 'express';
import {
  normalizeBdPhone,
  type BlocklistType,
} from '../common/contracts.js';
import {
  hashIp,
  isPgUniqueViolation,
  sha256Hex,
  verifyCheckoutToken,
} from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  blocklist,
  orderItems,
  orders,
  orderStatusHistory,
  productVariants,
  securityEvents,
  stockMovements,
} from '../db/schema/index.js';
import { SettingsService } from '../settings/settings.service.js';
import type {
  CreateBlocklistDto,
  ListBlocklistQueryDto,
} from './abuse.schemas.js';

export type OrderProtectionConfig = {
  turnstileEnabled: boolean;
  maxQtyPerVariant: number;
  maxItemsPerOrder: number;
  maxOpenPendingPerPhone: number;
  pendingAutoCancelHours: number;
  riskReviewThreshold: number;
  requireAdvanceForFlagged: boolean;
  rateLimits: {
    ordersPerPhonePerHour: number;
    ordersPerIpPerHour: number;
    ordersCooldownSeconds: number;
  };
};

const DEFAULT_ORDER_PROTECTION: OrderProtectionConfig = {
  turnstileEnabled: false,
  maxQtyPerVariant: 5,
  maxItemsPerOrder: 10,
  maxOpenPendingPerPhone: 2,
  pendingAutoCancelHours: 24,
  riskReviewThreshold: 50,
  requireAdvanceForFlagged: false,
  rateLimits: {
    ordersPerPhonePerHour: 3,
    ordersPerIpPerHour: 10,
    ordersCooldownSeconds: 30,
  },
};

type RateBucket = {
  timestamps: number[];
};

@Injectable()
export class AbuseService {
  private readonly logger = new Logger(AbuseService.name);
  private readonly buckets = new Map<string, RateBucket>();
  private readonly trackFailures = new Map<
    string,
    { count: number; lockedUntil: number | null; lastAttemptAt: number }
  >();
  private readonly usedCheckoutNonces = new Map<string, number>();

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly settingsService: SettingsService,
  ) {}

  getIpSalt(): string {
    return (
      this.config.get('IP_HASH_SALT', { infer: true }) ||
      'dev-ephemeral-ip-salt-change-in-prod'
    );
  }

  getFormSecret(): string {
    return (
      this.config.get('FORM_TOKEN_SECRET', { infer: true }) ||
      'dev-ephemeral-form-token-secret'
    );
  }

  computeIpHash(ip: string): string {
    return hashIp(ip, this.getIpSalt());
  }

  computeAddressHash(addressLine: string, area: string, district: string): string {
    const normalized = `${addressLine} ${area} ${district}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    return sha256Hex(normalized);
  }

  async getOrderProtectionConfig(): Promise<OrderProtectionConfig> {
    const stored = await this.settingsService.getSetting<
      Partial<OrderProtectionConfig>
    >('order_protection', {});
    return {
      ...DEFAULT_ORDER_PROTECTION,
      ...stored,
      rateLimits: {
        ...DEFAULT_ORDER_PROTECTION.rateLimits,
        ...stored.rateLimits,
      },
    };
  }

  async logSecurityEvent(
    type:
      | 'rate_limited'
      | 'turnstile_failed'
      | 'honeypot'
      | 'order_rejected'
      | 'login_locked',
    identifier: string,
    route: string,
    meta?: Record<string, unknown>,
  ): Promise<void> {
    await this.db.insert(securityEvents).values({
      type,
      keyHash: sha256Hex(identifier),
      route,
      meta: meta ?? null,
    });
  }

  async consumeRateBucket(params: {
    key: string;
    limit: number;
    windowMs: number;
    route: string;
    res?: Response;
  }): Promise<void> {
    const now = Date.now();
    const cutoff = now - params.windowMs;
    const bucket = this.buckets.get(params.key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

    if (bucket.timestamps.length >= params.limit) {
      const oldest = bucket.timestamps[0] ?? now;
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + params.windowMs - now) / 1000),
      );
      if (params.res) {
        params.res.setHeader('Retry-After', String(retryAfterSec));
      }
      await this.logSecurityEvent('rate_limited', params.key, params.route, {
        retryAfterSec,
      });
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many attempts. Please try again in a few minutes.',
          code: 'RATE_LIMITED',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    bucket.timestamps.push(now);
    this.buckets.set(params.key, bucket);
  }

  isTrackLocked(orderNumber: string, phoneNormalized: string): boolean {
    const key = sha256Hex(`${orderNumber.toUpperCase()}:${phoneNormalized}`);
    const entry = this.trackFailures.get(key);
    if (!entry) return false;
    if (entry.lockedUntil && entry.lockedUntil > Date.now()) {
      return true;
    }
    if (entry.lockedUntil && entry.lockedUntil <= Date.now()) {
      this.trackFailures.delete(key);
    }
    return false;
  }

  async recordTrackFailure(
    orderNumber: string,
    phoneNormalized: string,
    route: string,
  ): Promise<void> {
    const key = sha256Hex(`${orderNumber.toUpperCase()}:${phoneNormalized}`);
    const now = Date.now();
    const entry = this.trackFailures.get(key) ?? {
      count: 0,
      lockedUntil: null,
      lastAttemptAt: now,
    };
    if (now - entry.lastAttemptAt > 15 * 60_000) {
      entry.count = 0;
    }
    entry.count += 1;
    entry.lastAttemptAt = now;
    if (entry.count >= 5) {
      entry.lockedUntil = now + 15 * 60_000;
      await this.logSecurityEvent('login_locked', key, route, {
        reason: 'track_lookup_failures',
      });
    }
    this.trackFailures.set(key, entry);
  }

  clearTrackFailures(orderNumber: string, phoneNormalized: string): void {
    const key = sha256Hex(`${orderNumber.toUpperCase()}:${phoneNormalized}`);
    this.trackFailures.delete(key);
  }

  async verifyTurnstileIfEnabled(
    token: string | undefined,
    clientIp: string,
    route: string,
  ): Promise<void> {
    const publicSettings = await this.settingsService.getPublicSettings();
    const envEnabled = this.config.get('TURNSTILE_ENABLED', { infer: true });
    if (!envEnabled && !publicSettings.turnstileEnabled) return;

    const secret = this.config.get('TURNSTILE_SECRET_KEY', { infer: true });
    if (!secret || !token) {
      await this.logSecurityEvent('turnstile_failed', clientIp, route);
      throw new BadRequestException({
        statusCode: 400,
        message: 'Security verification failed. Please try again.',
        code: 'TURNSTILE_FAILED',
      });
    }

    const res = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret,
          response: token,
          remoteip: clientIp,
        }),
      },
    );
    const data = (await res.json()) as { success?: boolean };
    if (!data.success) {
      await this.logSecurityEvent('turnstile_failed', clientIp, route);
      throw new BadRequestException({
        statusCode: 400,
        message: 'Security verification failed. Please try again.',
        code: 'TURNSTILE_FAILED',
      });
    }
  }

  async verifyFormAntiBotChecks(params: {
    honeypot?: string;
    companyWebsite?: string;
    formToken?: string;
    turnstileToken?: string;
    clientIp: string;
    route: string;
  }): Promise<void> {
    if (
      (params.honeypot && params.honeypot.trim().length > 0) ||
      (params.companyWebsite && params.companyWebsite.trim().length > 0)
    ) {
      await this.logSecurityEvent(
        'honeypot',
        this.computeIpHash(params.clientIp),
        params.route,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Unable to submit order. Please refresh and try again.',
        code: 'ORDER_REJECTED',
      });
    }

    const isProd =
      this.config.get('NODE_ENV', { infer: true }) === 'production';
    const bypassMinAge =
      !isProd &&
      this.config.get('CHECKOUT_MIN_AGE_BYPASS', { infer: true }) === true;
    const minAgeMs = bypassMinAge ? 0 : 2000;

    const now = Date.now();
    if (this.usedCheckoutNonces.size > 2000) {
      for (const [k, exp] of this.usedCheckoutNonces.entries()) {
        if (exp <= now) this.usedCheckoutNonces.delete(k);
      }
    }

    const verified = params.formToken
      ? verifyCheckoutToken(
          this.getFormSecret(),
          params.formToken,
          minAgeMs,
          30 * 60 * 1000,
        )
      : { valid: false, reason: 'missing' };

    const nonceUsed =
      verified.nonce !== undefined &&
      (this.usedCheckoutNonces.get(verified.nonce) ?? 0) > now;

    if (!verified.valid || !verified.nonce || nonceUsed) {
      await this.logSecurityEvent(
        'order_rejected',
        this.computeIpHash(params.clientIp),
        params.route,
        { reason: nonceUsed ? 'nonce_replayed' : verified.reason },
      );
      throw new BadRequestException({
        statusCode: 400,
        message:
          verified.reason === 'too_fast'
            ? 'Please wait a moment before submitting your order.'
            : 'Checkout security token expired. Please refresh and try again.',
        code: 'FORM_TOO_FAST',
      });
    }

    this.usedCheckoutNonces.set(verified.nonce, now + 30 * 60 * 1000);

    await this.verifyTurnstileIfEnabled(
      params.turnstileToken,
      params.clientIp,
      params.route,
    );
  }

  validateNameAndAddress(name: string, addressLine: string): void {
    const cleanName = name.trim();
    const letterMatches = cleanName.match(/[a-zA-Z]/g) ?? [];
    if (cleanName.length < 2 || letterMatches.length < 2) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Please enter a valid full name.',
        code: 'INVALID_NAME',
      });
    }

    const cleanAddr = addressLine.trim();
    const addrLetters = cleanAddr.match(/[a-zA-Z0-9]/g) ?? [];
    if (
      cleanAddr.length < 8 ||
      addrLetters.length < 6 ||
      /(.)\1{5,}/.test(cleanAddr)
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Please enter a complete delivery address.',
        code: 'INVALID_ADDRESS',
      });
    }
  }

  async assertNotBlocklisted(params: {
    phoneNormalized: string;
    email?: string;
    addressHash: string;
    ipHash: string;
    route: string;
  }): Promise<void> {
    const now = new Date();
    const checks: Array<ReturnType<typeof and>> = [
      and(
        eq(blocklist.type, 'phone'),
        eq(blocklist.value, params.phoneNormalized),
      ),
      and(
        eq(blocklist.type, 'address_hash'),
        eq(blocklist.value, params.addressHash),
      ),
      and(eq(blocklist.type, 'ip_hash'), eq(blocklist.value, params.ipHash)),
    ];

    if (params.email) {
      checks.push(
        and(
          eq(blocklist.type, 'email'),
          eq(blocklist.value, params.email.toLowerCase()),
        ),
      );
    }

    const [match] = await this.db
      .select({ id: blocklist.id, type: blocklist.type })
      .from(blocklist)
      .where(
        and(
          or(...checks),
          or(isNull(blocklist.expiresAt), gt(blocklist.expiresAt, now)),
        ),
      )
      .limit(1);

    if (match) {
      const publicSettings = await this.settingsService.getPublicSettings();
      await this.logSecurityEvent(
        'order_rejected',
        params.phoneNormalized,
        params.route,
        { reason: 'blocklist_match', blocklistType: match.type },
      );
      throw new ForbiddenException({
        statusCode: 403,
        message: `We couldn't place this order online. Please call us on ${publicSettings.shopContact.hotline}.`,
        code: 'ORDER_BLOCKED',
      });
    }
  }

  async assessCodRisk(params: {
    phoneNormalized: string;
    ipHash: string;
    addressLine: string;
    area: string;
    district: string;
    grandTotalPaisa: number;
    protection: OrderProtectionConfig;
    route: string;
  }): Promise<{
    riskScore: number;
    riskFlags: string[];
    needsReview: boolean;
  }> {
    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [
      [pendingRow],
      [failedRow],
      [ipVelocityRow],
      [deliveredRow],
      recentAddrRows,
    ] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            eq(orders.phoneNormalized, params.phoneNormalized),
            eq(orders.status, 'pending'),
          ),
        ),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            eq(orders.phoneNormalized, params.phoneNormalized),
            or(
              inArray(orders.status, ['returned', 'delivery_failed']),
              and(
                eq(orders.status, 'cancelled'),
                sql`coalesce(${orders.confirmationNote}, '') ilike '%fake%' or coalesce(${orders.confirmationNote}, '') ilike '%unreachable%'`,
              ),
            ),
          ),
        ),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            eq(orders.ipHash, params.ipHash),
            gte(orders.createdAt, last24h),
          ),
        ),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            eq(orders.phoneNormalized, params.phoneNormalized),
            eq(orders.status, 'delivered'),
          ),
        ),
      this.db
        .select({
          phoneNormalized: orders.phoneNormalized,
          shippingSnapshot: orders.shippingSnapshot,
        })
        .from(orders)
        .where(
          and(
            gte(orders.createdAt, last7d),
            ne(orders.phoneNormalized, params.phoneNormalized),
          ),
        )
        .limit(50),
    ]);

    const openPendingCount = pendingRow?.count ?? 0;
    if (openPendingCount >= params.protection.maxOpenPendingPerPhone) {
      const publicSettings = await this.settingsService.getPublicSettings();
      await this.logSecurityEvent(
        'order_rejected',
        params.phoneNormalized,
        params.route,
        { reason: 'max_open_pending_exceeded', openPendingCount },
      );
      throw new BadRequestException({
        statusCode: 400,
        message: `We couldn't place this order online. Please call us on ${publicSettings.shopContact.hotline}.`,
        code: 'OPEN_PENDING_LIMIT',
      });
    }

    let riskScore = 0;
    const riskFlags: string[] = [];

    if ((failedRow?.count ?? 0) > 0) {
      riskScore += 35;
      riskFlags.push('prior_failed_or_fake_order');
    }

    if (openPendingCount >= 1) {
      riskScore += 30;
      riskFlags.push('multiple_open_pending');
    }

    const targetAddrHash = this.computeAddressHash(
      params.addressLine,
      params.area,
      params.district,
    );
    const sharedAddrPhones = new Set<string>();
    for (const row of recentAddrRows) {
      const snap = row.shippingSnapshot;
      if (snap) {
        const h = this.computeAddressHash(
          snap.addressLine,
          snap.area,
          snap.district,
        );
        if (h === targetAddrHash) {
          sharedAddrPhones.add(row.phoneNormalized);
        }
      }
    }
    if (sharedAddrPhones.size >= 1) {
      riskScore += 25;
      riskFlags.push('shared_address_multiple_phones');
    }

    if ((ipVelocityRow?.count ?? 0) >= 3) {
      riskScore += 25;
      riskFlags.push('high_ip_velocity_24h');
    }

    if ((deliveredRow?.count ?? 0) === 0 && params.grandTotalPaisa >= 800_000) {
      riskScore += 20;
      riskFlags.push('high_value_first_order');
    }

    return {
      riskScore,
      riskFlags,
      needsReview: riskScore >= params.protection.riskReviewThreshold,
    };
  }

  /**
   * Auto-cancels and restocks unconfirmed `pending` orders past `expires_at`.
   * Scheduled every 10 minutes and also callable directly in smoke tests.
   */
  @Cron('*/10 * * * *')
  async expireUnconfirmedOrders(now = new Date()): Promise<{
    expiredCount: number;
    expiredOrderNumbers: string[];
  }> {
    const candidates = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
      })
      .from(orders)
      .where(
        and(eq(orders.status, 'pending'), lte(orders.expiresAt, now)),
      )
      .limit(100);

    const expiredOrderNumbers: string[] = [];

    for (const candidate of candidates) {
      const didExpire = await this.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(orders)
          .set({
            status: 'cancelled',
            updatedAt: now,
          })
          .where(
            and(
              eq(orders.id, candidate.id),
              eq(orders.status, 'pending'),
              lte(orders.expiresAt, now),
            ),
          )
          .returning({ id: orders.id, orderNumber: orders.orderNumber });

        if (!updated) return false;

        const items = await tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, updated.id));

        for (const item of items) {
          await tx
            .update(productVariants)
            .set({
              stockQty: sql`${productVariants.stockQty} + ${item.qty}`,
              updatedAt: now,
            })
            .where(eq(productVariants.id, item.variantId));

          await tx.insert(stockMovements).values({
            variantId: item.variantId,
            delta: item.qty,
            reason: 'cancel',
            refId: updated.orderNumber,
            note: 'Auto-cancelled: unconfirmed pending order expired',
          });
        }

        await tx.insert(orderStatusHistory).values({
          orderId: updated.id,
          fromStatus: 'pending',
          toStatus: 'cancelled',
          actor: 'system',
          note: 'Auto-cancelled: unconfirmed pending order expired',
        });

        return true;
      });

      if (didExpire) {
        expiredOrderNumbers.push(candidate.orderNumber);
      }
    }

    if (expiredOrderNumbers.length > 0) {
      this.logger.log(
        `Auto-expired ${expiredOrderNumbers.length} unconfirmed pending orders`,
      );
    }

    return {
      expiredCount: expiredOrderNumbers.length,
      expiredOrderNumbers,
    };
  }

  // ================= ADMIN BLOCKLIST CRUD =================

  async listBlocklist(query: ListBlocklistQueryDto) {
    const conditions = query.type ? [eq(blocklist.type, query.type)] : [];
    const whereClause = conditions.length ? and(...conditions) : undefined;

    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(blocklist)
      .where(whereClause);

    const items = await this.db
      .select()
      .from(blocklist)
      .where(whereClause)
      .orderBy(desc(blocklist.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async addBlocklistEntry(dto: CreateBlocklistDto, adminId: string) {
    let normalizedValue = dto.value.trim();
    if (dto.type === 'phone') {
      normalizedValue = normalizeBdPhone(normalizedValue);
    } else if (dto.type === 'email') {
      normalizedValue = normalizedValue.toLowerCase();
    }

    try {
      const [created] = await this.db
        .insert(blocklist)
        .values({
          type: dto.type,
          value: normalizedValue,
          reason: dto.reason ?? null,
          createdBy: adminId,
          expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        })
        .returning();
      return created;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          message: 'This entry is already on the blocklist',
          code: 'BLOCKLIST_DUPLICATE',
        });
      }
      throw error;
    }
  }

  async upsertPhoneBlock(
    phoneNormalized: string,
    reason: string,
    adminId: string,
  ) {
    await this.db
      .insert(blocklist)
      .values({
        type: 'phone' satisfies BlocklistType,
        value: phoneNormalized,
        reason,
        createdBy: adminId,
      })
      .onConflictDoNothing({
        target: [blocklist.type, blocklist.value],
      });
  }

  async removeBlocklistEntry(id: string) {
    const [deleted] = await this.db
      .delete(blocklist)
      .where(eq(blocklist.id, id))
      .returning({ id: blocklist.id });

    if (!deleted) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Blocklist entry not found',
        code: 'BLOCKLIST_NOT_FOUND',
      });
    }
    return { deleted: true, id: deleted.id };
  }
}
