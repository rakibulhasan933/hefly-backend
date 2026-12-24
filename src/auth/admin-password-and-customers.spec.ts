import bcrypt from 'bcryptjs';
import { describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../common/utils/security.js';
import { CustomersService } from '../customers/customers.service.js';
import {
  adminPasswordResetTokens,
  adminUsers,
  customerAddresses,
  customerDismissedAddresses,
  refreshTokens,
  securityEvents,
} from '../db/schema/index.js';
import { AuthService } from './auth.service.js';

describe('Admin Password Recovery/Change & Customer Addresses Unit Logic', () => {
  it('stores SHA-256 reset token hash cleanly and never exposes raw token for existing or unknown admin emails', async () => {
    const insertedResetRows: Array<Record<string, unknown>> = [];
    let selectCall = 0;

    const mockDb = {
      select: vi.fn(() => {
        selectCall += 1;
        if (selectCall === 1) {
          return {
            from: () => ({
              where: () => ({
                limit: async () => [],
              }),
            }),
          };
        }
        return {
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: 'admin-1',
                  name: 'Owner',
                  email: 'owner@hefly.example',
                  isActive: true,
                },
              ],
            }),
          }),
        };
      }),
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          update: () => ({
            set: () => ({
              where: async () => [],
            }),
          }),
          insert: (table: unknown) => ({
            values: async (vals: Record<string, unknown>) => {
              if (table === adminPasswordResetTokens) {
                insertedResetRows.push(vals);
              }
              return [];
            },
          }),
        };
        return cb(tx);
      }),
    };

    const sendResetSpy = vi.fn(
      async (_input: { to: string; name: string; resetUrl: string }) =>
        undefined,
    );
    const service = new AuthService(
      mockDb as never,
      {
        get: (key: string) =>
          key === 'ADMIN_URL' ? 'https://admin.hefly.example' : undefined,
      } as never,
      { sendAdminPasswordResetEmail: sendResetSpy } as never,
      {} as never,
    );

    const unknownRes = await service.requestAdminPasswordReset({
      email: 'nobody@hefly.example',
    });
    const knownRes = await service.requestAdminPasswordReset({
      email: 'owner@hefly.example',
    });

    expect(unknownRes.message).toBe(knownRes.message);
    expect(JSON.stringify(knownRes)).not.toContain('token=');
    expect(sendResetSpy).toHaveBeenCalledTimes(1);

    const sentUrl = sendResetSpy.mock.calls[0]?.[0]?.resetUrl ?? '';
    expect(sentUrl.startsWith('https://admin.hefly.example/reset-password?token=')).toBe(
      true,
    );
    const rawToken = sentUrl.split('token=')[1]!;
    expect(insertedResetRows[0]?.tokenHash).toBe(sha256Hex(rawToken));
    expect(insertedResetRows[0]?.tokenHash).not.toBe(rawToken);
  });

  it('rejects expired reset tokens and revokes active admin sessions on valid reset', async () => {
    const updatedTables: unknown[] = [];
    const insertedEvents: Array<Record<string, unknown>> = [];
    let callIdx = 0;

    const mockDb = {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
        callIdx += 1;
        const row =
          callIdx === 1
            ? {
                id: 'tok-expired',
                adminUserId: 'admin-1',
                usedAt: null,
                expiresAt: new Date(Date.now() - 60_000),
                adminActive: true,
                adminEmail: 'owner@hefly.example',
              }
            : {
                id: 'tok-valid',
                adminUserId: 'admin-1',
                usedAt: null,
                expiresAt: new Date(Date.now() + 600_000),
                adminActive: true,
                adminEmail: 'owner@hefly.example',
              };
        const tx = {
          select: () => ({
            from: () => ({
              innerJoin: () => ({
                where: () => ({
                  limit: async () => [row],
                }),
              }),
            }),
          }),
          update: (table: unknown) => ({
            set: () => ({
              where: async () => {
                updatedTables.push(table);
                return [];
              },
            }),
          }),
          insert: (table: unknown) => ({
            values: async (vals: Record<string, unknown>) => {
              if (table === securityEvents) insertedEvents.push(vals);
              return [];
            },
          }),
        };
        return cb(tx);
      }),
    };

    const service = new AuthService(
      mockDb as never,
      { get: () => undefined } as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.resetAdminPassword({
        token: 'a'.repeat(32),
        newPassword: 'NewPassword123',
        confirmPassword: 'NewPassword123',
      }),
    ).rejects.toThrow();

    const ok = await service.resetAdminPassword({
      token: 'b'.repeat(32),
      newPassword: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    });

    expect(ok.message).toContain('Password updated');
    expect(updatedTables).toContain(adminUsers);
    expect(updatedTables).toContain(adminPasswordResetTokens);
    expect(updatedTables).toContain(refreshTokens);
    expect(insertedEvents[0]?.type).toBe('admin_password_reset');
  });

  it('rejects wrong current password or reuse, and rotates sessions on valid change-password', async () => {
    const oldHash = await bcrypt.hash('OldPass123', 4);
    const revokedTables: unknown[] = [];

    const mockDb = {
      select: vi.fn(() => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: 'admin-1',
                email: 'owner@hefly.example',
                role: 'owner',
                passwordHash: oldHash,
                isActive: true,
              },
            ],
          }),
        }),
      })),
      insert: vi.fn(() => ({
        values: async () => [],
      })),
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          update: (table: unknown) => ({
            set: () => ({
              where: async () => {
                revokedTables.push(table);
                return [];
              },
            }),
          }),
          insert: () => ({
            values: async () => [],
          }),
        };
        return cb(tx);
      }),
    };

    const service = new AuthService(
      mockDb as never,
      {
        get: (key: string) =>
          key === 'JWT_ACCESS_SECRET'
            ? 'test-secret-key-at-least-32-characters'
            : key === 'JWT_REFRESH_TTL_DAYS'
              ? 30
              : undefined,
      } as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.changeAdminPassword('admin-1', {
        currentPassword: 'WrongPassword1',
        newPassword: 'NewPassword123',
        confirmPassword: 'NewPassword123',
      }),
    ).rejects.toThrow(/incorrect/i);

    await expect(
      service.changeAdminPassword('admin-1', {
        currentPassword: 'OldPass123',
        newPassword: 'OldPass123',
        confirmPassword: 'OldPass123',
      }),
    ).rejects.toThrow(/different/i);

    const res = await service.changeAdminPassword('admin-1', {
      currentPassword: 'OldPass123',
      newPassword: 'FreshPassword99',
      confirmPassword: 'FreshPassword99',
    });

    expect(res.message).toContain('Password changed');
    expect(res.session.accessToken.length).toBeGreaterThan(20);
    expect(revokedTables).toContain(refreshTokens);
  });

  it('deletes order-derived customer addresses via customerDismissedAddresses without touching orders', async () => {
    const insertedDismissals: Array<Record<string, unknown>> = [];
    const orderRows = [
      {
        id: 'ord-1',
        orderNumber: 'HF-10110',
        phoneNormalized: '+8801711223344',
        createdAt: new Date(),
        shippingSnapshot: {
          recipientName: 'Tanvir Ahmed',
          phone: '01711223344',
          addressLine: 'House 12, Road 4, Dhanmondi',
          area: 'Dhanmondi',
          district: 'Dhaka',
          zone: 'inside_dhaka' as const,
        },
      },
    ];

    let selectIdx = 0;
    const mockDb = {
      select: vi.fn(() => {
        selectIdx += 1;
        const step = ((selectIdx - 1) % 4) + 1;
        // 1: customer by phone -> none, 2: orders by phone, 3: dbAddrs, 4: dismissed
        if (step === 1) {
          return {
            from: () => ({
              where: () => ({
                limit: async () => [],
              }),
            }),
          };
        }
        if (step === 2) {
          return {
            from: () => ({
              where: () => ({
                orderBy: async () => orderRows,
              }),
            }),
          };
        }
        if (step === 3) {
          return {
            from: () => ({
              where: () => ({
                orderBy: async () => [],
              }),
            }),
          };
        }
        return {
          from: () => ({
            where: async () => [],
          }),
        };
      }),
      insert: vi.fn((table: unknown) => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoNothing: async () => {
            if (table === customerDismissedAddresses) {
              insertedDismissals.push(vals);
            }
          },
        }),
      })),
      update: vi.fn(),
      delete: vi.fn(),
    };

    const service = new CustomersService(
      mockDb as never,
      {} as never,
      {} as never,
    );

    const detail = await service.getAdminCustomerById('+8801711223344');
    expect(detail.addresses).toHaveLength(1);
    expect(detail.addresses[0]?.zoneLabel).toBe('Inside Dhaka');
    expect(detail.addresses[0]?.id.startsWith('order_')).toBe(true);

    const delRes = await service.deleteAdminCustomerAddress(
      '+8801711223344',
      detail.addresses[0]!.id,
      'admin-1',
    );
    expect(delRes.deleted).toBe(true);
    expect(insertedDismissals).toHaveLength(1);
    expect(insertedDismissals[0]?.customerKey).toBe('+8801711223344');
    // Orders table was never updated or deleted
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockDb.delete).not.toHaveBeenCalled();

    // Ensure customerAddresses symbol stays cleanly referenced for schema alignment
    expect(customerAddresses.customerKey.name).toBe('customer_key');
  });
});
