import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { adminUsers } from './auth.js';
import { blocklistTypeEnum, securityEventTypeEnum } from './enums.js';

export const blocklist = pgTable(
  'blocklist',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    type: blocklistTypeEnum('type').notNull(),
    value: text('value').notNull(),
    reason: text('reason'),
    createdBy: uuid('created_by').references(() => adminUsers.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('blocklist_type_value_uidx').on(t.type, t.value),
    index('blocklist_expires_at_idx').on(t.expiresAt),
  ],
).enableRLS();

export const securityEvents = pgTable(
  'security_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    type: securityEventTypeEnum('type').notNull(),
    keyHash: text('key_hash').notNull(),
    route: text('route').notNull(),
    meta: jsonb('meta').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('security_events_type_created_idx').on(t.type, t.createdAt),
    index('security_events_created_at_idx').on(t.createdAt),
  ],
).enableRLS();
