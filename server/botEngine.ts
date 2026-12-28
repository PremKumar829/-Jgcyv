import crypto from 'node:crypto';

export type BotLang = 'en' | 'hi';

export interface BotTask {
  id: string;
  title: string;
  instructions: string;
  rewardInr: number;
  durationSeconds: number;
  status: 'open' | 'paused';
  createdAt: number;
}

export interface ActiveClaim {
  submissionId: string;
  taskId: string;
  taskTitle: string;
  taskInstructions: string;
  rewardInr: number;
  userId: string;
  chatId: string;
  otpHash: string;
  otpHint: string; // Last 2 digits masked sandbox preview for internal check only
  otpPreview: string; // Displayed inside compliant sandboxed task card
  attempts: number;
  maxAttempts: number;
  queuePosition: number;
  claimedAt: number;
  expiresAt: number;
}

export type BotSubmissionStatus = 'pending_review' | 'approved' | 'rejected' | 'expired' | 'cancelled';

export interface BotSubmission {
  id: string;
  taskId: string;
  taskTitle: string;
  rewardInr: number;
  userId: string;
  chatId: string;
  userName: string;
  status: BotSubmissionStatus;
  createdAt: number;
  resolvedAt?: number;
}

export interface BotLedgerEntry {
  id: string;
  userId: string;
  type: 'task_reward' | 'withdrawal_hold' | 'withdrawal_paid' | 'withdrawal_refund';
  amountInr: number;
  reference: string;
  note: string;
  createdAt: number;
}

export interface BotWithdrawal {
  id: string;
  userId: string;
  chatId: string;
  userName: string;
  upiId: string;
  amountInr: number;
  status: 'requested' | 'paid' | 'rejected';
  utr?: string;
  createdAt: number;
}

export interface BotUserProfile {
  userId: string;
  chatId: string;
  displayName: string;
  lang: BotLang;
  upiId?: string;
  awaitingOtp: boolean;
  joinedAt: number;
  lastActiveAt: number;
}

const MAX_USERS = 1000;
const MAX_TASKS = 200;
const MAX_SUBMISSIONS = 2000;
const MAX_LEDGER = 5000;
const MAX_WITHDRAWALS = 1000;
const MIN_WITHDRAWAL_INR = 10;
const MAX_OTP_ATTEMPTS = 5;
const UPI_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;

const DEFAULT_TASKS: Omit<BotTask, 'createdAt'>[] = [
  {
    id: 'TD-101',
    title: 'Review Onboarding Copy Clarity',
    instructions: 'Check that the TaskDesk welcome text clearly states the ₹5 reward and 5-minute timer.',
    rewardInr: 5,
    durationSeconds: 300,
    status: 'open',
  },
  {
    id: 'TD-102',
    title: 'Tag Support Ticket Category',
    instructions: 'Confirm a sample payout delay query belongs under the "Wallet & Payouts" queue.',
    rewardInr: 5,
    durationSeconds: 300,
    status: 'open',
  },
  {
    id: 'TD-103',
    title: 'Verify Hinglish Menu Labels',
    instructions: 'Read the 6 menu buttons and confirm each label is clear and short on mobile.',
    rewardInr: 5,
    durationSeconds: 300,
    status: 'open',
  },
  {
    id: 'TD-104',
    title: 'Audit FAQ Spelling Check',
    instructions: 'Verify the withdrawal FAQ mentions minimum payout ₹10 and manual UPI settlement.',
    rewardInr: 5,
    durationSeconds: 300,
    status: 'open',
  },
  {
    id: 'TD-105',
    title: 'Check Release Note Bullet',
    instructions: 'Confirm the latest note accurately describes timer expiry & retry behavior.',
    rewardInr: 5,
    durationSeconds: 300,
    status: 'open',
  },
  {
    id: 'TD-106',
    title: 'Sanity Check Task Card Format',
    instructions: 'Verify the assigned card shows Task ID, Queue #, Reward ₹5, and live countdown.',
    rewardInr: 5,
    durationSeconds: 300,
    status: 'open',
  },
];

// Ephemeral in-memory bot state for instant Telegram-native workflows.
// Admins can snapshot/back up data via Admin Panel -> Backup & Recovery.
const users = new Map<string, BotUserProfile>();
const tasks = new Map<string, BotTask>();
const activeClaims = new Map<string, ActiveClaim>(); // keyed by userId
const submissions = new Map<string, BotSubmission>();
const ledger: BotLedgerEntry[] = [];
const withdrawals = new Map<string, BotWithdrawal>();

let taskSeq = 107;
let subSeq = 1001;
let wdSeq = 501;

function seedTasks() {
  const now = Date.now();
  for (const t of DEFAULT_TASKS) {
    tasks.set(t.id, { ...t, createdAt: now });
  }
}
seedTasks();

function hashOtp(otp: string): string {
  return crypto.createHash('sha256').update(otp, 'utf8').digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function getOrCreateBotUser(
  userId: string | number,
  chatId: string | number,
  displayName?: string,
): BotUserProfile {
  const uid = String(userId);
  const cid = String(chatId);
  const existing = users.get(uid);
  const safeName = (displayName || existing?.displayName || `Member ${uid.slice(-4)}`).slice(0, 64);

  if (existing) {
    existing.chatId = cid;
    existing.displayName = safeName;
    existing.lastActiveAt = Date.now();
    return existing;
  }

  if (users.size >= MAX_USERS) {
    const oldestKey = users.keys().next().value;
    if (oldestKey) users.delete(oldestKey);
  }

  const profile: BotUserProfile = {
    userId: uid,
    chatId: cid,
    displayName: safeName,
    lang: 'hi',
    awaitingOtp: false,
    joinedAt: Date.now(),
    lastActiveAt: Date.now(),
  };
  users.set(uid, profile);
  return profile;
}

export function toggleUserLang(userId: string): BotLang {
  const u = users.get(userId);
  if (!u) return 'hi';
  u.lang = u.lang === 'en' ? 'hi' : 'en';
  return u.lang;
}

export function expireIfNeeded(userId: string): ActiveClaim | null {
  const claim = activeClaims.get(userId);
  if (!claim) return null;
  if (Date.now() >= claim.expiresAt) {
    const sub = submissions.get(claim.submissionId);
    if (sub) {
      sub.status = 'expired';
      sub.resolvedAt = Date.now();
    }
    activeClaims.delete(userId);
    const u = users.get(userId);
    if (u) u.awaitingOtp = false;
    return null;
  }
  return claim;
}

export function getActiveClaim(userId: string): ActiveClaim | null {
  return expireIfNeeded(userId);
}

export function listOpenTasks(): BotTask[] {
  return Array.from(tasks.values()).filter((t) => t.status === 'open');
}

export function listAllTasks(): BotTask[] {
  return Array.from(tasks.values());
}

export function addAdminTask(
  title: string,
  instructions: string,
  rewardInr: number,
): { ok: boolean; task?: BotTask; error?: string } {
  const cleanTitle = title.trim().slice(0, 80);
  const cleanInstructions = instructions.trim().slice(0, 320);
  if (!cleanTitle || cleanTitle.length < 3) {
    return { ok: false, error: 'Task title must be at least 3 characters.' };
  }
  if (!cleanInstructions || cleanInstructions.length < 6) {
    return { ok: false, error: 'Task instructions must be at least 6 characters.' };
  }
  if (!Number.isFinite(rewardInr) || rewardInr < 1 || rewardInr > 500) {
    return { ok: false, error: 'Reward must be between ₹1 and ₹500.' };
  }
  if (tasks.size >= MAX_TASKS) {
    return { ok: false, error: 'Task queue limit reached.' };
  }
  const id = `TD-${taskSeq++}`;
  const task: BotTask = {
    id,
    title: cleanTitle,
    instructions: cleanInstructions,
    rewardInr: Math.round(rewardInr),
    durationSeconds: 300,
    status: 'open',
    createdAt: Date.now(),
  };
  tasks.set(id, task);
  return { ok: true, task };
}

export function claimNextTask(
  user: BotUserProfile,
): { ok: true; claim: ActiveClaim; alreadyActive: boolean } | { ok: false; error: string } {
  const existing = expireIfNeeded(user.userId);
  if (existing) {
    return { ok: true, claim: existing, alreadyActive: true };
  }

  const open = listOpenTasks();
  if (open.length === 0) {
    return {
      ok: false,
      error:
        user.lang === 'hi'
          ? 'Abhi koi open task queue mein nahi hai. Thodi der baad dobara try karo.'
          : 'No open tasks are available in the queue right now. Please check back shortly.',
    };
  }

  // Prefer tasks the user hasn't already submitted/approved most recently
  const userRecentTaskIds = new Set(
    Array.from(submissions.values())
      .filter((s) => s.userId === user.userId && (s.status === 'pending_review' || s.status === 'approved'))
      .map((s) => s.taskId),
  );
  const candidate = open.find((t) => !userRecentTaskIds.has(t.id)) || open[0];

  const now = Date.now();
  const otp = String(crypto.randomInt(100000, 1000000));
  const submissionId = `SUB-${subSeq++}`;
  const activeCount = activeClaims.size;

  const claim: ActiveClaim = {
    submissionId,
    taskId: candidate.id,
    taskTitle: candidate.title,
    taskInstructions: candidate.instructions,
    rewardInr: candidate.rewardInr,
    userId: user.userId,
    chatId: user.chatId,
    otpHash: hashOtp(otp),
    otpHint: `••••${otp.slice(-2)}`,
    otpPreview: otp,
    attempts: 0,
    maxAttempts: MAX_OTP_ATTEMPTS,
    queuePosition: activeCount + 1,
    claimedAt: now,
    expiresAt: now + candidate.durationSeconds * 1000,
  };

  if (submissions.size >= MAX_SUBMISSIONS) {
    const oldest = submissions.keys().next().value;
    if (oldest) submissions.delete(oldest);
  }

  submissions.set(submissionId, {
    id: submissionId,
    taskId: candidate.id,
    taskTitle: candidate.title,
    rewardInr: candidate.rewardInr,
    userId: user.userId,
    chatId: user.chatId,
    userName: user.displayName,
    status: 'pending_review',
    createdAt: now,
  });

  activeClaims.set(user.userId, claim);
  user.awaitingOtp = true;
  return { ok: true, claim, alreadyActive: false };
}

export function cancelActiveClaim(userId: string): boolean {
  const claim = activeClaims.get(userId);
  if (!claim) return false;
  const sub = submissions.get(claim.submissionId);
  if (sub) {
    sub.status = 'cancelled';
    sub.resolvedAt = Date.now();
  }
  activeClaims.delete(userId);
  const u = users.get(userId);
  if (u) u.awaitingOtp = false;
  return true;
}

export function submitOtpVerification(
  user: BotUserProfile,
  codeInput: string,
): {
  ok: boolean;
  status: 'submitted' | 'no_active' | 'expired' | 'invalid' | 'too_many_attempts';
  submission?: BotSubmission;
  attemptsLeft?: number;
} {
  const rawClaim = activeClaims.get(user.userId);
  if (!rawClaim) {
    return { ok: false, status: 'no_active' };
  }
  if (Date.now() >= rawClaim.expiresAt) {
    expireIfNeeded(user.userId);
    return { ok: false, status: 'expired' };
  }

  const cleanCode = codeInput.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    rawClaim.attempts += 1;
    if (rawClaim.attempts >= rawClaim.maxAttempts) {
      cancelActiveClaim(user.userId);
      return { ok: false, status: 'too_many_attempts' };
    }
    return {
      ok: false,
      status: 'invalid',
      attemptsLeft: rawClaim.maxAttempts - rawClaim.attempts,
    };
  }

  const inputHash = hashOtp(cleanCode);
  if (!timingSafeHexEqual(rawClaim.otpHash, inputHash)) {
    rawClaim.attempts += 1;
    if (rawClaim.attempts >= rawClaim.maxAttempts) {
      cancelActiveClaim(user.userId);
      return { ok: false, status: 'too_many_attempts' };
    }
    return {
      ok: false,
      status: 'invalid',
      attemptsLeft: rawClaim.maxAttempts - rawClaim.attempts,
    };
  }

  // Verified — keep submission in pending_review for admin approval, release active claim
  const sub = submissions.get(rawClaim.submissionId);
  activeClaims.delete(user.userId);
  user.awaitingOtp = false;
  if (!sub) {
    return { ok: false, status: 'no_active' };
  }
  return { ok: true, status: 'submitted', submission: sub };
}

function pushLedger(entry: BotLedgerEntry) {
  ledger.push(entry);
  if (ledger.length > MAX_LEDGER) {
    ledger.shift();
  }
}

export function reviewSubmission(
  submissionId: string,
  decision: 'approved' | 'rejected',
): { ok: boolean; submission?: BotSubmission; error?: string } {
  const id = submissionId.trim().toUpperCase();
  const sub = submissions.get(id);
  if (!sub) {
    return { ok: false, error: `Submission ${id} not found.` };
  }
  if (sub.status !== 'pending_review') {
    return { ok: false, error: `Submission ${id} is already ${sub.status}.` };
  }

  sub.status = decision;
  sub.resolvedAt = Date.now();

  if (activeClaims.get(sub.userId)?.submissionId === id) {
    activeClaims.delete(sub.userId);
    const u = users.get(sub.userId);
    if (u) u.awaitingOtp = false;
  }

  if (decision === 'approved') {
    pushLedger({
      id: `LED-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      userId: sub.userId,
      type: 'task_reward',
      amountInr: sub.rewardInr,
      reference: sub.id,
      note: `Approved: ${sub.taskTitle}`,
      createdAt: Date.now(),
    });
  }

  return { ok: true, submission: sub };
}

export function getUserWalletSummary(userId: string) {
  let approvedBalance = 0;
  let totalWithdrawn = 0;
  const userLedger = ledger.filter((l) => l.userId === userId);
  for (const l of userLedger) {
    if (l.type === 'task_reward' || l.type === 'withdrawal_refund') {
      approvedBalance += l.amountInr;
    } else if (l.type === 'withdrawal_hold' || l.type === 'withdrawal_paid') {
      approvedBalance -= l.amountInr;
      if (l.type === 'withdrawal_paid') totalWithdrawn += l.amountInr;
    }
  }
  approvedBalance = Math.max(0, approvedBalance);

  const userSubs = Array.from(submissions.values()).filter((s) => s.userId === userId);
  const pendingReview = userSubs
    .filter((s) => s.status === 'pending_review')
    .reduce((acc, s) => acc + s.rewardInr, 0);
  const approvedCount = userSubs.filter((s) => s.status === 'approved').length;
  const pendingCount = userSubs.filter((s) => s.status === 'pending_review').length;

  const recentLedger = userLedger.slice(-5).reverse();
  const userWithdrawals = Array.from(withdrawals.values())
    .filter((w) => w.userId === userId)
    .slice(-5)
    .reverse();

  return {
    approvedBalance,
    pendingReview,
    totalWithdrawn,
    approvedCount,
    pendingCount,
    totalSubmissions: userSubs.length,
    recentLedger,
    userWithdrawals,
  };
}

export function setUserUpi(user: BotUserProfile, upiInput: string): { ok: boolean; error?: string } {
  const clean = upiInput.trim();
  if (!UPI_REGEX.test(clean)) {
    return {
      ok: false,
      error:
        user.lang === 'hi'
          ? 'Valid UPI ID bhejo (example: yourname@okaxis).'
          : 'Please enter a valid UPI ID (example: yourname@okaxis).',
    };
  }
  user.upiId = clean;
  return { ok: true };
}

export function requestWithdrawal(
  user: BotUserProfile,
  amountInput: number,
): { ok: boolean; withdrawal?: BotWithdrawal; error?: string } {
  if (!user.upiId) {
    return {
      ok: false,
      error:
        user.lang === 'hi'
          ? 'Pehle UPI ID save karo: /upi yourname@okaxis'
          : 'Save your UPI ID first: /upi yourname@okaxis',
    };
  }
  const amount = Math.round(amountInput);
  if (!Number.isFinite(amount) || amount < MIN_WITHDRAWAL_INR) {
    return {
      ok: false,
      error:
        user.lang === 'hi'
          ? `Minimum withdrawal ₹${MIN_WITHDRAWAL_INR} hai.`
          : `Minimum withdrawal is ₹${MIN_WITHDRAWAL_INR}.`,
    };
  }

  const summary = getUserWalletSummary(user.userId);
  if (amount > summary.approvedBalance) {
    return {
      ok: false,
      error:
        user.lang === 'hi'
          ? `Insufficient balance. Available approved balance: ₹${summary.approvedBalance}.`
          : `Insufficient balance. Available approved balance: ₹${summary.approvedBalance}.`,
    };
  }

  if (withdrawals.size >= MAX_WITHDRAWALS) {
    const oldest = withdrawals.keys().next().value;
    if (oldest) withdrawals.delete(oldest);
  }

  const id = `WD-${wdSeq++}`;
  const wd: BotWithdrawal = {
    id,
    userId: user.userId,
    chatId: user.chatId,
    userName: user.displayName,
    upiId: user.upiId,
    amountInr: amount,
    status: 'requested',
    createdAt: Date.now(),
  };
  withdrawals.set(id, wd);

  pushLedger({
    id: `LED-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    userId: user.userId,
    type: 'withdrawal_hold',
    amountInr: amount,
    reference: id,
    note: `Withdrawal requested to ${user.upiId}`,
    createdAt: Date.now(),
  });

  return { ok: true, withdrawal: wd };
}

export function getLatestUserSubmission(userId: string): BotSubmission | undefined {
  const list = Array.from(submissions.values()).filter((s) => s.userId === userId);
  return list.sort((a, b) => b.createdAt - a.createdAt)[0];
}

export function getPendingSubmissions(): BotSubmission[] {
  return Array.from(submissions.values())
    .filter((s) => s.status === 'pending_review')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 15);
}

export function getBotStats() {
  let pendingReviews = 0;
  let approvedSubmissions = 0;
  for (const s of submissions.values()) {
    if (s.status === 'pending_review') pendingReviews++;
    if (s.status === 'approved') approvedSubmissions++;
  }
  return {
    users: users.size,
    openTasks: listOpenTasks().length,
    totalTasks: tasks.size,
    activeClaims: activeClaims.size,
    pendingReviews,
    approvedSubmissions,
    withdrawals: withdrawals.size,
  };
}
