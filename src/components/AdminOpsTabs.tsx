import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CloudUpload,
  Copy,
  Check,
  Download,
  RotateCcw,
  Send,
  Trash2,
  UserPlus,
} from 'lucide-react';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  type AdminRecord,
  type BackupSnapshot,
} from '../types';
import {
  adminAddAdmin,
  adminRemoveAdmin,
  buildBackupSnapshot,
  restoreBackupSnapshot,
} from '../lib/dataService';
import { fetchTelegramStatus, sendBackupToGroup } from '../lib/api';

interface AdminsTabProps {
  user: User;
  admins: AdminRecord[];
  onRefresh: () => Promise<void>;
  onNotice: (tone: 'ok' | 'err', text: string) => void;
}

export function AdminsTab({ user, admins, onRefresh, onNotice }: AdminsTabProps) {
  const [uidInput, setUidInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedUid, setCopiedUid] = useState(false);

  const handleCopyMyUid = async () => {
    try {
      await navigator.clipboard.writeText(user.uid);
      setCopiedUid(true);
      window.setTimeout(() => setCopiedUid(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await adminAddAdmin(user, uidInput, emailInput);
      setUidInput('');
      setEmailInput('');
      await onRefresh();
      onNotice('ok', 'Admin access granted. The user will see Admin Panel controls on next sign-in or refresh.');
    } catch (err) {
      onNotice('err', err instanceof Error ? err.message : 'Could not add admin.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (adm: AdminRecord) => {
    setBusy(true);
    try {
      await adminRemoveAdmin(user, adm);
      await onRefresh();
      onNotice('ok', `Removed admin access for ${adm.email}.`);
    } catch (err) {
      onNotice('err', err instanceof Error ? err.message : 'Could not remove admin.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-6 items-start">
      <form
        onSubmit={handleAdd}
        className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4"
      >
        <div>
          <h3 className="text-base font-semibold text-slate-900">Add Co-Admin</h3>
          <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
            Any co-admin can sign in once to share their Member UID (visible in Bot Console → Profile), then you grant them admin rights here.
          </p>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
          <div className="text-[11px] text-slate-500">Your Member UID</div>
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs text-slate-800 truncate">{user.uid}</span>
            <button
              type="button"
              onClick={handleCopyMyUid}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 shrink-0"
            >
              {copiedUid ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedUid ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Admin Email</label>
          <input
            type="email"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            placeholder="coadmin@gmail.com"
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Firebase Member UID</label>
          <input
            type="text"
            value={uidInput}
            onChange={(e) => setUidInput(e.target.value)}
            placeholder="Paste user UID"
            className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30"
          />
        </div>

        <button
          type="submit"
          disabled={busy}
          className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
        >
          <UserPlus className="w-4 h-4" />
          {busy ? 'Saving...' : 'Grant Admin Access'}
        </button>
      </form>

      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900">Authorized Admins</h3>
          <span className="text-xs text-slate-500 tabular-nums">{admins.length + 1} active</span>
        </div>
        <div className="divide-y divide-slate-100">
          {/* Primary bootstrapped owner */}
          <div className="px-5 py-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-sm font-medium text-slate-900 truncate">{BOOTSTRAPPED_ADMIN_EMAIL}</div>
              <div className="text-xs text-slate-500">Primary Owner · Protected</div>
            </div>
            <span className="text-xs font-semibold text-emerald-700 shrink-0">Owner</span>
          </div>

          {admins.map((adm) => (
            <div key={adm.id} className="px-5 py-3.5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-900 truncate">{adm.email}</div>
                <div className="font-mono text-xs text-slate-500 truncate">{adm.uid}</div>
              </div>
              <button
                onClick={() => handleRemove(adm)}
                disabled={busy}
                aria-label={`Remove ${adm.email}`}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove
              </button>
            </div>
          ))}

          {admins.length === 0 && (
            <div className="px-5 py-6 text-xs text-slate-500">
              No extra co-admins added yet. You can add multiple trusted admins on the left (and set <span className="font-mono">ADMIN_EMAILS</span> in Render for server-side API access too).
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

interface BackupTabProps {
  user: User;
  onRefresh: () => Promise<void>;
  onNotice: (tone: 'ok' | 'err', text: string) => void;
}

export function BackupRecoveryTab({ user, onRefresh, onNotice }: BackupTabProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [tgStatus, setTgStatus] = useState<{
    configured: boolean;
    hasBotToken: boolean;
    hasGroupId: boolean;
    hasWebhookSecret: boolean;
    adminIdsCount: number;
    adminEmailsConfigured: number;
    latestBackup: { exportedAt: string; exportedBy: string; counts: Record<string, number> } | null;
  } | null>(null);
  const [restorePreview, setRestorePreview] = useState<BackupSnapshot | null>(null);

  const loadStatus = async () => {
    try {
      const s = await fetchTelegramStatus();
      setTgStatus(s);
    } catch {
      // Non-fatal if secondary admin email not yet added to ADMIN_EMAILS env
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  const handleDownloadBackup = async () => {
    setBusy('download');
    try {
      const snapshot = await buildBackupSnapshot(user);
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `taskdesk-backup-${dateStr}.json`;
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      onNotice(
        'ok',
        `Downloaded ${filename} (${snapshot.counts.tasks} tasks, ${snapshot.counts.submissions} submissions, ${snapshot.counts.ledger} ledger entries, ${snapshot.counts.withdrawals} payouts).`,
      );
    } catch (err) {
      onNotice('err', err instanceof Error ? err.message : 'Failed to export backup.');
    } finally {
      setBusy(null);
    }
  };

  const handleSendToTelegram = async () => {
    setBusy('telegram');
    try {
      const snapshot = await buildBackupSnapshot(user);
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `taskdesk-backup-${dateStr}.json`;
      const res = await sendBackupToGroup(filename, snapshot as unknown as Record<string, unknown>);
      await loadStatus();
      onNotice('ok', `Backup ${res.filename} pushed to your Telegram backup group (message #${res.messageId ?? 'ok'}).`);
    } catch (err) {
      onNotice('err', err instanceof Error ? err.message : 'Could not push backup to Telegram group.');
    } finally {
      setBusy(null);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '')) as BackupSnapshot;
        if (parsed.app !== 'TaskDesk' || !parsed.data || !Array.isArray(parsed.data.tasks)) {
          onNotice('err', 'Selected file is not a valid TaskDesk backup JSON snapshot.');
          return;
        }
        setRestorePreview(parsed);
      } catch {
        onNotice('err', 'Could not parse JSON backup file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleConfirmRestore = async () => {
    if (!restorePreview) return;
    setBusy('restore');
    try {
      const result = await restoreBackupSnapshot(user, restorePreview);
      setRestorePreview(null);
      await onRefresh();
      onNotice(
        'ok',
        `Recovery complete: restored ${result.restoredTasks} task(s), ${result.restoredAdmins} admin(s)${result.restoredSettings ? ', and platform settings' : ''}.`,
      );
    } catch (err) {
      onNotice('err', err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Snapshot Export & Telegram Group Push */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Backup Snapshot & Group Push</h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Export your full data as a single JSON snapshot and archive it inside your private Telegram backup group so you can recover cleanly after any crash or Render redeploy.
            </p>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs space-y-1.5 text-slate-700">
            <div className="flex items-center justify-between">
              <span>Telegram backup group</span>
              <span className={tgStatus?.configured ? 'font-semibold text-emerald-700' : 'text-slate-500'}>
                {tgStatus?.configured ? 'Configured' : 'Not set in env'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Authorized group admin IDs</span>
              <span className="font-mono tabular-nums">{tgStatus?.adminIdsCount ?? 0}</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Server ADMIN_EMAILS count</span>
              <span className="font-mono tabular-nums">{tgStatus?.adminEmailsConfigured ?? 1}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleDownloadBackup}
              disabled={busy === 'download'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {busy === 'download' ? 'Exporting...' : 'Download JSON Backup'}
            </button>
            <button
              onClick={handleSendToTelegram}
              disabled={busy === 'telegram'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-blue-200 bg-blue-50 text-blue-700 rounded-lg hover:bg-blue-100 disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              {busy === 'telegram' ? 'Sending...' : 'Send Backup to Group'}
            </button>
          </div>
        </section>

        {/* Restore from Backup JSON */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Crash Recovery (Restore JSON)</h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Upload any <span className="font-mono">taskdesk-backup-*.json</span> file saved from your Telegram group or computer to restore tasks, co-admins, and reward settings.
            </p>
          </div>

          <label className="flex flex-col items-center justify-center border border-dashed border-slate-300 rounded-xl p-6 cursor-pointer hover:bg-slate-50 transition-colors text-center gap-2">
            <CloudUpload className="w-6 h-6 text-slate-400" />
            <span className="text-xs font-medium text-slate-700">Choose backup JSON file</span>
            <input type="file" accept="application/json,.json" onChange={handleFileSelect} className="hidden" />
          </label>

          {restorePreview && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 space-y-3 text-xs text-amber-900">
              <div className="font-semibold">Ready to restore snapshot ({restorePreview.exportedAt})</div>
              <div className="tabular-nums">
                Tasks: {restorePreview.data.tasks?.length ?? 0} · Admins: {restorePreview.data.admins?.length ?? 0} · Settings: {restorePreview.data.settings ? 'Yes' : 'No'}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleConfirmRestore}
                  disabled={busy === 'restore'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {busy === 'restore' ? 'Restoring...' : 'Confirm Restore'}
                </button>
                <button
                  onClick={() => setRestorePreview(null)}
                  className="px-3 py-1.5 text-slate-700 hover:underline"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Render & Telegram Group Command Guide */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <h3 className="text-base font-semibold text-slate-900">Render Deployment & Group Commands</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-slate-600 leading-relaxed">
          <div className="space-y-1.5">
            <div className="font-semibold text-slate-900">Render Setup Checklist</div>
            <p>1. Push this repo to GitHub and connect it to Render using the included <span className="font-mono text-slate-800">render.yaml</span>.</p>
            <p>2. In Render → Environment, set <span className="font-mono text-slate-800">ADMIN_EMAILS</span> (comma-separated) for multiple admins.</p>
            <p>3. Optional: set <span className="font-mono text-slate-800">TELEGRAM_BOT_TOKEN</span>, <span className="font-mono text-slate-800">TELEGRAM_BACKUP_GROUP_ID</span>, <span className="font-mono text-slate-800">TELEGRAM_ADMIN_IDS</span>, and <span className="font-mono text-slate-800">TELEGRAM_WEBHOOK_SECRET</span>.</p>
          </div>
          <div className="space-y-1.5">
            <div className="font-semibold text-slate-900">Private Telegram Group Commands</div>
            <p><span className="font-mono text-slate-800">/stats</span> — Shows latest backup snapshot counts.</p>
            <p><span className="font-mono text-slate-800">/backup</span> — Reminder/instructions for pushing a fresh JSON snapshot.</p>
            <p><span className="font-mono text-slate-800">/restore</span> — Crash recovery guide using your saved group JSON file.</p>
            <p><span className="font-mono text-slate-800">/admins</span> — Shows active server admin email count.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
