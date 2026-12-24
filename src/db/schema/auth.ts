import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  adminRoleEnum,
  deliveryZoneEnum,
  tokenUserTypeEnum,
} from './enums.js';

export type CustomerNotificationPrefs = {
  orderEmail: boolean;
  promoEmail: boolean;
  smsUpdates: boolean;
};

export const adminUsers = pgTable(
  'admin_users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    phone: text('phone'),
    passwordHash: text('password_hash').notNull(),
    role: adminRoleEnum('role').notNull().default('staff'),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('admin_users_role_idx').on(t.role)],
).enableRLS();

export const customers = pgTable(
  'customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    phone: text('phone'),
    preferredSize: text('preferred_size'),
    notificationPrefs: jsonb('notification_prefs')
      .$type<CustomerNotificationPrefs>()
      .notNull()
      .default({ orderEmail: true, promoEmail: false, smsUpdates: true }),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('customers_phone_idx').on(t.phone),
    index('customers_deleted_at_idx').on(t.deletedAt),
  ],
).enableRLS();

export const customerAddresses = pgTable(
  'customer_addresses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id').references(() => customers.id, {
      onDelete: 'cascade',
    }),
    /** Stable key: customer UUID (registered) or normalized phone +8801XXXXXXXXX (guest) */
    customerKey: text('customer_key'),
    label: text('label').notNull().default('Home'),
    recipientName: text('recipient_name').notNull(),
    phone: text('phone').notNull(),
    addressLine: text('address_line').notNull(),
    area: text('area').notNull().default('Dhaka'),
    district: text('district').notNull().default('Dhaka'),
    zone: deliveryZoneEnum('zone').notNull().default('inside_dhaka'),
    isDefault: boolean('is_default').notNull().default(false),
    source: text('source').notNull().default('manual'),
    orderSignature: text('order_signature'),
    isDeleted: boolean('is_deleted').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('customer_addresses_customer_idx').on(t.customerId),
    index('customer_addresses_key_idx').on(t.customerKey, t.isDeleted),
  ],
).enableRLS();

export const customerDismissedAddresses = pgTable(
  'customer_dismissed_addresses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerKey: text('customer_key').notNull(),
    addressSignature: text('address_signature').notNull(),
    dismissedBy: uuid('dismissed_by').references(() => adminUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('customer_dismissed_key_idx').on(t.customerKey),
    uniqueIndex('customer_dismissed_sig_uidx').on(
      t.customerKey,
      t.addressSignature,
    ),
  ],
).enableRLS();

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userType: tokenUserTypeEnum('user_type').notNull(),
    userId: uuid('user_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('refresh_tokens_user_idx').on(t.userType, t.userId),
    index('refresh_tokens_expires_at_idx').on(t.expiresAt),
  ],
).enableRLS();

export const emailVerificationTokens = pgTable(
  'email_verification_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('email_verification_tokens_customer_idx').on(t.customerId)],
).enableRLS();

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('password_reset_tokens_customer_idx').on(t.customerId)],
).enableRLS();

export const adminPasswordResetTokens = pgTable(
  'admin_password_reset_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    adminUserId: uuid('admin_user_id')
      .notNull()
      .references(() => adminUsers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('admin_pw_reset_tokens_user_idx').on(t.adminUserId),
    index('admin_pw_reset_tokens_expires_idx').on(t.expiresAt),
  ],
).enableRLS();
