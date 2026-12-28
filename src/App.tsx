import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { Code2, LogOut, MessageSquare, Shield, Wallet } from 'lucide-react';
import { auth, googleProvider, testConnection } from './lib/firebase';
import {
  checkUserIsAdmin,
  computeWalletSummary,
  ensureUserProfile,
  loadAdmins,
  loadAuditLogs,
  loadLedger,
  loadPlatformSettings,
  loadSubmissions,
  loadTasks,
  loadWithdrawals,
  updateUserPreferences,
} from './lib/dataService';
import type {
  AdminRecord,
  AppSettings,
  AppTab,
  AuditLogRecord,
  LanguageCode,
  LedgerEntryRecord,
  SubmissionRecord,
  TaskRecord,
  UserProfile,
  VerificationChallenge,
  WithdrawalRecord,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BotConsole } from './components/BotConsole';
import { WalletView } from './components/WalletView';
import { AdminPanel } from './components/AdminPanel';
import { SchemaApiView } from './components/SchemaApiView';

const DEFAULT_SETTINGS: AppSettings = {
  defaultRewardAmount: 5,
  minWithdrawalAmount: 10,
  defaultExpirySeconds: 300,
  supportContact: '@taskdesk_support',
};

function TaskDeskApp() {
  const [activeTab, setActiveTab] = useState<AppTab>('bot');
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [admins, setAdmins] = useState<AdminRecord[]>([]);

  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [ledger, setLedger] = useState<LedgerEntryRecord[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [challenges, setChallenges] = useState<Record<string, VerificationChallenge>>({});

  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (nextUser) {
        try {
          const [prof, adminFlag] = await Promise.all([
            ensureUserProfile(nextUser),
            checkUserIsAdmin(nextUser),
          ]);
          setProfile(prof);
          setIsAdmin(adminFlag);
        } catch (err) {
          setBannerError(
            err instanceof Error ? err.message : 'Unable to load user profile.',
          );
          setIsAdmin(false);
        } finally {
          setAuthReady(true);
        }
      } else {
        setProfile(null);
        setIsAdmin(false);
        setAdmins([]);
        setSubmissions([]);
        setLedger([]);
        setWithdrawals([]);
        setAuditLogs([]);
        setActiveSubId(null);
        setChallenges({});
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);

  const refreshData = useCallback(async () => {
    setBannerError(null);
    try {
      const taskList = await loadTasks(isAdmin);
      setTasks(taskList);

      if (!user) return;
      const [subList, ledgerList, wdList, loadedSettings] = await Promise.all([
        loadSubmissions(user.uid, isAdmin),
        loadLedger(user.uid, isAdmin),
        loadWithdrawals(user.uid, isAdmin),
        loadPlatformSettings(),
      ]);
      setSubmissions(subList);
      setLedger(ledgerList);
      setWithdrawals(wdList);
      setSettings(loadedSettings);

      if (isAdmin) {
        const [logs, adminList] = await Promise.all([loadAuditLogs(), loadAdmins()]);
        setAuditLogs(logs);
        setAdmins(adminList);
      }
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : 'Failed to load workspace data.',
      );
    }
  }, [user, isAdmin]);

  useEffect(() => {
    if (!authReady) return;
    refreshData();
  }, [authReady, refreshData]);

  const wallet = useMemo(() => {
    if (!user) {
      return {
        pendingBalance: 0,
        approvedBalance: 0,
        totalEarned: 0,
        withdrawnTotal: 0,
        pendingWithdrawals: 0,
        completedCount: 0,
        pendingCount: 0,
        expiredCount: 0,
      };
    }
    return computeWalletSummary(submissions, ledger, withdrawals, user.uid);
  }, [submissions, ledger, withdrawals, user]);

  const handleSignIn = async () => {
    setBannerError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Sign-in cancelled or blocked.');
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setActiveTab('bot');
  };

  const handleChangeLanguage = async (lang: LanguageCode) => {
    if (!user || !profile) return;
    setProfile({ ...profile, language: lang });
    try {
      await updateUserPreferences(user.uid, { language: lang });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to save language preference.');
    }
  };

  const navItems: Array<{ id: AppTab; label: string; icon: typeof MessageSquare }> = [
    { id: 'bot', label: 'Bot Console', icon: MessageSquare },
    { id: 'wallet', label: 'Wallet', icon: Wallet },
    { id: 'admin', label: 'Admin Panel', icon: Shield },
    { id: 'schema', label: 'API & Schema', icon: Code2 },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: 3 clean zones separated by gap-8 */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <button
            onClick={() => setActiveTab('bot')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            TaskDesk
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.id
                    ? 'text-slate-900 border-slate-900'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {user ? (
              <button
                onClick={handleSignOut}
                className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                title={user.email || 'Sign out'}
              >
                <span className="max-w-[120px] truncate">{profile?.displayName || user.email}</span>
                <LogOut className="w-3.5 h-3.5 text-slate-500" />
              </button>
            ) : (
              <button
                onClick={handleSignIn}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 pb-20 md:pb-10">
        {bannerError && (
          <div className="mb-4 px-4 py-3 text-xs bg-red-50 border border-red-200 text-red-800 rounded-lg break-words flex items-center justify-between gap-4">
            <span>{bannerError}</span>
            <button
              onClick={() => setBannerError(null)}
              className="text-red-700 font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTab === 'bot' && (
          <BotConsole
            user={user}
            profile={profile}
            tasks={tasks}
            submissions={submissions}
            wallet={wallet}
            settings={settings}
            activeSubId={activeSubId}
            onSelectSubmission={setActiveSubId}
            challenges={challenges}
            onSaveChallenge={(subId, challenge) =>
              setChallenges((prev) => ({ ...prev, [subId]: challenge }))
            }
            onSignIn={handleSignIn}
            onChangeLanguage={handleChangeLanguage}
            onNavigateWallet={() => setActiveTab('wallet')}
            onRefreshData={refreshData}
          />
        )}

        {activeTab === 'wallet' && (
          <WalletView
            user={user}
            profile={profile}
            wallet={wallet}
            ledger={ledger}
            withdrawals={withdrawals}
            settings={settings}
            onSignIn={handleSignIn}
            onRefreshData={refreshData}
          />
        )}

        {activeTab === 'admin' && (
          <AdminPanel
            user={user}
            isAdmin={isAdmin}
            admins={admins}
            tasks={tasks}
            submissions={submissions}
            withdrawals={withdrawals}
            auditLogs={auditLogs}
            settings={settings}
            onSignIn={handleSignIn}
            onRefreshData={refreshData}
          />
        )}

        {activeTab === 'schema' && <SchemaApiView />}
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 grid grid-cols-4 h-14">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                active ? 'text-blue-700' : 'text-slate-500'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate">{item.label.replace(' Console', '').replace(' Panel', '')}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <TaskDeskApp />
    </ErrorBoundary>
  );
}
