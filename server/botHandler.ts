import {
  addAdminTask,
  cancelActiveClaim,
  claimNextTask,
  formatRemaining,
  getActiveClaim,
  getBotStats,
  getLatestUserSubmission,
  getOrCreateBotUser,
  getPendingSubmissions,
  getUserWalletSummary,
  listAllTasks,
  listBotUserChatIds,
  recordBotGroupAdded,
  recordBotGroupRemoved,
  registerBotUser,
  requestWithdrawal,
  reviewSubmission,
  setUserUpi,
  submitOtpVerification,
  toggleUserLang,
  type ActiveClaim,
  type BotLang,
  type BotUserProfile,
} from './botEngine.ts';
import {
  claimDailyBonus,
  deleteCustomTrigger,
  getAutoModConfig,
  getEconomySnapshot,
  getPlayerMatchHistory,
  listCustomTriggers,
  matchCustomTrigger,
  recordReferral,
  setCustomTrigger,
  updateAutoModConfig,
} from './featuresStore.ts';
import {
  answerCallbackQuery,
  editChatMessage,
  escapeTelegramHtml,
  getPublicAppUrl,
  getTelegramBotId,
  getTelegramBotUsername,
  isAdminOrOwnerTelegramUser,
  isAuthorizedTelegramAdmin,
  isOwnerTelegramUser,
  sendChatMessage,
  sendChatMessageWithId,
  sendGroupMessage,
  type TelegramInlineButton,
} from './telegram.ts';
import {
  getLatestBackupMeta,
  recordIncomingGroupBackupFile,
  restoreFromTelegramFileId,
  runTelegramBackupNow,
} from './backupStore.ts';
import {
  adminCleanFinishedRooms,
  adminSetPlayerBan,
  adminUpdateConfig,
  getAdminConfigSnapshot,
  getAdminOverviewSnapshot,
} from './gameRooms.ts';
import type { GameId } from '../src/gameTypes.ts';

export interface BackupMetaSnapshot {
  exportedAt: string;
  exportedBy: string;
  counts: Record<string, number>;
}

interface TelegramUpdateContext {
  adminEmailCount: number;
  getLatestBackup: () => BackupMetaSnapshot | null;
}

// Short dedupe window so Telegram firing both my_chat_member/chat_member & service messages never double-posts
const recentEventKeys = new Map<string, number>();
function shouldProcessOnce(key: string, windowMs = 15_000): boolean {
  const now = Date.now();
  const prev = recentEventKeys.get(key);
  if (prev && now - prev < windowMs) return false;
  recentEventKeys.set(key, now);
  if (recentEventKeys.size > 400) {
    for (const [k, ts] of recentEventKeys.entries()) {
      if (now - ts > windowMs) recentEventKeys.delete(k);
    }
  }
  return true;
}

function formatLogTimestamp(date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    return `${get('day')} ${get('month')} ${get('year')} • ${get('hour')}:${get('minute')}`;
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' • ');
  }
}

function getFullName(person: Record<string, unknown>): string {
  const name = [person.first_name, person.last_name]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ')
    .trim();
  return name || (typeof person.username === 'string' ? `@${person.username}` : 'User');
}

function formatUserLinkHtml(person: Record<string, unknown>, fallbackName?: string): string {
  const rawName = fallbackName || getFullName(person);
  const safeName = escapeTelegramHtml(rawName.slice(0, 64));
  const id = person.id !== undefined ? String(person.id).trim() : '';
  if (/^\d+$/.test(id)) {
    return `<a href="tg://user?id=${id}">${safeName}</a>`;
  }
  return safeName;
}

function formatUsernameText(usernameRaw: unknown): string {
  if (typeof usernameRaw !== 'string') return 'N/A';
  const clean = usernameRaw.replace(/^@/, '').trim();
  return clean ? `@${escapeTelegramHtml(clean)}` : 'N/A';
}

function buildNewUserLogHtml(from: Record<string, unknown>, totalUsers: number): string {
  const uid = String(from.id ?? '');
  return [
    `▶️ <b>ɴᴇᴡ ᴜꜱᴇʀ ꜱᴛᴀʀᴛᴇᴅ ʙᴏᴛ • #NEW_USER</b>`,
    `<blockquote>👤 <b>ᴜꜱᴇʀ:</b> ${formatUserLinkHtml(from)}`,
    `🆔 <b>ᴜꜱᴇʀ ɪᴅ:</b> <code>${escapeTelegramHtml(uid)}</code>`,
    `🔗 <b>ᴜꜱᴇʀɴᴀᴍᴇ:</b> ${formatUsernameText(from.username)}`,
    `📊 <b>ᴛᴏᴛᴀʟ ᴜꜱᴇʀꜱ:</b> ${totalUsers}`,
    `📅 <b>ᴛɪᴍᴇ:</b> ${formatLogTimestamp()}</blockquote>`,
  ].join('\n');
}

function buildGroupEventLogHtml(params: {
  kind: 'added' | 'removed';
  chatTitle: string;
  chatId: string;
  chatUsername?: string;
  actor: Record<string, unknown>;
  totalGroups: number;
}): string {
  const header =
    params.kind === 'added'
      ? `➕ <b>ʙᴏᴛ ᴀᴅᴅᴇᴅ ᴛᴏ ɢʀᴏᴜᴘ • #NEW_GROUP</b>`
      : `🗑 <b>ʙᴏᴛ ʀᴇᴍᴏᴠᴇᴅ ꜰʀᴏᴍ ɢʀᴏᴜᴘ • #REMOVED_GROUP</b>`;
  const actorLabel = params.kind === 'added' ? 'ᴀᴅᴅᴇᴅ ʙʏ' : 'ʀᴇᴍᴏᴠᴇᴅ ʙʏ';
  const actorId = params.actor.id !== undefined ? String(params.actor.id) : 'N/A';
  return [
    header,
    `<blockquote>👥 <b>ɢʀᴏᴜᴘ:</b> ${escapeTelegramHtml(params.chatTitle || 'Group')}`,
    `🆔 <b>ɢʀᴏᴜᴘ ɪᴅ:</b> <code>${escapeTelegramHtml(params.chatId)}</code>`,
    `🔗 <b>ᴜꜱᴇʀɴᴀᴍᴇ:</b> ${formatUsernameText(params.chatUsername)}`,
    ``,
    `👤 <b>${actorLabel}:</b> ${formatUserLinkHtml(params.actor)}`,
    `🆔 <b>ᴜꜱᴇʀ ɪᴅ:</b> <code>${escapeTelegramHtml(actorId)}</code>`,
    `📊 <b>ᴛᴏᴛᴀʟ ɢʀᴏᴜᴘꜱ:</b> ${params.totalGroups}`,
    `📅 <b>ᴛɪᴍᴇ:</b> ${formatLogTimestamp()}</blockquote>`,
  ].join('\n');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sends ONE single message with inline emojis inside a Telegram HTML blockquote
 * and animates it smoothly in-place via editMessageText (never spamming separate emoji messages).
 */
async function sendAnimatedAuraWelcome(
  chatId: number | string,
  chatTitle: string,
  person: Record<string, unknown>,
): Promise<void> {
  const uid = String(person.id ?? '');
  const isOwner = isOwnerTelegramUser(uid);
  const roleShort = isOwner ? '👑 OWNER' : '🛡 ADMIN';
  const roleTitle = isOwner ? '𝐒𝐔𝐏𝐑𝐄𝐌𝐄 𝐎𝐖𝐍𝐄𝐑' : '𝐁𝐎𝐓 𝐀𝐃𝐌𝐈𝐍';
  const safeGroup = escapeTelegramHtml(chatTitle || 'this Group');
  const userLink = formatUserLinkHtml(person);
  const usernameText = formatUsernameText(person.username);
  const timeText = formatLogTimestamp();

  const frames: string[] = [
    [
      `✨ <b>━━━━━ ⚡️ ━━━━━</b> ✨`,
      `<blockquote>⚡️ <b>ɪɴᴄᴏᴍɪɴɢ ᴀᴜʀᴀ ᴅᴇᴛᴇᴄᴛᴇᴅ…</b> ⚡️`,
      `🌫 <i>ꜱᴛᴀɴᴅ ʙʏ… ᴀ ʟᴇɢᴇɴᴅ ɪꜱ ᴇɴᴛᴇʀɪɴɢ…</i> 🌫</blockquote>`,
    ].join('\n'),
    [
      `🔥✨ <b>━━━ 👑 ᴀᴜʀᴀ ʀɪꜱɪɴɢ ━━━</b> ✨🔥`,
      `<blockquote>⚡️⚡️ <b>ᴇɴᴇʀɢʏ ʟᴇᴠᴇʟ: 9999+</b> ⚡️⚡️`,
      `${roleShort} <i><b>${escapeTelegramHtml(getFullName(person))}</b> ɪꜱ ꜱᴛᴇᴘᴘɪɴɢ ɪɴᴛᴏ <b>${safeGroup}</b>…</i> 🔥</blockquote>`,
    ].join('\n'),
    [
      `👑🔥 <b>━━━ ⚡️ ᴛʜᴇ ʙᴏꜱꜱ ɪꜱ ʜᴇʀᴇ ⚡️ ━━━</b> 🔥👑`,
      `<blockquote>💥✨ <b>ᴍᴀx ᴀᴜʀᴀ • ʀᴏʏᴀʟ ᴇɴᴛʀʏ</b> ✨💥`,
      ``,
      `👑 <b>ɴᴀᴍᴇ:</b> ${userLink}`,
      `🔗 <b>ᴜꜱᴇʀɴᴀᴍᴇ:</b> ${usernameText}`,
      `🆔 <b>ɪᴅ:</b> <code>${escapeTelegramHtml(uid)}</code>`,
      ``,
      `🔥 <i><b>ᴍᴀᴋᴇ ᴡᴀʏ… ʀᴇꜱᴘᴇᴄᴛ ᴛʜᴇ ᴛʜʀᴏɴᴇ!</b></i> 🔥</blockquote>`,
    ].join('\n'),
    [
      `👑✨ <b>━━━ 🔥 𝐀𝐔𝐑𝐀 𝐄𝐍𝐓𝐑𝐘 🔥 ━━━</b> ✨👑`,
      `<blockquote>⚡️💎 <b>${roleTitle} 𝐇𝐀𝐒 𝐀𝐑𝐑𝐈𝐕𝐄𝐃</b> 💎⚡️`,
      ``,
      `👑 <b>ɴᴀᴍᴇ:</b> ${userLink}`,
      `🔗 <b>ᴜꜱᴇʀɴᴀᴍᴇ:</b> ${usernameText}`,
      `🆔 <b>ᴜꜱᴇʀ ɪᴅ:</b> <code>${escapeTelegramHtml(uid)}</code>`,
      `🛡️ <b>ʀᴀɴᴋ:</b> <b>${roleShort}</b>`,
      `🏰 <b>ɢʀᴏᴜᴘ:</b> ${safeGroup}`,
      `📅 <b>ᴛɪᴍᴇ:</b> ${timeText}`,
      ``,
      `🔥✨💫 <b>ᴡᴇʟᴄᴏᴍᴇ ᴛᴏ ᴛʜᴇ ᴀʀᴇɴᴀ</b> 💫✨🔥`,
      `<i>— ᴛʜᴇ ᴡʜᴏʟᴇ ɢʀᴏᴜᴘ ᴊᴜꜱᴛ ɢᴏᴛ ᴀ ᴘᴏᴡᴇʀ ᴜᴘ —</i></blockquote>`,
    ].join('\n'),
  ];

  const sent = await sendChatMessageWithId(chatId, frames[0], { parseMode: 'HTML' });
  if (!sent.ok || !sent.messageId) return;
  const msgId = sent.messageId;

  // Animate remaining frames in-place without blocking webhook response
  void (async () => {
    for (let i = 1; i < frames.length; i++) {
      await sleep(620);
      const ok = await editChatMessage(chatId, msgId, frames[i], undefined, 'HTML');
      if (!ok) break;
    }
  })().catch(() => {});
}

async function handleBotMembershipChange(update: Record<string, unknown>): Promise<void> {
  const chat = (update.chat || {}) as Record<string, unknown>;
  const from = (update.from || {}) as Record<string, unknown>;
  const oldMember = (update.old_chat_member || {}) as Record<string, unknown>;
  const newMember = (update.new_chat_member || {}) as Record<string, unknown>;
  const chatType = typeof chat.type === 'string' ? chat.type : '';
  const chatId = chat.id !== undefined ? String(chat.id) : '';
  if (!chatId || (chatType !== 'group' && chatType !== 'supergroup')) return;

  const oldStatus = String(oldMember.status || '');
  const newStatus = String(newMember.status || '');
  const wasIn = oldStatus === 'member' || oldStatus === 'administrator' || oldStatus === 'creator' || oldStatus === 'restricted';
  const isNowIn = newStatus === 'member' || newStatus === 'administrator' || newStatus === 'creator' || newStatus === 'restricted';
  const chatTitle = typeof chat.title === 'string' ? chat.title : `Group ${chatId}`;
  const chatUsername = typeof chat.username === 'string' ? chat.username : undefined;

  if (!wasIn && isNowIn) {
    if (!shouldProcessOnce(`bot_add:${chatId}`)) return;
    const { totalGroups } = recordBotGroupAdded({
      chatId,
      title: chatTitle,
      username: chatUsername,
      addedByName: getFullName(from),
      addedById: from.id !== undefined ? String(from.id) : undefined,
    });
    await sendGroupMessage(
      buildGroupEventLogHtml({
        kind: 'added',
        chatTitle,
        chatId,
        chatUsername,
        actor: from,
        totalGroups,
      }),
      { parseMode: 'HTML' },
    );
  } else if (wasIn && !isNowIn) {
    if (!shouldProcessOnce(`bot_rem:${chatId}`)) return;
    const { totalGroups } = recordBotGroupRemoved(chatId);
    await sendGroupMessage(
      buildGroupEventLogHtml({
        kind: 'removed',
        chatTitle,
        chatId,
        chatUsername,
        actor: from,
        totalGroups,
      }),
      { parseMode: 'HTML' },
    );
  }
}

async function handleChatMemberJoin(update: Record<string, unknown>): Promise<void> {
  const chat = (update.chat || {}) as Record<string, unknown>;
  const oldMember = (update.old_chat_member || {}) as Record<string, unknown>;
  const newMember = (update.new_chat_member || {}) as Record<string, unknown>;
  const userObj = (newMember.user || {}) as Record<string, unknown>;
  const chatType = typeof chat.type === 'string' ? chat.type : '';
  const chatId = chat.id !== undefined ? String(chat.id) : '';
  const userId = userObj.id !== undefined ? String(userObj.id) : '';
  if (!chatId || !userId || (chatType !== 'group' && chatType !== 'supergroup')) return;

  const oldStatus = String(oldMember.status || '');
  const newStatus = String(newMember.status || '');
  const wasIn = oldStatus === 'member' || oldStatus === 'administrator' || oldStatus === 'creator' || oldStatus === 'restricted';
  const isNowIn = newStatus === 'member' || newStatus === 'administrator' || newStatus === 'creator';
  if (wasIn || !isNowIn) return;
  if (userObj.is_bot === true) return;

  if (isAdminOrOwnerTelegramUser(userId)) {
    if (!shouldProcessOnce(`aura:${chatId}:${userId}`)) return;
    const chatTitle = typeof chat.title === 'string' ? chat.title : `Group ${chatId}`;
    await sendAnimatedAuraWelcome(chatId, chatTitle, userObj);
  }
}

const PANEL_GAMES: Array<{ id: GameId; label: string }> = [
  { id: 'ludo', label: 'Ludo' },
  { id: 'carrom', label: 'Carrom' },
  { id: 'snakes', label: 'Snakes' },
  { id: 'connect4', label: 'Connect 4' },
  { id: 'tictactoe', label: 'Tic-Tac-Toe' },
  { id: 'reaction', label: 'Reaction Duel' },
  { id: 'quiz', label: 'Quiz Battle' },
];

function buildOwnerPanelView(actorId: string): {
  text: string;
  buttons: TelegramInlineButton[][];
} {
  const s = getBotStats();
  const g = getAdminOverviewSnapshot();
  const cfg = getAdminConfigSnapshot();
  const latest = getLatestBackupMeta();
  const isOwner = isOwnerTelegramUser(actorId);
  const baseUrl = getPublicAppUrl();
  const roleBadge = isOwner ? '👑 ᴏᴡɴᴇʀ ᴘᴀɴᴇʟ' : '🛡 ᴀᴅᴍɪɴ ᴘᴀɴᴇʟ';

  const text = [
    `<blockquote>🔐 <b>${roleBadge} • ᴘʟᴀʏᴀʀᴇɴᴀ</b></blockquote>`,
    `<blockquote>• <b>ᴏɴʟɪɴᴇ:</b> ${g.onlinePlayers}  |  <b>ᴜꜱᴇʀꜱ:</b> ${s.users}  |  <b>ɢʀᴏᴜᴘꜱ:</b> ${s.groups}`,
    `• <b>ʀᴏᴏᴍꜱ:</b> ${g.playingRooms} live · ${g.waitingRooms} wait · ${g.finishedRooms} done`,
    `• <b>ᴄʜᴀᴛ:</b> ${cfg.chatEnabled ? 'ON' : 'OFF'}  |  <b>ᴍᴀɪɴᴛ:</b> ${cfg.disabledGames.length}/7  |  <b>ʙᴀɴꜱ:</b> ${g.bannedCount}`,
    `• <b>ᴀᴜᴛᴏᴍᴏᴅ:</b> ${getAutoModConfig().enabled ? 'ON' : 'OFF'}  |  <b>ᴛʀɪɢɢᴇʀꜱ:</b> ${listCustomTriggers().length}`,
    `• <b>ʙᴀᴄᴋᴜᴘ:</b> ${latest ? escapeTelegramHtml(latest.exportedAt.slice(5, 16).replace('T', ' ')) : 'None'}</blockquote>`,
  ].join('\n');

  const buttons: TelegramInlineButton[][] = [
    [
      { text: 'ʙᴀᴄᴋᴜᴘ', callback_data: 'owner:backup' },
      { text: 'ʀᴇꜱᴛᴏʀᴇ', callback_data: 'owner:restore' },
      { text: 'ɢᴀᴍᴇꜱ', callback_data: 'owner:games' },
    ],
    [
      { text: cfg.chatEnabled ? 'ᴄʜᴀᴛ: ᴏɴ' : 'ᴄʜᴀᴛ: ᴏꜰꜰ', callback_data: 'owner:toggle_chat' },
      { text: 'ᴄʟᴇᴀɴ', callback_data: 'owner:clean' },
      { text: 'ᴀᴜʀᴀ', callback_data: 'owner:aura' },
    ],
    [
      { text: 'ꜱᴛᴀᴛꜱ', callback_data: 'owner:stats' },
      { text: 'ʙᴀɴɴᴇʀ', callback_data: 'owner:banner' },
      { text: 'ʀᴇꜰʀᴇꜱʜ', callback_data: 'owner:refresh' },
    ],
    [
      { text: 'ᴛʀɪɢɢᴇʀꜱ', callback_data: 'owner:triggers' },
      { text: 'ʀᴇᴘᴏʀᴛ', callback_data: 'owner:report' },
      { text: 'ʙ-ᴄᴀꜱᴛ', callback_data: 'owner:bcast' },
    ],
  ];

  if (baseUrl && baseUrl.startsWith('https://')) {
    buttons.push([
      { text: '🛡 ᴀᴅᴍɪɴ ᴘᴀɴᴇʟ', web_app: { url: `${baseUrl}?tab=admin` } },
      { text: 'ʙᴀᴄᴋ', callback_data: 'owner:back' },
    ]);
  } else {
    buttons.push([{ text: 'ʙᴀᴄᴋ', callback_data: 'owner:back' }]);
  }

  return { text, buttons };
}

function buildOwnerGamesView(): {
  text: string;
  buttons: TelegramInlineButton[][];
} {
  const cfg = getAdminConfigSnapshot();
  const lines = [
    `<blockquote>🛠 <b>ɢᴀᴍᴇ ᴍᴀɪɴᴛᴇɴᴀɴᴄᴇ</b></blockquote>`,
    `<blockquote>Tap any game to toggle <b>LIVE</b> / <b>MAINT</b>.</blockquote>`,
  ];
  const rows: TelegramInlineButton[][] = [];
  for (const g of PANEL_GAMES) {
    const isMaint = cfg.disabledGames.includes(g.id);
    rows.push([
      {
        text: `${isMaint ? '🟡' : '🟢'} ${g.label.toUpperCase()} — ${isMaint ? 'ᴍᴀɪɴᴛ' : 'ʟɪᴠᴇ'}`,
        callback_data: `owner:maint:${g.id}`,
      },
    ]);
  }
  rows.push([{ text: 'ʙᴀᴄᴋ', callback_data: 'owner:refresh' }]);
  return { text: lines.join('\n'), buttons: rows };
}

function buildMainMenuView(userName: string, isOwnerOrAdmin: boolean): {
  text: string;
  buttons: TelegramInlineButton[][];
} {
  const baseUrl = getPublicAppUrl();
  const text = [
    `<blockquote>🎮 <b>ᴘʟᴀʏᴀʀᴇɴᴀ • ʜɪ ${escapeTelegramHtml(userName)}</b></blockquote>`,
    `<blockquote>• <b>ᴍᴜʟᴛɪᴘʟᴀʏᴇʀ ɢᴀᴍᴇꜱ &amp; ʟɪᴠᴇ ᴠᴏɪᴄᴇ ᴄʜᴀᴛ</b>`,
    `• <b>ᴛᴀᴘ ᴀɴʏ ʙᴜᴛᴛᴏɴ ʙᴇʟᴏᴡ ᴛᴏ ᴘʟᴀʏ</b></blockquote>`,
  ].join('\n');

  if (!baseUrl || !baseUrl.startsWith('https://')) {
    return { text, buttons: [] };
  }

  const makeUrl = (game?: string) => (game ? `${baseUrl}?game=${encodeURIComponent(game)}` : baseUrl);
  const buttons: TelegramInlineButton[][] = [
    [
      { text: 'ʟᴜᴅᴏ', web_app: { url: makeUrl('ludo') } },
      { text: 'ᴄᴀʀʀᴏᴍ', web_app: { url: makeUrl('carrom') } },
      { text: 'ꜱɴᴀᴋᴇꜱ', web_app: { url: makeUrl('snakes') } },
    ],
    [
      { text: 'ᴄᴏɴɴᴇᴄᴛ 4', web_app: { url: makeUrl('connect4') } },
      { text: 'ᴛɪᴄ-ᴛᴀᴄ', web_app: { url: makeUrl('tictactoe') } },
      { text: 'ʀᴇᴀᴄᴛɪᴏɴ', web_app: { url: makeUrl('reaction') } },
    ],
    [
      { text: 'ǫᴜɪᴢ', web_app: { url: makeUrl('quiz') } },
      { text: 'ᴅᴀɪʟʏ', callback_data: 'feat:daily' },
      { text: 'ɪɴᴠɪᴛᴇ', callback_data: 'feat:referral' },
    ],
    [{ text: 'ʟᴏʙʙʏ', web_app: { url: makeUrl() } }],
  ];

  // Hidden & strictly visible ONLY to verified Owner/Admin Telegram IDs
  if (isOwnerOrAdmin) {
    buttons.push([{ text: 'ᴀᴅᴍɪɴ', callback_data: 'owner:refresh' }]);
  }

  return { text, buttons };
}

async function sendReferralInviteCard(
  chatId: number | string,
  userId: string,
  displayName: string,
): Promise<void> {
  const eco = getEconomySnapshot(`TG-${userId}`, displayName);
  const botUsername = await getTelegramBotUsername();
  const link = botUsername
    ? `https://t.me/${botUsername}?start=ref_${userId}`
    : `Send /start ref_${userId}`;
  const shareUrl = botUsername
    ? `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Play Ludo, Carrom & Quiz live with voice chat on PlayArena! Join using my link to claim +75 bonus coins:')}`
    : undefined;

  const text = [
    `<blockquote>🤝 <b>ɪɴᴠɪᴛᴇ &amp; ᴇᴀʀɴ • ᴘʟᴀʏᴀʀᴇɴᴀ</b></blockquote>`,
    `<blockquote>🔗 <b>ʏᴏᴜʀ ʟɪɴᴋ:</b>`,
    `<code>${escapeTelegramHtml(link)}</code>`,
    ``,
    `👥 <b>ɪɴᴠɪᴛᴇꜱ:</b> ${eco.referralsCount}`,
    `💰 <b>ᴄᴏɪɴꜱ:</b> ${eco.coins}`,
    `🏅 <b>ʙᴀᴅɢᴇ:</b> ${escapeTelegramHtml(eco.badge || 'Player')}`,
    `🎁 <b>ʀᴇᴡᴀʀᴅ:</b> You get <b>+120 Coins</b> · Friend gets <b>+75 Coins</b></blockquote>`,
  ].join('\n');

  const buttons: TelegramInlineButton[][] = [];
  if (shareUrl) {
    buttons.push([{ text: 'ꜱʜᴀʀᴇ ʟɪɴᴋ', url: shareUrl }]);
  }
  const baseUrl = getPublicAppUrl();
  if (baseUrl && baseUrl.startsWith('https://')) {
    buttons.push([{ text: 'ʟᴏʙʙʏ', web_app: { url: baseUrl } }]);
  }

  await sendChatMessage(chatId, text, {
    parseMode: 'HTML',
    inlineKeyboard: buttons.length > 0 ? buttons : undefined,
  });
}

function getMenuKeyboard(_lang: BotLang): string[][] {
  return [
    ['🎲 Play Ludo', '🎯 Play Carrom'],
    ['🕹 All Games', '👤 My Profile'],
    ['🌐 Language', '❓ Help'],
  ];
}

function buildGameMiniAppButtons(gameFilter?: string): TelegramInlineButton[][] {
  const baseUrl = getPublicAppUrl();
  if (!baseUrl || !baseUrl.startsWith('https://')) {
    return [];
  }
  const makeUrl = (game?: string) => (game ? `${baseUrl}?game=${encodeURIComponent(game)}` : baseUrl);
  if (gameFilter === 'ludo') {
    return [
      [{ text: '🎲 Play Ludo', web_app: { url: makeUrl('ludo') } }],
      [
        { text: '🎯 Carrom', web_app: { url: makeUrl('carrom') } },
        { text: '🕹 All Games', web_app: { url: makeUrl() } },
      ],
    ];
  }
  if (gameFilter === 'carrom') {
    return [
      [{ text: '🎯 Play Carrom', web_app: { url: makeUrl('carrom') } }],
      [
        { text: '🎲 Ludo', web_app: { url: makeUrl('ludo') } },
        { text: '🕹 All Games', web_app: { url: makeUrl() } },
      ],
    ];
  }
  return [
    [{ text: '🎲 Play Ludo', web_app: { url: makeUrl('ludo') } }],
    [
      { text: '🎯 Carrom', web_app: { url: makeUrl('carrom') } },
      { text: '🐍 Snakes', web_app: { url: makeUrl('snakes') } },
    ],
    [
      { text: '🔴 Connect 4', web_app: { url: makeUrl('connect4') } },
      { text: '❌ Tic-Tac-Toe', web_app: { url: makeUrl('tictactoe') } },
    ],
    [
      { text: '⚡ Reaction', web_app: { url: makeUrl('reaction') } },
      { text: '🧠 Quiz', web_app: { url: makeUrl('quiz') } },
    ],
    [{ text: '🕹 Open Lobby', web_app: { url: makeUrl() } }],
  ];
}

function formatTelegramIdentityBlock(from: Record<string, unknown>, user: BotUserProfile): string[] {
  const usernameRaw = typeof from.username === 'string' ? from.username.replace(/^@/, '').trim() : '';
  const usernameLine = usernameRaw ? `@${usernameRaw}` : 'Not set';
  return [
    `👤 Player: ${user.displayName}`,
    `🔗 Username: ${usernameLine}`,
    `🆔 User ID: ${user.userId}`,
  ];
}

function buildClaimCard(claim: ActiveClaim, lang: BotLang, alreadyActive: boolean): {
  text: string;
  buttons: TelegramInlineButton[][];
} {
  const remaining = formatRemaining(claim.expiresAt - Date.now());
  const attemptsLeft = Math.max(0, claim.maxAttempts - claim.attempts);

  const lines =
    lang === 'hi'
      ? [
          alreadyActive ? 'Aapka ek task already active hai:' : '✅ Task Assign Ho Gaya!',
          '',
          `Task ID: ${claim.taskId}`,
          `Submission: ${claim.submissionId}`,
          `Queue Position: #${claim.queuePosition}`,
          `Reward: ₹${claim.rewardInr}`,
          `Timer: ${remaining}`,
          `Title: ${claim.taskTitle}`,
          `Kaam: ${claim.taskInstructions}`,
          '',
          `Sandbox Check Code: ${claim.otpPreview}`,
          `Attempts left: ${attemptsLeft}/${claim.maxAttempts}`,
          '',
          'Complete karne ke liye yeh 6-digit code seedha reply mein bhejo (ya /verify ' + claim.otpPreview + ').',
          'Note: Kabhi apna real password, Gmail ya personal OTP share mat karo.',
        ]
      : [
          alreadyActive ? 'You already have an active task assigned:' : '✅ Task Assigned!',
          '',
          `Task ID: ${claim.taskId}`,
          `Submission: ${claim.submissionId}`,
          `Queue Position: #${claim.queuePosition}`,
          `Reward: ₹${claim.rewardInr}`,
          `Timer: ${remaining}`,
          `Title: ${claim.taskTitle}`,
          `Instructions: ${claim.taskInstructions}`,
          '',
          `Sandbox Check Code: ${claim.otpPreview}`,
          `Attempts left: ${attemptsLeft}/${claim.maxAttempts}`,
          '',
          `Reply with the 6-digit code to submit (or /verify ${claim.otpPreview}).`,
          'Note: Never share real passwords, emails, or personal OTPs.',
        ];

  return {
    text: lines.join('\n'),
    buttons: [
      [
        { text: '🔄 Refresh Timer', callback_data: 'task:refresh' },
        { text: '✅ Verify Guide', callback_data: 'task:verify_hint' },
      ],
      [{ text: '❌ Cancel Task', callback_data: 'task:cancel' }],
    ],
  };
}

function buildWalletText(user: BotUserProfile): string {
  const w = getUserWalletSummary(user.userId);
  const upiText = user.upiId || (user.lang === 'hi' ? 'Not set' : 'Not set');
  const lines =
    user.lang === 'hi'
      ? [
          '💰 Aapka TaskDesk Wallet',
          '',
          `Approved Balance: ₹${w.approvedBalance}`,
          `Pending Review: ₹${w.pendingReview} (${w.pendingCount} task)`,
          `Total Withdrawn: ₹${w.totalWithdrawn}`,
          `Saved UPI ID: ${upiText}`,
          '',
          'UPI save karne ke liye: /upi yourname@okaxis',
          'Withdrawal request (min ₹10): /withdraw 10',
        ]
      : [
          '💰 Your TaskDesk Wallet',
          '',
          `Approved Balance: ₹${w.approvedBalance}`,
          `Pending Review: ₹${w.pendingReview} (${w.pendingCount} task)`,
          `Total Withdrawn: ₹${w.totalWithdrawn}`,
          `Saved UPI ID: ${upiText}`,
          '',
          'Save UPI ID: /upi yourname@okaxis',
          'Request payout (min ₹10): /withdraw 10',
        ];

  if (w.recentLedger.length > 0) {
    lines.push('', 'Recent Ledger:');
    for (const entry of w.recentLedger.slice(0, 4)) {
      const sign = entry.type === 'withdrawal_hold' || entry.type === 'withdrawal_paid' ? '-' : '+';
      lines.push(`${sign}₹${entry.amountInr} · ${entry.reference} (${entry.note})`);
    }
  }
  return lines.join('\n');
}

function normalizeButtonCommand(rawText: string): string {
  const t = rawText.trim().toLowerCase();
  if (t.includes('play ludo')) return '/ludo';
  if (t.includes('play carrom')) return '/carrom';
  if (t.includes('all games')) return '/games';
  if (t.includes('my profile') || t === '👤 profile' || t === 'profile') return '/profile';
  if (t.includes('claim task')) return '/claim';
  if (t === '⏱ status' || t === 'status') return '/status';
  if (t === '💰 wallet' || t === 'wallet') return '/wallet';
  if (t === '🌐 language' || t === 'language') return '/lang';
  if (t === '❓ help' || t === 'help') return '/help';
  return rawText.trim();
}

async function handleCallbackQuery(
  query: Record<string, unknown>,
  ctx: TelegramUpdateContext,
): Promise<void> {
  const queryId = typeof query.id === 'string' ? query.id : '';
  const data = typeof query.data === 'string' ? query.data.trim() : '';
  const from = (query.from || {}) as Record<string, unknown>;
  const message = (query.message || {}) as Record<string, unknown>;
  const chat = (message.chat || {}) as Record<string, unknown>;

  const fromId = from.id;
  const chatId = chat.id;
  const messageId = typeof message.message_id === 'number' ? message.message_id : undefined;

  if (
    fromId === undefined ||
    chatId === undefined ||
    !/^\d+$/.test(String(fromId)) ||
    !/^-?\d+$/.test(String(chatId))
  ) {
    await answerCallbackQuery(queryId);
    return;
  }

  const displayName = [from.first_name, from.last_name].filter((v) => typeof v === 'string').join(' ').trim();
  const user = getOrCreateBotUser(String(fromId), String(chatId), displayName || undefined);

  if (data === 'task:refresh') {
    const active = getActiveClaim(user.userId);
    if (!active) {
      await answerCallbackQuery(queryId, user.lang === 'hi' ? 'Koi active task nahi hai.' : 'No active task.');
      if (messageId) {
        await editChatMessage(
          chatId as number,
          messageId,
          user.lang === 'hi'
            ? '⏱ Koi active task nahi hai (ya timer expire ho gaya). Naya task lene ke liye Claim Task dabao.'
            : '⏱ No active task (or timer expired). Tap Claim Task to get a new task.',
        );
      }
      return;
    }
    const card = buildClaimCard(active, user.lang, true);
    await answerCallbackQuery(
      queryId,
      `Timer: ${formatRemaining(active.expiresAt - Date.now())}`,
    );
    if (messageId) {
      await editChatMessage(chatId as number, messageId, card.text, card.buttons);
    }
    return;
  }

  if (data === 'task:verify_hint') {
    const active = getActiveClaim(user.userId);
    if (!active) {
      await answerCallbackQuery(queryId, user.lang === 'hi' ? 'Pehle Claim Task dabao.' : 'Claim a task first.');
      return;
    }
    await answerCallbackQuery(
      queryId,
      user.lang === 'hi'
        ? `6-digit code ${active.otpPreview} seedha message mein bhejo.`
        : `Reply with the 6-digit code ${active.otpPreview}.`,
    );
    return;
  }

  if (data === 'task:cancel') {
    const ok = cancelActiveClaim(user.userId);
    await answerCallbackQuery(
      queryId,
      ok
        ? user.lang === 'hi'
          ? 'Task cancel ho gaya.'
          : 'Task cancelled.'
        : user.lang === 'hi'
          ? 'Koi active task nahi tha.'
          : 'No active task found.',
    );
    if (messageId) {
      await editChatMessage(
        chatId as number,
        messageId,
        user.lang === 'hi'
          ? 'Task cancel kar diya gaya. Naya task lene ke liye Claim Task dabao.'
          : 'Task cancelled. Tap Claim Task whenever you are ready for another task.',
      );
    }
    return;
  }

  if (data.startsWith('review:approve:') || data.startsWith('review:reject:')) {
    if (!isAuthorizedTelegramAdmin(String(fromId), String(chatId))) {
      await answerCallbackQuery(queryId, 'Admin group access required.');
      return;
    }
    const parts = data.split(':');
    const decision = parts[1] === 'approve' ? 'approved' : 'rejected';
    const subId = parts[2] || '';
    const outcome = reviewSubmission(subId, decision);
    if (!outcome.ok || !outcome.submission) {
      await answerCallbackQuery(queryId, outcome.error || 'Could not update submission.');
      return;
    }
    const sub = outcome.submission;
    await answerCallbackQuery(queryId, `${sub.id} ${decision}`);
    if (messageId) {
      await editChatMessage(
        chatId as number,
        messageId,
        `${decision === 'approved' ? '✅ APPROVED' : '❌ REJECTED'} — ${sub.id}\nTask: ${sub.taskId} (${sub.taskTitle})\nMember: ${sub.userName}\nReward: ₹${sub.rewardInr}`,
      );
    }
    await sendChatMessage(
      sub.chatId,
      decision === 'approved'
        ? `🎉 Approved: ${sub.id} (+₹${sub.rewardInr}). Check /wallet`
        : `❌ Rejected: ${sub.id}. Tap Claim Task to retry.`,
    );
    return;
  }

  if (data.startsWith('owner:')) {
    const uidStr = String(fromId);
    if (!isAdminOrOwnerTelegramUser(uidStr)) {
      await answerCallbackQuery(queryId, 'Access denied.');
      return;
    }
    const actorLabel = typeof from.username === 'string' && from.username
      ? `@${from.username}`
      : `TG-${uidStr}`;
    const chatTitle = typeof chat.title === 'string' ? chat.title : `Chat ${String(chatId)}`;

    if (data === 'owner:refresh') {
      const view = buildOwnerPanelView(uidStr);
      await answerCallbackQuery(queryId, 'Panel updated');
      if (messageId) {
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:back') {
      const mainView = buildMainMenuView(displayName || 'Boss', true);
      await answerCallbackQuery(queryId, 'Back');
      if (messageId && mainView.buttons.length > 0) {
        await editChatMessage(chatId as number, messageId, mainView.text, mainView.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:stats') {
      const s = getBotStats();
      const g = getAdminOverviewSnapshot();
      const text = [
        `<blockquote>📊 <b>ʟɪᴠᴇ ꜱᴛᴀᴛꜱ</b></blockquote>`,
        `<blockquote>• Online: <b>${g.onlinePlayers}</b> | Registered: <b>${g.registeredPlayers}</b>`,
        `• Bot Users: <b>${s.users}</b> | Groups: <b>${s.groups}</b>`,
        `• Playing: <b>${g.playingRooms}</b> | Waiting: <b>${g.waitingRooms}</b> | Done: <b>${g.finishedRooms}</b>`,
        `• Leaderboard: <b>${g.leaderboardCount}</b> | Banned: <b>${g.bannedCount}</b></blockquote>`,
      ].join('\n');
      await answerCallbackQuery(queryId, 'Live stats');
      if (messageId) {
        await editChatMessage(
          chatId as number,
          messageId,
          text,
          [
            [
              { text: 'ʀᴇꜰʀᴇꜱʜ', callback_data: 'owner:stats' },
              { text: 'ʙᴀᴄᴋ', callback_data: 'owner:refresh' },
            ],
          ],
          'HTML',
        );
      }
      return;
    }

    if (data === 'owner:banner') {
      const cfg = getAdminConfigSnapshot();
      const text = [
        `<blockquote>📢 <b>ʟɪᴠᴇ ʙᴀɴɴᴇʀ</b></blockquote>`,
        `<blockquote>Current: <b>${cfg.announcement ? escapeTelegramHtml(cfg.announcement) : 'None'}</b>`,
        `Set: <code>/announce Your text</code>`,
        `Clear: <code>/announce off</code></blockquote>`,
      ].join('\n');
      await answerCallbackQuery(queryId, 'Banner control');
      if (messageId) {
        await editChatMessage(
          chatId as number,
          messageId,
          text,
          [
            [
              { text: 'ᴄʟᴇᴀʀ ʙᴀɴɴᴇʀ', callback_data: 'owner:clear_banner' },
              { text: 'ʙᴀᴄᴋ', callback_data: 'owner:refresh' },
            ],
          ],
          'HTML',
        );
      }
      return;
    }

    if (data === 'owner:clear_banner') {
      adminUpdateConfig({ announcement: null }, actorLabel);
      await answerCallbackQuery(queryId, 'Banner cleared');
      const view = buildOwnerPanelView(uidStr);
      if (messageId) {
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:games') {
      const view = buildOwnerGamesView();
      await answerCallbackQuery(queryId, 'Games maintenance');
      if (messageId) {
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data.startsWith('owner:maint:')) {
      const gameId = data.slice('owner:maint:'.length) as GameId;
      const valid = new Set<GameId>(['ludo', 'carrom', 'snakes', 'connect4', 'tictactoe', 'reaction', 'quiz']);
      if (!valid.has(gameId)) {
        await answerCallbackQuery(queryId, 'Unknown game');
        return;
      }
      const cfg = getAdminConfigSnapshot();
      const nextDisabled = !cfg.disabledGames.includes(gameId);
      adminUpdateConfig({ toggleGame: { game: gameId, disabled: nextDisabled } }, actorLabel);
      await answerCallbackQuery(queryId, `${gameId.toUpperCase()}: ${nextDisabled ? 'MAINT' : 'LIVE'}`);
      const view = buildOwnerGamesView();
      if (messageId) {
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:toggle_chat') {
      const cfg = getAdminConfigSnapshot();
      adminUpdateConfig({ chatEnabled: !cfg.chatEnabled }, actorLabel);
      await answerCallbackQuery(queryId, `Chat ${!cfg.chatEnabled ? 'ON' : 'OFF'}`);
      const view = buildOwnerPanelView(uidStr);
      if (messageId) {
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:clean') {
      const removed = adminCleanFinishedRooms(actorLabel);
      await answerCallbackQuery(queryId, `Cleaned ${removed} rooms`);
      const view = buildOwnerPanelView(uidStr);
      if (messageId) {
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:backup') {
      await answerCallbackQuery(queryId, 'Sending backup...');
      const res = await runTelegramBackupNow(actorLabel, { pin: true, source: 'telegram_cmd' });
      if (!res.ok || !res.entry) {
        await sendChatMessage(chatId as number, `❌ Backup failed: ${res.error || 'Error'}`);
      } else {
        await sendChatMessage(chatId as number, `✅ Backup pinned: ${res.entry.filename}`);
      }
      if (messageId) {
        const view = buildOwnerPanelView(uidStr);
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:restore') {
      await answerCallbackQuery(queryId, 'Restoring backup...');
      const res = await restoreFromTelegramFileId(undefined, actorLabel);
      if (!res.ok) {
        await sendChatMessage(chatId as number, `❌ Restore failed: ${res.error}`);
      } else {
        const rc = res.restoredCounts;
        await sendChatMessage(chatId as number, `✅ Restored: ${rc.players ?? 0} players · ${rc.botUsers ?? 0} users`);
      }
      if (messageId) {
        const view = buildOwnerPanelView(uidStr);
        await editChatMessage(chatId as number, messageId, view.text, view.buttons, 'HTML');
      }
      return;
    }

    if (data === 'owner:aura') {
      await answerCallbackQuery(queryId, 'Aura launched');
      await sendAnimatedAuraWelcome(String(chatId), chatTitle, from);
      return;
    }

    if (data === 'owner:triggers') {
      const list = listCustomTriggers();
      const am = getAutoModConfig();
      const lines = [
        `<blockquote>⚡ <b>ᴛʀɪɢɢᴇʀꜱ &amp; ᴀᴜᴛᴏ-ᴍᴏᴅ</b></blockquote>`,
        `<blockquote>• Auto-Mod: <b>${am.enabled ? 'ON' : 'OFF'}</b> (<code>/automod on|off</code>)`,
        `• Add: <code>/addtrigger hi | Hello!</code>`,
        `• Delete: <code>/deltrigger hi</code>`,
        list.length > 0
          ? list.slice(0, 10).map((t) => `• <b>${escapeTelegramHtml(t.keyword)}</b> → ${escapeTelegramHtml(t.reply.slice(0, 40))}`).join('\n')
          : '• No custom triggers yet.</blockquote>',
      ];
      if (list.length > 0) lines[lines.length - 1] += '</blockquote>';
      await answerCallbackQuery(queryId, 'Triggers');
      if (messageId) {
        await editChatMessage(
          chatId as number,
          messageId,
          lines.join('\n'),
          [[{ text: 'ʙᴀᴄᴋ', callback_data: 'owner:refresh' }]],
          'HTML',
        );
      }
      return;
    }

    if (data === 'owner:bcast') {
      const count = listBotUserChatIds().length;
      const text = [
        `<blockquote>📣 <b>ʙʀᴏᴀᴅᴄᴀꜱᴛ</b></blockquote>`,
        `<blockquote>Reachable users: <b>${count}</b>`,
        `Usage: <code>/broadcast Your message</code></blockquote>`,
      ].join('\n');
      await answerCallbackQuery(queryId, 'Broadcast guide');
      if (messageId) {
        await editChatMessage(
          chatId as number,
          messageId,
          text,
          [[{ text: 'ʙᴀᴄᴋ', callback_data: 'owner:refresh' }]],
          'HTML',
        );
      }
      return;
    }

    if (data === 'owner:report') {
      const s = getBotStats();
      const g = getAdminOverviewSnapshot();
      const reportHtml = [
        `<blockquote>📈 <b>ᴅᴀɪʟʏ ʀᴇᴘᴏʀᴛ • ᴘʟᴀʏᴀʀᴇɴᴀ</b></blockquote>`,
        `<blockquote>• Online: <b>${g.onlinePlayers}</b> | Registered: <b>${g.registeredPlayers}</b>`,
        `• Bot Users: <b>${s.users}</b> | Groups: <b>${s.groups}</b>`,
        `• Active Rooms: <b>${g.playingRooms + g.waitingRooms}</b> | Done: <b>${g.finishedRooms}</b>`,
        `• Time: ${formatLogTimestamp()}</blockquote>`,
      ].join('\n');
      await sendGroupMessage(reportHtml, { parseMode: 'HTML' });
      await answerCallbackQuery(queryId, 'Report sent to logs group');
      return;
    }

    await answerCallbackQuery(queryId);
    return;
  }

  if (data === 'feat:daily') {
    const res = claimDailyBonus(`TG-${user.userId}`, user.displayName);
    await answerCallbackQuery(
      queryId,
      res.ok ? `+${res.rewardCoins} coins (Day ${res.streak})` : res.error || 'Already claimed today.',
    );
    await sendChatMessage(
      chatId as number,
      res.ok
        ? `🎁 Daily Bonus!\n+${res.rewardCoins} Coins · +${res.rewardXp} XP\nStreak: Day ${res.streak}\nBalance: ${res.economy.coins} coins`
        : `⏳ ${res.error || 'Already claimed today.'}\nBalance: ${res.economy.coins} coins`,
      { inlineKeyboard: [[{ text: 'ʟᴏʙʙʏ', web_app: { url: getPublicAppUrl() || 'https://jgcyv.onrender.com' } }]] },
    );
    return;
  }

  if (data === 'feat:referral') {
    await answerCallbackQuery(queryId, 'Your invite link');
    await sendReferralInviteCard(chatId as number, user.userId, user.displayName);
    return;
  }

  await answerCallbackQuery(queryId);
}

async function handleVerifySubmission(user: BotUserProfile, code: string): Promise<void> {
  const result = submitOtpVerification(user, code);
  if (!result.ok) {
    if (result.status === 'no_active') {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? 'Abhi koi active task nahi hai. Pehle "Claim Task" dabao.'
          : 'You do not have an active task. Tap "Claim Task" first.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    } else if (result.status === 'expired') {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? '⏰ Timer expire ho gaya tha. Naya task lene ke liye "Claim Task" dabao.'
          : '⏰ That task expired. Tap "Claim Task" to retry.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    } else if (result.status === 'too_many_attempts') {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? 'Bahut zyada galat attempts. Task cancel kar diya gaya — "Claim Task" se naya task lo.'
          : 'Too many invalid attempts. Task cancelled — tap "Claim Task" for a new task.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    } else {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? `Galat code. Attempts bache: ${result.attemptsLeft ?? 0}. Sahi 6-digit sandbox code bhejo.`
          : `Invalid code. Attempts left: ${result.attemptsLeft ?? 0}. Enter the 6-digit sandbox code.`,
      );
    }
    return;
  }

  const sub = result.submission!;
  await sendChatMessage(
    user.chatId,
    user.lang === 'hi'
      ? [
          '✅ Task Submit Ho Gaya!',
          `Submission: ${sub.id}`,
          `Task: ${sub.taskId} — ${sub.taskTitle}`,
          `Status: Pending Review (Admin approval ke baad ₹${sub.rewardInr} wallet mein credit honge)`,
          '',
          'Status dekhne ke liye "Status" ya /status dabao.',
        ].join('\n')
      : [
          '✅ Task Submitted!',
          `Submission: ${sub.id}`,
          `Task: ${sub.taskId} — ${sub.taskTitle}`,
          `Status: Pending Review (₹${sub.rewardInr} will be credited upon approval)`,
          '',
          'Tap "Status" or send /status to track review.',
        ].join('\n'),
    { replyKeyboard: getMenuKeyboard(user.lang) },
  );

  // Notify configured private admin backup group with inline Approve / Reject buttons
  await sendGroupMessage(
    [
      '📥 New Task Submission',
      `Submission: ${sub.id}`,
      `Task: ${sub.taskId} — ${sub.taskTitle}`,
      `Member: ${sub.userName} (ID: ${sub.userId})`,
      `Reward: ₹${sub.rewardInr}`,
    ].join('\n'),
    {
      inlineKeyboard: [
        [
          { text: `✅ Approve ₹${sub.rewardInr}`, callback_data: `review:approve:${sub.id}` },
          { text: '❌ Reject', callback_data: `review:reject:${sub.id}` },
        ],
      ],
    },
  );
}

export async function handleTelegramWebhookUpdate(
  body: Record<string, unknown>,
  ctx: TelegramUpdateContext,
): Promise<void> {
  if (body.callback_query && typeof body.callback_query === 'object') {
    await handleCallbackQuery(body.callback_query as Record<string, unknown>, ctx);
    return;
  }

  // Bot added / removed from group (most reliable Telegram event)
  if (body.my_chat_member && typeof body.my_chat_member === 'object') {
    await handleBotMembershipChange(body.my_chat_member as Record<string, unknown>);
    return;
  }

  // Owner / Admin entered group (chat_member update)
  if (body.chat_member && typeof body.chat_member === 'object') {
    await handleChatMemberJoin(body.chat_member as Record<string, unknown>);
    return;
  }

  const message = body.message as Record<string, unknown> | undefined;
  const rawText = typeof message?.text === 'string' ? message.text.trim() : '';
  const from = (message?.from || {}) as Record<string, unknown>;
  const chat = (message?.chat || {}) as Record<string, unknown>;

  const fromId = from.id;
  const chatId = chat.id;
  const chatType = typeof chat.type === 'string' ? chat.type : '';
  const chatTitle = typeof chat.title === 'string' ? chat.title : `Group ${String(chatId)}`;
  const chatUsername = typeof chat.username === 'string' ? chat.username : undefined;

  if (
    fromId === undefined ||
    chatId === undefined ||
    !/^-?\d+$/.test(String(chatId)) ||
    !/^\d+$/.test(String(fromId))
  ) {
    return;
  }

  const botId = getTelegramBotId();

  // Fallback service message: members joining a group (handles bot added OR Owner/Admin entering)
  if (Array.isArray(message?.new_chat_members) && (chatType === 'group' || chatType === 'supergroup')) {
    for (const rawMember of message.new_chat_members as Array<Record<string, unknown>>) {
      const mId = rawMember?.id !== undefined ? String(rawMember.id) : '';
      if (!mId) continue;
      if (botId && mId === botId) {
        if (shouldProcessOnce(`bot_add:${String(chatId)}`)) {
          const { totalGroups } = recordBotGroupAdded({
            chatId: String(chatId),
            title: chatTitle,
            username: chatUsername,
            addedByName: getFullName(from),
            addedById: String(fromId),
          });
          await sendGroupMessage(
            buildGroupEventLogHtml({
              kind: 'added',
              chatTitle,
              chatId: String(chatId),
              chatUsername,
              actor: from,
              totalGroups,
            }),
            { parseMode: 'HTML' },
          );
        }
      } else if (!rawMember.is_bot && isAdminOrOwnerTelegramUser(mId)) {
        if (shouldProcessOnce(`aura:${String(chatId)}:${mId}`)) {
          await sendAnimatedAuraWelcome(String(chatId), chatTitle, rawMember);
        }
      }
    }
  }

  // Fallback service message: bot removed from a group
  const leftMember = message?.left_chat_member as Record<string, unknown> | undefined;
  if (leftMember && (chatType === 'group' || chatType === 'supergroup')) {
    const leftId = leftMember.id !== undefined ? String(leftMember.id) : '';
    if (botId && leftId === botId && shouldProcessOnce(`bot_rem:${String(chatId)}`)) {
      const { totalGroups } = recordBotGroupRemoved(String(chatId));
      await sendGroupMessage(
        buildGroupEventLogHtml({
          kind: 'removed',
          chatTitle,
          chatId: String(chatId),
          chatUsername,
          actor: from,
          totalGroups,
        }),
        { parseMode: 'HTML' },
      );
    }
  }

  // Track any .json backup document uploaded inside the authorized private backup group
  const doc = message?.document as Record<string, unknown> | undefined;
  if (doc && isAuthorizedTelegramAdmin(String(fromId), String(chatId))) {
    const fileId = typeof doc.file_id === 'string' ? doc.file_id : '';
    const fileName = typeof doc.file_name === 'string' ? doc.file_name : 'backup.json';
    const fileSize = typeof doc.file_size === 'number' ? doc.file_size : undefined;
    const msgId = typeof message?.message_id === 'number' ? message.message_id : undefined;
    if (fileId && fileName.toLowerCase().endsWith('.json')) {
      recordIncomingGroupBackupFile(fileId, fileName, msgId, fileSize);
      await sendGroupMessage(
        `📦 Backup file indexed for crash recovery:\n${fileName}\nReply /restore to this message anytime to restore it.`,
      );
    }
    if (!rawText) return;
  }

  if (!rawText) {
    return;
  }

  const displayName = [from.first_name, from.last_name].filter((v) => typeof v === 'string').join(' ').trim();
  const { user, isNew, totalUsers } = registerBotUser(String(fromId), String(chatId), displayName || undefined);
  if (isNew && from.is_bot !== true) {
    if (shouldProcessOnce(`new_user:${String(fromId)}`, 60_000)) {
      await sendGroupMessage(buildNewUserLogHtml(from, totalUsers), { parseMode: 'HTML' });
    }
  }
  const normalized = normalizeButtonCommand(rawText);

  // Allow replying directly with the 6-digit sandbox code when a task is active
  if (!normalized.startsWith('/') && /^\d{6}$/.test(normalized.replace(/\s+/g, ''))) {
    if (getActiveClaim(user.userId)) {
      await handleVerifySubmission(user, normalized);
      return;
    }
  }

  if (!normalized.startsWith('/')) {
    // Lightweight group Auto-Mod & custom triggers (zero DB load)
    if (chatType === 'group' || chatType === 'supergroup') {
      const am = getAutoModConfig();
      const isGroupAdmin = isAdminOrOwnerTelegramUser(String(fromId));
      if (am.enabled && am.blockLinks && !isGroupAdmin && /(https?:\/\/|t\.me\/|bit\.ly\/)/i.test(rawText)) {
        if (shouldProcessOnce(`automod_warn:${chatId}:${fromId}`, 30_000)) {
          await sendChatMessage(
            chatId as number,
            `⚠️ ${user.displayName}, links are restricted in this group.`,
          );
        }
        return;
      }
      const trigger = matchCustomTrigger(rawText);
      if (trigger && shouldProcessOnce(`trig:${chatId}:${trigger.keyword}`, 5_000)) {
        await sendChatMessage(chatId as number, trigger.reply);
        return;
      }

      // Built-in group game keyword detector (e.g. "ludo play", "play ludo", "carrom", "quiz battle")
      const lower = rawText.toLowerCase();
      const matchedGame: { id: GameId; label: string; emoji: string } | null =
        /\b(ludo)\b/.test(lower)
          ? { id: 'ludo', label: 'Ludo Classic', emoji: '🎲' }
          : /\b(carrom)\b/.test(lower)
            ? { id: 'carrom', label: 'Carrom Board', emoji: '🎯' }
            : /\b(snakes?|ladders?)\b/.test(lower)
              ? { id: 'snakes', label: 'Snakes & Ladders', emoji: '🐍' }
              : /\b(connect\s*4|c4)\b/.test(lower)
                ? { id: 'connect4', label: 'Connect 4', emoji: '🔴' }
                : /\b(tic\s*tac|tictactoe|xo)\b/.test(lower)
                  ? { id: 'tictactoe', label: 'Tic-Tac-Toe', emoji: '❌' }
                  : /\b(reaction|reflex)\b/.test(lower)
                    ? { id: 'reaction', label: 'Reaction Duel', emoji: '⚡' }
                    : /\b(quiz|trivia)\b/.test(lower)
                      ? { id: 'quiz', label: 'Quiz Battle', emoji: '🧠' }
                      : null;

      if (matchedGame && shouldProcessOnce(`grp_game:${chatId}:${matchedGame.id}`, 8_000)) {
        const botUsername = await getTelegramBotUsername();
        const baseUrl = getPublicAppUrl();
        const launchUrl = botUsername
          ? `https://t.me/${botUsername}?start=game_${matchedGame.id}`
          : baseUrl && baseUrl.startsWith('https://')
            ? `${baseUrl}?game=${matchedGame.id}`
            : '';
        await sendChatMessage(
          chatId as number,
          [
            `<blockquote>${matchedGame.emoji} <b>${matchedGame.label.toUpperCase()}</b></blockquote>`,
            `<blockquote><b>${escapeTelegramHtml(user.displayName)}</b> wants to play <b>${matchedGame.label}</b>! Tap below to join live.</blockquote>`,
          ].join('\n'),
          {
            parseMode: 'HTML',
            inlineKeyboard: launchUrl
              ? [[{ text: `${matchedGame.emoji} ᴘʟᴀʏ ${matchedGame.label.toUpperCase()}`, url: launchUrl }]]
              : undefined,
          },
        );
        return;
      }
    }
    if (chatType === 'private') {
      await sendChatMessage(
        chatId as number,
        'Use the menu below or send /play.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    }
    return;
  }

  const firstSpace = normalized.indexOf(' ');
  const cmdPart = firstSpace === -1 ? normalized : normalized.slice(0, firstSpace);
  const args = firstSpace === -1 ? '' : normalized.slice(firstSpace + 1).trim();
  const cmd = cmdPart.split('@')[0].toLowerCase();
  const isAdminInGroup = isAuthorizedTelegramAdmin(String(fromId), String(chatId));
  const isOwnerOrAdmin = isAdminOrOwnerTelegramUser(String(fromId));

  // Hidden & strictly secured Owner/Admin Panel (never leaks env var names)
  if (cmd === '/owner' || cmd === '/admin' || cmd === '/panel') {
    if (!isOwnerOrAdmin) {
      if (chatType === 'private') {
        await sendChatMessage(chatId as number, '🔒 Access denied.');
      }
      return;
    }
    const view = buildOwnerPanelView(String(fromId));
    await sendChatMessage(chatId as number, view.text, {
      inlineKeyboard: view.buttons,
      parseMode: 'HTML',
    });
    return;
  }

  const directGameCmds = new Map<string, { id: string; label: string }>([
    ['/ludo', { id: 'ludo', label: 'Ludo Classic' }],
    ['/carrom', { id: 'carrom', label: 'Carrom Board' }],
    ['/snakes', { id: 'snakes', label: 'Snakes & Ladders' }],
    ['/connect4', { id: 'connect4', label: 'Connect 4' }],
    ['/tictactoe', { id: 'tictactoe', label: 'Tic-Tac-Toe' }],
    ['/reaction', { id: 'reaction', label: 'Reaction Duel' }],
    ['/quiz', { id: 'quiz', label: 'Quiz Battle' }],
  ]);

  if (directGameCmds.has(cmd)) {
    const info = directGameCmds.get(cmd)!;
    const baseUrl = getPublicAppUrl();
    if (chatType === 'group' || chatType === 'supergroup') {
      // Telegram forbids web_app buttons inside groups — use a deep-link url button instead
      const botUsername = await getTelegramBotUsername();
      const launchUrl = botUsername
        ? `https://t.me/${botUsername}?start=game_${info.id}`
        : baseUrl && baseUrl.startsWith('https://')
          ? `${baseUrl}?game=${info.id}`
          : '';
      await sendChatMessage(
        chatId as number,
        [
          `<blockquote>🎮 <b>${info.label.toUpperCase()}</b></blockquote>`,
          `<blockquote>Tap below to launch <b>${info.label}</b> with live voice chat!</blockquote>`,
        ].join('\n'),
        {
          parseMode: 'HTML',
          inlineKeyboard: launchUrl
            ? [[{ text: `ᴘʟᴀʏ ${info.label.toUpperCase()}`, url: launchUrl }]]
            : undefined,
        },
      );
      return;
    }

    const buttons = buildGameMiniAppButtons(info.id === 'ludo' || info.id === 'carrom' ? info.id : undefined);
    if (buttons.length > 0) {
      await sendChatMessage(
        chatId as number,
        [
          `🎮 ${info.label}`,
          'Tap below to play inside Telegram.',
        ].join('\n'),
        { inlineKeyboard: buttons },
      );
    } else {
      await sendChatMessage(
        chatId as number,
        baseUrl
          ? `Game link requires HTTPS. Current APP_URL: ${baseUrl}`
          : 'Mini App link not configured yet. Set APP_URL=https://jgcyv.onrender.com in your Render Environment Variables.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    }
    return;
  }

  if (cmd === '/start' || cmd === '/help' || cmd === '/play' || cmd === '/games') {
    if (cmd === '/start' && /^game_(ludo|carrom|snakes|connect4|tictactoe|reaction|quiz)$/i.test(args)) {
      const targetGame = args.slice(5).toLowerCase();
      const baseUrl = getPublicAppUrl();
      if (baseUrl && baseUrl.startsWith('https://')) {
        await sendChatMessage(
          chatId as number,
          [
            `<blockquote>🎮 <b>ʟᴀᴜɴᴄʜ ${targetGame.toUpperCase()}</b></blockquote>`,
            `<blockquote>Tap below to play <b>${targetGame.toUpperCase()}</b> live inside Telegram!</blockquote>`,
          ].join('\n'),
          {
            parseMode: 'HTML',
            inlineKeyboard: [
              [{ text: `ᴘʟᴀʏ ${targetGame.toUpperCase()}`, web_app: { url: `${baseUrl}?game=${targetGame}` } }],
              [{ text: 'ᴀʟʟ ɢᴀᴍᴇꜱ', web_app: { url: baseUrl } }],
            ],
          },
        );
        return;
      }
    }
    if (cmd === '/start' && /^ref_\d+$/i.test(args)) {
      const refRes = recordReferral(`TG-${String(fromId)}`, args, user.displayName);
      if (refRes.ok && refRes.referrerChatId) {
        const refName = refRes.referrerEconomy?.name || 'your friend';
        const botUsername = await getTelegramBotUsername();
        const myLink = botUsername ? `https://t.me/${botUsername}?start=ref_${String(fromId)}` : '';

        // 1) Message to the NEW USER who joined via the referral link
        const newUserButtons: TelegramInlineButton[][] = myLink
          ? [
              [
                {
                  text: 'ꜱʜᴀʀᴇ ᴍʏ ʟɪɴᴋ',
                  url: `https://t.me/share/url?url=${encodeURIComponent(myLink)}&text=${encodeURIComponent('Play live games with voice chat on PlayArena! Join using my link for +75 bonus coins:')}`,
                },
              ],
            ]
          : [];
        await sendChatMessage(
          chatId as number,
          [
            `<blockquote>🎉 <b>ᴡᴇʟᴄᴏᴍᴇ • ʀᴇꜰᴇʀʀᴀʟ ʙᴏɴᴜꜱ</b></blockquote>`,
            `<blockquote>✅ You joined via <b>${escapeTelegramHtml(refName)}</b>'s referral link!`,
            `💰 <b>Bonus Unlocked:</b> +75 Coins`,
            `🪙 <b>Your Balance:</b> ${refRes.newUserEconomy?.coins ?? 175} Coins`,
            `🤝 Invite friends with /referral to earn <b>+120 Coins</b> each!</blockquote>`,
          ].join('\n'),
          {
            parseMode: 'HTML',
            inlineKeyboard: newUserButtons.length > 0 ? newUserButtons : undefined,
          },
        );

        // 2) Message to the REFERRER whose link was used
        const joinedUsername = formatUsernameText(from.username);
        const refLink = botUsername ? `https://t.me/${botUsername}?start=ref_${refRes.referrerChatId}` : '';
        const refButtons: TelegramInlineButton[][] = refLink
          ? [
              [
                {
                  text: 'ɪɴᴠɪᴛᴇ ᴍᴏʀᴇ',
                  url: `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent('Play live games with voice chat on PlayArena! Join using my link for +75 bonus coins:')}`,
                },
              ],
            ]
          : [];
        await sendChatMessage(
          refRes.referrerChatId,
          [
            `<blockquote>🎊 <b>ɴᴇᴡ ʀᴇꜰᴇʀʀᴀʟ ᴊᴏɪɴᴇᴅ!</b></blockquote>`,
            `<blockquote>👤 <b>${formatUserLinkHtml(from, user.displayName)}</b> (${joinedUsername}) just joined using your link!`,
            `💰 <b>Reward Earned:</b> +120 Coins · +60 XP`,
            `👥 <b>Total Invites:</b> ${refRes.referrerEconomy?.referralsCount ?? 1}`,
            `🪙 <b>Your Balance:</b> ${refRes.referrerEconomy?.coins ?? 0} Coins`,
            `🏅 <b>Badge:</b> ${escapeTelegramHtml(refRes.referrerEconomy?.badge || 'Player')}</blockquote>`,
          ].join('\n'),
          {
            parseMode: 'HTML',
            inlineKeyboard: refButtons.length > 0 ? refButtons : undefined,
          },
        );
      }
    }
    if (isAdminInGroup) {
      await sendGroupMessage(
        [
          '🛡 PlayArena Database & Admin Group Commands:',
          '/owner — Open interactive Owner Panel',
          '/backup · /restore · /stats · /report · /testaura',
          '/announce <msg|off> — Live app banner',
          '/broadcast <msg> — Send to all bot users',
          '/maintenance <game> <on|off> — Toggle any game',
          '/addtrigger word | reply · /deltrigger word · /triggers',
          '/automod on|off — Group link guard',
          '/ban <id> · /unban <id> · /closerooms',
        ].join('\n'),
      );
      return;
    }

    const mainView = buildMainMenuView(user.displayName, isOwnerOrAdmin);
    if (mainView.buttons.length > 0) {
      await sendChatMessage(chatId as number, mainView.text, {
        inlineKeyboard: mainView.buttons,
        parseMode: 'HTML',
      });
    } else {
      await sendChatMessage(
        chatId as number,
        `🎮 PlayArena — Hi, ${user.displayName}!`,
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    }
    return;
  }

  if (cmd === '/daily') {
    const res = claimDailyBonus(`TG-${user.userId}`, user.displayName);
    await sendChatMessage(
      chatId as number,
      res.ok
        ? `🎁 Daily Bonus Claimed!\n+${res.rewardCoins} Coins · +${res.rewardXp} XP\nStreak: Day ${res.streak}\nCoins: ${res.economy.coins}`
        : `⏳ ${res.error || 'Already claimed today.'}\nCoins: ${res.economy.coins}`,
      { replyKeyboard: getMenuKeyboard(user.lang) },
    );
    return;
  }

  if (cmd === '/referral' || cmd === '/invite') {
    await sendReferralInviteCard(chatId as number, user.userId, user.displayName);
    return;
  }

  if (cmd === '/card') {
    const eco = getEconomySnapshot(`TG-${user.userId}`, user.displayName);
    const hist = getPlayerMatchHistory(`TG-${user.userId}`);
    const wins = hist.recent.filter((m) => m.winnerId === `TG-${user.userId}`).length;
    await sendChatMessage(
      chatId as number,
      [
        `<blockquote>🏆 <b>ᴘʟᴀʏᴇʀ ᴄᴀʀᴅ</b></blockquote>`,
        `<blockquote>• Name: <b>${escapeTelegramHtml(user.displayName)}</b>`,
        `• Level: <b>${eco.level}</b> (${eco.xp} XP)`,
        `• Coins: <b>${eco.coins}</b>  |  Streak: <b>${eco.dailyStreak}d</b>`,
        `• Recent Wins: <b>${wins}/${hist.recent.length}</b>`,
        `• Badge: <b>${escapeTelegramHtml(eco.badge || '🎮 Player')}</b></blockquote>`,
      ].join('\n'),
      { parseMode: 'HTML' },
    );
    return;
  }

  if (cmd === '/duel' || cmd === '/challenge') {
    const baseUrl = getPublicAppUrl();
    const targetGame = args.toLowerCase();
    const gameId = ['ludo', 'carrom', 'snakes', 'connect4', 'tictactoe', 'reaction', 'quiz'].includes(targetGame)
      ? targetGame
      : 'ludo';
    const label = gameId.toUpperCase();
    const isGroup = chatType === 'group' || chatType === 'supergroup';
    const botUsername = isGroup ? await getTelegramBotUsername() : '';
    const duelBtn: TelegramInlineButton[] =
      isGroup && botUsername
        ? [{ text: `⚔️ ᴀᴄᴄᴇᴘᴛ ${label}`, url: `https://t.me/${botUsername}?start=game_${gameId}` }]
        : baseUrl && baseUrl.startsWith('https://')
          ? [{ text: `⚔️ ᴀᴄᴄᴇᴘᴛ ${label}`, web_app: { url: `${baseUrl}?game=${gameId}` } }]
          : [];
    await sendChatMessage(
      chatId as number,
      [
        `<blockquote>⚔️ <b>ɢᴀᴍᴇ ᴄʜᴀʟʟᴇɴɢᴇ</b></blockquote>`,
        `<blockquote><b>${escapeTelegramHtml(user.displayName)}</b> challenges this group to <b>${label}</b>!</blockquote>`,
      ].join('\n'),
      {
        parseMode: 'HTML',
        inlineKeyboard: duelBtn.length > 0 ? [duelBtn] : undefined,
      },
    );
    return;
  }

  if (cmd === '/task' || cmd === '/claim') {
    const result = claimNextTask(user);
    if (!result.ok) {
      await sendChatMessage(chatId as number, result.error, {
        replyKeyboard: getMenuKeyboard(user.lang),
      });
      return;
    }
    const card = buildClaimCard(result.claim, user.lang, result.alreadyActive);
    await sendChatMessage(chatId as number, card.text, {
      inlineKeyboard: card.buttons,
    });
    return;
  }

  if (cmd === '/verify') {
    if (!args) {
      await sendChatMessage(
        chatId as number,
        user.lang === 'hi'
          ? 'Usage: /verify 123456 (apne active task ka 6-digit code bhejo).'
          : 'Usage: /verify 123456 (send the 6-digit code from your active task).',
      );
      return;
    }
    await handleVerifySubmission(user, args);
    return;
  }

  if (cmd === '/status') {
    const active = getActiveClaim(user.userId);
    if (active) {
      const card = buildClaimCard(active, user.lang, true);
      await sendChatMessage(chatId as number, card.text, {
        inlineKeyboard: card.buttons,
      });
      return;
    }
    const last = getLatestUserSubmission(user.userId);
    if (!last) {
      await sendChatMessage(
        chatId as number,
        user.lang === 'hi'
          ? 'Abhi koi active ya past task nahi hai. Start karne ke liye "Claim Task" dabao.'
          : 'No active or past tasks yet. Tap "Claim Task" to get started.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
      return;
    }
    await sendChatMessage(
      chatId as number,
      user.lang === 'hi'
        ? `Last Submission: ${last.id}\nTask: ${last.taskId} — ${last.taskTitle}\nStatus: ${last.status}\nReward: ₹${last.rewardInr}\n\nNaya task lene ke liye "Claim Task" dabao.`
        : `Last Submission: ${last.id}\nTask: ${last.taskId} — ${last.taskTitle}\nStatus: ${last.status}\nReward: ₹${last.rewardInr}\n\nTap "Claim Task" for a new task.`,
      { replyKeyboard: getMenuKeyboard(user.lang) },
    );
    return;
  }

  if (cmd === '/wallet') {
    await sendChatMessage(chatId as number, buildWalletText(user), {
      replyKeyboard: getMenuKeyboard(user.lang),
    });
    return;
  }

  if (cmd === '/upi') {
    if (!args) {
      await sendChatMessage(
        chatId as number,
        user.lang === 'hi'
          ? `Saved UPI: ${user.upiId || 'Not set'}\nSave karne ke liye: /upi yourname@okaxis`
          : `Saved UPI: ${user.upiId || 'Not set'}\nTo save: /upi yourname@okaxis`,
      );
      return;
    }
    const res = setUserUpi(user, args);
    await sendChatMessage(
      chatId as number,
      res.ok
        ? user.lang === 'hi'
          ? `✅ UPI ID save ho gayi: ${user.upiId}\nAb /withdraw 10 se payout request bhej sakte ho.`
          : `✅ UPI ID saved: ${user.upiId}\nYou can now request payouts with /withdraw 10.`
        : res.error || 'Invalid UPI ID.',
    );
    return;
  }

  if (cmd === '/withdraw') {
    const amount = Number(args);
    const res = requestWithdrawal(user, amount);
    if (!res.ok || !res.withdrawal) {
      await sendChatMessage(chatId as number, res.error || 'Could not create withdrawal.');
      return;
    }
    const wd = res.withdrawal;
    await sendChatMessage(
      chatId as number,
      user.lang === 'hi'
        ? `✅ Withdrawal Request Received!\nRef: ${wd.id}\nAmount: ₹${wd.amountInr}\nUPI: ${wd.upiId}\nStatus: Manual Payout Pending`
        : `✅ Withdrawal Request Received!\nRef: ${wd.id}\nAmount: ₹${wd.amountInr}\nUPI: ${wd.upiId}\nStatus: Manual Payout Pending`,
    );
    await sendGroupMessage(
      `💸 New Manual UPI Payout Request\nRef: ${wd.id}\nMember: ${wd.userName} (${wd.userId})\nAmount: ₹${wd.amountInr}\nUPI: ${wd.upiId}`,
    );
    return;
  }

  if (cmd === '/profile') {
    const buttons = buildGameMiniAppButtons();
    await sendChatMessage(
      chatId as number,
      [
        ...formatTelegramIdentityBlock(from, user),
        'Your Telegram profile syncs automatically in-game.',
      ].join('\n'),
      buttons.length > 0 ? { inlineKeyboard: buttons } : { replyKeyboard: getMenuKeyboard(user.lang) },
    );
    return;
  }

  if (cmd === '/lang') {
    const next = toggleUserLang(user.userId);
    await sendChatMessage(
      chatId as number,
      next === 'hi'
        ? '🌐 Language Hinglish set ho gayi.'
        : '🌐 Language switched to English.',
      { replyKeyboard: getMenuKeyboard(next) },
    );
    return;
  }

  // --- Admin-only commands inside TELEGRAM_BACKUP_GROUP_ID ---
  const adminCommands = new Set([
    '/stats',
    '/tasks',
    '/pending',
    '/addtask',
    '/approve',
    '/reject',
    '/backup',
    '/restore',
    '/admins',
    '/announce',
    '/maintenance',
    '/ban',
    '/unban',
    '/closerooms',
    '/testaura',
    '/broadcast',
    '/addtrigger',
    '/deltrigger',
    '/triggers',
    '/automod',
    '/report',
  ]);

  if (adminCommands.has(cmd)) {
    if (!isAdminInGroup) {
      if (chatType === 'private') {
        await sendChatMessage(
          chatId as number,
          'This admin command only works inside the authorized private backup group.',
        );
      }
      return;
    }

    if (cmd === '/testaura') {
      await sendAnimatedAuraWelcome(String(chatId), chatTitle, from);
      return;
    }

    if (cmd === '/stats') {
      const s = getBotStats();
      const g = getAdminOverviewSnapshot();
      const latest = ctx.getLatestBackup();
      const lines = [
        '📊 PlayArena Live Stats:',
        `Online Players: ${g.onlinePlayers} | Registered: ${g.registeredPlayers}`,
        `Rooms: ${g.playingRooms} playing, ${g.waitingRooms} waiting, ${g.finishedRooms} finished`,
        `Leaderboard: ${g.leaderboardCount} | Banned: ${g.bannedCount} | Maintenance: ${g.disabledGamesCount}`,
        '',
        '🤖 Bot Queue & Logs Stats:',
        `Users: ${s.users} | Groups: ${s.groups} | Open Tasks: ${s.openTasks}/${s.totalTasks}`,
        `Active Claims: ${s.activeClaims} | Pending: ${s.pendingReviews} | Approved: ${s.approvedSubmissions}`,
      ];
      if (latest) {
        lines.push('', `💾 Latest Backup: ${latest.exportedAt}`);
      }
      await sendGroupMessage(lines.join('\n'));
      return;
    }

    if (cmd === '/tasks') {
      const list = listAllTasks();
      const lines = list.map((t) => `${t.id} [₹${t.rewardInr}] (${t.status}) — ${t.title}`);
      await sendGroupMessage(lines.length > 0 ? lines.join('\n') : 'No tasks in queue.');
      return;
    }

    if (cmd === '/pending') {
      const pending = getPendingSubmissions();
      if (pending.length === 0) {
        await sendGroupMessage('No submissions waiting for review.');
        return;
      }
      for (const sub of pending.slice(0, 5)) {
        await sendGroupMessage(
          `⏳ ${sub.id} — ${sub.taskId} (${sub.taskTitle})\nMember: ${sub.userName} · ₹${sub.rewardInr}`,
          {
            inlineKeyboard: [
              [
                { text: `✅ Approve ₹${sub.rewardInr}`, callback_data: `review:approve:${sub.id}` },
                { text: '❌ Reject', callback_data: `review:reject:${sub.id}` },
              ],
            ],
          },
        );
      }
      return;
    }

    if (cmd === '/addtask') {
      const parts = args.split('|').map((s) => s.trim());
      const title = parts[0] || '';
      const instructions = parts[1] || '';
      const reward = parts[2] ? Number(parts[2]) : 5;
      const res = addAdminTask(title, instructions, reward);
      await sendGroupMessage(
        res.ok && res.task
          ? `✅ Added ${res.task.id}: ${res.task.title} (₹${res.task.rewardInr})`
          : `Usage: /addtask Title | Instructions | 5\nError: ${res.error}`,
      );
      return;
    }

    if (cmd === '/approve' || cmd === '/reject') {
      const decision = cmd === '/approve' ? 'approved' : 'rejected';
      const outcome = reviewSubmission(args, decision);
      if (!outcome.ok || !outcome.submission) {
        await sendGroupMessage(`Usage: ${cmd} SUB-1001\nError: ${outcome.error}`);
        return;
      }
      const sub = outcome.submission;
      await sendGroupMessage(
        `${decision === 'approved' ? '✅ Approved' : '❌ Rejected'} ${sub.id} (${sub.taskTitle}) — ₹${sub.rewardInr}`,
      );
      await sendChatMessage(
        sub.chatId,
        decision === 'approved'
          ? `🎉 Approved: ${sub.id} (+₹${sub.rewardInr}). Check /wallet`
          : `❌ Rejected: ${sub.id}. Tap Claim Task to retry.`,
      );
      return;
    }

    if (cmd === '/backup') {
      const res = await runTelegramBackupNow(`TG-Admin-${fromId}`, { pin: true, source: 'telegram_cmd' });
      if (!res.ok || !res.entry) {
        await sendGroupMessage(`❌ Backup failed: ${res.error || 'Unknown error'}`);
      } else {
        await sendGroupMessage(
          `✅ Backup saved & pinned!\nFile: ${res.entry.filename}\nMessage ID: ${res.entry.messageId ?? '?'}\nSize: ${Math.round((res.entry.sizeBytes || 0) / 1024)} KB`,
        );
      }
      return;
    }

    if (cmd === '/restore') {
      const replyMsg = message?.reply_to_message as Record<string, unknown> | undefined;
      const replyDoc = replyMsg?.document as Record<string, unknown> | undefined;
      const targetFileId = typeof replyDoc?.file_id === 'string' ? replyDoc.file_id : undefined;
      const res = await restoreFromTelegramFileId(targetFileId, `TG-Admin-${fromId}`);
      if (!res.ok) {
        await sendGroupMessage(`❌ Restore failed: ${res.error}`);
      } else {
        const rc = res.restoredCounts;
        await sendGroupMessage(
          [
            `✅ Crash Recovery Complete!`,
            `Source: ${res.filename}`,
            `Players: ${rc.players ?? 0} | Ranks: ${rc.leaderboard ?? 0} | Bans: ${rc.banned ?? 0}`,
            `Bot Users: ${rc.botUsers ?? 0} | Tasks: ${rc.botTasks ?? 0} | Subs: ${rc.botSubmissions ?? 0}`,
          ].join('\n'),
        );
      }
      return;
    }

    if (cmd === '/announce') {
      if (!args) {
        await sendGroupMessage('Usage: /announce Tournament starts at 8 PM! (or /announce off)');
        return;
      }
      const next = args.toLowerCase() === 'off' || args.toLowerCase() === 'clear' ? null : args;
      adminUpdateConfig({ announcement: next }, `TG-Admin-${fromId}`);
      await sendGroupMessage(next ? `📢 Live banner set: ${next}` : '📢 Live banner cleared.');
      return;
    }

    if (cmd === '/maintenance') {
      const parts = args.trim().split(/\s+/);
      const game = (parts[0] || '').toLowerCase() as GameId;
      const mode = (parts[1] || '').toLowerCase();
      const valid = new Set<GameId>(['ludo', 'carrom', 'snakes', 'connect4', 'tictactoe', 'reaction', 'quiz']);
      if (!valid.has(game) || (mode !== 'on' && mode !== 'off')) {
        await sendGroupMessage('Usage: /maintenance ludo on|off (ludo, carrom, snakes, connect4, tictactoe, reaction, quiz)');
        return;
      }
      adminUpdateConfig({ toggleGame: { game, disabled: mode === 'on' } }, `TG-Admin-${fromId}`);
      await sendGroupMessage(`🛠 ${game.toUpperCase()} is now ${mode === 'on' ? 'UNDER MAINTENANCE' : 'LIVE'}.`);
      return;
    }

    if (cmd === '/broadcast') {
      if (!args) {
        await sendGroupMessage('Usage: /broadcast Your message here');
        return;
      }
      const chatIds = listBotUserChatIds().slice(0, 120);
      await sendGroupMessage(`📣 Sending broadcast to ${chatIds.length} user(s)...`);
      void (async () => {
        let sent = 0;
        let failed = 0;
        for (const cid of chatIds) {
          const ok = await sendChatMessage(cid, `📢 ${args}`);
          if (ok) sent++;
          else failed++;
          await sleep(80);
        }
        await sendGroupMessage(`✅ Broadcast done: ${sent} sent, ${failed} failed.`);
      })();
      return;
    }

    if (cmd === '/addtrigger') {
      const sep = args.indexOf('|');
      if (sep === -1) {
        await sendGroupMessage('Usage: /addtrigger keyword | reply text');
        return;
      }
      const keyword = args.slice(0, sep).trim();
      const reply = args.slice(sep + 1).trim();
      const res = setCustomTrigger(keyword, reply);
      await sendGroupMessage(res.ok ? `✅ Trigger added: "${keyword}"` : `❌ ${res.error}`);
      return;
    }

    if (cmd === '/deltrigger') {
      if (!args) {
        await sendGroupMessage('Usage: /deltrigger keyword');
        return;
      }
      const ok = deleteCustomTrigger(args);
      await sendGroupMessage(ok ? `🗑 Deleted trigger: "${args}"` : `Not found: "${args}"`);
      return;
    }

    if (cmd === '/triggers') {
      const list = listCustomTriggers();
      await sendGroupMessage(
        list.length > 0
          ? list.map((t) => `• ${t.keyword} → ${t.reply}`).join('\n')
          : 'No triggers set. Use /addtrigger word | reply',
      );
      return;
    }

    if (cmd === '/automod') {
      const mode = args.toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        await sendGroupMessage(`Auto-Mod is ${getAutoModConfig().enabled ? 'ON' : 'OFF'}. Usage: /automod on|off`);
        return;
      }
      const next = updateAutoModConfig({ enabled: mode === 'on' });
      await sendGroupMessage(`🛡 Auto-Mod is now ${next.enabled ? 'ON' : 'OFF'}.`);
      return;
    }

    if (cmd === '/report') {
      const s = getBotStats();
      const g = getAdminOverviewSnapshot();
      await sendGroupMessage(
        [
          `<blockquote>📈 <b>ᴅᴀɪʟʏ ʀᴇᴘᴏʀᴛ</b></blockquote>`,
          `<blockquote>• Online: <b>${g.onlinePlayers}</b> | Registered: <b>${g.registeredPlayers}</b>`,
          `• Bot Users: <b>${s.users}</b> | Groups: <b>${s.groups}</b>`,
          `• Rooms: <b>${g.playingRooms}</b> live · <b>${g.waitingRooms}</b> wait · <b>${g.finishedRooms}</b> done`,
          `• Time: ${formatLogTimestamp()}</blockquote>`,
        ].join('\n'),
        { parseMode: 'HTML' },
      );
      return;
    }

    if (cmd === '/ban') {
      const parts = args.trim().split(/\s+/);
      const target = parts[0] || '';
      const reason = parts.slice(1).join(' ') || 'Banned via Telegram group';
      if (!target) {
        await sendGroupMessage('Usage: /ban <playerId-or-tgId> [reason]');
        return;
      }
      const res = adminSetPlayerBan(target, true, reason, `TG-Admin-${fromId}`);
      await sendGroupMessage(`🚫 Banned ${target} (${res.kicked} active connection kicked).`);
      return;
    }

    if (cmd === '/unban') {
      const target = args.trim().split(/\s+/)[0] || '';
      if (!target) {
        await sendGroupMessage('Usage: /unban <playerId-or-tgId>');
        return;
      }
      adminSetPlayerBan(target, false, '', `TG-Admin-${fromId}`);
      await sendGroupMessage(`✅ Unbanned ${target}.`);
      return;
    }

    if (cmd === '/closerooms') {
      const removed = adminCleanFinishedRooms(`TG-Admin-${fromId}`);
      await sendGroupMessage(`🧹 Cleaned ${removed} finished rooms.`);
      return;
    }

    if (cmd === '/admins') {
      await sendGroupMessage(
        `Configured server admin emails: ${ctx.adminEmailCount}. Multi-mode Admin Panel auth supports Firebase, Telegram Admin IDs, and ADMIN_PANEL_KEY.`,
      );
      return;
    }
  }

  if (chatType === 'private') {
    await sendChatMessage(
      chatId as number,
      'Unknown command. Send /play or tap a button below.',
      { replyKeyboard: getMenuKeyboard(user.lang) },
    );
  }
}
