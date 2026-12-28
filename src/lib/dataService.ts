import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  deleteDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  type AdminRecord,
  type AppSettings,
  type AuditLogRecord,
  type BackupSnapshot,
  type LanguageCode,
  type LedgerEntryRecord,
  type PaymentMethod,
  type SubmissionRecord,
  type TaskRecord,
  type TaskStatus,
  type UserProfile,
  type VerificationMode,
  type WalletSummary,
  type WithdrawalRecord,
} from '../types';

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()
      : Math.random().toString(36).slice(2, 12).toUpperCase();
  return `${prefix}-${rand}`;
}

export function computeIsAdmin(user: User | null): boolean {
  if (!user) return false;
  return Boolean(user.emailVerified && user.email === BOOTSTRAPPED_ADMIN_EMAIL);
}

export async function checkUserIsAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (user.email === BOOTSTRAPPED_ADMIN_EMAIL) return true;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function loadAdmins(): Promise<AdminRecord[]> {
  const path = 'admins';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminRecord, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function adminAddAdmin(
  actor: User,
  targetUid: string,
  targetEmail: string,
): Promise<void> {
  const cleanUid = targetUid.trim();
  const cleanEmail = targetEmail.trim().toLowerCase();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanUid)) {
    throw new Error('Invalid Firebase UID format (letters, numbers, _ or - only).');
  }
  if (!cleanEmail.includes('@')) {
    throw new Error('Enter a valid email address for this admin.');
  }
  const path = `admins/${cleanUid}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'admins', cleanUid), {
      uid: cleanUid,
      email: cleanEmail.slice(0, 200),
      addedBy: actor.uid,
      createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'auditLogs', makeId('AUD')), {
      actorUid: actor.uid,
      actorEmail: (actor.email || '').slice(0, 200),
      action: 'admin.added',
      entityType: 'admin',
      entityId: cleanUid,
      summary: `Granted admin access to ${cleanEmail}.`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function adminRemoveAdmin(actor: User, admin: AdminRecord): Promise<void> {
  const path = `admins/${admin.uid}`;
  try {
    await deleteDoc(doc(db, 'admins', admin.uid));
    await setDoc(doc(db, 'auditLogs', makeId('AUD')), {
      actorUid: actor.uid,
      actorEmail: (actor.email || '').slice(0, 200),
      action: 'admin.removed',
      entityType: 'admin',
      entityId: admin.uid,
      summary: `Removed admin access from ${admin.email}.`,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function serializeDoc(record: { id: string } & Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (v && typeof v === 'object' && 'toDate' in v && typeof (v as { toDate: () => Date }).toDate === 'function') {
      out[k] = (v as { toDate: () => Date }).toDate().toISOString();
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function buildBackupSnapshot(actor: User): Promise<BackupSnapshot> {
  const [admins, tasks, submissions, ledger, withdrawals, auditLogs, settings] = await Promise.all([
    loadAdmins(),
    loadTasks(true),
    loadSubmissions(actor.uid, true),
    loadLedger(actor.uid, true),
    loadWithdrawals(actor.uid, true),
    loadAuditLogs(),
    loadPlatformSettings(),
  ]);

  return {
    version: '1.0',
    app: 'TaskDesk',
    exportedAt: new Date().toISOString(),
    exportedBy: actor.email || actor.uid,
    counts: {
      admins: admins.length,
      tasks: tasks.length,
      submissions: submissions.length,
      ledger: ledger.length,
      withdrawals: withdrawals.length,
      auditLogs: auditLogs.length,
    },
    data: {
      settings,
      admins: admins.map((r) => serializeDoc(r as unknown as { id: string } & Record<string, unknown>)),
      tasks: tasks.map((r) => serializeDoc(r as unknown as { id: string } & Record<string, unknown>)),
      submissions: submissions.map((r) => serializeDoc(r as unknown as { id: string } & Record<string, unknown>)),
      ledger: ledger.map((r) => serializeDoc(r as unknown as { id: string } & Record<string, unknown>)),
      withdrawals: withdrawals.map((r) => serializeDoc(r as unknown as { id: string } & Record<string, unknown>)),
      auditLogs: auditLogs.map((r) => serializeDoc(r as unknown as { id: string } & Record<string, unknown>)),
    },
  };
}

export async function restoreBackupSnapshot(
  actor: User,
  snapshot: BackupSnapshot,
): Promise<{ restoredTasks: number; restoredAdmins: number; restoredSettings: boolean }> {
  let restoredTasks = 0;
  let restoredAdmins = 0;
  let restoredSettings = false;

  try {
    const batch = writeBatch(db);
    if (snapshot.data.settings) {
      batch.set(doc(db, 'settings', 'platform'), {
        defaultRewardAmount: Math.max(1, Math.min(500, Number(snapshot.data.settings.defaultRewardAmount) || 5)),
        minWithdrawalAmount: Math.max(5, Math.min(5000, Number(snapshot.data.settings.minWithdrawalAmount) || 10)),
        defaultExpirySeconds: Math.max(60, Math.min(1800, Number(snapshot.data.settings.defaultExpirySeconds) || 300)),
        supportContact: String(snapshot.data.settings.supportContact || '@taskdesk_support').slice(0, 160),
        updatedAt: serverTimestamp(),
        updatedBy: actor.uid,
      });
      restoredSettings = true;
    }

    for (const item of snapshot.data.tasks.slice(0, 100)) {
      const id = String(item.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!id) continue;
      batch.set(doc(db, 'tasks', id), {
        title: String(item.title || 'Restored Task').slice(0, 120),
        description: String(item.description || 'Restored from backup snapshot.').slice(0, 600),
        category: String(item.category || 'General').slice(0, 40),
        rewardAmount: Math.max(1, Math.min(500, Number(item.rewardAmount) || 5)),
        verificationMode: item.verificationMode === 'signed_link' ? 'signed_link' : 'sandbox_otp',
        expirySeconds: Math.max(60, Math.min(1800, Number(item.expirySeconds) || 300)),
        maxClaims: Math.max(1, Math.min(10000, Number(item.maxClaims) || 50)),
        claimedCount: 0,
        status: item.status === 'paused' ? 'paused' : 'active',
        createdBy: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      restoredTasks += 1;
    }

    for (const adm of snapshot.data.admins.slice(0, 30)) {
      const uid = String(adm.uid || adm.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const email = String(adm.email || '').trim().toLowerCase();
      if (!uid || !email.includes('@')) continue;
      batch.set(doc(db, 'admins', uid), {
        uid,
        email: email.slice(0, 200),
        addedBy: actor.uid,
        createdAt: serverTimestamp(),
      });
      restoredAdmins += 1;
    }

    batch.set(doc(db, 'auditLogs', makeId('AUD')), {
      actorUid: actor.uid,
      actorEmail: (actor.email || '').slice(0, 200),
      action: 'backup.restored',
      entityType: 'backup',
      entityId: `RESTORE-${Date.now()}`,
      summary: `Restored ${restoredTasks} task(s), ${restoredAdmins} admin(s) from snapshot dated ${snapshot.exportedAt}.`,
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    return { restoredTasks, restoredAdmins, restoredSettings };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'backup/restore');
  }
}

export async function ensureUserProfile(user: User): Promise<UserProfile> {
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }

    const displayName = (user.displayName || user.email?.split('@')[0] || 'Member').slice(0, 100);
    const email = (user.email || '').slice(0, 200);
    const newProfile = {
      uid: user.uid,
      displayName,
      email,
      language: 'en' as LanguageCode,
      role: 'worker' as const,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, newProfile);
    const created = await getDoc(ref);
    return created.data() as UserProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserPreferences(
  uid: string,
  updates: { displayName?: string; language?: LanguageCode },
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.displayName !== undefined) {
      payload.displayName = updates.displayName.trim().slice(0, 100);
    }
    if (updates.language !== undefined) {
      payload.language = updates.language;
    }
    await updateDoc(doc(db, 'users', uid), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function timestampToMs(val: unknown): number {
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return 0;
}

function sortByCreatedDesc<T extends { createdAt: unknown }>(items: T[]): T[] {
  return items.sort((a, b) => timestampToMs(b.createdAt) - timestampToMs(a.createdAt));
}

export async function loadTasks(isAdmin: boolean): Promise<TaskRecord[]> {
  const path = 'tasks';
  try {
    // Avoid combining where() + orderBy() on different fields so no composite index is required
    const q = isAdmin
      ? query(collection(db, path), orderBy('createdAt', 'desc'), limit(50))
      : query(collection(db, path), where('status', '==', 'active'), limit(50));
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TaskRecord, 'id'>) })),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadSubmissions(uid: string, isAdmin: boolean): Promise<SubmissionRecord[]> {
  const path = 'submissions';
  try {
    const q = isAdmin
      ? query(collection(db, path), orderBy('createdAt', 'desc'), limit(100))
      : query(collection(db, path), where('userId', '==', uid), limit(80));
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SubmissionRecord, 'id'>) })),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadLedger(uid: string, isAdmin: boolean): Promise<LedgerEntryRecord[]> {
  const path = 'ledger';
  try {
    const q = isAdmin
      ? query(collection(db, path), orderBy('createdAt', 'desc'), limit(100))
      : query(collection(db, path), where('userId', '==', uid), limit(80));
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<LedgerEntryRecord, 'id'>) })),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadWithdrawals(uid: string, isAdmin: boolean): Promise<WithdrawalRecord[]> {
  const path = 'withdrawals';
  try {
    const q = isAdmin
      ? query(collection(db, path), orderBy('createdAt', 'desc'), limit(100))
      : query(collection(db, path), where('userId', '==', uid), limit(80));
    const snap = await getDocs(q);
    return sortByCreatedDesc(
      snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WithdrawalRecord, 'id'>) })),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadAuditLogs(): Promise<AuditLogRecord[]> {
  const path = 'auditLogs';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(80));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLogRecord, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadPlatformSettings(): Promise<AppSettings> {
  const defaults: AppSettings = {
    defaultRewardAmount: 5,
    minWithdrawalAmount: 10,
    defaultExpirySeconds: 300,
    supportContact: '@taskdesk_support',
  };
  try {
    const snap = await getDoc(doc(db, 'settings', 'platform'));
    if (!snap.exists()) return defaults;
    const data = snap.data() as Partial<AppSettings>;
    return {
      defaultRewardAmount: Number(data.defaultRewardAmount) || 5,
      minWithdrawalAmount: Number(data.minWithdrawalAmount) || 10,
      defaultExpirySeconds: Number(data.defaultExpirySeconds) || 300,
      supportContact: data.supportContact || defaults.supportContact,
    };
  } catch {
    return defaults;
  }
}

export function computeWalletSummary(
  submissions: SubmissionRecord[],
  ledger: LedgerEntryRecord[],
  withdrawals: WithdrawalRecord[],
  uid: string,
): WalletSummary {
  const userSubs = submissions.filter((s) => s.userId === uid);
  const userLedger = ledger.filter((l) => l.userId === uid);
  const userWithdrawals = withdrawals.filter((w) => w.userId === uid);

  const pendingBalance = userSubs
    .filter((s) => s.status === 'submitted')
    .reduce((sum, s) => sum + s.rewardAmount, 0);

  const totalEarned = userLedger
    .filter((l) => l.type === 'task_reward' || l.type === 'adjustment')
    .reduce((sum, l) => sum + l.amount, 0);

  const withdrawnTotal = userWithdrawals
    .filter((w) => w.status === 'paid' || w.status === 'approved')
    .reduce((sum, w) => sum + w.amount, 0);

  const pendingWithdrawals = userWithdrawals
    .filter((w) => w.status === 'pending')
    .reduce((sum, w) => sum + w.amount, 0);

  const approvedBalance = Math.max(0, totalEarned - withdrawnTotal - pendingWithdrawals);

  return {
    pendingBalance,
    approvedBalance,
    totalEarned,
    withdrawnTotal,
    pendingWithdrawals,
    completedCount: userSubs.filter((s) => s.status === 'approved').length,
    pendingCount: userSubs.filter((s) => s.status === 'submitted').length,
    expiredCount: userSubs.filter((s) => s.status === 'expired').length,
  };
}

export async function claimTaskSubmission(params: {
  task: TaskRecord;
  user: User;
  profile: UserProfile;
  verificationRef: string;
  expiresAtMs: number;
}): Promise<SubmissionRecord> {
  const submissionId = makeId('TSK');
  const path = `submissions/${submissionId}`;
  try {
    const taskRef = doc(db, 'tasks', params.task.id);
    const freshSnap = await getDoc(taskRef);
    if (!freshSnap.exists()) {
      throw new Error('This task is no longer available.');
    }
    const freshTask = freshSnap.data() as Omit<TaskRecord, 'id'>;
    if (freshTask.status !== 'active') {
      throw new Error('This task is currently paused.');
    }
    if (freshTask.claimedCount >= freshTask.maxClaims) {
      throw new Error('All slots for this task have been claimed.');
    }

    const queuePosition = freshTask.claimedCount + 1;
    const batch = writeBatch(db);
    batch.update(taskRef, {
      claimedCount: queuePosition,
      updatedAt: serverTimestamp(),
    });

    const subData = {
      taskId: params.task.id,
      taskTitle: freshTask.title.slice(0, 120),
      userId: params.user.uid,
      userEmail: (params.user.email || params.profile.email).slice(0, 200),
      userName: params.profile.displayName.slice(0, 100),
      rewardAmount: freshTask.rewardAmount,
      queuePosition,
      verificationMode: freshTask.verificationMode,
      verificationRef: params.verificationRef.slice(0, 128),
      verificationProof: '',
      status: 'claimed' as const,
      reviewNote: '',
      expiresAtMs: params.expiresAtMs,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(doc(db, 'submissions', submissionId), subData);
    await batch.commit();

    const snap = await getDoc(doc(db, 'submissions', submissionId));
    return { id: snap.id, ...(snap.data() as Omit<SubmissionRecord, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function submitVerificationProof(
  submissionId: string,
  verificationProof: string,
): Promise<void> {
  const path = `submissions/${submissionId}`;
  try {
    await updateDoc(doc(db, 'submissions', submissionId), {
      verificationProof: verificationProof.slice(0, 256),
      status: 'submitted',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markSubmissionExpired(submissionId: string): Promise<void> {
  const path = `submissions/${submissionId}`;
  try {
    await updateDoc(doc(db, 'submissions', submissionId), {
      status: 'expired',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function retryExpiredSubmission(
  submissionId: string,
  newVerificationRef: string,
  newExpiresAtMs: number,
): Promise<void> {
  const path = `submissions/${submissionId}`;
  try {
    await updateDoc(doc(db, 'submissions', submissionId), {
      verificationRef: newVerificationRef.slice(0, 128),
      verificationProof: '',
      status: 'claimed',
      expiresAtMs: newExpiresAtMs,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createWithdrawalRequest(params: {
  user: User;
  profile: UserProfile;
  amount: number;
  method: PaymentMethod;
  payoutHandle: string;
}): Promise<WithdrawalRecord> {
  const withdrawalId = makeId('WD');
  const idempotencyKey = makeId('IDEMP');
  const path = `withdrawals/${withdrawalId}`;
  try {
    await setDoc(doc(db, 'withdrawals', withdrawalId), {
      userId: params.user.uid,
      userEmail: (params.user.email || params.profile.email).slice(0, 200),
      userName: params.profile.displayName.slice(0, 100),
      amount: Math.round(params.amount * 100) / 100,
      method: params.method,
      payoutHandle: params.payoutHandle.trim().slice(0, 120),
      idempotencyKey,
      providerRef: '',
      status: 'pending',
      reviewNote: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, 'withdrawals', withdrawalId));
    return { id: snap.id, ...(snap.data() as Omit<WithdrawalRecord, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// --- Admin Operations ---

export async function adminCreateTask(params: {
  admin: User;
  title: string;
  description: string;
  category: string;
  rewardAmount: number;
  verificationMode: VerificationMode;
  expirySeconds: number;
  maxClaims: number;
}): Promise<TaskRecord> {
  const taskId = makeId('TASK');
  const auditId = makeId('AUD');
  const path = `tasks/${taskId}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'tasks', taskId), {
      title: params.title.trim().slice(0, 120),
      description: params.description.trim().slice(0, 600),
      category: params.category.trim().slice(0, 40),
      rewardAmount: Math.max(1, Math.min(500, params.rewardAmount)),
      verificationMode: params.verificationMode,
      expirySeconds: Math.max(60, Math.min(1800, Math.round(params.expirySeconds))),
      maxClaims: Math.max(1, Math.min(10000, Math.round(params.maxClaims))),
      claimedCount: 0,
      status: 'active' as TaskStatus,
      createdBy: params.admin.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'auditLogs', auditId), {
      actorUid: params.admin.uid,
      actorEmail: (params.admin.email || '').slice(0, 200),
      action: 'task.created',
      entityType: 'task',
      entityId: taskId,
      summary: `Created task "${params.title.trim().slice(0, 80)}" (₹${params.rewardAmount}).`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    const snap = await getDoc(doc(db, 'tasks', taskId));
    return { id: snap.id, ...(snap.data() as Omit<TaskRecord, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function adminToggleTaskStatus(
  admin: User,
  task: TaskRecord,
): Promise<void> {
  const nextStatus: TaskStatus = task.status === 'active' ? 'paused' : 'active';
  const auditId = makeId('AUD');
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'tasks', task.id), {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'auditLogs', auditId), {
      actorUid: admin.uid,
      actorEmail: (admin.email || '').slice(0, 200),
      action: nextStatus === 'active' ? 'task.resumed' : 'task.paused',
      entityType: 'task',
      entityId: task.id,
      summary: `${nextStatus === 'active' ? 'Resumed' : 'Paused'} task "${task.title.slice(0, 80)}".`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tasks/${task.id}`);
  }
}

export async function adminUpdateTaskReward(
  admin: User,
  task: TaskRecord,
  newReward: number,
): Promise<void> {
  const clamped = Math.max(1, Math.min(500, newReward));
  const auditId = makeId('AUD');
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'tasks', task.id), {
      rewardAmount: clamped,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'auditLogs', auditId), {
      actorUid: admin.uid,
      actorEmail: (admin.email || '').slice(0, 200),
      action: 'task.reward_updated',
      entityType: 'task',
      entityId: task.id,
      summary: `Updated reward for "${task.title.slice(0, 60)}" from ₹${task.rewardAmount} to ₹${clamped}.`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tasks/${task.id}`);
  }
}

export async function adminDeleteTask(admin: User, task: TaskRecord): Promise<void> {
  try {
    await deleteDoc(doc(db, 'tasks', task.id));
    await setDoc(doc(db, 'auditLogs', makeId('AUD')), {
      actorUid: admin.uid,
      actorEmail: (admin.email || '').slice(0, 200),
      action: 'task.deleted',
      entityType: 'task',
      entityId: task.id,
      summary: `Deleted task "${task.title.slice(0, 80)}".`,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `tasks/${task.id}`);
  }
}

export async function adminReviewSubmission(params: {
  admin: User;
  submission: SubmissionRecord;
  decision: 'approved' | 'rejected';
  reviewNote: string;
}): Promise<void> {
  const auditId = makeId('AUD');
  const note = params.reviewNote.trim().slice(0, 300);
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'submissions', params.submission.id), {
      status: params.decision,
      reviewNote: note,
      updatedAt: serverTimestamp(),
    });

    if (params.decision === 'approved') {
      const ledgerId = makeId('LDG');
      batch.set(doc(db, 'ledger', ledgerId), {
        userId: params.submission.userId,
        type: 'task_reward',
        amount: params.submission.rewardAmount,
        currency: 'INR',
        referenceId: params.submission.id,
        idempotencyKey: `REWARD-${params.submission.id}`,
        description: `Approved reward for "${params.submission.taskTitle.slice(0, 90)}"`,
        status: 'credited',
        createdAt: serverTimestamp(),
      });
    }

    batch.set(doc(db, 'auditLogs', auditId), {
      actorUid: params.admin.uid,
      actorEmail: (params.admin.email || '').slice(0, 200),
      action: `submission.${params.decision}`,
      entityType: 'submission',
      entityId: params.submission.id,
      summary: `${params.decision === 'approved' ? 'Approved' : 'Rejected'} ${params.submission.id} (₹${params.submission.rewardAmount}) for ${params.submission.userEmail}.`,
      createdAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `submissions/${params.submission.id}`);
  }
}

export async function adminReviewWithdrawal(params: {
  admin: User;
  withdrawal: WithdrawalRecord;
  decision: 'paid' | 'rejected';
  providerRef: string;
  reviewNote: string;
}): Promise<void> {
  const auditId = makeId('AUD');
  const note = params.reviewNote.trim().slice(0, 300);
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'withdrawals', params.withdrawal.id), {
      status: params.decision,
      providerRef: params.providerRef.slice(0, 128),
      reviewNote: note,
      updatedAt: serverTimestamp(),
    });

    if (params.decision === 'paid') {
      const ledgerId = makeId('LDG');
      batch.set(doc(db, 'ledger', ledgerId), {
        userId: params.withdrawal.userId,
        type: 'payout_debit',
        amount: params.withdrawal.amount,
        currency: 'INR',
        referenceId: params.withdrawal.id,
        idempotencyKey: params.withdrawal.idempotencyKey,
        description: `Settled ${params.withdrawal.method.toUpperCase()} payout (${params.providerRef || params.withdrawal.id})`,
        status: 'settled',
        createdAt: serverTimestamp(),
      });
    }

    batch.set(doc(db, 'auditLogs', auditId), {
      actorUid: params.admin.uid,
      actorEmail: (params.admin.email || '').slice(0, 200),
      action: `withdrawal.${params.decision}`,
      entityType: 'withdrawal',
      entityId: params.withdrawal.id,
      summary: `${params.decision === 'paid' ? 'Settled' : 'Rejected'} payout ₹${params.withdrawal.amount} (${params.withdrawal.id}) for ${params.withdrawal.userEmail}.`,
      createdAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `withdrawals/${params.withdrawal.id}`);
  }
}

export async function adminSaveSettings(admin: User, settings: AppSettings): Promise<void> {
  const auditId = makeId('AUD');
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'settings', 'platform'), {
      defaultRewardAmount: Math.max(1, Math.min(500, settings.defaultRewardAmount)),
      minWithdrawalAmount: Math.max(5, Math.min(5000, settings.minWithdrawalAmount)),
      defaultExpirySeconds: Math.max(60, Math.min(1800, settings.defaultExpirySeconds)),
      supportContact: settings.supportContact.trim().slice(0, 160),
      updatedAt: serverTimestamp(),
      updatedBy: admin.uid,
    });
    batch.set(doc(db, 'auditLogs', auditId), {
      actorUid: admin.uid,
      actorEmail: (admin.email || '').slice(0, 200),
      action: 'settings.updated',
      entityType: 'settings',
      entityId: 'platform',
      summary: `Updated defaults: ₹${settings.defaultRewardAmount} reward, ₹${settings.minWithdrawalAmount} min payout.`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'settings/platform');
  }
}

export async function adminSeedStarterTasks(admin: User): Promise<void> {
  const starterTasks: Array<{
    id: string;
    title: string;
    description: string;
    category: string;
    rewardAmount: number;
    verificationMode: VerificationMode;
    expirySeconds: number;
    maxClaims: number;
  }> = [
    {
      id: 'TASK-CATALOG-01',
      title: 'Verify Product Tag Accuracy (Sandbox OTP)',
      description: 'Review the assigned catalog label check and confirm completion with the time-limited 6-digit sandbox OTP code.',
      category: 'Catalog QA',
      rewardAmount: 5,
      verificationMode: 'sandbox_otp',
      expirySeconds: 300,
      maxClaims: 100,
    },
    {
      id: 'TASK-UX-02',
      title: 'Validate Mobile Card Layout (Signed Link)',
      description: 'Confirm responsive readability across mobile cards and complete the check using the HMAC-signed verification token.',
      category: 'UX Check',
      rewardAmount: 5,
      verificationMode: 'signed_link',
      expirySeconds: 240,
      maxClaims: 80,
    },
    {
      id: 'TASK-COPY-03',
      title: 'Proofread Hinglish Prompt Copy (Sandbox OTP)',
      description: 'Check short Hindi/English micro-copy clarity and confirm your review with the sandboxed OTP token before expiry.',
      category: 'Localization',
      rewardAmount: 5,
      verificationMode: 'sandbox_otp',
      expirySeconds: 180,
      maxClaims: 60,
    },
    {
      id: 'TASK-DOC-04',
      title: 'Check FAQ Link Routing (Signed Link)',
      description: 'Confirm internal help guide navigation is accurate and validate completion via the signed sandbox link challenge.',
      category: 'Support QA',
      rewardAmount: 5,
      verificationMode: 'signed_link',
      expirySeconds: 300,
      maxClaims: 50,
    },
  ];

  try {
    const batch = writeBatch(db);
    for (const item of starterTasks) {
      batch.set(doc(db, 'tasks', item.id), {
        title: item.title,
        description: item.description,
        category: item.category,
        rewardAmount: item.rewardAmount,
        verificationMode: item.verificationMode,
        expirySeconds: item.expirySeconds,
        maxClaims: item.maxClaims,
        claimedCount: 0,
        status: 'active',
        createdBy: admin.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    batch.set(doc(db, 'auditLogs', makeId('AUD')), {
      actorUid: admin.uid,
      actorEmail: (admin.email || '').slice(0, 200),
      action: 'tasks.seeded',
      entityType: 'task',
      entityId: 'starter-batch',
      summary: `Seeded ${starterTasks.length} starter ₹5 micro-tasks.`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'tasks');
  }
}
