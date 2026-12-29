import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Ban,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Gamepad2,
  KeyRound,
  Lock,
  LogOut,
  Megaphone,
  MessageSquareOff,
  Play,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Send,
  Shield,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  Users,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react';
import { GAME_CATALOG, type GameId, type RoomSummary } from '../gameTypes';
import { PlayerAvatar } from './PlayerAvatar';

interface AdminAuthConfig {
  hasAdminKey: boolean;
  envAdminKeySet: boolean;
  needsFirstRunSetup: boolean;
  hasTelegramAdminIds: boolean;
  telegramAdminIdsCount: number;
  hasTelegramGroup: boolean;
  firebaseAdminConfigured: boolean;
}

interface AdminPlayer {
  playerId: string;
  name: string;
  telegramId?: string;
  username?: string;
  photoUrl?: string;
  wins: number;
  games: number;
  points: number;
  favoriteGame?: GameId;
  lastSeenAt: number;
  banned?: boolean;
  banReason?: string;
  isOnline?: boolean;
}

interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  details: string;
}

interface BackupHistoryItem {
  id: string;
  filename: string;
  exportedAt: string;
  triggeredBy: string;
  source: string;
  messageId?: number;
  fileId?: string;
  sizeBytes?: number;
  counts: Record<string, number | undefined>;
}

interface AdminDashboardData {
  actor: string;
  overview: {
    onlinePlayers: number;
    totalRooms: number;
    waitingRooms: number;
    playingRooms: number;
    finishedRooms: number;
    registeredPlayers: number;
    leaderboardCount: number;
    bannedCount: number;
    disabledGamesCount: number;
    activeVoiceUsers?: number;
    gameBreakdown: Record<string, number>;
  };
  rooms: RoomSummary[];
  players: AdminPlayer[];
  config: {
    disabledGames: GameId[];
    announcement: string | null;
    chatEnabled: boolean;
  };
  auditLog: AuditEntry[];
  serverHealth: {
    uptimeSec: number;
    memoryMb: number;
    nodeVersion: string;
  };
  telegramStatus: {
    configured: boolean;
    hasBotToken: boolean;
    hasGroupId: boolean;
    hasWebhookSecret: boolean;
    adminIdsCount: number;
  };
  backup: {
    groupConfigured: boolean;
    maskedGroupId: string | null;
    autoBackup: {
      enabled: boolean;
      intervalMinutes: number;
      lastRunAt: string | null;
      nextRunAt: string | null;
    };
    lastRestore: {
      restoredAt: string;
      actor: string;
      source: string;
      counts: Record<string, number | undefined>;
    } | null;
    history: BackupHistoryItem[];
    latestCounts: Record<string, number>;
  };
  authConfig: AdminAuthConfig;
}

type AdminTab = 'overview' | 'rooms' | 'players' | 'controls' | 'database' | 'audit';

interface AdminPanelProps {
  onLobbyRefresh: () => void;
}

function getTelegramInitDataRaw(): string {
  const tg = (window as unknown as { Telegram?: { WebApp?: { initData?: string } } }).Telegram;
  return tg?.WebApp?.initData || '';
}

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function AdminPanel({ onLobbyRefresh }: AdminPanelProps) {
  // Custom admin session token is kept strictly in memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [authConfig, setAuthConfig] = useState<AdminAuthConfig | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [setupInput, setSetupInput] = useState('');
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [subTab, setSubTab] = useState<AdminTab>('overview');
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Room controls
  const [noticeRoomId, setNoticeRoomId] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState('');

  // Player controls
  const [playerQuery, setPlayerQuery] = useState('');
  const [banTarget, setBanTarget] = useState<AdminPlayer | null>(null);
  const [banReason, setBanReason] = useState('');
  const [pointsTarget, setPointsTarget] = useState<AdminPlayer | null>(null);
  const [pointsValue, setPointsValue] = useState('');

  // Config controls
  const [announcementDraft, setAnnouncementDraft] = useState('');
  const [confirmResetLb, setConfirmResetLb] = useState(false);

  // Bot Triggers & Auto-Mod controls
  const [triggers, setTriggers] = useState<Array<{ keyword: string; reply: string }>>([]);
  const [trigKeyword, setTrigKeyword] = useState('');
  const [trigReply, setTrigReply] = useState('');
  const [autoModEnabled, setAutoModEnabled] = useState(false);
  const [autoModBlockLinks, setAutoModBlockLinks] = useState(true);

  // Restore controls
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingUpload, setPendingUpload] = useState<{
    filename: string;
    snapshot: Record<string, unknown>;
    previewCounts: Record<string, number>;
  } | null>(null);
  const [confirmTgRestore, setConfirmTgRestore] = useState<BackupHistoryItem | null>(null);
  const [tgDiag, setTgDiag] = useState<{
    bot?: { id: number; username?: string; firstName: string };
    webhook?: {
      url: string;
      expectedUrl: string | null;
      matchesExpected: boolean;
      pendingUpdateCount: number;
      allowedUpdates: string[];
      lastErrorDate: number | null;
      lastErrorMessage: string | null;
      hasSecretConfigured: boolean;
    };
  } | null>(null);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 4500);
  }, []);

  const authHeaders = useCallback(
    (tok: string | null) => ({
      'Content-Type': 'application/json',
      ...(tok ? { 'x-admin-token': tok } : {}),
    }),
    [],
  );

  const fetchDashboard = useCallback(
    async (tok: string) => {
      setLoading(true);
      try {
        const res = await fetch('/api/admin/dashboard', {
          headers: { 'x-admin-token': tok },
        });
        if (res.status === 401 || res.status === 403) {
          setToken(null);
          setData(null);
          setAuthError('Admin session expired. Sign in again.');
          return;
        }
        if (!res.ok) {
          showToast('err', 'Could not load admin dashboard.');
          return;
        }
        const json = (await res.json()) as AdminDashboardData;
        setData(json);
        setAnnouncementDraft(json.config.announcement || '');
        const trRes = await fetch('/api/admin/triggers', { headers: { 'x-admin-token': tok } });
        if (trRes.ok) {
          const trJson = await trRes.json();
          if (Array.isArray(trJson.triggers)) setTriggers(trJson.triggers);
          if (trJson.autoMod) {
            setAutoModEnabled(Boolean(trJson.autoMod.enabled));
            setAutoModBlockLinks(trJson.autoMod.blockLinks !== false);
          }
        }
      } catch {
        showToast('err', 'Network error while loading dashboard.');
      } finally {
        setLoading(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const cfgRes = await fetch('/api/admin/auth/config');
        if (cfgRes.ok && active) {
          setAuthConfig((await cfgRes.json()) as AdminAuthConfig);
        }
      } catch {
        // Ignore network hiccup
      }

      // Silently attempt verified Telegram Mini App Admin login when opened from Telegram
      const initData = getTelegramInitDataRaw();
      if (initData) {
        try {
          const tgRes = await fetch('/api/admin/auth/telegram', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData }),
          });
          if (tgRes.ok && active) {
            const tgJson = (await tgRes.json()) as { token?: string };
            if (tgJson.token) {
              setToken(tgJson.token);
              setAuthLoading(false);
              return;
            }
          }
        } catch {
          // Fall through to manual key gate
        }
      }
      if (active) setAuthLoading(false);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    fetchDashboard(token);
    const id = window.setInterval(() => fetchDashboard(token), 12000);
    return () => window.clearInterval(id);
  }, [token, fetchDashboard]);

  const handleKeySignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/admin/auth/key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: keyInput }),
      });
      const json = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !json.token) {
        setAuthError(json.error || 'Invalid admin key.');
        return;
      }
      setKeyInput('');
      setToken(json.token);
    } catch {
      setAuthError('Could not reach server.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleFirstRunSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/admin/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: setupInput }),
      });
      const json = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !json.token) {
        setAuthError(json.error || 'Setup failed.');
        return;
      }
      setSetupInput('');
      setToken(json.token);
      showToast('ok', 'Admin passcode claimed. Remember to set ADMIN_PANEL_KEY in Render env for persistence.');
    } catch {
      setAuthError('Could not reach server.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const runPost = async (
    label: string,
    url: string,
    body?: Record<string, unknown>,
    successMsg?: string,
  ) => {
    if (!token) return null;
    setBusyAction(label);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: authHeaders(token),
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        showToast('err', String(json.error || 'Action failed.'));
        return null;
      }
      if (successMsg) showToast('ok', successMsg);
      await fetchDashboard(token);
      onLobbyRefresh();
      return json;
    } catch {
      showToast('err', 'Network error executing action.');
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiagnoseTelegram = async () => {
    if (!token) return;
    setBusyAction('tg-diag');
    try {
      const res = await fetch('/api/admin/telegram/diagnose', {
        headers: { 'x-admin-token': token },
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        bot?: { id: number; username?: string; firstName: string };
        webhook?: {
          url: string;
          expectedUrl: string | null;
          matchesExpected: boolean;
          pendingUpdateCount: number;
          allowedUpdates: string[];
          lastErrorDate: number | null;
          lastErrorMessage: string | null;
          hasSecretConfigured: boolean;
        };
      };
      if (!res.ok || !json.ok) {
        showToast('err', json.error || 'Could not inspect bot webhook.');
        return;
      }
      setTgDiag({ bot: json.bot, webhook: json.webhook });
      showToast('ok', `Checked @${json.bot?.username || json.bot?.firstName || 'bot'}`);
    } catch {
      showToast('err', 'Network error checking webhook.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectWebhook = async () => {
    if (!token) return;
    setBusyAction('tg-webhook');
    try {
      const res = await fetch('/api/admin/telegram/set-webhook', {
        method: 'POST',
        headers: authHeaders(token),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        webhookUrl?: string;
        diagnostics?: {
          bot?: { id: number; username?: string; firstName: string };
          webhook?: {
            url: string;
            expectedUrl: string | null;
            matchesExpected: boolean;
            pendingUpdateCount: number;
            allowedUpdates: string[];
            lastErrorDate: number | null;
            lastErrorMessage: string | null;
            hasSecretConfigured: boolean;
          };
        } | null;
      };
      if (!res.ok || !json.ok) {
        showToast('err', json.error || 'Failed to connect webhook.');
        return;
      }
      if (json.diagnostics) {
        setTgDiag({ bot: json.diagnostics.bot, webhook: json.diagnostics.webhook });
      }
      showToast('ok', 'Webhook connected with secret & group updates!');
    } catch {
      showToast('err', 'Network error connecting webhook.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadBackup = async () => {
    if (!token) return;
    setBusyAction('download');
    try {
      const res = await fetch('/api/admin/backup/download', {
        headers: { 'x-admin-token': token },
      });
      if (!res.ok) {
        showToast('err', 'Failed to download backup.');
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const match = cd.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `playarena-backup-${Date.now()}.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('ok', `Downloaded ${filename}`);
    } catch {
      showToast('err', 'Download failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const playArena = (parsed.playArena || {}) as Record<string, unknown>;
      const botState = (parsed.botState || {}) as Record<string, unknown>;
      const legacy = (parsed.data || {}) as Record<string, unknown>;
      const counts: Record<string, number> = {
        Players: Array.isArray(playArena.players) ? playArena.players.length : 0,
        Leaderboard: Array.isArray(playArena.leaderboard) ? playArena.leaderboard.length : 0,
        Bans: Array.isArray(playArena.bannedIds) ? playArena.bannedIds.length : 0,
        'Bot Users': Array.isArray(botState.users)
          ? botState.users.length
          : Array.isArray(legacy.users)
            ? legacy.users.length
            : 0,
        Tasks: Array.isArray(botState.tasks)
          ? botState.tasks.length
          : Array.isArray(legacy.tasks)
            ? legacy.tasks.length
            : 0,
        Submissions: Array.isArray(botState.submissions)
          ? botState.submissions.length
          : Array.isArray(legacy.submissions)
            ? legacy.submissions.length
            : 0,
      };
      setPendingUpload({ filename: file.name, snapshot: parsed, previewCounts: counts });
    } catch {
      showToast('err', 'Selected file is not valid JSON.');
    }
  };

  const filteredPlayers = useMemo(() => {
    const list = data?.players || [];
    const q = playerQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.playerId.toLowerCase().includes(q) ||
        (p.username || '').toLowerCase().includes(q) ||
        (p.telegramId || '').includes(q),
    );
  }, [data?.players, playerQuery]);

  // --- Auth Gate ---
  if (!token) {
    return (
      <div className="max-w-lg mx-auto py-4 space-y-5">
        <div className="bg-white border-2 border-stone-200 rounded-2xl p-6 sm:p-7 space-y-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-blue-700 text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-stone-900">PlayArena Admin Panel</h1>
              <p className="text-xs text-stone-500">
                Manage live tables, players, maintenance &amp; Telegram database backups.
              </p>
            </div>
          </div>

          {authLoading ? (
            <div className="text-sm text-stone-500 py-4 text-center">Checking admin session…</div>
          ) : (
            <>
              {authError && (
                <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl px-3.5 py-2.5 text-xs font-medium">
                  {authError}
                </div>
              )}

              {authConfig?.needsFirstRunSetup ? (
                <form onSubmit={handleFirstRunSetup} className="space-y-3">
                  <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5 leading-relaxed">
                    <strong>First-run setup:</strong> <code>ADMIN_PANEL_KEY</code> is not set in server env yet. Choose a temporary passcode (min 6 chars) to unlock Admin Panel now. Set <code>ADMIN_PANEL_KEY</code> in Render Environment for permanent login across restarts.
                  </div>
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-stone-700">Create Admin Passcode</span>
                    <input
                      type="password"
                      value={setupInput}
                      onChange={(e) => setSetupInput(e.target.value)}
                      placeholder="Enter at least 6 characters"
                      required
                      minLength={6}
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={submittingAuth}
                    className="w-full min-h-[44px] rounded-xl bg-blue-700 text-white text-sm font-bold hover:bg-blue-800 disabled:opacity-60 inline-flex items-center justify-center gap-2"
                  >
                    <KeyRound className="w-4 h-4" />
                    {submittingAuth ? 'Claiming…' : 'Set Passcode & Enter Admin'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleKeySignIn} className="space-y-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-stone-700">Admin Panel Key</span>
                    <input
                      type="password"
                      value={keyInput}
                      onChange={(e) => setKeyInput(e.target.value)}
                      placeholder="Enter ADMIN_PANEL_KEY"
                      required
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={submittingAuth}
                    className="w-full min-h-[44px] rounded-xl bg-blue-700 text-white text-sm font-bold hover:bg-blue-800 disabled:opacity-60 inline-flex items-center justify-center gap-2"
                  >
                    <KeyRound className="w-4 h-4" />
                    {submittingAuth ? 'Verifying…' : 'Unlock Admin Panel'}
                  </button>
                </form>
              )}

              {authConfig && (
                <div className="border-t border-stone-200 pt-4 space-y-2 text-xs">
                  <div className="font-semibold text-stone-700">Server Auth Readiness</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-stone-600">
                    <div className="flex items-center gap-1.5">
                      {authConfig.envAdminKeySet ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      )}
                      <span>ADMIN_PANEL_KEY {authConfig.envAdminKeySet ? 'set' : 'not set'}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {authConfig.hasTelegramAdminIds ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      )}
                      <span>TELEGRAM_ADMIN_IDS ({authConfig.telegramAdminIdsCount})</span>
                    </div>
                    <div className="flex items-center gap-1.5 sm:col-span-2">
                      {authConfig.hasTelegramGroup ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      )}
                      <span>
                        Database Group: {authConfig.hasTelegramGroup ? 'Connected' : 'Set TELEGRAM_BOT_TOKEN & TELEGRAM_BACKUP_GROUP_ID'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  const tabs: Array<{ id: AdminTab; label: string; icon: typeof Activity }> = [
    { id: 'overview', label: 'Overview', icon: Activity },
    { id: 'rooms', label: 'Live Rooms', icon: Gamepad2 },
    { id: 'players', label: 'Players', icon: Users },
    { id: 'controls', label: 'Game Controls', icon: Wrench },
    { id: 'database', label: 'Database & Recovery', icon: Database },
    { id: 'audit', label: 'Audit Log', icon: ScrollText },
  ];

  const ov = data?.overview;
  const bk = data?.backup;

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-white border border-stone-200 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-700 text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-stone-900">Admin Console</h1>
            <p className="text-xs text-stone-500">
              Signed in as <span className="font-semibold text-stone-800">{data?.actor || 'Admin'}</span>
              {data?.serverHealth && ` · Uptime ${formatUptime(data.serverHealth.uptimeSec)} · ${data.serverHealth.memoryMb} MB RAM`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => fetchDashboard(token)}
            disabled={loading}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-stone-300 bg-white text-stone-800 hover:bg-stone-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setToken(null);
              setData(null);
            }}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-stone-300 bg-white text-stone-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200"
          >
            <LogOut className="w-3.5 h-3.5" />
            Lock
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`rounded-xl px-4 py-3 text-sm font-medium border flex items-center justify-between gap-3 ${
            toast.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="text-xs underline shrink-0">
            Close
          </button>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 transition-colors border ${
                active
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* OVERVIEW */}
      {subTab === 'overview' && ov && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            {[
              { label: 'Online Now', value: ov.onlinePlayers, accent: 'text-blue-700' },
              { label: 'In Voice', value: ov.activeVoiceUsers ?? 0, accent: 'text-emerald-700' },
              { label: 'Active Rooms', value: ov.totalRooms, accent: 'text-stone-900' },
              { label: 'Registered', value: ov.registeredPlayers, accent: 'text-stone-900' },
              { label: 'Banned', value: ov.bannedCount, accent: ov.bannedCount > 0 ? 'text-red-700' : 'text-stone-900' },
              { label: 'Maintenance', value: ov.disabledGamesCount, accent: ov.disabledGamesCount > 0 ? 'text-amber-700' : 'text-stone-900' },
            ].map((kpi) => (
              <div key={kpi.label} className="bg-white border border-stone-200 rounded-2xl p-4">
                <div className="text-xs text-stone-500">{kpi.label}</div>
                <div className={`text-2xl font-bold font-mono tabular-nums mt-1 ${kpi.accent}`}>{kpi.value}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-stone-900">Active Tables by Game</h2>
                <span className="text-xs text-stone-500 tabular-nums">
                  {ov.playingRooms} playing · {ov.waitingRooms} waiting
                </span>
              </div>
              <div className="space-y-3">
                {GAME_CATALOG.map((g) => {
                  const count = ov.gameBreakdown[g.id] || 0;
                  const pct = ov.totalRooms > 0 ? Math.min(100, Math.round((count / ov.totalRooms) * 100)) : 0;
                  const isMaint = data.config.disabledGames.includes(g.id);
                  return (
                    <div key={g.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-stone-800">
                          {g.title} {isMaint ? '(Maintenance)' : ''}
                        </span>
                        <span className="font-mono text-stone-600 tabular-nums">{count}</span>
                      </div>
                      <div className="h-2 rounded-full bg-stone-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${isMaint ? 'bg-amber-500' : 'bg-blue-600'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4 flex flex-col justify-between">
              <div className="space-y-2">
                <h2 className="text-base font-bold text-stone-900">Quick Operations</h2>
                <p className="text-xs text-stone-500 leading-relaxed">
                  Save a full JSON snapshot directly to your private Telegram database group, or clear finished rooms to keep lobby snappy.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={busyAction === 'backup-now'}
                  onClick={() =>
                    runPost('backup-now', '/api/admin/backup/now', undefined, 'Backup sent & pinned to Telegram database group!')
                  }
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-blue-700 text-white text-xs font-bold hover:bg-blue-800 disabled:opacity-60"
                >
                  <Database className="w-4 h-4" />
                  {busyAction === 'backup-now' ? 'Backing up…' : 'Backup to Group Now'}
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'clean-rooms'}
                  onClick={() =>
                    runPost('clean-rooms', '/api/admin/rooms/clean', undefined, 'Cleaned finished rooms.')
                  }
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl border border-stone-300 bg-white text-stone-900 text-xs font-bold hover:bg-stone-50 disabled:opacity-60"
                >
                  <Trash2 className="w-4 h-4" />
                  Clean Finished Rooms ({ov.finishedRooms})
                </button>
              </div>
              <div className="text-xs text-stone-500 border-t border-stone-100 pt-3">
                Database Group:{' '}
                <strong className={bk?.groupConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                  {bk?.groupConfigured ? `Connected (${bk.maskedGroupId})` : 'Not configured'}
                </strong>
                {' · '}
                Node {data.serverHealth.nodeVersion}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* LIVE ROOMS */}
      {subTab === 'rooms' && data && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-stone-900">All Live Rooms ({data.rooms.length})</h2>
            <button
              type="button"
              onClick={() => runPost('clean-rooms', '/api/admin/rooms/clean', undefined, 'Cleaned finished rooms.')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold rounded-xl border border-stone-300 bg-white hover:bg-stone-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clean Finished
            </button>
          </div>

          {data.rooms.length === 0 ? (
            <div className="bg-white border border-stone-200 rounded-2xl p-8 text-center text-sm text-stone-500">
              No active rooms right now.
            </div>
          ) : (
            <div className="space-y-3">
              {data.rooms.map((room) => (
                <div
                  key={room.id}
                  className="bg-white border border-stone-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-blue-800">{room.code}</span>
                      <span className="font-semibold text-stone-900 uppercase">{room.game}</span>
                      <span className="text-stone-500">
                        {room.status} · {room.players.length}/{room.maxPlayers} players{room.isPrivate ? ' · Private' : ''}
                      </span>
                    </div>
                    <div className="text-xs text-stone-600 truncate">
                      Players: {room.players.map((p) => `${p.name}${p.isBot ? ' (Bot)' : ''}`).join(', ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {room.status === 'waiting' && (
                      <button
                        type="button"
                        onClick={() =>
                          runPost(`start-${room.id}`, `/api/admin/rooms/${room.id}/start`, undefined, `Started room ${room.code}.`)
                        }
                        className="min-h-[36px] inline-flex items-center gap-1 px-3 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Start w/ Bot
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        runPost(
                          `lock-${room.id}`,
                          `/api/admin/rooms/${room.id}/lock`,
                          { locked: !room.locked },
                          room.locked ? `Unlocked room ${room.code}.` : `Locked room ${room.code}.`,
                        )
                      }
                      className={`min-h-[36px] inline-flex items-center gap-1 px-3 text-xs font-semibold rounded-lg border ${
                        room.locked
                          ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                          : 'border-stone-300 bg-white text-stone-800 hover:bg-stone-50'
                      }`}
                    >
                      {room.locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                      {room.locked ? 'Unlock' : 'Lock'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNoticeRoomId(room.id);
                        setNoticeText('');
                      }}
                      className="min-h-[36px] inline-flex items-center gap-1 px-3 text-xs font-semibold rounded-lg border border-stone-300 bg-white text-stone-800 hover:bg-stone-50"
                    >
                      <Megaphone className="w-3.5 h-3.5" />
                      Notice
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        runPost(`close-${room.id}`, `/api/admin/rooms/${room.id}/close`, undefined, `Closed room ${room.code}.`)
                      }
                      className="min-h-[36px] inline-flex items-center gap-1 px-3 text-xs font-semibold rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Close
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PLAYERS */}
      {subTab === 'players' && data && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-stone-900">Players Registry ({filteredPlayers.length})</h2>
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={playerQuery}
                onChange={(e) => setPlayerQuery(e.target.value)}
                placeholder="Search name, @user, TG ID…"
                className="w-full min-h-[38px] pl-9 pr-3 text-xs rounded-xl border border-stone-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          {filteredPlayers.length === 0 ? (
            <div className="bg-white border border-stone-200 rounded-2xl p-8 text-center text-sm text-stone-500">
              No players recorded yet. Players appear here automatically as they join.
            </div>
          ) : (
            <div className="bg-white border border-stone-200 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-stone-50 border-b border-stone-200 text-stone-600">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Player</th>
                      <th className="py-3 px-3 font-semibold">Telegram / ID</th>
                      <th className="py-3 px-3 font-semibold text-right">W / G</th>
                      <th className="py-3 px-3 font-semibold text-right">Points</th>
                      <th className="py-3 px-4 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {filteredPlayers.map((p) => (
                      <tr key={p.playerId} className={p.banned ? 'bg-red-50/40' : ''}>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2.5">
                            <PlayerAvatar name={p.name} photoUrl={p.photoUrl} size="sm" />
                            <div>
                              <div className="font-semibold text-stone-900">
                                {p.name}{' '}
                                {p.isOnline && <span className="text-emerald-600 font-bold">· Live</span>}
                                {p.banned && <span className="text-red-600 font-bold">· Banned</span>}
                              </div>
                              {p.banReason && <div className="text-[11px] text-red-700">{p.banReason}</div>}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono text-stone-600">
                          <div>{p.username ? `@${p.username}` : '—'}</div>
                          <div className="text-[11px] text-stone-400">{p.telegramId ? `TG ${p.telegramId}` : p.playerId}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-stone-700">
                          {p.wins}/{p.games}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold tabular-nums text-blue-700">
                          {p.points}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setPointsTarget(p);
                                setPointsValue(String(p.points));
                              }}
                              className="px-2.5 py-1.5 rounded-lg border border-stone-300 bg-white text-stone-800 hover:bg-stone-50 font-semibold"
                            >
                              Points
                            </button>
                            {p.banned ? (
                              <button
                                type="button"
                                onClick={() =>
                                  runPost(
                                    `unban-${p.playerId}`,
                                    '/api/admin/players/ban',
                                    { targetId: p.telegramId || p.playerId, banned: false, reason: '' },
                                    `Unbanned ${p.name}.`,
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-semibold"
                              >
                                Unban
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setBanTarget(p);
                                  setBanReason('');
                                }}
                                className="px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 font-semibold inline-flex items-center gap-1"
                              >
                                <Ban className="w-3 h-3" />
                                Ban
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* GAME CONTROLS */}
      {subTab === 'controls' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
            <h2 className="text-base font-bold text-stone-900">Maintenance Mode per Game</h2>
            <p className="text-xs text-stone-500">
              Pause any game instantly — online matchmaking &amp; lobby buttons disable immediately for players.
            </p>
            <div className="divide-y divide-stone-100">
              {GAME_CATALOG.map((g) => {
                const disabled = data.config.disabledGames.includes(g.id);
                return (
                  <div key={g.id} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-stone-900">{g.title}</div>
                      <div className={`text-xs ${disabled ? 'text-amber-700 font-medium' : 'text-emerald-700'}`}>
                        {disabled ? 'Under Maintenance' : 'Live & Playable'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        runPost(
                          `toggle-${g.id}`,
                          '/api/admin/config',
                          { toggleGame: { game: g.id, disabled: !disabled } },
                          `${g.title} is now ${!disabled ? 'under maintenance' : 'live'}.`,
                        )
                      }
                      className={`min-h-[38px] px-4 rounded-xl text-xs font-bold border transition-colors ${
                        disabled
                          ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                          : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
                      }`}
                    >
                      {disabled ? 'Bring Live' : 'Pause Game'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-5">
            <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Megaphone className="w-4 h-4 text-blue-700" />
                <h2 className="text-base font-bold text-stone-900">Global Live Announcement</h2>
              </div>
              <textarea
                value={announcementDraft}
                onChange={(e) => setAnnouncementDraft(e.target.value)}
                rows={3}
                maxLength={180}
                placeholder="Example: Ludo Sunday Tournament starts at 8 PM IST!"
                className="w-full p-3 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    runPost(
                      'announce',
                      '/api/admin/config',
                      { announcement: announcementDraft.trim() || null },
                      announcementDraft.trim() ? 'Global banner published!' : 'Banner cleared.',
                    )
                  }
                  className="min-h-[40px] px-4 rounded-xl bg-blue-700 text-white text-xs font-bold hover:bg-blue-800 inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  Broadcast Banner
                </button>
                {data.config.announcement && (
                  <button
                    type="button"
                    onClick={() => {
                      setAnnouncementDraft('');
                      runPost('clear-announce', '/api/admin/config', { announcement: null }, 'Announcement cleared.');
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl border border-stone-300 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <MessageSquareOff className="w-4 h-4 text-stone-600" />
                  <div>
                    <div className="text-sm font-bold text-stone-900">Room Chat</div>
                    <div className="text-xs text-stone-500">
                      {data.config.chatEnabled ? 'Players can chat inside rooms' : 'Paused by admin'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    runPost(
                      'toggle-chat',
                      '/api/admin/config',
                      { chatEnabled: !data.config.chatEnabled },
                      `Room chat ${!data.config.chatEnabled ? 'enabled' : 'paused'}.`,
                    )
                  }
                  className={`min-h-[38px] px-4 rounded-xl text-xs font-bold border ${
                    data.config.chatEnabled
                      ? 'bg-stone-100 border-stone-300 text-stone-800 hover:bg-stone-200'
                      : 'bg-blue-700 border-blue-700 text-white'
                  }`}
                >
                  {data.config.chatEnabled ? 'Pause Chat' : 'Enable Chat'}
                </button>
              </div>

              <div className="border-t border-stone-100 pt-4 flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-stone-900">60s Maintenance Warning</div>
                  <div className="text-xs text-stone-500">Broadcasts a live countdown banner before restart.</div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    runPost(
                      'maint-cd',
                      '/api/admin/maintenance-countdown',
                      { seconds: 60 },
                      '60s maintenance countdown broadcast!',
                    )
                  }
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-4 rounded-xl text-xs font-bold border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                >
                  <Zap className="w-3.5 h-3.5" />
                  Send 60s Warning
                </button>
              </div>

              <div className="border-t border-stone-100 pt-4 flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-stone-900">Reset Leaderboard</div>
                  <div className="text-xs text-stone-500">Clears all points, wins &amp; rankings.</div>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmResetLb(true)}
                  className="min-h-[38px] px-4 rounded-xl text-xs font-bold border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                >
                  Reset All
                </button>
              </div>
            </div>

            <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-emerald-700" />
                  <div>
                    <div className="text-sm font-bold text-stone-900">Group Auto-Mod &amp; Triggers</div>
                    <div className="text-xs text-stone-500">Synced inside Telegram DB Group backup snapshots.</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const next = !autoModEnabled;
                    setAutoModEnabled(next);
                    await runPost(
                      'automod',
                      '/api/admin/automod',
                      { enabled: next, blockLinks: autoModBlockLinks },
                      `Auto-Mod turned ${next ? 'ON' : 'OFF'}.`,
                    );
                  }}
                  className={`min-h-[36px] px-3.5 rounded-xl text-xs font-bold border ${
                    autoModEnabled
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-stone-100 text-stone-800 border-stone-300'
                  }`}
                >
                  {autoModEnabled ? 'Auto-Mod: ON' : 'Auto-Mod: OFF'}
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  value={trigKeyword}
                  onChange={(e) => setTrigKeyword(e.target.value)}
                  placeholder="Keyword (e.g. rules)"
                  className="sm:w-36 px-3 py-2 rounded-xl border border-stone-300 text-xs"
                />
                <input
                  value={trigReply}
                  onChange={(e) => setTrigReply(e.target.value)}
                  placeholder="Auto-reply message"
                  className="flex-1 px-3 py-2 rounded-xl border border-stone-300 text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    if (!trigKeyword.trim() || !trigReply.trim()) return;
                    const res = await fetch('/api/admin/triggers', {
                      method: 'POST',
                      headers: authHeaders(token),
                      body: JSON.stringify({ keyword: trigKeyword.trim(), reply: trigReply.trim() }),
                    });
                    const json = await res.json();
                    if (res.ok && Array.isArray(json.triggers)) {
                      setTriggers(json.triggers);
                      setTrigKeyword('');
                      setTrigReply('');
                      showToast('ok', 'Trigger saved!');
                    } else {
                      showToast('err', json.error || 'Could not save trigger.');
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-stone-900 text-white text-xs font-bold hover:bg-stone-800"
                >
                  Add
                </button>
              </div>

              {triggers.length > 0 && (
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {triggers.map((tr) => (
                    <div key={tr.keyword} className="flex items-center justify-between gap-2 bg-stone-50 rounded-lg px-3 py-1.5 text-xs">
                      <span className="truncate">
                        <strong className="text-stone-900">{tr.keyword}</strong> → {tr.reply}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await fetch(`/api/admin/triggers/${encodeURIComponent(tr.keyword)}`, {
                            method: 'DELETE',
                            headers: { 'x-admin-token': token || '' },
                          });
                          const json = await res.json();
                          if (res.ok && Array.isArray(json.triggers)) {
                            setTriggers(json.triggers);
                            showToast('ok', `Deleted trigger "${tr.keyword}".`);
                          }
                        }}
                        className="text-red-600 font-bold hover:underline shrink-0"
                      >
                        Del
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* DATABASE & RECOVERY */}
      {subTab === 'database' && data && bk && (
        <div className="space-y-5">
          {/* Status Card */}
          <div className="bg-white border-2 border-stone-200 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-stone-900">Telegram Private Database Group</h2>
                <p className="text-xs text-stone-500 mt-0.5">
                  Every snapshot is saved as a pinned JSON document inside your private Telegram group for crash recovery.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busyAction === 'tg-diag'}
                  onClick={handleDiagnoseTelegram}
                  className="min-h-[40px] px-3.5 rounded-xl border border-stone-300 bg-white text-xs font-semibold text-stone-800 hover:bg-stone-50"
                >
                  {busyAction === 'tg-diag' ? 'Checking…' : 'Check Bot Webhook'}
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'tg-webhook'}
                  onClick={handleConnectWebhook}
                  className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800"
                >
                  {busyAction === 'tg-webhook' ? 'Connecting…' : 'Connect Webhook'}
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'ping'}
                  onClick={() =>
                    runPost('ping', '/api/admin/backup/test-ping', undefined, 'Test ping delivered to database group!')
                  }
                  className="min-h-[40px] px-3.5 rounded-xl border border-stone-300 bg-white text-xs font-semibold text-stone-800 hover:bg-stone-50"
                >
                  {busyAction === 'ping' ? 'Pinging…' : 'Test Group Ping'}
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'backup-now'}
                  onClick={() =>
                    runPost('backup-now', '/api/admin/backup/now', undefined, 'Snapshot sent & pinned in Telegram group!')
                  }
                  className="min-h-[40px] px-4 rounded-xl bg-blue-700 text-white text-xs font-bold hover:bg-blue-800 inline-flex items-center gap-1.5"
                >
                  <Database className="w-3.5 h-3.5" />
                  {busyAction === 'backup-now' ? 'Sending…' : 'Backup & Pin Now'}
                </button>
              </div>
            </div>

            {tgDiag && tgDiag.bot && tgDiag.webhook && (
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-stone-900">
                    Connected Bot: {tgDiag.bot.firstName}{' '}
                    {tgDiag.bot.username ? `(@${tgDiag.bot.username})` : ''}
                  </span>
                  <span
                    className={`font-bold ${tgDiag.webhook.matchesExpected ? 'text-emerald-700' : 'text-amber-700'}`}
                  >
                    {tgDiag.webhook.matchesExpected ? 'Webhook Synced' : 'Webhook Mismatch / Missing'}
                  </span>
                </div>
                <div className="text-stone-600 break-all">
                  Current URL: <strong>{tgDiag.webhook.url || '(not set)'}</strong>
                </div>
                <div className="text-stone-600">
                  Pending updates: <strong>{tgDiag.webhook.pendingUpdateCount}</strong> · Updates:{' '}
                  <strong>{tgDiag.webhook.allowedUpdates.join(', ') || 'default'}</strong>
                </div>
                {tgDiag.webhook.lastErrorMessage && (
                  <div className="text-red-700 font-semibold">
                    Last Telegram Error: {tgDiag.webhook.lastErrorMessage}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl bg-stone-50 border border-stone-200 p-3">
                <div className="text-stone-500">Bot Token</div>
                <div className={`font-bold mt-0.5 ${data.telegramStatus.hasBotToken ? 'text-emerald-700' : 'text-red-600'}`}>
                  {data.telegramStatus.hasBotToken ? 'Configured' : 'Missing'}
                </div>
              </div>
              <div className="rounded-xl bg-stone-50 border border-stone-200 p-3">
                <div className="text-stone-500">Database Group ID</div>
                <div className={`font-bold mt-0.5 ${bk.groupConfigured ? 'text-emerald-700' : 'text-red-600'}`}>
                  {bk.groupConfigured ? bk.maskedGroupId : 'Missing'}
                </div>
              </div>
              <div className="rounded-xl bg-stone-50 border border-stone-200 p-3">
                <div className="text-stone-500">Webhook Secret</div>
                <div className={`font-bold mt-0.5 ${data.telegramStatus.hasWebhookSecret ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {data.telegramStatus.hasWebhookSecret ? 'Configured' : 'Missing'}
                </div>
              </div>
              <div className="rounded-xl bg-stone-50 border border-stone-200 p-3">
                <div className="text-stone-500">TG Admin IDs</div>
                <div className="font-bold mt-0.5 text-stone-900">{data.telegramStatus.adminIdsCount} allowed</div>
              </div>
            </div>

            {/* Live snapshot counts */}
            <div className="border-t border-stone-100 pt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600 tabular-nums">
              <span>Live state:</span>
              <strong>{bk.latestCounts.players ?? 0} players</strong>
              <strong>{bk.latestCounts.leaderboard ?? 0} ranks</strong>
              <strong>{bk.latestCounts.banned ?? 0} bans</strong>
              <strong>{bk.latestCounts.botUsers ?? 0} bot users</strong>
              <strong>{bk.latestCounts.botTasks ?? 0} tasks</strong>
            </div>
          </div>

          {/* Scheduler + Download/Upload */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-stone-900">Auto-Backup Scheduler</h3>
              <p className="text-xs text-stone-500">
                Automatically post silent snapshots to your Telegram database group on a schedule.
              </p>
              <div className="flex flex-wrap gap-2">
                {[0, 15, 30, 60].map((min) => {
                  const active = min === 0 ? !bk.autoBackup.enabled : bk.autoBackup.enabled && bk.autoBackup.intervalMinutes === min;
                  return (
                    <button
                      key={min}
                      type="button"
                      onClick={() =>
                        runPost(
                          'auto-cfg',
                          '/api/admin/backup/auto',
                          { enabled: min > 0, intervalMinutes: min > 0 ? min : bk.autoBackup.intervalMinutes },
                          min > 0 ? `Auto-backup set to every ${min} min.` : 'Auto-backup paused.',
                        )
                      }
                      className={`min-h-[40px] px-4 rounded-xl text-xs font-bold border ${
                        active
                          ? 'bg-blue-700 text-white border-blue-700'
                          : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-50'
                      }`}
                    >
                      {min === 0 ? 'Off' : `Every ${min}m`}
                    </button>
                  );
                })}
              </div>
              <div className="text-xs text-stone-500 space-y-1">
                <div>Last auto-backup: {bk.autoBackup.lastRunAt ? new Date(bk.autoBackup.lastRunAt).toLocaleString() : 'None yet'}</div>
                {bk.autoBackup.enabled && bk.autoBackup.nextRunAt && (
                  <div>Next run: {new Date(bk.autoBackup.nextRunAt).toLocaleString()}</div>
                )}
              </div>
            </div>

            <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-stone-900">Manual Export &amp; Crash Recovery</h3>
              <p className="text-xs text-stone-500">
                Download a local copy anytime, or upload any <code>playarena-backup-*.json</code> file from your Telegram group to recover after a crash.
              </p>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadBackup}
                  disabled={busyAction === 'download'}
                  className="min-h-[42px] px-4 rounded-xl border border-stone-300 bg-white text-stone-900 text-xs font-bold hover:bg-stone-50 inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  Download JSON
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[42px] px-4 rounded-xl bg-amber-500 text-stone-950 text-xs font-bold hover:bg-amber-400 inline-flex items-center gap-1.5"
                >
                  <Upload className="w-4 h-4" />
                  Upload &amp; Restore JSON
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleFilePick}
                  className="hidden"
                />
              </div>
              {bk.lastRestore && (
                <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                  Last restore: {new Date(bk.lastRestore.restoredAt).toLocaleString()} from {bk.lastRestore.source}
                </div>
              )}
            </div>
          </div>

          {/* Backup History */}
          <div className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-stone-900">Telegram Group Snapshots ({bk.history.length})</h3>
            {bk.history.length === 0 ? (
              <div className="text-xs text-stone-500 py-4 text-center">
                No snapshots sent in this session yet. Click &ldquo;Backup &amp; Pin Now&rdquo; or run <code>/backup</code> inside your database group.
              </div>
            ) : (
              <div className="divide-y divide-stone-100">
                {bk.history.map((item) => (
                  <div key={item.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-stone-900 truncate">{item.filename}</div>
                      <div className="text-stone-500">
                        {new Date(item.exportedAt).toLocaleString()} · {item.triggeredBy}
                        {item.messageId ? ` · Msg #${item.messageId}` : ''}
                        {item.sizeBytes ? ` · ${Math.max(1, Math.round(item.sizeBytes / 1024))} KB` : ''}
                      </div>
                    </div>
                    {item.fileId && (
                      <button
                        type="button"
                        onClick={() => setConfirmTgRestore(item)}
                        className="min-h-[34px] inline-flex items-center gap-1 px-3 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 font-semibold hover:bg-blue-100 shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Restore
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Group Setup Guide */}
          <div className="bg-blue-50/70 border border-blue-200 rounded-2xl p-5 space-y-2 text-xs text-blue-950 leading-relaxed">
            <div className="font-bold text-sm">How to use your Private Telegram Group as the Database:</div>
            <ol className="list-decimal pl-5 space-y-1">
              <li>Create a private Telegram group and add your bot as an <strong>Admin</strong> (allow Pin Messages &amp; Send Documents).</li>
              <li>Copy the group&apos;s numeric ID (starts with <code>-100</code>) and set <code>TELEGRAM_BACKUP_GROUP_ID</code> in Render Environment.</li>
              <li>Set <code>TELEGRAM_ADMIN_IDS</code> (comma-separated numeric Telegram IDs) and <code>ADMIN_PANEL_KEY</code> in Render.</li>
              <li>Type <code>/backup</code> anytime inside the group to save &amp; pin a JSON snapshot — if the server ever restarts or crashes, simply reply <code>/restore</code> to any backup file inside the group!</li>
            </ol>
          </div>
        </div>
      )}

      {/* AUDIT LOG */}
      {subTab === 'audit' && data && (
        <div className="bg-white border border-stone-200 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-stone-200 flex items-center justify-between">
            <h2 className="text-base font-bold text-stone-900">Audit Log ({data.auditLog.length})</h2>
          </div>
          {data.auditLog.length === 0 ? (
            <div className="p-8 text-center text-sm text-stone-500">No admin actions recorded yet.</div>
          ) : (
            <div className="divide-y divide-stone-100">
              {data.auditLog.map((entry) => (
                <div key={entry.id} className="px-4 py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <div className="space-y-0.5">
                    <span className="font-mono font-bold text-blue-800 mr-2">{entry.action}</span>
                    <span className="text-stone-800">{entry.details}</span>
                  </div>
                  <div className="text-stone-500 shrink-0 tabular-nums">
                    {entry.actor} · {new Date(entry.at).toLocaleTimeString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* IN-PAGE MODALS (no window.alert/confirm) */}
      {noticeRoomId && (
        <div className="fixed inset-0 z-50 bg-stone-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">Send Room System Notice</h3>
            <input
              type="text"
              value={noticeText}
              onChange={(e) => setNoticeText(e.target.value)}
              maxLength={140}
              placeholder="Message shown to everyone in room"
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-300 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNoticeRoomId(null)}
                className="min-h-[38px] px-4 rounded-xl border border-stone-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = noticeRoomId;
                  setNoticeRoomId(null);
                  await runPost(`notice-${id}`, `/api/admin/rooms/${id}/notice`, { text: noticeText }, 'Notice sent to room.');
                }}
                disabled={!noticeText.trim()}
                className="min-h-[38px] px-4 rounded-xl bg-blue-700 text-white text-xs font-bold disabled:opacity-50"
              >
                Send
              </button>
            </div>
          </div>
        </div>
      )}

      {banTarget && (
        <div className="fixed inset-0 z-50 bg-stone-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">Ban {banTarget.name}?</h3>
            <p className="text-xs text-stone-600">
              Immediately disconnects this player and blocks re-entry until unbanned.
            </p>
            <input
              type="text"
              value={banReason}
              onChange={(e) => setBanReason(e.target.value)}
              maxLength={120}
              placeholder="Reason (optional)"
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-300 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBanTarget(null)}
                className="min-h-[38px] px-4 rounded-xl border border-stone-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const p = banTarget;
                  setBanTarget(null);
                  await runPost(
                    `ban-${p.playerId}`,
                    '/api/admin/players/ban',
                    { targetId: p.telegramId || p.playerId, banned: true, reason: banReason },
                    `Banned ${p.name}.`,
                  );
                }}
                className="min-h-[38px] px-4 rounded-xl bg-red-600 text-white text-xs font-bold"
              >
                Confirm Ban
              </button>
            </div>
          </div>
        </div>
      )}

      {pointsTarget && (
        <div className="fixed inset-0 z-50 bg-stone-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">Edit Points: {pointsTarget.name}</h3>
            <input
              type="number"
              min={0}
              max={100000}
              value={pointsValue}
              onChange={(e) => setPointsValue(e.target.value)}
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-300 text-sm font-mono"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPointsTarget(null)}
                className="min-h-[38px] px-4 rounded-xl border border-stone-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const p = pointsTarget;
                  setPointsTarget(null);
                  await runPost(
                    `pts-${p.playerId}`,
                    '/api/admin/players/points',
                    { playerId: p.playerId, points: Number(pointsValue) || 0 },
                    `Updated points for ${p.name}.`,
                  );
                }}
                className="min-h-[38px] px-4 rounded-xl bg-blue-700 text-white text-xs font-bold"
              >
                Save Points
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmResetLb && (
        <div className="fixed inset-0 z-50 bg-stone-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">Reset entire leaderboard?</h3>
            <p className="text-xs text-stone-600">
              This clears all player points, wins, and leaderboard ranks. Make sure you have backed up to the Telegram group first.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmResetLb(false)}
                className="min-h-[38px] px-4 rounded-xl border border-stone-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setConfirmResetLb(false);
                  await runPost('reset-lb', '/api/admin/leaderboard/reset', undefined, 'Leaderboard cleared.');
                }}
                className="min-h-[38px] px-4 rounded-xl bg-red-600 text-white text-xs font-bold"
              >
                Yes, Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingUpload && (
        <div className="fixed inset-0 z-50 bg-stone-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">Confirm JSON Restore</h3>
            <div className="text-xs font-mono text-stone-600 truncate">{pendingUpload.filename}</div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {Object.entries(pendingUpload.previewCounts).map(([k, v]) => (
                <div key={k} className="rounded-lg bg-stone-50 border border-stone-200 px-3 py-2 flex justify-between">
                  <span className="text-stone-600">{k}</span>
                  <strong className="font-mono text-stone-900">{v}</strong>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingUpload(null)}
                className="min-h-[38px] px-4 rounded-xl border border-stone-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const snap = pendingUpload.snapshot;
                  setPendingUpload(null);
                  await runPost(
                    'restore-upload',
                    '/api/admin/backup/restore-upload',
                    { snapshot: snap },
                    'Crash recovery complete! State restored from JSON.',
                  );
                }}
                className="min-h-[38px] px-4 rounded-xl bg-amber-500 text-stone-950 text-xs font-bold"
              >
                Confirm Restore
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmTgRestore && (
        <div className="fixed inset-0 z-50 bg-stone-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-stone-900">Restore from Telegram Group?</h3>
            <p className="text-xs text-stone-600">
              Downloads <span className="font-mono font-semibold">{confirmTgRestore.filename}</span> directly from Telegram and restores players, rankings, bans, config &amp; bot state.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmTgRestore(null)}
                className="min-h-[38px] px-4 rounded-xl border border-stone-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fid = confirmTgRestore.fileId;
                  setConfirmTgRestore(null);
                  await runPost(
                    'restore-tg',
                    '/api/admin/backup/restore-telegram',
                    { fileId: fid },
                    'Restored from Telegram database group!',
                  );
                }}
                className="min-h-[38px] px-4 rounded-xl bg-blue-700 text-white text-xs font-bold"
              >
                Restore Now
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
