import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import bcrypt from 'bcryptjs';
import { and, eq, isNull } from 'drizzle-orm';
import { SignJWT } from 'jose';
import crypto from 'node:crypto';
import type { AdminRole } from '../common/contracts.js';
import {
  getAccessSecretKey,
} from '../common/utils/jwt-secrets.js';
import { hashIp, sha256Hex } from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  adminPasswordResetTokens,
  adminUsers,
  customers,
  emailVerificationTokens,
  passwordResetTokens,
  refreshTokens,
  securityEvents,
} from '../db/schema/index.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type {
  AdminChangePasswordDto,
  AdminForgotPasswordDto,
  AdminResetPasswordDto,
  ForgotPasswordDto,
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
  ResendVerificationDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './auth.schemas.js';

// Precomputed bcrypt hash used so unknown-email login checks run in constant time
const DUMMY_BCRYPT_HASH =
  '$2b$12$C6UzMDM.H6dfI/f/IKcEeO9z2eA6l9q1pA0u7P7kE2T6W1q6wW0e2';

const ACCESS_TTL_SECONDS = 15 * 60;
const LOCKOUT_MAX_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const ADMIN_RESET_TOKEN_TTL_MS = 30 * 60 * 1000;

export type AuthTokensResponse = {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
};

export type CustomerAuthResponse = AuthTokensResponse & {
  user: {
    id: string;
    name: string;
    email: string;
    phone: string | null;
    preferredSize: string | null;
  };
};

export type AdminAuthResponse = AuthTokensResponse & {
  user: {
    id: string;
    name: string;
    email: string;
    role: AdminRole;
  };
};

@Injectable()
export class AuthService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly notifications: NotificationsService,
    private readonly settingsService: SettingsService,
  ) {}

  private getIpSalt(): string {
    return (
      this.config.get('IP_HASH_SALT', { infer: true }) ||
      'dev-ephemeral-ip-salt-change-in-prod'
    );
  }

  private async logSecurityEvent(
    type:
      | 'rate_limited'
      | 'turnstile_failed'
      | 'honeypot'
      | 'order_rejected'
      | 'login_locked'
      | 'admin_password_reset'
      | 'admin_password_changed',
    identifier: string,
    route: string,
  ): Promise<void> {
    await this.db.insert(securityEvents).values({
      type,
      keyHash: sha256Hex(identifier),
      route,
    });
  }

  private async verifyTurnstileIfEnabled(
    token: string | undefined,
    clientIp: string,
    route: string,
  ): Promise<void> {
    const publicSettings = await this.settingsService.getPublicSettings();
    if (!publicSettings.turnstileEnabled) return;

    const secret = this.config.get('TURNSTILE_SECRET_KEY', { infer: true });
    if (!secret || !token) {
      await this.logSecurityEvent('turnstile_failed', clientIp, route);
      throw new BadRequestException({
        statusCode: 400,
        message: 'Verification check failed. Please try again.',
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
        message: 'Verification check failed. Please try again.',
        code: 'TURNSTILE_FAILED',
      });
    }
  }

  private async signAccessToken(payload: {
    sub: string;
    type: 'customer' | 'admin';
    role?: AdminRole;
  }): Promise<string> {
    const ttl = this.config.get('JWT_ACCESS_TTL', { infer: true }) || '15m';
    return new SignJWT({
      type: payload.type,
      ...(payload.role ? { role: payload.role } : {}),
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(payload.sub)
      .setIssuedAt()
      .setExpirationTime(ttl)
      .sign(getAccessSecretKey(this.config));
  }

  private async issueTokenPair(params: {
    userId: string;
    userType: 'customer' | 'admin';
    role?: AdminRole;
  }): Promise<AuthTokensResponse> {
    const accessToken = await this.signAccessToken({
      sub: params.userId,
      type: params.userType,
      role: params.role,
    });

    const rawRefreshToken = crypto.randomBytes(48).toString('base64url');
    const tokenHash = sha256Hex(rawRefreshToken);
    const ttlDays = this.config.get('JWT_REFRESH_TTL_DAYS', { infer: true });
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);

    await this.db.insert(refreshTokens).values({
      userType: params.userType,
      userId: params.userId,
      tokenHash,
      expiresAt,
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      expiresInSeconds: ACCESS_TTL_SECONDS,
    };
  }

  async registerCustomer(
    dto: RegisterDto,
    clientIp: string,
  ): Promise<{ message: string }> {
    const route = '/api/v1/auth/register';
    if (dto.website && dto.website.trim().length > 0) {
      await this.logSecurityEvent(
        'honeypot',
        hashIp(clientIp, this.getIpSalt()),
        route,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Unable to complete registration.',
        code: 'REGISTRATION_REJECTED',
      });
    }

    await this.verifyTurnstileIfEnabled(dto.turnstileToken, clientIp, route);

    const genericMessage =
      'If this email can be registered, a verification link has been sent.';

    const [existing] = await this.db
      .select()
      .from(customers)
      .where(and(eq(customers.email, dto.email), isNull(customers.deletedAt)))
      .limit(1);

    if (existing && existing.emailVerifiedAt) {
      // Do not reveal whether the email is already registered
      return { message: genericMessage };
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    let customerId: string;

    if (existing) {
      await this.db
        .update(customers)
        .set({
          name: dto.name,
          passwordHash,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, existing.id));
      customerId = existing.id;
    } else {
      const [created] = await this.db
        .insert(customers)
        .values({
          name: dto.name,
          email: dto.email,
          passwordHash,
        })
        .returning({ id: customers.id });
      customerId = created.id;
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    await this.db.insert(emailVerificationTokens).values({
      customerId,
      tokenHash: sha256Hex(rawToken),
      expiresAt: new Date(Date.now() + VERIFY_TOKEN_TTL_MS),
    });

    const shopUrl =
      this.config.get('SHOP_URL', { infer: true }) || 'http://localhost:3000';
    await this.notifications.logAndSendEmail({
      to: dto.email,
      template: 'customer_verify_email',
      subject: 'Verify your Hefly account',
      payload: {
        name: dto.name,
        verifyBaseUrl: `${shopUrl}/account/verify`,
      },
    });

    return { message: genericMessage };
  }

  async verifyCustomerEmail(dto: VerifyEmailDto): Promise<CustomerAuthResponse> {
    const tokenHash = sha256Hex(dto.token);
    const now = new Date();

    const [tokenRow] = await this.db
      .select()
      .from(emailVerificationTokens)
      .where(eq(emailVerificationTokens.tokenHash, tokenHash))
      .limit(1);

    if (!tokenRow || tokenRow.usedAt || tokenRow.expiresAt <= now) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Verification link is invalid or has expired.',
        code: 'INVALID_VERIFICATION_TOKEN',
      });
    }

    const customer = await this.db.transaction(async (tx) => {
      await tx
        .update(emailVerificationTokens)
        .set({ usedAt: now })
        .where(eq(emailVerificationTokens.id, tokenRow.id));

      const [updated] = await tx
        .update(customers)
        .set({
          emailVerifiedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(customers.id, tokenRow.customerId),
            isNull(customers.deletedAt),
          ),
        )
        .returning();

      return updated;
    });

    if (!customer) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Account not found.',
        code: 'ACCOUNT_NOT_FOUND',
      });
    }

    const tokens = await this.issueTokenPair({
      userId: customer.id,
      userType: 'customer',
    });

    return {
      ...tokens,
      user: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        preferredSize: customer.preferredSize,
      },
    };
  }

  async resendVerification(
    dto: ResendVerificationDto,
  ): Promise<{ message: string }> {
    const genericMessage =
      'If your account needs verification, a new verification link has been sent.';

    const [customer] = await this.db
      .select()
      .from(customers)
      .where(and(eq(customers.email, dto.email), isNull(customers.deletedAt)))
      .limit(1);

    if (!customer || customer.emailVerifiedAt || !customer.passwordHash) {
      return { message: genericMessage };
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    await this.db.insert(emailVerificationTokens).values({
      customerId: customer.id,
      tokenHash: sha256Hex(rawToken),
      expiresAt: new Date(Date.now() + VERIFY_TOKEN_TTL_MS),
    });

    const shopUrl =
      this.config.get('SHOP_URL', { infer: true }) || 'http://localhost:3000';
    await this.notifications.logAndSendEmail({
      to: customer.email,
      template: 'customer_verify_email',
      subject: 'Verify your Hefly account',
      payload: {
        name: customer.name,
        verifyBaseUrl: `${shopUrl}/account/verify`,
      },
    });

    return { message: genericMessage };
  }

  async loginCustomer(dto: LoginDto): Promise<CustomerAuthResponse> {
    const now = new Date();
    const [customer] = await this.db
      .select()
      .from(customers)
      .where(and(eq(customers.email, dto.email), isNull(customers.deletedAt)))
      .limit(1);

    if (customer?.lockedUntil && customer.lockedUntil > now) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many attempts. Please try again in a few minutes.',
          code: 'ACCOUNT_LOCKED',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const hashToCheck = customer?.passwordHash ?? DUMMY_BCRYPT_HASH;
    const passwordValid = await bcrypt.compare(dto.password, hashToCheck);

    if (!customer || !customer.passwordHash || !passwordValid) {
      if (customer) {
        const nextAttempts = customer.failedLoginAttempts + 1;
        const shouldLock = nextAttempts >= LOCKOUT_MAX_ATTEMPTS;
        await this.db
          .update(customers)
          .set({
            failedLoginAttempts: shouldLock ? 0 : nextAttempts,
            lockedUntil: shouldLock
              ? new Date(Date.now() + LOCKOUT_DURATION_MS)
              : null,
            updatedAt: now,
          })
          .where(eq(customers.id, customer.id));

        if (shouldLock) {
          await this.logSecurityEvent(
            'login_locked',
            customer.email,
            '/api/v1/auth/login',
          );
        }
      }

      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid email or password.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    if (!customer.emailVerifiedAt) {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'Please verify your email before signing in.',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    if (customer.failedLoginAttempts > 0 || customer.lockedUntil) {
      await this.db
        .update(customers)
        .set({
          failedLoginAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(customers.id, customer.id));
    }

    const tokens = await this.issueTokenPair({
      userId: customer.id,
      userType: 'customer',
    });

    return {
      ...tokens,
      user: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        preferredSize: customer.preferredSize,
      },
    };
  }

  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
    const genericMessage =
      'If an account exists for that email, a password reset link has been sent.';

    const [customer] = await this.db
      .select()
      .from(customers)
      .where(and(eq(customers.email, dto.email), isNull(customers.deletedAt)))
      .limit(1);

    if (!customer || !customer.emailVerifiedAt) {
      return { message: genericMessage };
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    await this.db.insert(passwordResetTokens).values({
      customerId: customer.id,
      tokenHash: sha256Hex(rawToken),
      expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
    });

    const shopUrl =
      this.config.get('SHOP_URL', { infer: true }) || 'http://localhost:3000';
    await this.notifications.logAndSendEmail({
      to: customer.email,
      template: 'customer_reset_password',
      subject: 'Reset your Hefly password',
      payload: {
        name: customer.name,
        resetBaseUrl: `${shopUrl}/account/reset-password`,
      },
    });

    return { message: genericMessage };
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const now = new Date();
    const tokenHash = sha256Hex(dto.token);

    const [tokenRow] = await this.db
      .select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, tokenHash))
      .limit(1);

    if (!tokenRow || tokenRow.usedAt || tokenRow.expiresAt <= now) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Password reset link is invalid or has expired.',
        code: 'INVALID_RESET_TOKEN',
      });
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);

    await this.db.transaction(async (tx) => {
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(eq(passwordResetTokens.id, tokenRow.id));

      await tx
        .update(customers)
        .set({
          passwordHash,
          failedLoginAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(customers.id, tokenRow.customerId));

      await tx
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userType, 'customer'),
            eq(refreshTokens.userId, tokenRow.customerId),
            isNull(refreshTokens.revokedAt),
          ),
        );
    });

    return { message: 'Password updated. Please sign in with your new password.' };
  }

  async loginAdmin(dto: LoginDto): Promise<AdminAuthResponse> {
    const [admin] = await this.db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, dto.email))
      .limit(1);

    const hashToCheck = admin?.passwordHash ?? DUMMY_BCRYPT_HASH;
    const passwordValid = await bcrypt.compare(dto.password, hashToCheck);

    if (!admin || !admin.isActive || !passwordValid) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid email or password.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    await this.db
      .update(adminUsers)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(adminUsers.id, admin.id));

    const tokens = await this.issueTokenPair({
      userId: admin.id,
      userType: 'admin',
      role: admin.role,
    });

    return {
      ...tokens,
      user: {
        id: admin.id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
      },
    };
  }

  async refresh(
    dto: RefreshTokenDto,
    expectedUserType: 'customer' | 'admin',
  ): Promise<AuthTokensResponse> {
    const now = new Date();
    const tokenHash = sha256Hex(dto.refreshToken);

    const [existing] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .limit(1);

    if (
      !existing ||
      existing.userType !== expectedUserType ||
      existing.expiresAt <= now
    ) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Session expired. Please sign in again.',
        code: 'INVALID_REFRESH_TOKEN',
      });
    }

    if (existing.revokedAt) {
      // Reuse of a rotated token indicates theft: revoke all active sessions for user
      await this.db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userType, existing.userType),
            eq(refreshTokens.userId, existing.userId),
            isNull(refreshTokens.revokedAt),
          ),
        );
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Session invalidated. Please sign in again.',
        code: 'REFRESH_TOKEN_REUSED',
      });
    }

    let adminRole: AdminRole | undefined;
    if (expectedUserType === 'admin') {
      const [admin] = await this.db
        .select({ role: adminUsers.role, isActive: adminUsers.isActive })
        .from(adminUsers)
        .where(eq(adminUsers.id, existing.userId))
        .limit(1);
      if (!admin || !admin.isActive) {
        throw new UnauthorizedException({
          statusCode: 401,
          message: 'Account inactive.',
          code: 'UNAUTHORIZED',
        });
      }
      adminRole = admin.role;
    } else {
      const [customer] = await this.db
        .select({
          emailVerifiedAt: customers.emailVerifiedAt,
          deletedAt: customers.deletedAt,
        })
        .from(customers)
        .where(eq(customers.id, existing.userId))
        .limit(1);
      if (!customer || customer.deletedAt || !customer.emailVerifiedAt) {
        throw new UnauthorizedException({
          statusCode: 401,
          message: 'Account unavailable.',
          code: 'UNAUTHORIZED',
        });
      }
    }

    await this.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(eq(refreshTokens.id, existing.id));

    return this.issueTokenPair({
      userId: existing.userId,
      userType: expectedUserType,
      role: adminRole,
    });
  }

  async logout(params: {
    userId?: string;
    userType: 'customer' | 'admin';
    refreshToken?: string;
  }): Promise<{ message: string }> {
    const now = new Date();
    if (params.refreshToken) {
      await this.db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.tokenHash, sha256Hex(params.refreshToken)),
            eq(refreshTokens.userType, params.userType),
          ),
        );
    } else if (params.userId) {
      await this.db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userType, params.userType),
            eq(refreshTokens.userId, params.userId),
            isNull(refreshTokens.revokedAt),
          ),
        );
    }

    return { message: 'Signed out successfully.' };
  }

  async requestAdminPasswordReset(
    dto: AdminForgotPasswordDto,
  ): Promise<{ message: string }> {
    const genericMessage =
      'If an account exists for that email, a password reset link has been sent.';

    const [admin] = await this.db
      .select({
        id: adminUsers.id,
        name: adminUsers.name,
        email: adminUsers.email,
        isActive: adminUsers.isActive,
      })
      .from(adminUsers)
      .where(eq(adminUsers.email, dto.email))
      .limit(1);

    if (!admin || !admin.isActive) {
      return { message: genericMessage };
    }

    const now = new Date();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(now.getTime() + ADMIN_RESET_TOKEN_TTL_MS);

    await this.db.transaction(async (tx) => {
      await tx
        .update(adminPasswordResetTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(adminPasswordResetTokens.adminUserId, admin.id),
            isNull(adminPasswordResetTokens.usedAt),
          ),
        );

      await tx.insert(adminPasswordResetTokens).values({
        adminUserId: admin.id,
        tokenHash,
        expiresAt,
      });
    });

    const configuredAdminUrl =
      this.config.get('ADMIN_URL', { infer: true }) || 'http://localhost:3001';
    const adminOrigin = configuredAdminUrl.replace(/\/+$/, '');
    const resetUrl = `${adminOrigin}/reset-password?token=${rawToken}`;

    await this.notifications.sendAdminPasswordResetEmail({
      to: admin.email,
      name: admin.name,
      resetUrl,
    });

    return { message: genericMessage };
  }

  async verifyAdminResetToken(rawToken: string): Promise<{ valid: boolean }> {
    const clean = (rawToken || '').trim();
    if (clean.length < 16) return { valid: false };

    const now = new Date();
    const [row] = await this.db
      .select({
        usedAt: adminPasswordResetTokens.usedAt,
        expiresAt: adminPasswordResetTokens.expiresAt,
        adminActive: adminUsers.isActive,
      })
      .from(adminPasswordResetTokens)
      .innerJoin(
        adminUsers,
        eq(adminPasswordResetTokens.adminUserId, adminUsers.id),
      )
      .where(eq(adminPasswordResetTokens.tokenHash, sha256Hex(clean)))
      .limit(1);

    return {
      valid: Boolean(
        row && row.adminActive && !row.usedAt && row.expiresAt > now,
      ),
    };
  }

  async resetAdminPassword(
    dto: AdminResetPasswordDto,
  ): Promise<{ message: string }> {
    const now = new Date();
    const tokenHash = sha256Hex(dto.token.trim());
    const passwordHash = await bcrypt.hash(dto.newPassword, 12);

    await this.db.transaction(async (tx) => {
      const [tokenRow] = await tx
        .select({
          id: adminPasswordResetTokens.id,
          adminUserId: adminPasswordResetTokens.adminUserId,
          usedAt: adminPasswordResetTokens.usedAt,
          expiresAt: adminPasswordResetTokens.expiresAt,
          adminActive: adminUsers.isActive,
          adminEmail: adminUsers.email,
        })
        .from(adminPasswordResetTokens)
        .innerJoin(
          adminUsers,
          eq(adminPasswordResetTokens.adminUserId, adminUsers.id),
        )
        .where(eq(adminPasswordResetTokens.tokenHash, tokenHash))
        .limit(1);

      if (
        !tokenRow ||
        !tokenRow.adminActive ||
        tokenRow.usedAt ||
        tokenRow.expiresAt <= now
      ) {
        throw new BadRequestException({
          statusCode: 400,
          message: 'This password reset link is invalid or has expired.',
          code: 'INVALID_RESET_TOKEN',
        });
      }

      await tx
        .update(adminUsers)
        .set({ passwordHash, updatedAt: now })
        .where(eq(adminUsers.id, tokenRow.adminUserId));

      await tx
        .update(adminPasswordResetTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(adminPasswordResetTokens.adminUserId, tokenRow.adminUserId),
            isNull(adminPasswordResetTokens.usedAt),
          ),
        );

      await tx
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userType, 'admin'),
            eq(refreshTokens.userId, tokenRow.adminUserId),
            isNull(refreshTokens.revokedAt),
          ),
        );

      await tx.insert(securityEvents).values({
        type: 'admin_password_reset',
        keyHash: sha256Hex(tokenRow.adminEmail),
        route: '/api/v1/admin/auth/reset-password',
      });
    });

    return {
      message:
        'Password updated successfully. Please sign in with your new password.',
    };
  }

  async changeAdminPassword(
    adminId: string,
    dto: AdminChangePasswordDto,
  ): Promise<{ message: string; session: AuthTokensResponse }> {
    const [admin] = await this.db
      .select({
        id: adminUsers.id,
        email: adminUsers.email,
        role: adminUsers.role,
        passwordHash: adminUsers.passwordHash,
        isActive: adminUsers.isActive,
      })
      .from(adminUsers)
      .where(eq(adminUsers.id, adminId))
      .limit(1);

    if (!admin || !admin.isActive) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Admin account not found or inactive.',
        code: 'UNAUTHORIZED',
      });
    }

    const currentValid = await bcrypt.compare(
      dto.currentPassword,
      admin.passwordHash,
    );
    if (!currentValid) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Current password is incorrect.',
        code: 'INVALID_CURRENT_PASSWORD',
      });
    }

    const isSameAsCurrent = await bcrypt.compare(
      dto.newPassword,
      admin.passwordHash,
    );
    if (isSameAsCurrent) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'New password must be different from your current password.',
        code: 'PASSWORD_UNCHANGED',
      });
    }

    const now = new Date();
    const newHash = await bcrypt.hash(dto.newPassword, 12);

    await this.db.transaction(async (tx) => {
      await tx
        .update(adminUsers)
        .set({ passwordHash: newHash, updatedAt: now })
        .where(eq(adminUsers.id, admin.id));

      await tx
        .update(adminPasswordResetTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(adminPasswordResetTokens.adminUserId, admin.id),
            isNull(adminPasswordResetTokens.usedAt),
          ),
        );

      await tx
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userType, 'admin'),
            eq(refreshTokens.userId, admin.id),
            isNull(refreshTokens.revokedAt),
          ),
        );

      await tx.insert(securityEvents).values({
        type: 'admin_password_changed',
        keyHash: sha256Hex(admin.email),
        route: '/api/v1/admin/auth/change-password',
      });
    });

    const session = await this.issueTokenPair({
      userId: admin.id,
      userType: 'admin',
      role: admin.role,
    });

    return {
      message: 'Password changed successfully. Other sessions have been signed out.',
      session,
    };
  }
}
