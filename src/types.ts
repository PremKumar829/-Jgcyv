import type { Timestamp } from 'firebase/firestore';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'devikhusbu862@gmail.com';

export type LanguageCode = 'en' | 'hi';
export type UserRole = 'worker' | 'admin';
export type VerificationMode = 'sandbox_otp' | 'signed_link';
export type TaskStatus = 'active' | 'paused';
export type SubmissionStatus = 'claimed' | 'submitted' | 'expired' | 'approved' | 'rejected';
export type WithdrawalStatus = 'pending' | 'approved' | 'paid' | 'rejected';
export type PaymentMethod = 'upi' | 'bank_sandbox';
export type AppTab = 'bot' | 'wallet' | 'admin' | 'schema';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  language: LanguageCode;
  role: UserRole;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface TaskRecord {
  id: string;
  title: string;
  description: string;
  category: string;
  rewardAmount: number;
  verificationMode: VerificationMode;
  expirySeconds: number;
  maxClaims: number;
  claimedCount: number;
  status: TaskStatus;
  createdBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface SubmissionRecord {
  id: string;
  taskId: string;
  taskTitle: string;
  userId: string;
  userEmail: string;
  userName: string;
  rewardAmount: number;
  queuePosition: number;
  verificationMode: VerificationMode;
  verificationRef: string;
  verificationProof: string;
  status: SubmissionStatus;
  reviewNote: string;
  expiresAtMs: number;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface LedgerEntryRecord {
  id: string;
  userId: string;
  type: 'task_reward' | 'payout_debit' | 'adjustment';
  amount: number;
  currency: 'INR';
  referenceId: string;
  idempotencyKey: string;
  description: string;
  status: 'credited' | 'settled';
  createdAt: Timestamp | null;
}

export interface WithdrawalRecord {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  amount: number;
  method: PaymentMethod;
  payoutHandle: string;
  idempotencyKey: string;
  providerRef: string;
  status: WithdrawalStatus;
  reviewNote: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface AuditLogRecord {
  id: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: Timestamp | null;
}

export interface AppSettings {
  defaultRewardAmount: number;
  minWithdrawalAmount: number;
  defaultExpirySeconds: number;
  supportContact: string;
}

export interface WalletSummary {
  pendingBalance: number;
  approvedBalance: number;
  totalEarned: number;
  withdrawnTotal: number;
  pendingWithdrawals: number;
  completedCount: number;
  pendingCount: number;
  expiredCount: number;
}

export interface VerificationChallenge {
  challengeRef: string;
  mode: VerificationMode;
  expiresAtMs: number;
  sandboxCode: string;
  signedPath?: string;
}

export interface WebhookEventItem {
  eventId: string;
  eventType: string;
  provider: string;
  idempotencyKey: string;
  withdrawalId: string;
  amount: number;
  currency: string;
  signatureValid: boolean;
  duplicate: boolean;
  outcome: 'processed' | 'duplicate_ignored' | 'signature_rejected';
  receivedAt: string;
}

export interface PaymentSummary {
  provider: string;
  mode: 'sandbox' | 'live';
  webhookSecretConfigured: boolean;
  apiKeyConfigured: boolean;
  totalEventsLogged: number;
  processedKeysCount: number;
}

export interface AdminRecord {
  id: string;
  uid: string;
  email: string;
  addedBy: string;
  createdAt: Timestamp | null;
}

export interface BackupSnapshot {
  version: '1.0';
  app: 'TaskDesk';
  exportedAt: string;
  exportedBy: string;
  counts: {
    admins: number;
    tasks: number;
    submissions: number;
    ledger: number;
    withdrawals: number;
    auditLogs: number;
  };
  data: {
    settings: AppSettings | null;
    admins: Array<Record<string, unknown>>;
    tasks: Array<Record<string, unknown>>;
    submissions: Array<Record<string, unknown>>;
    ledger: Array<Record<string, unknown>>;
    withdrawals: Array<Record<string, unknown>>;
    auditLogs: Array<Record<string, unknown>>;
  };
}

export interface TelegramBackupStatus {
  configured: boolean;
  hasBotToken: boolean;
  hasGroupId: boolean;
  hasWebhookSecret: boolean;
  adminIdsCount: number;
}
