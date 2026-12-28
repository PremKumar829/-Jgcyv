import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Clock,
  Globe,
  HelpCircle,
  KeyRound,
  Link2,
  RefreshCw,
  Send,
  ShieldCheck,
  User as UserIcon,
  Wallet,
  AlertTriangle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  type AppSettings,
  type LanguageCode,
  type SubmissionRecord,
  type TaskRecord,
  type UserProfile,
  type VerificationChallenge,
  type WalletSummary,
} from '../types';
import { formatCountdown, formatINR, getStrings } from '../lib/i18n';
import { confirmChallenge, issueChallenge } from '../lib/api';
import {
  claimTaskSubmission,
  markSubmissionExpired,
  retryExpiredSubmission,
  submitVerificationProof,
} from '../lib/dataService';

interface BotMessage {
  id: string;
  sender: 'bot' | 'user';
  kind:
    | 'welcome'
    | 'text'
    | 'tasks'
    | 'status'
    | 'profile'
    | 'wallet'
    | 'language'
    | 'help'
    | 'claimed';
  text?: string;
  submissionId?: string;
  timestamp: string;
}

interface BotConsoleProps {
  user: User | null;
  profile: UserProfile | null;
  tasks: TaskRecord[];
  submissions: SubmissionRecord[];
  wallet: WalletSummary;
  settings: AppSettings;
  activeSubId: string | null;
  onSelectSubmission: (id: string | null) => void;
  challenges: Record<string, VerificationChallenge>;
  onSaveChallenge: (subId: string, challenge: VerificationChallenge) => void;
  onSignIn: () => void;
  onChangeLanguage: (lang: LanguageCode) => Promise<void>;
  onNavigateWallet: () => void;
  onRefreshData: () => Promise<void>;
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function BotConsole({
  user,
  profile,
  tasks,
  submissions,
  wallet,
  settings,
  activeSubId,
  onSelectSubmission: setActiveSubId,
  challenges,
  onSaveChallenge,
  onSignIn,
  onChangeLanguage,
  onNavigateWallet,
  onRefreshData,
}: BotConsoleProps) {
  const lang: LanguageCode = profile?.language || 'en';
  const t = getStrings(lang);

  const [messages, setMessages] = useState<BotMessage[]>([
    { id: 'msg-welcome', sender: 'bot', kind: 'welcome', timestamp: nowTimeLabel() },
  ]);
  const [commandInput, setCommandInput] = useState('');
  const [proofInput, setProofInput] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const expiringRef = useRef<Set<string>>(new Set());

  const activeTasks = tasks.filter((item) => item.status === 'active' && item.claimedCount < item.maxClaims);
  const userSubmissions = user ? submissions.filter((s) => s.userId === user.uid) : [];
  const selectedSubmission =
    userSubmissions.find((s) => s.id === activeSubId) ||
    userSubmissions.find((s) => s.status === 'claimed' || s.status === 'expired') ||
    userSubmissions[0] ||
    null;

  // Live 1s countdown ticker
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Auto-mark expired once when timer crosses zero on an active claimed submission
  useEffect(() => {
    if (!selectedSubmission || selectedSubmission.status !== 'claimed' || !user) return;
    if (nowMs <= selectedSubmission.expiresAtMs) return;
    if (expiringRef.current.has(selectedSubmission.id)) return;
    expiringRef.current.add(selectedSubmission.id);
    markSubmissionExpired(selectedSubmission.id)
      .then(() => onRefreshData())
      .catch(() => {
        expiringRef.current.delete(selectedSubmission.id);
      });
  }, [nowMs, selectedSubmission, user, onRefreshData]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const appendPair = (userText: string, botKind: BotMessage['kind'], botText?: string, submissionId?: string) => {
    const stamp = nowTimeLabel();
    const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setMessages((prev) => [
      ...prev,
      { id: `u-${uid}`, sender: 'user', kind: 'text', text: userText, timestamp: stamp },
      { id: `b-${uid}`, sender: 'bot', kind: botKind, text: botText, submissionId, timestamp: stamp },
    ]);
  };

  const handleMenuAction = (action: 'claim' | 'status' | 'profile' | 'wallet' | 'language' | 'help') => {
    setFeedback(null);
    if (action === 'claim') appendPair(t.menuClaim, 'tasks');
    if (action === 'status') appendPair(t.menuStatus, 'status');
    if (action === 'profile') appendPair(t.menuProfile, 'profile');
    if (action === 'wallet') appendPair(t.menuWallet, 'wallet');
    if (action === 'language') appendPair(t.menuLanguage, 'language');
    if (action === 'help') appendPair(t.menuHelp, 'help');
  };

  const handleCommandSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = commandInput.trim();
    if (!clean) return;
    setCommandInput('');
    const lower = clean.toLowerCase();
    if (lower.includes('claim') || lower === '/task') return handleMenuAction('claim');
    if (lower.includes('status')) return handleMenuAction('status');
    if (lower.includes('profile')) return handleMenuAction('profile');
    if (lower.includes('wallet') || lower.includes('balance')) return handleMenuAction('wallet');
    if (lower.includes('lang') || lower.includes('hindi')) return handleMenuAction('language');
    if (lower.includes('help') || lower.includes('support')) return handleMenuAction('help');
    appendPair(clean, 'text', 'Use any menu command below: Claim Task, Status, Profile, Wallet, Language, or Help & Support.');
  };

  const handleClaimTask = async (task: TaskRecord) => {
    if (!user || !profile) {
      onSignIn();
      return;
    }
    setFeedback(null);
    setBusyAction(`claim-${task.id}`);
    try {
      const challenge = await issueChallenge(task.id, task.verificationMode, task.expirySeconds);
      const created = await claimTaskSubmission({
        task,
        user,
        profile,
        verificationRef: challenge.challengeRef,
        expiresAtMs: challenge.expiresAtMs,
      });
      onSaveChallenge(created.id, challenge);
      setActiveSubId(created.id);
      setProofInput('');
      await onRefreshData();
      appendPair(
        `${t.claimNow}: ${task.title}`,
        'claimed',
        undefined,
        created.id,
      );
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to claim task.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryChallenge = async (sub: SubmissionRecord) => {
    if (!user) return;
    const task = tasks.find((tk) => tk.id === sub.taskId);
    const expirySeconds = task?.expirySeconds || settings.defaultExpirySeconds || 300;
    setFeedback(null);
    setBusyAction(`retry-${sub.id}`);
    try {
      const challenge = await issueChallenge(sub.taskId, sub.verificationMode, expirySeconds);
      await retryExpiredSubmission(sub.id, challenge.challengeRef, challenge.expiresAtMs);
      expiringRef.current.delete(sub.id);
      onSaveChallenge(sub.id, challenge);
      setActiveSubId(sub.id);
      setProofInput('');
      await onRefreshData();
      setFeedback({ tone: 'ok', text: `New challenge ${challenge.challengeRef} issued.` });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not issue retry challenge.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifySubmission = async (sub: SubmissionRecord, explicitValue?: string) => {
    const activeChallenge = challenges[sub.id];
    const proofValue = (explicitValue ?? proofInput).trim();
    if (!activeChallenge) {
      setFeedback({
        tone: 'err',
        text: 'Active sandbox token expired or reloaded. Click Retry Verification to issue a fresh code.',
      });
      return;
    }
    if (!proofValue) {
      setFeedback({ tone: 'err', text: 'Enter the sandbox code before submitting.' });
      return;
    }
    setFeedback(null);
    setBusyAction(`verify-${sub.id}`);
    try {
      const res = await confirmChallenge(sub.taskId, activeChallenge.challengeRef, proofValue);
      await submitVerificationProof(sub.id, res.verificationProof);
      setProofInput('');
      await onRefreshData();
      setFeedback({ tone: 'ok', text: t.submittedMsg });
      appendPair(
        `Verified ${sub.id}`,
        'text',
        `${t.submittedMsg} Proof receipt: ${res.verificationProof}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed.';
      setFeedback({ tone: 'err', text: msg });
      if (msg.toLowerCase().includes('expired')) {
        await markSubmissionExpired(sub.id).catch(() => undefined);
        await onRefreshData();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateExpiry = async (sub: SubmissionRecord) => {
    setBusyAction(`expire-${sub.id}`);
    setFeedback(null);
    try {
      await markSubmissionExpired(sub.id);
      await onRefreshData();
      setFeedback({
        tone: 'ok',
        text: 'Simulated verification timeout. You can now test the Retry Verification flow.',
      });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to expire submission.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const statusMeta = (status: SubmissionRecord['status']) => {
    switch (status) {
      case 'approved':
        return { label: 'Approved', cls: 'text-emerald-700' };
      case 'submitted':
        return { label: 'Pending Review', cls: 'text-amber-700' };
      case 'claimed':
        return { label: 'In Progress', cls: 'text-blue-700' };
      case 'expired':
        return { label: 'Expired', cls: 'text-red-700' };
      case 'rejected':
        return { label: 'Rejected', cls: 'text-red-700' };
    }
  };

  const selectedChallenge = selectedSubmission ? challenges[selectedSubmission.id] : undefined;
  const remainingMs =
    selectedSubmission && selectedSubmission.status === 'claimed'
      ? Math.max(0, selectedSubmission.expiresAtMs - nowMs)
      : 0;
  const isTimerExpired =
    selectedSubmission?.status === 'expired' ||
    (selectedSubmission?.status === 'claimed' && remainingMs <= 0);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_390px] gap-6 items-start">
      {/* Left Column: Telegram-style Bot Messaging Stream + Reply Keyboard */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col min-h-[640px] max-h-[calc(100vh-140px)]">
        {/* Bot header strip */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4 bg-white">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center text-sm font-semibold shrink-0">
              TD
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 truncate">{t.greetingTitle}</div>
              <div className="text-xs text-slate-500 truncate">
                {formatINR(settings.defaultRewardAmount)} per approved task · {activeTasks.length} available
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => onChangeLanguage(lang === 'en' ? 'hi' : 'en')}
              disabled={!user}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {lang === 'en' ? 'EN / HI' : 'HI / EN'}
            </button>
          </div>
        </div>

        {/* Message stream */}
        <div className="chat-canvas flex-1 overflow-y-auto clean-scroll p-4 sm:p-5 space-y-4">
          {messages.map((msg) => {
            if (msg.sender === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[82%] bg-slate-900 text-white rounded-2xl rounded-tr-sm px-4 py-2.5 text-sm">
                    <p>{msg.text}</p>
                    <div className="text-[11px] text-slate-300 mt-1 text-right tabular-nums">
                      {msg.timestamp}
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="flex justify-start">
                <div className="max-w-[92%] sm:max-w-[86%] bg-white border border-slate-200 rounded-2xl rounded-tl-sm p-4 text-sm text-slate-800 space-y-3">
                  {msg.kind === 'welcome' && (
                    <>
                      <div className="font-semibold text-slate-900 text-base">{t.greetingTitle}</div>
                      <p className="text-slate-600 leading-relaxed">{t.greetingBody}</p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 pt-1">
                        <span className="tabular-nums">Reward: {formatINR(settings.defaultRewardAmount)}</span>
                        <span aria-hidden="true">·</span>
                        <span>Sandboxed OTP & Signed Links</span>
                        <span aria-hidden="true">·</span>
                        <span>Ledger-Backed Wallet</span>
                      </div>
                      {!user && (
                        <div className="pt-2">
                          <button
                            onClick={onSignIn}
                            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                          >
                            Sign in with Google
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  {msg.kind === 'text' && <p className="text-slate-700 leading-relaxed">{msg.text}</p>}

                  {msg.kind === 'tasks' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-semibold text-slate-900">Available Queue</span>
                        <span className="text-xs text-slate-500 tabular-nums">
                          {activeTasks.length} open
                        </span>
                      </div>
                      {activeTasks.length === 0 ? (
                        <p className="text-slate-600">{t.noActiveTasks}</p>
                      ) : (
                        <div className="divide-y divide-slate-100 border-t border-b border-slate-100">
                          {activeTasks.map((task) => {
                            const remainingSlots = task.maxClaims - task.claimedCount;
                            return (
                              <div key={task.id} className="py-3 flex items-start justify-between gap-3">
                                <div className="min-w-0 space-y-1">
                                  <div className="font-medium text-slate-900">{task.title}</div>
                                  <p className="text-xs text-slate-600 leading-relaxed">{task.description}</p>
                                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 tabular-nums">
                                    <span>{task.category}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{task.verificationMode === 'sandbox_otp' ? 'Sandbox OTP' : 'Signed Link'}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{Math.round(task.expirySeconds / 60)}m window</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{remainingSlots} slots left</span>
                                  </div>
                                </div>
                                <div className="flex flex-col items-end gap-2 shrink-0">
                                  <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                                    {formatINR(task.rewardAmount)}
                                  </span>
                                  <button
                                    onClick={() => handleClaimTask(task)}
                                    disabled={busyAction === `claim-${task.id}`}
                                    className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-50 whitespace-nowrap"
                                  >
                                    {busyAction === `claim-${task.id}` ? t.claiming : t.claimNow}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {msg.kind === 'claimed' && (() => {
                    const sub = userSubmissions.find((s) => s.id === msg.submissionId);
                    if (!sub) return <p className="text-slate-600">Task updated. Check Status to view latest details.</p>;
                    const meta = statusMeta(sub.status);
                    return (
                      <div className="space-y-2">
                        <div className="font-semibold text-slate-900">{t.taskClaimedTitle}</div>
                        <p className="text-slate-700">{sub.taskTitle}</p>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs pt-1 tabular-nums">
                          <span className="text-slate-500">Task ID</span>
                          <span className="font-mono text-slate-900">{sub.id}</span>
                          <span className="text-slate-500">{t.queueLabel}</span>
                          <span className="font-mono text-slate-900">#{sub.queuePosition}</span>
                          <span className="text-slate-500">{t.rewardLabel}</span>
                          <span className="font-mono font-semibold text-slate-900">{formatINR(sub.rewardAmount)}</span>
                          <span className="text-slate-500">State</span>
                          <span className={`font-medium ${meta.cls}`}>{meta.label}</span>
                        </div>
                        <button
                          onClick={() => setActiveSubId(sub.id)}
                          className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:text-blue-800"
                        >
                          Open verification card
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })()}

                  {msg.kind === 'status' && (
                    <div className="space-y-2.5">
                      <div className="font-semibold text-slate-900">Recent Submissions</div>
                      {!user ? (
                        <p className="text-slate-600">{t.signInPrompt}</p>
                      ) : userSubmissions.length === 0 ? (
                        <p className="text-slate-600">{t.statusEmpty}</p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {userSubmissions.slice(0, 6).map((sub) => {
                            const meta = statusMeta(sub.status);
                            return (
                              <button
                                key={sub.id}
                                onClick={() => setActiveSubId(sub.id)}
                                className="w-full py-2.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 px-1 rounded-lg transition-colors"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono text-xs text-slate-500 tabular-nums">
                                    {sub.id} · Queue #{sub.queuePosition}
                                  </div>
                                  <div className="text-sm font-medium text-slate-900 truncate">{sub.taskTitle}</div>
                                </div>
                                <div className="text-right shrink-0 tabular-nums">
                                  <div className={`text-xs font-semibold ${meta.cls}`}>{meta.label}</div>
                                  <div className="font-mono text-xs text-slate-600">{formatINR(sub.rewardAmount)}</div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {msg.kind === 'wallet' && (
                    <div className="space-y-3">
                      <div className="font-semibold text-slate-900">{t.walletSummaryTitle}</div>
                      {!user ? (
                        <p className="text-slate-600">{t.signInPrompt}</p>
                      ) : (
                        <>
                          <div className="grid grid-cols-3 gap-3 border-y border-slate-100 py-3 tabular-nums">
                            <div>
                              <div className="text-xs text-slate-500">{t.pendingLabel}</div>
                              <div className="font-mono text-base font-semibold text-amber-700 mt-0.5">
                                {formatINR(wallet.pendingBalance)}
                              </div>
                            </div>
                            <div>
                              <div className="text-xs text-slate-500">{t.approvedLabel}</div>
                              <div className="font-mono text-base font-semibold text-emerald-700 mt-0.5">
                                {formatINR(wallet.approvedBalance)}
                              </div>
                            </div>
                            <div>
                              <div className="text-xs text-slate-500">{t.completedLabel}</div>
                              <div className="font-mono text-base font-semibold text-slate-900 mt-0.5">
                                {wallet.completedCount}
                              </div>
                            </div>
                          </div>
                          <button
                            onClick={onNavigateWallet}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:text-blue-800"
                          >
                            Open full ledger & withdrawals
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {msg.kind === 'profile' && (
                    <div className="space-y-2">
                      <div className="font-semibold text-slate-900">{t.profileTitle}</div>
                      {!user || !profile ? (
                        <p className="text-slate-600">{t.signInPrompt}</p>
                      ) : (
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs tabular-nums">
                          <span className="text-slate-500">Name</span>
                          <span className="text-slate-900 font-medium">{profile.displayName}</span>
                          <span className="text-slate-500">Email</span>
                          <span className="text-slate-900 truncate">{profile.email}</span>
                          <span className="text-slate-500">Member UID</span>
                          <span className="font-mono text-slate-700 break-all select-all">{profile.uid}</span>
                          <span className="text-slate-500">Completed</span>
                          <span className="font-mono text-slate-900">{wallet.completedCount} tasks</span>
                          <span className="text-slate-500">Total Earned</span>
                          <span className="font-mono font-semibold text-slate-900">{formatINR(wallet.totalEarned)}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {msg.kind === 'language' && (
                    <div className="space-y-3">
                      <div className="font-semibold text-slate-900">{t.languageTitle}</div>
                      <p className="text-xs text-slate-600">{t.languageDesc}</p>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => onChangeLanguage('en')}
                          className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors ${
                            lang === 'en'
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          English
                        </button>
                        <button
                          onClick={() => onChangeLanguage('hi')}
                          className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors ${
                            lang === 'hi'
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          Hinglish (Hindi)
                        </button>
                      </div>
                    </div>
                  )}

                  {msg.kind === 'help' && (
                    <div className="space-y-2">
                      <div className="font-semibold text-slate-900">{t.helpTitle}</div>
                      <p className="text-slate-600 leading-relaxed">{t.helpBody}</p>
                      <div className="text-xs text-slate-500 pt-1">
                        Support handle: <span className="font-mono text-slate-800">{settings.supportContact}</span>
                      </div>
                      <div className="text-xs text-slate-500">{t.complianceNote}</div>
                    </div>
                  )}

                  <div className="text-[11px] text-slate-400 tabular-nums">{msg.timestamp}</div>
                </div>
              </div>
            );
          })}
          <div ref={chatEndRef} />
        </div>

        {/* Telegram-style pinned 3x2 reply menu + command composer */}
        <div className="border-t border-slate-200 bg-white p-3 space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <button
              onClick={() => handleMenuAction('claim')}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <ClipboardList className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              {t.menuClaim}
            </button>
            <button
              onClick={() => handleMenuAction('status')}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <Clock className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              {t.menuStatus}
            </button>
            <button
              onClick={() => handleMenuAction('profile')}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <UserIcon className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              {t.menuProfile}
            </button>
            <button
              onClick={() => handleMenuAction('wallet')}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <Wallet className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              {t.menuWallet}
            </button>
            <button
              onClick={() => handleMenuAction('language')}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <Globe className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              {t.menuLanguage}
            </button>
            <button
              onClick={() => handleMenuAction('help')}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <HelpCircle className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              {t.menuHelp}
            </button>
          </div>

          <form onSubmit={handleCommandSubmit} className="flex items-center gap-2">
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              placeholder={t.composerPlaceholder}
              className="flex-1 min-h-[42px] px-3.5 text-sm border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
            <button
              type="submit"
              aria-label="Send command"
              className="min-h-[42px] min-w-[42px] rounded-lg bg-slate-900 text-white flex items-center justify-center hover:bg-slate-800 transition-colors"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      </section>

      {/* Right Column: Active Task Queue & Compliance-First Sandboxed Verification */}
      <aside className="space-y-5">
        {/* Wallet Compact Strip */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900">{t.walletSummaryTitle}</h2>
            <button
              onClick={onNavigateWallet}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
            >
              View ledger
            </button>
          </div>
          <div className="grid grid-cols-2 gap-4 tabular-nums">
            <div>
              <div className="text-xs text-slate-500">{t.approvedLabel}</div>
              <div className="font-mono text-2xl font-semibold text-slate-900 mt-1">
                {formatINR(wallet.approvedBalance)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">{t.pendingLabel}</div>
              <div className="font-mono text-2xl font-semibold text-amber-700 mt-1">
                {formatINR(wallet.pendingBalance)}
              </div>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 tabular-nums">
            <span>{wallet.completedCount} approved</span>
            <span>Min payout {formatINR(settings.minWithdrawalAmount)}</span>
          </div>
        </div>

        {/* Active Task Verification Card */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Active Verification</h2>
            {selectedSubmission && (
              <span className={`text-xs font-semibold ${statusMeta(selectedSubmission.status).cls}`}>
                {statusMeta(selectedSubmission.status).label}
              </span>
            )}
          </div>

          {feedback && (
            <div
              className={`rounded-lg px-3 py-2.5 text-xs border ${
                feedback.tone === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {!user ? (
            <div className="py-6 text-center space-y-3">
              <ShieldCheck className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm text-slate-600">{t.signInPrompt}</p>
              <button
                onClick={onSignIn}
                className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors"
              >
                Sign in with Google
              </button>
            </div>
          ) : !selectedSubmission ? (
            <div className="py-6 text-center space-y-3">
              <ClipboardList className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm text-slate-600">
                Claim a task from the bot menu to open its sandbox verification window.
              </p>
              <button
                onClick={() => handleMenuAction('claim')}
                className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors"
              >
                Browse Queue
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <div className="text-xs font-mono text-slate-500 tabular-nums">
                  {selectedSubmission.id} · Queue #{selectedSubmission.queuePosition} ·{' '}
                  {formatINR(selectedSubmission.rewardAmount)}
                </div>
                <div className="text-sm font-semibold text-slate-900 mt-1">
                  {selectedSubmission.taskTitle}
                </div>
              </div>

              {selectedSubmission.status === 'claimed' && !isTimerExpired && (
                <>
                  <div className="flex items-center justify-between py-2.5 px-3 rounded-lg bg-slate-50 border border-slate-200 tabular-nums">
                    <span className="text-xs text-slate-600 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-slate-500" />
                      {t.expiresInLabel}
                    </span>
                    <span
                      className={`font-mono text-sm font-semibold ${
                        remainingMs < 45_000 ? 'text-red-700' : 'text-slate-900'
                      }`}
                    >
                      {formatCountdown(remainingMs)}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    <div className="text-xs text-slate-600 flex items-start gap-2">
                      {selectedSubmission.verificationMode === 'sandbox_otp' ? (
                        <KeyRound className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                      ) : (
                        <Link2 className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                      )}
                      <span>
                        {selectedSubmission.verificationMode === 'sandbox_otp'
                          ? t.otpPrompt
                          : t.signedLinkPrompt}
                      </span>
                    </div>

                    {selectedChallenge ? (
                      <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span>Sandbox Challenge Ref</span>
                          <span className="font-mono text-slate-700">{selectedChallenge.challengeRef}</span>
                        </div>
                        {selectedSubmission.verificationMode === 'sandbox_otp' ? (
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-slate-500">Preview OTP</span>
                            <button
                              type="button"
                              onClick={() => setProofInput(selectedChallenge.sandboxCode)}
                              className="font-mono text-lg font-semibold text-blue-700 tracking-wider hover:underline tabular-nums"
                              title="Click to autofill sandbox OTP"
                            >
                              {selectedChallenge.sandboxCode}
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <div className="text-xs text-slate-500">Signed Sandbox Path</div>
                            <div className="font-mono text-[11px] text-slate-800 break-all bg-white border border-slate-200 rounded px-2 py-1.5">
                              {selectedChallenge.signedPath}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <button
                        onClick={() => handleRetryChallenge(selectedSubmission)}
                        disabled={busyAction === `retry-${selectedSubmission.id}`}
                        className="w-full py-2 px-3 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-700 flex items-center justify-center gap-2"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Generate fresh sandbox token
                      </button>
                    )}

                    {selectedSubmission.verificationMode === 'sandbox_otp' ? (
                      <div className="space-y-2">
                        <input
                          type="text"
                          value={proofInput}
                          onChange={(e) => setProofInput(e.target.value)}
                          placeholder="Enter 6-digit sandbox OTP"
                          maxLength={12}
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 tabular-nums"
                        />
                        <button
                          onClick={() => handleVerifySubmission(selectedSubmission)}
                          disabled={busyAction === `verify-${selectedSubmission.id}` || !selectedChallenge}
                          className="w-full min-h-[42px] px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
                        >
                          {busyAction === `verify-${selectedSubmission.id}` ? t.verifying : t.verifyBtn}
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() =>
                          handleVerifySubmission(selectedSubmission, selectedChallenge?.sandboxCode)
                        }
                        disabled={busyAction === `verify-${selectedSubmission.id}` || !selectedChallenge}
                        className="w-full min-h-[42px] px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
                      >
                        {busyAction === `verify-${selectedSubmission.id}` ? t.verifying : t.verifyBtn}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleSimulateExpiry(selectedSubmission)}
                      disabled={busyAction === `expire-${selectedSubmission.id}`}
                      className="w-full py-1.5 text-xs text-slate-500 hover:text-slate-700 transition-colors"
                    >
                      Simulate expired window (test retry state)
                    </button>
                  </div>
                </>
              )}

              {isTimerExpired && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 space-y-3">
                  <div className="flex items-start gap-2 text-red-800">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-xs font-semibold">{t.expiredTitle}</div>
                      <p className="text-xs text-red-700 leading-relaxed">{t.expiredBody}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => handleRetryChallenge(selectedSubmission)}
                    disabled={busyAction === `retry-${selectedSubmission.id}`}
                    className="w-full min-h-[40px] px-3 py-2 text-xs font-semibold bg-red-700 text-white rounded-lg hover:bg-red-800 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {t.retryBtn}
                  </button>
                </div>
              )}

              {selectedSubmission.status === 'submitted' && (
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1.5">
                  <div className="font-semibold">Awaiting Admin Approval</div>
                  <p className="text-amber-800 leading-relaxed">
                    Proof receipt <span className="font-mono">{selectedSubmission.verificationProof}</span>{' '}
                    has been recorded. {formatINR(selectedSubmission.rewardAmount)} moves to Approved once reviewed.
                  </p>
                </div>
              )}

              {selectedSubmission.status === 'approved' && (
                <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Approved & Credited
                  </div>
                  <p className="text-emerald-800">
                    {formatINR(selectedSubmission.rewardAmount)} credited to your wallet ledger.
                    {selectedSubmission.reviewNote ? ` Note: ${selectedSubmission.reviewNote}` : ''}
                  </p>
                </div>
              )}

              {selectedSubmission.status === 'rejected' && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 space-y-1">
                  <div className="font-semibold">Submission Rejected</div>
                  <p className="text-red-800">
                    {selectedSubmission.reviewNote || 'Did not meet verification criteria.'}
                  </p>
                </div>
              )}

              <p className="text-[11px] text-slate-500 pt-2 border-t border-slate-100 leading-relaxed">
                {t.complianceNote}
              </p>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
