import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  Pause,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Webhook,
  XCircle,
} from 'lucide-react';
import {
  type AdminRecord,
  type AppSettings,
  type AuditLogRecord,
  type PaymentSummary,
  type SubmissionRecord,
  type TaskRecord,
  type VerificationMode,
  type WebhookEventItem,
  type WithdrawalRecord,
} from '../types';
import { formatINR } from '../lib/i18n';
import {
  adminCreateTask,
  adminDeleteTask,
  adminReviewSubmission,
  adminReviewWithdrawal,
  adminSaveSettings,
  adminSeedStarterTasks,
  adminToggleTaskStatus,
  adminUpdateTaskReward,
} from '../lib/dataService';
import {
  fetchWebhookEvents,
  simulateWebhookEvent,
} from '../lib/api';
import { UpiQrCard } from './UpiQrModal';
import { AdminsTab, BackupRecoveryTab } from './AdminOpsTabs';

type AdminSubTab = 'tasks' | 'submissions' | 'payouts' | 'webhooks' | 'audit' | 'admins' | 'backup';

interface AdminPanelProps {
  user: User | null;
  isAdmin: boolean;
  admins: AdminRecord[];
  tasks: TaskRecord[];
  submissions: SubmissionRecord[];
  withdrawals: WithdrawalRecord[];
  auditLogs: AuditLogRecord[];
  settings: AppSettings;
  onSignIn: () => void;
  onRefreshData: () => Promise<void>;
}

function formatDate(ts: { toDate?: () => Date } | null): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminPanel({
  user,
  isAdmin,
  admins,
  tasks,
  submissions,
  withdrawals,
  auditLogs,
  settings,
  onSignIn,
  onRefreshData,
}: AdminPanelProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>('tasks');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create task form state
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Quality Check');
  const [rewardAmount, setRewardAmount] = useState(String(settings.defaultRewardAmount || 5));
  const [verificationMode, setVerificationMode] = useState<VerificationMode>('sandbox_otp');
  const [expirySeconds, setExpirySeconds] = useState('300');
  const [maxClaims, setMaxClaims] = useState('50');

  // Platform settings
  const [defaultRewardInput, setDefaultRewardInput] = useState(String(settings.defaultRewardAmount || 5));
  const [minWithdrawInput, setMinWithdrawInput] = useState(String(settings.minWithdrawalAmount || 10));
  const [supportInput, setSupportInput] = useState(settings.supportContact || '@taskdesk_support');

  // Filters
  const [subFilter, setSubFilter] = useState<'all' | SubmissionRecord['status']>('all');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [rewardDrafts, setRewardDrafts] = useState<Record<string, string>>({});
  const [auditQuery, setAuditQuery] = useState('');

  // Webhooks state
  const [paymentSummary, setPaymentSummary] = useState<PaymentSummary | null>(null);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEventItem[]>([]);
  const [lastIdempKey, setLastIdempKey] = useState('');

  // Manual UPI QR payout state
  const [utrInputs, setUtrInputs] = useState<Record<string, string>>({});
  const [qrTarget, setQrTarget] = useState<WithdrawalRecord | null>(null);

  useEffect(() => {
    setDefaultRewardInput(String(settings.defaultRewardAmount));
    setMinWithdrawInput(String(settings.minWithdrawalAmount));
    setSupportInput(settings.supportContact);
  }, [settings]);

  const loadWebhooks = async () => {
    if (!user || !isAdmin) return;
    try {
      const data = await fetchWebhookEvents();
      setPaymentSummary(data.summary);
      setWebhookEvents(data.events);
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to load webhook events.',
      });
    }
  };

  useEffect(() => {
    if (subTab === 'webhooks' && isAdmin && user) {
      loadWebhooks();
    }
  }, [subTab, isAdmin, user]);

  if (!user) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center max-w-lg mx-auto my-8 space-y-4">
        <ShieldAlert className="w-9 h-9 text-slate-400 mx-auto" />
        <h2 className="text-xl font-semibold text-slate-900">Admin sign-in required</h2>
        <p className="text-sm text-slate-600">
          Sign in with your authorized administrator account to manage tasks, review submissions, approve payouts, and inspect webhook logs.
        </p>
        <button
          onClick={onSignIn}
          className="px-5 py-2.5 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors"
        >
          Sign in with Google
        </button>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center max-w-lg mx-auto my-8 space-y-3">
        <ShieldAlert className="w-9 h-9 text-amber-600 mx-auto" />
        <h2 className="text-xl font-semibold text-slate-900">Administrator access restricted</h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          Signed in as <span className="font-mono text-slate-900">{user.email}</span>. Task management, payout approvals, and audit logs are reserved for verified workspace administrators.
        </p>
      </div>
    );
  }

  const activeTasksCount = tasks.filter((t) => t.status === 'active').length;
  const pendingSubsCount = submissions.filter((s) => s.status === 'submitted').length;
  const pendingPayoutsCount = withdrawals.filter((w) => w.status === 'pending').length;

  const filteredSubs = submissions.filter((s) =>
    subFilter === 'all' ? true : s.status === subFilter,
  );
  const filteredAudits = auditLogs.filter((log) => {
    const q = auditQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      log.action.toLowerCase().includes(q) ||
      log.summary.toLowerCase().includes(q) ||
      log.entityId.toLowerCase().includes(q) ||
      log.actorEmail.toLowerCase().includes(q)
    );
  });

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 3 || description.trim().length < 5) {
      setNotice({ tone: 'err', text: 'Provide a task title (min 3 chars) and description (min 5 chars).' });
      return;
    }
    setNotice(null);
    setBusyId('create-task');
    try {
      await adminCreateTask({
        admin: user,
        title,
        description,
        category: category || 'General',
        rewardAmount: Number(rewardAmount) || 5,
        verificationMode,
        expirySeconds: Number(expirySeconds) || 300,
        maxClaims: Number(maxClaims) || 50,
      });
      setTitle('');
      setDescription('');
      await onRefreshData();
      setNotice({ tone: 'ok', text: `Task created with ${formatINR(Number(rewardAmount) || 5)} reward.` });
    } catch (err) {
      setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to create task.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSeedTasks = async () => {
    setNotice(null);
    setBusyId('seed-tasks');
    try {
      await adminSeedStarterTasks(user);
      await onRefreshData();
      setNotice({ tone: 'ok', text: 'Starter ₹5 micro-tasks added to the active queue.' });
    } catch (err) {
      setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Could not seed starter tasks.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setBusyId('save-settings');
    try {
      await adminSaveSettings(user, {
        defaultRewardAmount: Number(defaultRewardInput) || 5,
        minWithdrawalAmount: Number(minWithdrawInput) || 10,
        defaultExpirySeconds: settings.defaultExpirySeconds || 300,
        supportContact: supportInput || '@taskdesk_support',
      });
      await onRefreshData();
      setNotice({ tone: 'ok', text: 'Platform reward defaults saved.' });
    } catch (err) {
      setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to save settings.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewSub = async (sub: SubmissionRecord, decision: 'approved' | 'rejected') => {
    setNotice(null);
    setBusyId(`sub-${sub.id}`);
    try {
      await adminReviewSubmission({
        admin: user,
        submission: sub,
        decision,
        reviewNote: reviewNotes[sub.id] || '',
      });
      await onRefreshData();
      setNotice({
        tone: 'ok',
        text:
          decision === 'approved'
            ? `Approved ${sub.id} and credited ${formatINR(sub.rewardAmount)} to ledger.`
            : `Rejected submission ${sub.id}.`,
      });
    } catch (err) {
      setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Review action failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewPayout = async (wd: WithdrawalRecord, decision: 'paid' | 'rejected') => {
    setNotice(null);
    const manualUtr = (utrInputs[wd.id] || '').trim();
    if (decision === 'paid' && manualUtr.length < 4) {
      setNotice({
        tone: 'err',
        text: 'Enter the manual UPI UTR / transaction reference number (min 4 characters) before marking paid.',
      });
      return;
    }
    setBusyId(`wd-${wd.id}`);
    try {
      await adminReviewWithdrawal({
        admin: user,
        withdrawal: wd,
        decision,
        providerRef: decision === 'paid' ? `UTR-${manualUtr}` : '',
        reviewNote:
          reviewNotes[wd.id] ||
          (decision === 'paid' ? 'Paid manually via UPI QR' : 'Declined by reviewer'),
      });
      await onRefreshData();
      setUtrInputs((prev) => {
        const next = { ...prev };
        delete next[wd.id];
        return next;
      });
      setNotice({
        tone: 'ok',
        text:
          decision === 'paid'
            ? `Payout ${wd.id} marked paid with reference UTR-${manualUtr} and logged to ledger.`
            : `Withdrawal ${wd.id} rejected.`,
      });
    } catch (err) {
      setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Payout action failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSimulateWebhook = async (opts: { tamper?: boolean; reuseKey?: boolean }) => {
    setNotice(null);
    setBusyId('sim-webhook');
    try {
      const res = await simulateWebhookEvent({
        withdrawalId: withdrawals[0]?.id || 'WD-SANDBOX-001',
        amount: withdrawals[0]?.amount || 25,
        eventType: 'payout.settled',
        tamperSignature: Boolean(opts.tamper),
        idempotencyKey: opts.reuseKey && lastIdempKey ? lastIdempKey : undefined,
      });
      if (!opts.tamper && !opts.reuseKey) {
        setLastIdempKey(res.event.idempotencyKey);
      }
      await loadWebhooks();
      setNotice({
        tone: res.simulatedStatus === 401 ? 'err' : 'ok',
        text: `HTTP ${res.simulatedStatus}: ${res.message}`,
      });
    } catch (err) {
      setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Simulation failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const tabs: Array<{ id: AdminSubTab; label: string }> = [
    { id: 'tasks', label: `Tasks (${tasks.length})` },
    { id: 'submissions', label: `Submissions (${pendingSubsCount} pending)` },
    { id: 'payouts', label: `Payouts (${pendingPayoutsCount} pending)` },
    { id: 'admins', label: `Admins (${admins.length + 1})` },
    { id: 'backup', label: 'Backup & Recovery' },
    { id: 'webhooks', label: 'Webhooks' },
    { id: 'audit', label: 'Audit Logs' },
  ];

  return (
    <div className="space-y-6">
      {/* Admin KPI row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Active Tasks</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">
            {activeTasksCount}
          </div>
          <div className="text-xs text-slate-400 mt-1 tabular-nums">{tasks.length} total configured</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Pending Reviews</div>
          <div className="font-mono text-2xl font-semibold text-amber-700 mt-1 tabular-nums">
            {pendingSubsCount}
          </div>
          <div className="text-xs text-slate-400 mt-1 tabular-nums">{submissions.length} total submissions</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Pending Payouts</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">
            {pendingPayoutsCount}
          </div>
          <div className="text-xs text-slate-400 mt-1 tabular-nums">{withdrawals.length} requests total</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Default Task Reward</div>
          <div className="font-mono text-2xl font-semibold text-emerald-700 mt-1 tabular-nums">
            {formatINR(settings.defaultRewardAmount)}
          </div>
          <div className="text-xs text-slate-400 mt-1 tabular-nums">
            Min withdrawal {formatINR(settings.minWithdrawalAmount)}
          </div>
        </div>
      </div>

      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setSubTab(tab.id);
                setNotice(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === tab.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          onClick={onRefreshData}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {notice && (
        <div
          className={`rounded-lg px-4 py-3 text-sm border ${
            notice.tone === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* TASKS TAB */}
      {subTab === 'tasks' && (
        <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-6 items-start">
          <div className="space-y-5">
            <form
              onSubmit={handleCreateTask}
              className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3.5"
            >
              <h3 className="text-base font-semibold text-slate-900">Create Micro-Task</h3>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Task Title</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Verify catalog entry format"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Instructions</label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  placeholder="Describe the compliance-safe check and sandbox verification step..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Reward (₹)</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={rewardAmount}
                    onChange={(e) => setRewardAmount(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Max Claims</label>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={maxClaims}
                    onChange={(e) => setMaxClaims(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Verification</label>
                  <select
                    value={verificationMode}
                    onChange={(e) => setVerificationMode(e.target.value as VerificationMode)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="sandbox_otp">Sandbox OTP</option>
                    <option value="signed_link">Signed Link</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Expiry (sec)</label>
                  <input
                    type="number"
                    min={60}
                    max={1800}
                    value={expirySeconds}
                    onChange={(e) => setExpirySeconds(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <input
                  type="text"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={busyId === 'create-task'}
                className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                {busyId === 'create-task' ? 'Publishing...' : 'Publish Task'}
              </button>
            </form>

            {/* Default Reward Settings */}
            <form
              onSubmit={handleSaveSettings}
              className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3"
            >
              <h3 className="text-sm font-semibold text-slate-900">Platform Defaults</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Default Reward (₹)</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={defaultRewardInput}
                    onChange={(e) => setDefaultRewardInput(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm font-mono border border-slate-200 rounded-lg tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Min Payout (₹)</label>
                  <input
                    type="number"
                    min={5}
                    max={5000}
                    value={minWithdrawInput}
                    onChange={(e) => setMinWithdrawInput(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm font-mono border border-slate-200 rounded-lg tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Support Handle</label>
                <input
                  type="text"
                  value={supportInput}
                  onChange={(e) => setSupportInput(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={busyId === 'save-settings'}
                className="w-full py-2 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-800"
              >
                {busyId === 'save-settings' ? 'Saving...' : 'Save Defaults'}
              </button>
            </form>
          </div>

          {/* Task Catalog Table */}
          <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-slate-900">Task Catalog</h3>
              {tasks.length === 0 && (
                <button
                  onClick={handleSeedTasks}
                  disabled={busyId === 'seed-tasks'}
                  className="px-3 py-1.5 text-xs font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                >
                  {busyId === 'seed-tasks' ? 'Seeding...' : 'Seed 4 starter ₹5 tasks'}
                </button>
              )}
            </div>
            {tasks.length === 0 ? (
              <div className="p-10 text-center space-y-2 text-sm text-slate-500">
                <p>No micro-tasks published yet.</p>
                <p className="text-xs">Use the form on the left or seed 4 sample ₹5 tasks to populate the bot queue.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {tasks.map((task) => {
                  const draftVal = rewardDrafts[task.id] ?? String(task.rewardAmount);
                  return (
                    <div key={task.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 tabular-nums">
                          <span className="font-mono text-slate-700">{task.id}</span>
                          <span aria-hidden="true">·</span>
                          <span>{task.category}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-semibold ${
                              task.status === 'active' ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {task.status === 'active' ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <div className="font-semibold text-slate-900">{task.title}</div>
                        <div className="text-xs text-slate-600 tabular-nums">
                          {task.verificationMode === 'sandbox_otp' ? 'Sandbox OTP' : 'Signed Link'} ·{' '}
                          {task.expirySeconds}s window · {task.claimedCount}/{task.maxClaims} claimed
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <div className="flex items-center gap-1">
                          <span className="text-xs text-slate-500">₹</span>
                          <input
                            type="number"
                            min={1}
                            max={500}
                            value={draftVal}
                            onChange={(e) =>
                              setRewardDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))
                            }
                            className="w-16 px-2 py-1 text-xs font-mono border border-slate-200 rounded-md tabular-nums"
                          />
                          {Number(draftVal) !== task.rewardAmount && (
                            <button
                              onClick={async () => {
                                setNotice(null);
                                try {
                                  await adminUpdateTaskReward(user, task, Number(draftVal) || 5);
                                  await onRefreshData();
                                  setNotice({ tone: 'ok', text: `Reward updated for ${task.id}.` });
                                } catch (err) {
                                  setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to update reward.' });
                                }
                              }}
                              className="px-2 py-1 text-xs font-medium bg-slate-900 text-white rounded-md"
                            >
                              Save
                            </button>
                          )}
                        </div>
                        <button
                          onClick={async () => {
                            setNotice(null);
                            try {
                              await adminToggleTaskStatus(user, task);
                              await onRefreshData();
                              setNotice({
                                tone: 'ok',
                                text: `${task.id} ${task.status === 'active' ? 'paused' : 'resumed'}.`,
                              });
                            } catch (err) {
                              setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to update task status.' });
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700"
                        >
                          {task.status === 'active' ? (
                            <>
                              <Pause className="w-3.5 h-3.5" />
                              Pause
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5" />
                              Resume
                            </>
                          )}
                        </button>
                        <button
                          onClick={async () => {
                            setNotice(null);
                            try {
                              await adminDeleteTask(user, task);
                              await onRefreshData();
                              setNotice({ tone: 'ok', text: `Deleted ${task.id}.` });
                            } catch (err) {
                              setNotice({ tone: 'err', text: err instanceof Error ? err.message : 'Failed to delete task.' });
                            }
                          }}
                          aria-label={`Delete ${task.title}`}
                          className="p-1.5 text-slate-400 hover:text-red-700 rounded-lg hover:bg-red-50 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUBMISSIONS TAB */}
      {subTab === 'submissions' && (
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-slate-900">Submission Queue</h3>
            <div className="flex flex-wrap items-center gap-1">
              {(['all', 'submitted', 'claimed', 'approved', 'rejected', 'expired'] as const).map(
                (st) => (
                  <button
                    key={st}
                    onClick={() => setSubFilter(st)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize ${
                      subFilter === st
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {st}
                  </button>
                ),
              )}
            </div>
          </div>
          {filteredSubs.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No submissions match the selected filter.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredSubs.map((sub) => (
                <div key={sub.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 tabular-nums">
                      <span className="font-mono text-slate-800">{sub.id}</span>
                      <span aria-hidden="true">·</span>
                      <span>Queue #{sub.queuePosition}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {formatINR(sub.rewardAmount)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize font-medium text-slate-700">{sub.status}</span>
                    </div>
                    <div className="font-medium text-slate-900">{sub.taskTitle}</div>
                    <div className="text-xs text-slate-500">
                      {sub.userName} ({sub.userEmail}) · Proof:{' '}
                      <span className="font-mono text-slate-700">
                        {sub.verificationProof || 'pending verification'}
                      </span>
                    </div>
                  </div>

                  {sub.status === 'submitted' && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <input
                        type="text"
                        value={reviewNotes[sub.id] || ''}
                        onChange={(e) =>
                          setReviewNotes((prev) => ({ ...prev, [sub.id]: e.target.value }))
                        }
                        placeholder="Optional note"
                        className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg w-40"
                      />
                      <button
                        onClick={() => handleReviewSub(sub, 'approved')}
                        disabled={busyId === `sub-${sub.id}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve
                      </button>
                      <button
                        onClick={() => handleReviewSub(sub, 'rejected')}
                        disabled={busyId === `sub-${sub.id}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium border border-red-200 text-red-700 rounded-lg hover:bg-red-50 disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* PAYOUTS TAB */}
      {subTab === 'payouts' && (
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">Withdrawal Approval Queue</h3>
          </div>
          {withdrawals.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No withdrawal requests submitted yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {withdrawals.map((wd) => (
                <div key={wd.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 tabular-nums">
                      <span className="font-mono text-slate-800">{wd.id}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono font-semibold text-slate-900">{formatINR(wd.amount)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="uppercase">{wd.method}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize font-medium text-slate-700">{wd.status}</span>
                    </div>
                    <div className="text-sm font-medium text-slate-900">
                      {wd.userName} ({wd.userEmail}) — <span className="font-mono">{wd.payoutHandle}</span>
                    </div>
                    <div className="text-xs text-slate-500 font-mono">
                      Idempotency: {wd.idempotencyKey}
                      {wd.providerRef ? ` · Ref: ${wd.providerRef}` : ''}
                    </div>
                  </div>
                  {wd.status === 'pending' && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {wd.method === 'upi' && (
                        <button
                          onClick={() => setQrTarget(wd)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium border border-blue-200 text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          Show QR
                        </button>
                      )}
                      <input
                        type="text"
                        value={utrInputs[wd.id] || ''}
                        onChange={(e) =>
                          setUtrInputs((prev) => ({ ...prev, [wd.id]: e.target.value }))
                        }
                        placeholder="Enter UTR / Ref No."
                        className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg w-40 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                      />
                      <button
                        onClick={() => handleReviewPayout(wd, 'paid')}
                        disabled={busyId === `wd-${wd.id}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Mark Paid
                      </button>
                      <button
                        onClick={() => handleReviewPayout(wd, 'rejected')}
                        disabled={busyId === `wd-${wd.id}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium border border-red-200 text-red-700 rounded-lg hover:bg-red-50 disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {qrTarget && (
        <UpiQrCard
          title="Scan to Pay via UPI"
          payoutHandle={qrTarget.payoutHandle}
          amount={qrTarget.amount}
          referenceId={qrTarget.id}
          payeeName={qrTarget.userName}
          onClose={() => setQrTarget(null)}
        />
      )}

      {/* WEBHOOKS & PAYMENTS TAB */}
      {subTab === 'webhooks' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Webhook className="w-4 h-4 text-slate-600" />
                  Payment Provider Adapter
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  All payout callbacks verify HMAC-SHA256 signatures via <span className="font-mono">X-TaskDesk-Signature</span> and deduplicate using idempotency keys. Secrets stay exclusively in server environment variables.
                </p>
              </div>
              <div className="text-xs text-slate-500 text-right tabular-nums">
                <div>Mode: <span className="font-mono text-slate-900">{paymentSummary?.mode || 'sandbox'}</span></div>
                <div>
                  Env secret:{' '}
                  <span className="font-medium text-slate-800">
                    {paymentSummary?.webhookSecretConfigured ? 'Configured' : 'Ephemeral sandbox'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
              <button
                onClick={() => handleSimulateWebhook({})}
                disabled={busyId === 'sim-webhook'}
                className="px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
              >
                Send Signed Webhook
              </button>
              <button
                onClick={() => handleSimulateWebhook({ reuseKey: true })}
                disabled={busyId === 'sim-webhook' || !lastIdempKey}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50"
              >
                Replay Last Idempotency Key
              </button>
              <button
                onClick={() => handleSimulateWebhook({ tamper: true })}
                disabled={busyId === 'sim-webhook'}
                className="px-3.5 py-2 text-xs font-medium border border-red-200 text-red-700 rounded-lg hover:bg-red-50 disabled:opacity-50"
              >
                Test Invalid Signature (401)
              </button>
            </div>
          </div>

          <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-900">Recent Webhook Receipts</h4>
              <span className="text-xs text-slate-500 tabular-nums">{webhookEvents.length} events</span>
            </div>
            {webhookEvents.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No webhook callbacks received yet. Trigger a sandbox test event above or settle a pending payout.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-500 font-medium">
                      <th className="py-2.5 px-5">Event ID</th>
                      <th className="py-2.5 px-4">Type</th>
                      <th className="py-2.5 px-4">Idempotency Key</th>
                      <th className="py-2.5 px-4">Outcome</th>
                      <th className="py-2.5 px-5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {webhookEvents.map((ev, idx) => (
                      <tr key={`${ev.eventId}-${idx}`} className="hover:bg-slate-50">
                        <td className="py-2.5 px-5 font-mono text-slate-800">{ev.eventId}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">{ev.eventType}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">{ev.idempotencyKey}</td>
                        <td className="py-2.5 px-4 font-medium">
                          <span
                            className={
                              ev.outcome === 'processed'
                                ? 'text-emerald-700'
                                : ev.outcome === 'duplicate_ignored'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }
                          >
                            {ev.outcome === 'processed'
                              ? 'Verified & Processed'
                              : ev.outcome === 'duplicate_ignored'
                                ? 'Duplicate Ignored'
                                : 'Signature Rejected'}
                          </span>
                        </td>
                        <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-900">
                          {formatINR(ev.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* AUDIT LOGS TAB */}
      {subTab === 'audit' && (
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-slate-900">Immutable Audit Logs</h3>
            <input
              type="text"
              value={auditQuery}
              onChange={(e) => setAuditQuery(e.target.value)}
              placeholder="Filter logs..."
              className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg w-52 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
          </div>
          {filteredAudits.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No audit events recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-500 font-medium">
                    <th className="py-2.5 px-5">Action</th>
                    <th className="py-2.5 px-4">Summary</th>
                    <th className="py-2.5 px-4">Actor</th>
                    <th className="py-2.5 px-5 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredAudits.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-5 font-mono text-slate-800 whitespace-nowrap">{log.action}</td>
                      <td className="py-2.5 px-4 text-slate-700">{log.summary}</td>
                      <td className="py-2.5 px-4 text-slate-500">{log.actorEmail}</td>
                      <td className="py-2.5 px-5 text-right text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDate(log.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* MULTI-ADMIN TAB */}
      {subTab === 'admins' && (
        <AdminsTab
          user={user}
          admins={admins}
          onRefresh={onRefreshData}
          onNotice={(tone, text) => setNotice({ tone, text })}
        />
      )}

      {/* BACKUP & RECOVERY TAB */}
      {subTab === 'backup' && (
        <BackupRecoveryTab
          user={user}
          onRefresh={onRefreshData}
          onNotice={(tone, text) => setNotice({ tone, text })}
        />
      )}
    </div>
  );
}
