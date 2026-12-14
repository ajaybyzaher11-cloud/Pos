import crypto from 'node:crypto';
import type { UserRole } from '../src/types.ts';

function getEnvSessionSecret(): string {
  return (process.env.SESSION_SECRET || '').trim();
}

let runtimeSessionSecret = getEnvSessionSecret() || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export interface SessionPayload {
  userId: number;
  role: UserRole;
  exp: number;
}

export function hasEnvSessionSecret(): boolean {
  return Boolean(getEnvSessionSecret());
}

export function setRuntimeSessionSecret(secret: string): void {
  const clean = secret.trim();
  if (clean) {
    runtimeSessionSecret = clean;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function signToken(userId: number, role: UserRole): string {
  const activeSecret = getEnvSessionSecret() || runtimeSessionSecret;
  const payload: SessionPayload = {
    userId: Number(userId),
    role,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', activeSecret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token: string): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const activeSecret = getEnvSessionSecret() || runtimeSessionSecret;
  const expectedSig = crypto.createHmac('sha256', activeSecret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    const numericId = Number(parsed?.userId);
    if (!parsed || !Number.isFinite(numericId) || numericId <= 0 || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Date.now() > parsed.exp) {
      return null;
    }
    return {
      ...parsed,
      userId: numericId,
    };
  } catch {
    return null;
  }
}
