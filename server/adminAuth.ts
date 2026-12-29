import crypto from 'node:crypto';

export interface AdminSessionPayload {
  actor: string;
  method: 'key' | 'telegram' | 'firebase' | 'setup';
  iat: number;
  exp: number;
}

const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET?.trim() ||
  process.env.VERIFICATION_SIGNING_SECRET?.trim() ||
  crypto.randomBytes(32).toString('hex');

// Optional in-memory fallback claim hash (scrypt) ONLY when ADMIN_PANEL_KEY env var is unset
let claimedSetupHash: string | null = null;

function hashPasscodeScrypt(raw: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasscodeScrypt(raw: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derivedBuf = crypto.scryptSync(raw, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (derivedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, expectedBuf);
}

export function getEnvAdminKey(): string {
  return process.env.ADMIN_PANEL_KEY?.trim() || '';
}

export function getTelegramAdminIdSet(): Set<string> {
  const adminRaw = process.env.TELEGRAM_ADMIN_IDS?.trim() || '';
  const ownerRaw = process.env.TELEGRAM_OWNER_ID?.trim() || '';
  const ids = new Set<string>();
  for (const part of `${adminRaw},${ownerRaw}`.split(',')) {
    const cleaned = part.trim();
    if (/^\d+$/.test(cleaned)) ids.add(cleaned);
  }
  return ids;
}

export function isTelegramAdminUser(telegramUserId: string): boolean {
  return getTelegramAdminIdSet().has(String(telegramUserId).trim());
}

export function verifyAdminPanelKey(candidate: string): { ok: boolean; method: 'key' | 'setup' } {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 256) return { ok: false, method: 'key' };

  const envKey = getEnvAdminKey();
  if (envKey) {
    const a = Buffer.from(envKey, 'utf8');
    const b = Buffer.from(trimmed, 'utf8');
    if (a.length !== b.length) return { ok: false, method: 'key' };
    return { ok: crypto.timingSafeEqual(a, b), method: 'key' };
  }

  if (claimedSetupHash) {
    return { ok: verifyPasscodeScrypt(trimmed, claimedSetupHash), method: 'setup' };
  }

  return { ok: false, method: 'key' };
}

export function canClaimInitialAdminKey(): boolean {
  return !getEnvAdminKey() && !claimedSetupHash;
}

export function claimInitialAdminKey(newKey: string): { ok: boolean; error?: string } {
  if (getEnvAdminKey()) {
    return { ok: false, error: 'ADMIN_PANEL_KEY is already configured on the server.' };
  }
  if (claimedSetupHash) {
    return { ok: false, error: 'Initial admin passcode has already been claimed for this server session.' };
  }
  const clean = newKey.trim();
  if (clean.length < 6 || clean.length > 128) {
    return { ok: false, error: 'Passcode must be between 6 and 128 characters.' };
  }
  claimedSetupHash = hashPasscodeScrypt(clean);
  return { ok: true };
}

function signData(dataB64: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET).update(dataB64, 'utf8').digest('base64url');
}

export function createAdminSessionToken(
  actor: string,
  method: AdminSessionPayload['method'],
): { token: string; expiresAt: number } {
  const now = Date.now();
  const payload: AdminSessionPayload = {
    actor: actor.slice(0, 80),
    method,
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const dataB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signData(dataB64);
  return { token: `${dataB64}.${sig}`, expiresAt: payload.exp };
}

export function verifyAdminSessionToken(token: string): AdminSessionPayload | null {
  if (!token || token.length > 2048) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const dataB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!dataB64 || !sig) return null;

  const expected = signData(dataB64);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(dataB64, 'base64url').toString('utf8')) as AdminSessionPayload;
    if (
      !parsed ||
      typeof parsed.actor !== 'string' ||
      typeof parsed.exp !== 'number' ||
      Date.now() >= parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getAdminAuthConfigSummary() {
  const envKeySet = Boolean(getEnvAdminKey());
  return {
    hasAdminKey: envKeySet || Boolean(claimedSetupHash),
    envAdminKeySet: envKeySet,
    needsFirstRunSetup: canClaimInitialAdminKey(),
    hasTelegramAdminIds: getTelegramAdminIdSet().size > 0,
    telegramAdminIdsCount: getTelegramAdminIdSet().size,
    hasTelegramGroup: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_BACKUP_GROUP_ID?.trim()),
    firebaseAdminConfigured: true,
  };
}
