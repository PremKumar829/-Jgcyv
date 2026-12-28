import { auth } from './firebase';
import type {
  PaymentMethod,
  PaymentSummary,
  VerificationChallenge,
  VerificationMode,
  WebhookEventItem,
} from '../types';

async function getIdTokenOrThrow(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first.');
  }
  return user.getIdToken();
}

async function apiRequest<T>(
  url: string,
  options: RequestInit & { requireAuth?: boolean } = {},
): Promise<T> {
  const { requireAuth = true, headers, ...rest } = options;
  const reqHeaders = new Headers(headers);
  reqHeaders.set('Content-Type', 'application/json');

  if (requireAuth) {
    const token = await getIdTokenOrThrow();
    reqHeaders.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(url, {
    ...rest,
    headers: reqHeaders,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (data as { error?: string; message?: string; reason?: string }).error ||
      (data as { message?: string }).message ||
      (data as { reason?: string }).reason ||
      `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export async function issueChallenge(
  taskId: string,
  mode: VerificationMode,
  expirySeconds: number,
): Promise<VerificationChallenge> {
  return apiRequest<VerificationChallenge>('/api/verify/issue', {
    method: 'POST',
    body: JSON.stringify({ taskId, mode, expirySeconds }),
  });
}

export async function confirmChallenge(
  taskId: string,
  challengeRef: string,
  proofValue: string,
): Promise<{ verified: true; verificationProof: string; verifiedAt: string }> {
  return apiRequest('/api/verify/confirm', {
    method: 'POST',
    body: JSON.stringify({ taskId, challengeRef, proofValue }),
  });
}

export async function initiatePayoutAdapter(payload: {
  withdrawalId: string;
  userId: string;
  amount: number;
  method: PaymentMethod;
  payoutHandle: string;
  idempotencyKey: string;
}): Promise<{
  providerRef: string;
  status: 'accepted' | 'duplicate' | 'rejected';
  idempotencyKey: string;
  mode: 'sandbox' | 'live';
  message: string;
}> {
  return apiRequest('/api/payouts/initiate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function simulateWebhookEvent(payload: {
  withdrawalId: string;
  idempotencyKey?: string;
  amount: number;
  eventType: 'payout.settled' | 'payout.failed' | 'deposit.confirmed';
  tamperSignature?: boolean;
}): Promise<{
  simulatedStatus: number;
  message: string;
  event: WebhookEventItem;
  signaturePreview: string;
}> {
  return apiRequest('/api/webhooks/simulate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchWebhookEvents(): Promise<{
  summary: PaymentSummary;
  events: WebhookEventItem[];
}> {
  return apiRequest('/api/webhooks/events', { method: 'GET' });
}

export async function fetchHealth(): Promise<{
  ok: boolean;
  service: string;
  payment: PaymentSummary;
}> {
  return apiRequest('/api/health', { method: 'GET', requireAuth: false });
}

export async function fetchPostgresSchema(): Promise<{
  filename: string;
  dialect: string;
  sql: string;
}> {
  return apiRequest('/api/schema', { method: 'GET', requireAuth: false });
}

export async function fetchTelegramStatus(): Promise<{
  configured: boolean;
  hasBotToken: boolean;
  hasGroupId: boolean;
  hasWebhookSecret: boolean;
  adminIdsCount: number;
  adminEmailsConfigured: number;
  latestBackup: { exportedAt: string; exportedBy: string; counts: Record<string, number> } | null;
}> {
  return apiRequest('/api/telegram/status', { method: 'GET' });
}

export async function sendBackupToGroup(
  filename: string,
  snapshot: Record<string, unknown>,
): Promise<{ ok: true; messageId?: number; filename: string }> {
  return apiRequest('/api/backup/send-to-group', {
    method: 'POST',
    body: JSON.stringify({ filename, snapshot }),
  });
}
