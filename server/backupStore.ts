import crypto from 'node:crypto';
import {
  exportBotStateSnapshot,
  restoreBotStateSnapshot,
  type BotStateSnapshot,
} from './botEngine.ts';
import {
  appendAuditLog,
  exportGameStateSnapshot,
  restoreGameStateSnapshot,
  type GameStateSnapshot,
} from './gameRooms.ts';
import {
  downloadTelegramFileText,
  getPinnedBackupFileFromGroup,
  getTelegramBackupGroupId,
  sendBackupDocumentToGroup,
} from './telegram.ts';
import {
  exportFeaturesStateSnapshot,
  registerFeaturesDirtyHook,
  restoreFeaturesStateSnapshot,
  type FeaturesStateSnapshot,
} from './featuresStore.ts';

export interface PlayArenaBackupCounts {
  players: number;
  leaderboard: number;
  banned: number;
  rooms: number;
  auditLogs: number;
  botUsers: number;
  botTasks: number;
  botSubmissions: number;
  botLedger: number;
  botWithdrawals: number;
  economies?: number;
  clans?: number;
  tournaments?: number;
  matchHistory?: number;
  triggers?: number;
}

export interface PlayArenaBackupSnapshot {
  version: '2.0' | '2.1';
  app: 'PlayArena';
  exportedAt: string;
  exportedBy: string;
  counts: PlayArenaBackupCounts;
  playArena: GameStateSnapshot;
  botState: BotStateSnapshot;
  featuresState?: FeaturesStateSnapshot;
}

export interface BackupHistoryEntry {
  id: string;
  filename: string;
  exportedAt: string;
  triggeredBy: string;
  source: 'manual' | 'auto' | 'telegram_cmd' | 'group_upload';
  messageId?: number;
  fileId?: string;
  sizeBytes?: number;
  counts: Partial<PlayArenaBackupCounts>;
}

const MAX_HISTORY = 30;
const VALID_INTERVALS = new Set([15, 30, 60]);

const backupHistory: BackupHistoryEntry[] = [];
let autoBackupEnabled = false;
let autoBackupIntervalMinutes = 30;
let autoBackupTimer: NodeJS.Timeout | null = null;
let autoBackupLastRunAt: string | null = null;
let autoBackupNextRunAt: string | null = null;
let lastRestoreMeta: { restoredAt: string; actor: string; source: string; counts: Partial<PlayArenaBackupCounts> } | null = null;

function computeCounts(
  playArena: GameStateSnapshot,
  botState: BotStateSnapshot,
  featuresState: FeaturesStateSnapshot,
): PlayArenaBackupCounts {
  return {
    players: playArena.players.length,
    leaderboard: playArena.leaderboard.length,
    banned: playArena.bannedIds.length,
    rooms: playArena.rooms.length,
    auditLogs: playArena.auditLog.length,
    botUsers: botState.users.length,
    botTasks: botState.tasks.length,
    botSubmissions: botState.submissions.length,
    botLedger: botState.ledger.length,
    botWithdrawals: botState.withdrawals.length,
    economies: featuresState.economies.length,
    clans: featuresState.clans.length,
    tournaments: featuresState.tournaments.length,
    matchHistory: featuresState.matchHistory.length,
    triggers: featuresState.triggers.length,
  };
}

export function buildUnifiedBackupSnapshot(exportedBy: string): PlayArenaBackupSnapshot {
  const playArena = exportGameStateSnapshot();
  const botState = exportBotStateSnapshot();
  const featuresState = exportFeaturesStateSnapshot();
  return {
    version: '2.1',
    app: 'PlayArena',
    exportedAt: new Date().toISOString(),
    exportedBy: exportedBy.slice(0, 80),
    counts: computeCounts(playArena, botState, featuresState),
    playArena,
    botState,
    featuresState,
  };
}

function pushHistory(entry: BackupHistoryEntry) {
  // Avoid duplicating same fileId
  if (entry.fileId && backupHistory.some((h) => h.fileId === entry.fileId)) {
    return;
  }
  backupHistory.unshift(entry);
  if (backupHistory.length > MAX_HISTORY) {
    backupHistory.pop();
  }
}

export function recordIncomingGroupBackupFile(
  fileId: string,
  filename: string,
  messageId?: number,
  sizeBytes?: number,
) {
  const safeName = filename.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80);
  pushHistory({
    id: `BK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    filename: safeName,
    exportedAt: new Date().toISOString(),
    triggeredBy: 'Telegram Group',
    source: 'group_upload',
    messageId,
    fileId,
    sizeBytes,
    counts: {},
  });
}

export async function runTelegramBackupNow(
  triggeredBy: string,
  options?: { pin?: boolean; source?: 'manual' | 'auto' | 'telegram_cmd' },
): Promise<{
  ok: boolean;
  entry?: BackupHistoryEntry;
  error?: string;
}> {
  const snapshot = buildUnifiedBackupSnapshot(triggeredBy);
  const stamp = snapshot.exportedAt.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `playarena-backup-${stamp}.json`;
  const jsonContent = JSON.stringify(snapshot, null, 2);
  const c = snapshot.counts;

  const caption = [
    `💾 PlayArena Database Snapshot`,
    `By: ${triggeredBy}`,
    `Time: ${snapshot.exportedAt}`,
    `Players: ${c.players} | Ranks: ${c.leaderboard} | Bans: ${c.banned} | Rooms: ${c.rooms}`,
    `Bot Users: ${c.botUsers} | Tasks: ${c.botTasks} | Subs: ${c.botSubmissions} | Ledger: ${c.botLedger}`,
    ``,
    `Recovery: Reply /restore to this file inside this group, OR restore directly from Admin Panel -> Database & Recovery.`,
  ].join('\n');

  const result = await sendBackupDocumentToGroup(filename, jsonContent, caption, {
    pin: options?.pin ?? true,
  });

  if (!result.ok) {
    appendAuditLog(triggeredBy, 'backup.failed', result.error || 'Telegram send failed');
    return { ok: false, error: result.error || 'Backup failed.' };
  }

  const entry: BackupHistoryEntry = {
    id: `BK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    filename,
    exportedAt: snapshot.exportedAt,
    triggeredBy,
    source: options?.source || 'manual',
    messageId: result.messageId,
    fileId: result.fileId,
    sizeBytes: result.fileSize ?? Buffer.byteLength(jsonContent, 'utf8'),
    counts: c,
  };
  pushHistory(entry);
  if (entry.source === 'auto') {
    autoBackupLastRunAt = snapshot.exportedAt;
  }
  appendAuditLog(
    triggeredBy,
    'backup.sent',
    `${filename} (msg ${result.messageId ?? '?'}, ${Math.round((entry.sizeBytes || 0) / 1024)} KB)`,
  );
  return { ok: true, entry };
}

export function restoreFromJsonObject(
  raw: unknown,
  actor: string,
  source: string,
): { ok: true; restoredCounts: Partial<PlayArenaBackupCounts> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Backup JSON must be a valid object.' };
  }
  const obj = raw as Record<string, unknown>;
  const restoredCounts: Partial<PlayArenaBackupCounts> = {};
  let recognized = false;

  // Format v2.0 (unified PlayArena + BotEngine)
  if (obj.playArena && typeof obj.playArena === 'object') {
    const res = restoreGameStateSnapshot(obj.playArena as Partial<GameStateSnapshot>, actor);
    restoredCounts.players = res.players;
    restoredCounts.leaderboard = res.leaderboard;
    restoredCounts.banned = res.banned;
    restoredCounts.auditLogs = res.auditLogs;
    recognized = true;
  }

  if (obj.botState && typeof obj.botState === 'object') {
    const b = restoreBotStateSnapshot(obj.botState as Partial<BotStateSnapshot>);
    restoredCounts.botUsers = b.users;
    restoredCounts.botTasks = b.tasks;
    restoredCounts.botSubmissions = b.submissions;
    restoredCounts.botLedger = b.ledger;
    restoredCounts.botWithdrawals = b.withdrawals;
    recognized = true;
  }

  if (obj.featuresState && typeof obj.featuresState === 'object') {
    const f = restoreFeaturesStateSnapshot(obj.featuresState as Partial<FeaturesStateSnapshot>);
    restoredCounts.economies = f.economies;
    restoredCounts.clans = f.clans;
    restoredCounts.tournaments = f.tournaments;
    restoredCounts.matchHistory = f.matchHistory;
    restoredCounts.triggers = f.triggers;
    recognized = true;
  }

  // Legacy v1.0 TaskDesk format support
  if (!recognized && obj.app === 'TaskDesk' && obj.data && typeof obj.data === 'object') {
    const data = obj.data as Record<string, unknown>;
    const b = restoreBotStateSnapshot({
      users: Array.isArray(data.users) ? (data.users as BotStateSnapshot['users']) : undefined,
      tasks: Array.isArray(data.tasks) ? (data.tasks as BotStateSnapshot['tasks']) : undefined,
      submissions: Array.isArray(data.submissions) ? (data.submissions as BotStateSnapshot['submissions']) : undefined,
      ledger: Array.isArray(data.ledger) ? (data.ledger as BotStateSnapshot['ledger']) : undefined,
      withdrawals: Array.isArray(data.withdrawals) ? (data.withdrawals as BotStateSnapshot['withdrawals']) : undefined,
    });
    restoredCounts.botUsers = b.users;
    restoredCounts.botTasks = b.tasks;
    restoredCounts.botSubmissions = b.submissions;
    restoredCounts.botLedger = b.ledger;
    restoredCounts.botWithdrawals = b.withdrawals;
    recognized = true;
  }

  if (!recognized) {
    return {
      ok: false,
      error: 'Unrecognized backup format. Expected PlayArena v2.0 or TaskDesk v1.0 JSON snapshot.',
    };
  }

  lastRestoreMeta = {
    restoredAt: new Date().toISOString(),
    actor,
    source,
    counts: restoredCounts,
  };
  appendAuditLog(
    actor,
    'backup.restore',
    `Restored from ${source} (players=${restoredCounts.players ?? 0}, ranks=${restoredCounts.leaderboard ?? 0}, tasks=${restoredCounts.botTasks ?? 0})`,
  );
  return { ok: true, restoredCounts };
}

export async function restoreFromTelegramFileId(
  fileId: string | undefined,
  actor: string,
): Promise<{ ok: true; restoredCounts: Partial<PlayArenaBackupCounts>; filename: string } | { ok: false; error: string }> {
  let chosenId =
    fileId?.trim() || backupHistory.find((h) => Boolean(h.fileId))?.fileId || '';
  if (!chosenId) {
    const pinned = await getPinnedBackupFileFromGroup();
    if (pinned.ok) {
      chosenId = pinned.fileId;
      recordIncomingGroupBackupFile(pinned.fileId, pinned.filename, pinned.messageId, pinned.fileSize);
    }
  }
  if (!chosenId) {
    return {
      ok: false,
      error: 'No pinned Telegram backup found yet. Send /backup in your database group or reply /restore to a .json backup file.',
    };
  }

  const dl = await downloadTelegramFileText(chosenId);
  if (!dl.ok) {
    return { ok: false, error: dl.error };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(dl.text);
  } catch {
    return { ok: false, error: 'Downloaded Telegram file is not valid JSON.' };
  }

  const matched = backupHistory.find((h) => h.fileId === chosenId);
  const label = matched?.filename || dl.filePath.split('/').pop() || chosenId;
  const restored = restoreFromJsonObject(parsed, actor, `Telegram (${label})`);
  if (!restored.ok) {
    return restored;
  }
  return { ok: true, restoredCounts: restored.restoredCounts, filename: label };
}

function scheduleNextAutoBackup() {
  if (autoBackupTimer) {
    clearInterval(autoBackupTimer);
    autoBackupTimer = null;
  }
  if (!autoBackupEnabled) {
    autoBackupNextRunAt = null;
    return;
  }
  const intervalMs = autoBackupIntervalMinutes * 60 * 1000;
  autoBackupNextRunAt = new Date(Date.now() + intervalMs).toISOString();
  autoBackupTimer = setInterval(() => {
    autoBackupNextRunAt = new Date(Date.now() + intervalMs).toISOString();
    runTelegramBackupNow('Auto-Scheduler', { pin: false, source: 'auto' }).catch(() => {});
  }, intervalMs);
  autoBackupTimer.unref();
}

export function configureAutoBackup(
  enabled: boolean,
  intervalMinutes: number,
  actor: string,
) {
  autoBackupEnabled = Boolean(enabled);
  if (VALID_INTERVALS.has(intervalMinutes)) {
    autoBackupIntervalMinutes = intervalMinutes;
  }
  scheduleNextAutoBackup();
  appendAuditLog(
    actor,
    'backup.auto_config',
    autoBackupEnabled
      ? `Enabled auto-backup every ${autoBackupIntervalMinutes}m`
      : 'Disabled auto-backup',
  );
  return getBackupDashboardState();
}

export function getLatestBackupMeta() {
  const top = backupHistory[0];
  if (!top) return null;
  return {
    filename: top.filename,
    exportedAt: top.exportedAt,
    exportedBy: top.triggeredBy,
    counts: top.counts,
    fileId: top.fileId,
    messageId: top.messageId,
  };
}

export function getBackupDashboardState() {
  const groupId = getTelegramBackupGroupId();
  return {
    groupConfigured: Boolean(groupId),
    maskedGroupId: groupId
      ? groupId.length > 6
        ? `${groupId.slice(0, 4)}••••${groupId.slice(-3)}`
        : '••••'
      : null,
    autoBackup: {
      enabled: autoBackupEnabled,
      intervalMinutes: autoBackupIntervalMinutes,
      lastRunAt: autoBackupLastRunAt,
      nextRunAt: autoBackupNextRunAt,
    },
    lastRestore: lastRestoreMeta,
    history: backupHistory.slice(0, 20),
    latestCounts: buildUnifiedBackupSnapshot('preview').counts,
  };
}

// Automatically restores the latest pinned backup from the Telegram DB Group on server boot/crash recovery
export async function autoRestorePinnedBackupOnStartup(): Promise<void> {
  if (!getTelegramBackupGroupId()) return;
  const pinned = await getPinnedBackupFileFromGroup();
  if (!pinned.ok) {
    console.log(`[Auto-Recovery] Skipped: ${pinned.error}`);
    return;
  }
  recordIncomingGroupBackupFile(pinned.fileId, pinned.filename, pinned.messageId, pinned.fileSize);
  const res = await restoreFromTelegramFileId(pinned.fileId, 'Auto-Recovery (Boot)');
  if (res.ok) {
    console.log(
      `[Auto-Recovery] Restored ${res.filename}: players=${res.restoredCounts.players ?? 0}, coins/profiles=${res.restoredCounts.economies ?? 0}, matches=${res.restoredCounts.matchHistory ?? 0}`,
    );
  } else {
    console.log(`[Auto-Recovery] Failed: ${res.error}`);
  }
}

// Debounced cloud sync to Telegram DB Group (keeps Render RAM/CPU light & always pins newest snapshot!)
let dirtySyncTimer: NodeJS.Timeout | null = null;
registerFeaturesDirtyHook(() => {
  if (!getTelegramBackupGroupId() || dirtySyncTimer) return;
  dirtySyncTimer = setTimeout(() => {
    dirtySyncTimer = null;
    runTelegramBackupNow('Auto-CloudSync', { pin: true, source: 'auto' }).catch(() => {});
  }, 2 * 60 * 1000);
  dirtySyncTimer.unref();
});

