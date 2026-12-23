import crypto from 'node:crypto';
import type { Request } from 'express';

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hashIp(ip: string, salt: string): string {
  return crypto.createHmac('sha256', salt).update(ip).digest('hex');
}

export function getClientIp(req: Request, proxySharedSecret?: string): string {
  if (proxySharedSecret) {
    const secretHeader = req.header('x-hefly-proxy-secret');
    const forwardedUserIp = req.header('x-hefly-client-ip');
    if (
      secretHeader &&
      forwardedUserIp &&
      secretHeader.length === proxySharedSecret.length &&
      crypto.timingSafeEqual(
        Buffer.from(secretHeader),
        Buffer.from(proxySharedSecret),
      )
    ) {
      return forwardedUserIp.trim();
    }
  }
  return req.ip || req.socket.remoteAddress || '0.0.0.0';
}

export function signFormTimestamp(secret: string, issuedAtMs = Date.now()): string {
  const payload = String(issuedAtMs);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyFormTimestamp(
  secret: string,
  token: string,
  minAgeMs = 3000,
  maxAgeMs = 24 * 60 * 60 * 1000,
): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  if (sig.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return false;
  }

  const issuedAt = Number(payload);
  if (!Number.isFinite(issuedAt)) return false;
  const age = Date.now() - issuedAt;
  return age >= minAgeMs && age <= maxAgeMs;
}

export function signCheckoutToken(
  secret: string,
  issuedAtMs = Date.now(),
  nonce = crypto.randomBytes(12).toString('base64url'),
): string {
  const payload = `${issuedAtMs}.${nonce}`;
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyCheckoutToken(
  secret: string,
  token: string,
  minAgeMs = 2000,
  maxAgeMs = 30 * 60 * 1000,
): { valid: boolean; nonce?: string; reason?: string } {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'format' };
  }
  const [issuedRaw, nonce, sig] = parts;
  if (!issuedRaw || !nonce || !sig) {
    return { valid: false, reason: 'format' };
  }

  const payload = `${issuedRaw}.${nonce}`;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  if (
    sig.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
  ) {
    return { valid: false, reason: 'signature' };
  }

  const issuedAt = Number(issuedRaw);
  if (!Number.isFinite(issuedAt)) {
    return { valid: false, reason: 'format' };
  }
  const age = Date.now() - issuedAt;
  if (age > maxAgeMs) {
    return { valid: false, reason: 'expired' };
  }
  if (age < minAgeMs) {
    return { valid: false, reason: 'too_fast' };
  }
  return { valid: true, nonce };
}

export function signOrderReceiptToken(
  secret: string,
  orderNumber: string,
  ttlMs = 24 * 60 * 60 * 1000,
): string {
  const expiresAt = Date.now() + ttlMs;
  const payload = `${orderNumber.trim().toUpperCase()}:${expiresAt}`;
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${expiresAt}.${sig}`;
}

export function verifyOrderReceiptToken(
  secret: string,
  token: string,
  orderNumber: string,
): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expiresRaw, sig] = parts;
  if (!expiresRaw || !sig) return false;
  const expiresAt = Number(expiresRaw);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) {
    return false;
  }

  const payload = `${orderNumber.trim().toUpperCase()}:${expiresRaw}`;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

export function isPgUniqueViolation(error: unknown): boolean {
  for (
    let e = error as { code?: string; cause?: unknown } | undefined;
    e;
    e = e.cause as typeof e
  ) {
    if (e.code === '23505') return true;
  }
  return false;
}
