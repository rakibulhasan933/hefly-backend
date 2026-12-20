import {
  getClientIp,
  hashIp,
  sha256Hex,
  signFormTimestamp,
  slugify,
  verifyFormTimestamp,
} from './security.js';
import { formatBdtPaisa, normalizeBdPhone } from '../contracts.js';

describe('Security & Contract Utils', () => {
  it('normalizes valid Bangladesh phone numbers and rejects invalid ones', () => {
    expect(normalizeBdPhone('01712345678')).toBe('+8801712345678');
    expect(normalizeBdPhone('+8801812345678')).toBe('+8801812345678');
    expect(normalizeBdPhone('8801912-345678')).toBe('+8801912345678');
    expect(() => normalizeBdPhone('01212345678')).toThrow();
    expect(() => normalizeBdPhone('0171234')).toThrow();
  });

  it('formats integer paisa as BDT taka string', () => {
    expect(formatBdtPaisa(6000)).toBe('৳60');
    expect(formatBdtPaisa(129000)).toBe('৳1,290');
  });

  it('signs and verifies form timestamps enforcing minimum age', () => {
    const secret = 'test-form-secret-at-least-32-chars!!';
    const tooFast = signFormTimestamp(secret, Date.now() - 500);
    expect(verifyFormTimestamp(secret, tooFast, 3000)).toBe(false);

    const valid = signFormTimestamp(secret, Date.now() - 5000);
    expect(verifyFormTimestamp(secret, valid, 3000)).toBe(true);
    expect(verifyFormTimestamp(secret, `${valid}tamper`, 3000)).toBe(false);
  });

  it('hashes IPs and tokens deterministically without leaking raw values', () => {
    const h1 = hashIp('203.0.113.1', 'salt-1');
    const h2 = hashIp('203.0.113.1', 'salt-2');
    expect(h1).toHaveLength(64);
    expect(h1).not.toBe(h2);
    expect(sha256Hex('abc')).toHaveLength(64);
    expect(slugify('Midnight Jacket (Black)!')).toBe('midnight-jacket-black');
  });

  it('trusts x-hefly-client-ip only when shared proxy secret matches', () => {
    const req = {
      ip: '10.0.0.1',
      socket: { remoteAddress: '10.0.0.1' },
      header: (name: string) => {
        if (name === 'x-hefly-client-ip') return '103.10.20.30';
        if (name === 'x-hefly-proxy-secret') return 'good-secret';
        return undefined;
      },
    } as unknown as Parameters<typeof getClientIp>[0];

    expect(getClientIp(req, 'good-secret')).toBe('103.10.20.30');
    expect(getClientIp(req, 'wrong-secret')).toBe('10.0.0.1');
  });
});
