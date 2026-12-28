import crypto from 'node:crypto';

export type VerificationMode = 'sandbox_otp' | 'signed_link';

interface ChallengeRecord {
  challengeRef: string;
  userId: string;
  taskId: string;
  mode: VerificationMode;
  secretDigest: string;
  expiresAtMs: number;
  consumed: boolean;
  attempts: number;
  createdAtMs: number;
}

export interface IssueChallengeInput {
  userId: string;
  taskId: string;
  mode: VerificationMode;
  expirySeconds: number;
}

export interface IssueChallengeResult {
  challengeRef: string;
  mode: VerificationMode;
  expiresAtMs: number;
  sandboxCode: string;
  signedPath?: string;
}

export interface ConfirmChallengeResult {
  verified: boolean;
  reason?: 'not_found' | 'ownership_mismatch' | 'expired' | 'already_used' | 'too_many_attempts' | 'invalid_proof';
  verificationProof?: string;
  verifiedAt?: string;
  attemptsRemaining?: number;
}

const MAX_ATTEMPTS = 5;
const SIGNING_SECRET =
  process.env.VERIFICATION_SIGNING_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const challenges = new Map<string, ChallengeRecord>();

function computeDigest(challengeRef: string, value: string): string {
  return crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`${challengeRef}:${value}`)
    .digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Periodically purge expired challenges so memory stays bounded
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, rec] of challenges.entries()) {
    if (now > rec.expiresAtMs + 60_000) {
      challenges.delete(key);
    }
  }
}, 60_000);
cleanupTimer.unref();

/**
 * Issues a compliance-first sandboxed OTP or HMAC-signed verification token.
 * No third-party accounts are created and no external credentials are requested.
 */
export function issueVerificationChallenge(input: IssueChallengeInput): IssueChallengeResult {
  const clampedExpiry = Math.max(60, Math.min(1800, Math.floor(input.expirySeconds)));
  const challengeRef = `VER-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const expiresAtMs = Date.now() + clampedExpiry * 1000;

  let sandboxCode: string;
  let signedPath: string | undefined;

  if (input.mode === 'sandbox_otp') {
    sandboxCode = String(crypto.randomInt(100000, 999999));
  } else {
    const tokenBody = crypto.randomBytes(12).toString('base64url');
    const signature = crypto
      .createHmac('sha256', SIGNING_SECRET)
      .update(`${challengeRef}:${tokenBody}:${expiresAtMs}`)
      .digest('base64url')
      .slice(0, 16);
    sandboxCode = `${tokenBody}.${signature}`;
    const params = new URLSearchParams({ ref: challengeRef, token: sandboxCode });
    signedPath = `/verify-sandbox?${params.toString()}`;
  }

  challenges.set(challengeRef, {
    challengeRef,
    userId: input.userId,
    taskId: input.taskId,
    mode: input.mode,
    secretDigest: computeDigest(challengeRef, sandboxCode),
    expiresAtMs,
    consumed: false,
    attempts: 0,
    createdAtMs: Date.now(),
  });

  return {
    challengeRef,
    mode: input.mode,
    expiresAtMs,
    sandboxCode,
    signedPath,
  };
}

/**
 * Validates a sandboxed verification proof with strict expiry, ownership,
 * replay protection, attempt limiting, and timing-safe HMAC comparison.
 */
export function confirmVerificationChallenge(
  userId: string,
  taskId: string,
  challengeRef: string,
  submittedValue: string,
): ConfirmChallengeResult {
  const record = challenges.get(challengeRef);
  if (!record) {
    return { verified: false, reason: 'not_found' };
  }
  if (record.userId !== userId || record.taskId !== taskId) {
    return { verified: false, reason: 'ownership_mismatch' };
  }
  if (record.consumed) {
    return { verified: false, reason: 'already_used' };
  }
  if (Date.now() > record.expiresAtMs) {
    return { verified: false, reason: 'expired' };
  }
  if (record.attempts >= MAX_ATTEMPTS) {
    return { verified: false, reason: 'too_many_attempts', attemptsRemaining: 0 };
  }

  record.attempts += 1;
  const candidateDigest = computeDigest(challengeRef, submittedValue.trim());
  const valid = safeEqualHex(record.secretDigest, candidateDigest);

  if (!valid) {
    return {
      verified: false,
      reason: 'invalid_proof',
      attemptsRemaining: Math.max(0, MAX_ATTEMPTS - record.attempts),
    };
  }

  record.consumed = true;
  const proofSig = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(`approved:${challengeRef}:${userId}:${taskId}`)
    .digest('hex')
    .slice(0, 20)
    .toUpperCase();

  return {
    verified: true,
    verificationProof: `PRF-${proofSig}`,
    verifiedAt: new Date().toISOString(),
  };
}
