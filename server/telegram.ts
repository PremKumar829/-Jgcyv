import crypto from 'node:crypto';

export interface TelegramBackupStatus {
  configured: boolean;
  hasBotToken: boolean;
  hasGroupId: boolean;
  hasWebhookSecret: boolean;
  adminIdsCount: number;
}

function getTelegramEnv() {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const groupId = process.env.TELEGRAM_BACKUP_GROUP_ID?.trim() || '';
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || '';
  const adminIdsRaw = process.env.TELEGRAM_ADMIN_IDS?.trim() || '';
  const ownerIdsRaw = process.env.TELEGRAM_OWNER_ID?.trim() || '';
  const adminIds = new Set(
    adminIdsRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s)),
  );
  const ownerIds = new Set(
    ownerIdsRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s)),
  );
  for (const oid of ownerIds) adminIds.add(oid);
  return { botToken, groupId, webhookSecret, adminIds, ownerIds };
}

export function escapeTelegramHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function getTelegramStatus(): TelegramBackupStatus {
  const { botToken, groupId, webhookSecret, adminIds } = getTelegramEnv();
  return {
    configured: Boolean(botToken && groupId),
    hasBotToken: Boolean(botToken),
    hasGroupId: Boolean(groupId),
    hasWebhookSecret: Boolean(webhookSecret),
    adminIdsCount: adminIds.size,
  };
}

export function verifyTelegramWebhookSecret(headerValue: string): boolean {
  const { webhookSecret } = getTelegramEnv();
  if (!webhookSecret || !headerValue) return false;
  const a = Buffer.from(webhookSecret, 'utf8');
  const b = Buffer.from(headerValue.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isAuthorizedTelegramAdmin(userId: number | string, chatId: number | string): boolean {
  const { groupId, adminIds } = getTelegramEnv();
  if (!groupId || String(chatId) !== groupId) return false;
  return adminIds.has(String(userId));
}

export function isOwnerTelegramUser(userId: number | string): boolean {
  return getTelegramEnv().ownerIds.has(String(userId).trim());
}

export function isAdminOrOwnerTelegramUser(userId: number | string): boolean {
  const { adminIds, ownerIds } = getTelegramEnv();
  const id = String(userId).trim();
  return ownerIds.has(id) || adminIds.has(id);
}

export function getTelegramAdminIdsCount(): number {
  return getTelegramEnv().adminIds.size;
}

export function getTelegramBackupGroupId(): string {
  return getTelegramEnv().groupId;
}

// Strict allowlisted outbound calls only to https://api.telegram.org
export async function sendBackupDocumentToGroup(
  filename: string,
  jsonContent: string,
  caption: string,
  options?: { pin?: boolean },
): Promise<{
  ok: boolean;
  messageId?: number;
  fileId?: string;
  fileSize?: number;
  error?: string;
}> {
  const { botToken, groupId } = getTelegramEnv();
  if (!botToken || !groupId) {
    return {
      ok: false,
      error: 'Telegram backup group not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_BACKUP_GROUP_ID in Render/Secrets env.',
    };
  }

  try {
    const safeName = filename.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80);
    const buf = Buffer.from(jsonContent, 'utf8');
    const form = new FormData();
    form.append('chat_id', groupId);
    form.append('caption', caption.slice(0, 900));
    form.append('document', new Blob([buf], { type: 'application/json' }), safeName);

    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: {
        message_id?: number;
        document?: { file_id?: string; file_size?: number };
      };
      description?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || `Telegram API error (${res.status})` };
    }

    const messageId = data.result?.message_id;
    if (options?.pin && messageId) {
      fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/pinChatMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: groupId,
          message_id: messageId,
          disable_notification: true,
        }),
      }).catch(() => {});
    }

    return {
      ok: true,
      messageId,
      fileId: data.result?.document?.file_id,
      fileSize: data.result?.document?.file_size ?? buf.byteLength,
    };
  } catch {
    return { ok: false, error: 'Failed to reach Telegram Bot API.' };
  }
}

/**
 * Reads the currently pinned message inside TELEGRAM_BACKUP_GROUP_ID via getChat
 * and returns the latest .json backup document's file_id for automatic crash recovery.
 */
export async function getPinnedBackupFileFromGroup(): Promise<{
  ok: true;
  fileId: string;
  filename: string;
  messageId?: number;
  fileSize?: number;
} | { ok: false; error: string }> {
  const { botToken, groupId } = getTelegramEnv();
  if (!botToken || !groupId) {
    return { ok: false, error: 'Telegram backup group not configured.' };
  }
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(botToken)}/getChat?chat_id=${encodeURIComponent(groupId)}`,
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: {
        pinned_message?: {
          message_id?: number;
          document?: { file_id?: string; file_name?: string; file_size?: number };
        };
      };
      description?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || `Telegram API error (${res.status})` };
    }
    const pinned = data.result?.pinned_message;
    const doc = pinned?.document;
    const fileId = doc?.file_id;
    const filename = doc?.file_name || 'playarena-backup.json';
    if (!fileId || !filename.toLowerCase().endsWith('.json')) {
      return { ok: false, error: 'No pinned .json backup found in the Telegram database group.' };
    }
    return {
      ok: true,
      fileId,
      filename,
      messageId: pinned?.message_id,
      fileSize: doc?.file_size,
    };
  } catch {
    return { ok: false, error: 'Failed to reach Telegram Bot API.' };
  }
}

/**
 * Downloads a JSON backup document strictly from https://api.telegram.org
 * using its Bot API file_id (max 5 MB safety limit).
 */
export async function downloadTelegramFileText(
  fileId: string,
): Promise<{ ok: true; text: string; filePath: string } | { ok: false; error: string }> {
  const { botToken } = getTelegramEnv();
  if (!botToken) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };
  }
  const safeId = fileId.trim();
  if (!safeId || safeId.length > 256 || !/^[a-zA-Z0-9_-]+$/.test(safeId)) {
    return { ok: false, error: 'Invalid Telegram file_id.' };
  }

  try {
    const fileRes = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(botToken)}/getFile?file_id=${encodeURIComponent(safeId)}`,
    );
    const fileData = (await fileRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { file_path?: string; file_size?: number };
      description?: string;
    };
    const filePath = fileData.result?.file_path;
    if (!fileRes.ok || !fileData.ok || !filePath || filePath.includes('..')) {
      return { ok: false, error: fileData.description || 'Could not locate backup file on Telegram.' };
    }
    if ((fileData.result?.file_size || 0) > 5 * 1024 * 1024) {
      return { ok: false, error: 'Backup file exceeds 5 MB limit.' };
    }

    const dlRes = await fetch(
      `https://api.telegram.org/file/bot${encodeURIComponent(botToken)}/${filePath.split('/').map(encodeURIComponent).join('/')}`,
    );
    if (!dlRes.ok) {
      return { ok: false, error: `Failed to download file (${dlRes.status}).` };
    }
    const text = await dlRes.text();
    if (text.length > 5 * 1024 * 1024) {
      return { ok: false, error: 'Downloaded backup exceeds 5 MB limit.' };
    }
    return { ok: true, text, filePath };
  } catch {
    return { ok: false, error: 'Network error downloading backup from Telegram.' };
  }
}

export async function testBackupGroupConnection(): Promise<{ ok: boolean; error?: string; messageId?: number }> {
  const { botToken, groupId } = getTelegramEnv();
  if (!botToken || !groupId) {
    return { ok: false, error: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_BACKUP_GROUP_ID in Render Environment first.' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: groupId,
        text: `✅ PlayArena Database Group Connected!\nTime: ${new Date().toISOString()}\nBackups & crash recovery are active.`,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { message_id?: number };
      description?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || `Telegram API error (${res.status})` };
    }
    return { ok: true, messageId: data.result?.message_id };
  } catch {
    return { ok: false, error: 'Failed to reach Telegram Bot API.' };
  }
}

export type TelegramButtonStyle = 'primary' | 'success' | 'danger';

export interface TelegramInlineButton {
  text: string;
  url?: string;
  callback_data?: string;
  web_app?: { url: string };
  style?: TelegramButtonStyle;
}

const BUTTON_STYLES: TelegramButtonStyle[] = ['primary', 'success', 'danger'];
let styleCycleOffset = 0;

/**
 * Assigns vibrant rotating colors (blue/primary, green/success, red/danger)
 * across every button row so colors change on every send & tap, avoiding
 * identical adjacent buttons inside the same row.
 */
export function randomizeButtonStyles(rows: TelegramInlineButton[][]): TelegramInlineButton[][] {
  styleCycleOffset = (styleCycleOffset + 1 + Math.floor(Math.random() * BUTTON_STYLES.length)) % BUTTON_STYLES.length;
  let lastStyle: TelegramButtonStyle | null = null;
  return rows.map((row, rIdx) =>
    row.map((btn, cIdx) => {
      const candidates = BUTTON_STYLES.filter((s) => s !== lastStyle);
      const pickIdx = (styleCycleOffset + rIdx + cIdx + crypto.randomInt(0, candidates.length)) % candidates.length;
      const chosen = candidates[pickIdx] || BUTTON_STYLES[(rIdx + cIdx) % BUTTON_STYLES.length];
      lastStyle = chosen;
      return { ...btn, style: chosen };
    }),
  );
}

export interface VerifiedTelegramUser {
  id: string;
  username?: string;
  firstName: string;
  lastName?: string;
  displayName: string;
  photoUrl?: string;
  authDate: number;
}

export interface TelegramSendOptions {
  inlineKeyboard?: TelegramInlineButton[][];
  replyKeyboard?: string[][];
  removeKeyboard?: boolean;
  parseMode?: 'HTML';
}

export function getTelegramBotId(): string | null {
  const { botToken } = getTelegramEnv();
  const idx = botToken.indexOf(':');
  if (idx <= 0) return null;
  const candidate = botToken.slice(0, idx).trim();
  return /^\d+$/.test(candidate) ? candidate : null;
}

let cachedBotUsername: string | null = null;
export async function getTelegramBotUsername(): Promise<string> {
  const fromEnv = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '');
  if (fromEnv) return fromEnv;
  if (cachedBotUsername) return cachedBotUsername;
  const { botToken } = getTelegramEnv();
  if (!botToken) return '';
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/getMe`);
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { username?: string };
    };
    const u = data.ok && typeof data.result?.username === 'string' ? data.result.username.replace(/^@/, '').trim() : '';
    if (u) cachedBotUsername = u;
    return u;
  } catch {
    return '';
  }
}

export function getPublicAppUrl(): string | null {
  const candidates = [process.env.APP_URL, process.env.RENDER_EXTERNAL_URL];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && parsed.hostname === 'localhost')) {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed env URL
    }
  }
  return null;
}

function sanitizeInlineKeyboard(
  rows: TelegramInlineButton[][],
  autoRandomizeColors = true,
): Array<Array<Record<string, unknown>>> {
  const styledRows = autoRandomizeColors ? randomizeButtonStyles(rows) : rows;
  const validStyles = new Set<string>(BUTTON_STYLES);
  return styledRows
    .map((row) =>
      row
        .map((btn): Record<string, unknown> | null => {
          const text = btn.text.slice(0, 64);
          const styleProp = btn.style && validStyles.has(btn.style) ? { style: btn.style } : {};
          if (btn.callback_data) {
            return { text, callback_data: btn.callback_data.slice(0, 64), ...styleProp };
          }
          if (btn.web_app?.url) {
            try {
              const parsed = new URL(btn.web_app.url);
              if (parsed.protocol === 'https:') {
                return { text, web_app: { url: btn.web_app.url }, ...styleProp };
              }
            } catch {
              return null;
            }
          }
          if (btn.url) {
            try {
              const parsed = new URL(btn.url);
              if (parsed.protocol === 'https:') {
                return { text, url: btn.url, ...styleProp };
              }
            } catch {
              return null;
            }
          }
          return null;
        })
        .filter((item): item is Record<string, unknown> => item !== null),
    )
    .filter((row) => row.length > 0);
}

function buildReplyMarkup(options?: TelegramSendOptions): Record<string, unknown> | undefined {
  if (!options) return undefined;
  if (options.inlineKeyboard && options.inlineKeyboard.length > 0) {
    const safeRows = sanitizeInlineKeyboard(options.inlineKeyboard, true);
    if (safeRows.length > 0) return { inline_keyboard: safeRows };
  }
  if (options.replyKeyboard && options.replyKeyboard.length > 0) {
    styleCycleOffset = (styleCycleOffset + 1) % BUTTON_STYLES.length;
    return {
      keyboard: options.replyKeyboard.map((row, rIdx) =>
        row.map((label, cIdx) => ({
          text: label.slice(0, 48),
          style: BUTTON_STYLES[(styleCycleOffset + rIdx + cIdx + crypto.randomInt(0, 3)) % 3],
        })),
      ),
      resize_keyboard: true,
      is_persistent: true,
    };
  }
  if (options.removeKeyboard) {
    return { remove_keyboard: true };
  }
  return undefined;
}

export async function sendChatMessageWithId(
  chatId: number | string,
  text: string,
  options?: TelegramSendOptions,
): Promise<{ ok: boolean; messageId?: number }> {
  const { botToken } = getTelegramEnv();
  const safeChatId = String(chatId).trim();
  if (!botToken || !/^-?\d+$/.test(safeChatId)) return { ok: false };

  const payload: Record<string, unknown> = {
    chat_id: safeChatId,
    text: text.slice(0, 3800),
    disable_web_page_preview: true,
  };

  if (options?.parseMode) {
    payload.parse_mode = options.parseMode;
  }

  const replyMarkup = buildReplyMarkup(options);
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { message_id?: number };
      description?: string;
    };
    if (!res.ok || !data.ok) {
      console.error('Telegram sendMessage failed:', res.status, data.description || 'unknown error');
    }
    return {
      ok: Boolean(res.ok && data.ok),
      messageId: data.result?.message_id,
    };
  } catch (err) {
    console.error('Telegram sendMessage network error:', err instanceof Error ? err.message : 'unknown');
    return { ok: false };
  }
}

export async function sendChatMessage(
  chatId: number | string,
  text: string,
  options?: TelegramSendOptions,
): Promise<boolean> {
  const res = await sendChatMessageWithId(chatId, text, options);
  return res.ok;
}

export async function editChatMessage(
  chatId: number | string,
  messageId: number,
  text: string,
  inlineKeyboard?: TelegramInlineButton[][],
  parseMode?: 'HTML',
): Promise<boolean> {
  const { botToken } = getTelegramEnv();
  const safeChatId = String(chatId).trim();
  if (!botToken || !/^-?\d+$/.test(safeChatId) || !Number.isInteger(messageId)) return false;

  const payload: Record<string, unknown> = {
    chat_id: safeChatId,
    message_id: messageId,
    text: text.slice(0, 3800),
    disable_web_page_preview: true,
  };

  if (parseMode) {
    payload.parse_mode = parseMode;
  }

  if (inlineKeyboard && inlineKeyboard.length > 0) {
    const safeRows = sanitizeInlineKeyboard(inlineKeyboard);
    if (safeRows.length > 0) {
      payload.reply_markup = { inline_keyboard: safeRows };
    }
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!res.ok || !data.ok) {
      console.error('Telegram editMessageText failed:', res.status, data.description || 'unknown error');
    }
    return Boolean(res.ok && data.ok);
  } catch (err) {
    console.error('Telegram editMessageText network error:', err instanceof Error ? err.message : 'unknown');
    return false;
  }
}

export async function answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
  const { botToken } = getTelegramEnv();
  if (!botToken || !callbackQueryId) return;
  try {
    await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query_id: callbackQueryId.slice(0, 128),
        ...(text ? { text: text.slice(0, 180) } : {}),
      }),
    });
  } catch {
    // Non-fatal
  }
}

export async function sendGroupMessage(text: string, options?: TelegramSendOptions): Promise<void> {
  const { groupId } = getTelegramEnv();
  if (!groupId) return;
  await sendChatMessage(groupId, text, options);
}

/**
 * Cryptographically verifies Telegram Mini App `window.Telegram.WebApp.initData`
 * per official spec: secret_key = HMAC_SHA256("WebAppData", bot_token).
 */
export function verifyTelegramWebAppInitData(
  initDataRaw: string,
): { ok: true; user: VerifiedTelegramUser } | { ok: false; error: string } {
  const { botToken } = getTelegramEnv();
  if (!botToken) {
    return { ok: false, error: 'Telegram bot token is not configured on this server.' };
  }
  if (!initDataRaw || initDataRaw.length > 8192) {
    return { ok: false, error: 'Missing or invalid Telegram initData.' };
  }

  const params = new URLSearchParams(initDataRaw);
  const hash = params.get('hash') || '';
  if (!/^[0-9a-f]{64}$/i.test(hash)) {
    return { ok: false, error: 'Missing or malformed signature hash.' };
  }

  const pairs: string[] = [];
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue;
    pairs.push(`${k}=${v}`);
  }
  pairs.sort((a, b) => a.localeCompare(b));
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHex = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const sigBuf = Buffer.from(hash.toLowerCase(), 'hex');
  const compBuf = Buffer.from(computedHex.toLowerCase(), 'hex');
  if (sigBuf.length !== compBuf.length || !crypto.timingSafeEqual(sigBuf, compBuf)) {
    return { ok: false, error: 'Telegram signature verification failed.' };
  }

  const authDate = Number(params.get('auth_date') || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0 || nowSec - authDate > 24 * 60 * 60) {
    return { ok: false, error: 'Telegram session expired. Please reopen the game from the bot.' };
  }

  let parsedUser: Record<string, unknown>;
  try {
    parsedUser = JSON.parse(params.get('user') || '{}') as Record<string, unknown>;
  } catch {
    return { ok: false, error: 'Invalid Telegram user payload.' };
  }

  const uid = String(parsedUser.id ?? '').trim();
  if (!/^\d+$/.test(uid)) {
    return { ok: false, error: 'Invalid Telegram user ID.' };
  }

  const firstName = typeof parsedUser.first_name === 'string' ? parsedUser.first_name.trim().slice(0, 32) : 'Player';
  const lastName = typeof parsedUser.last_name === 'string' ? parsedUser.last_name.trim().slice(0, 32) : undefined;
  const username = typeof parsedUser.username === 'string' ? parsedUser.username.replace(/^@/, '').trim().slice(0, 32) : undefined;
  const rawPhoto = typeof parsedUser.photo_url === 'string' ? parsedUser.photo_url.trim() : '';
  let photoUrl: string | undefined;
  if (rawPhoto) {
    try {
      const p = new URL(rawPhoto);
      if (p.protocol === 'https:') photoUrl = rawPhoto;
    } catch {
      photoUrl = undefined;
    }
  }

  const displayName = [firstName, lastName].filter(Boolean).join(' ').trim().slice(0, 22) || username || `Player-${uid.slice(-4)}`;

  return {
    ok: true,
    user: {
      id: uid,
      username,
      firstName,
      lastName,
      displayName,
      photoUrl,
      authDate,
    },
  };
}

/**
 * Fallback: fetches user's latest Telegram profile photo bytes via Bot API
 * strictly from https://api.telegram.org (never exposes bot token to client).
 */
export async function fetchTelegramUserAvatarBytes(
  userId: string,
): Promise<{ contentType: string; buffer: Buffer } | null> {
  const { botToken } = getTelegramEnv();
  if (!botToken || !/^\d+$/.test(userId)) return null;

  try {
    const photosRes = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(botToken)}/getUserProfilePhotos?user_id=${encodeURIComponent(userId)}&limit=1`,
    );
    const photosData = (await photosRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { photos?: Array<Array<{ file_id?: string }>> };
    };
    const firstPhoto = photosData.result?.photos?.[0];
    const best = firstPhoto?.[firstPhoto.length - 1];
    if (!photosRes.ok || !photosData.ok || !best?.file_id) return null;

    const fileRes = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(botToken)}/getFile?file_id=${encodeURIComponent(best.file_id)}`,
    );
    const fileData = (await fileRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { file_path?: string };
    };
    const filePath = fileData.result?.file_path;
    if (!fileRes.ok || !fileData.ok || !filePath || filePath.includes('..')) return null;

    const imgRes = await fetch(
      `https://api.telegram.org/file/bot${encodeURIComponent(botToken)}/${filePath.split('/').map(encodeURIComponent).join('/')}`,
    );
    if (!imgRes.ok) return null;
    const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return null;
    const arrayBuf = await imgRes.arrayBuffer();
    if (arrayBuf.byteLength > 2 * 1024 * 1024) return null;
    return { contentType, buffer: Buffer.from(arrayBuf) };
  } catch {
    return null;
  }
}

export interface TelegramBotDiagnostics {
  ok: boolean;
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
}

export async function getTelegramBotDiagnostics(): Promise<TelegramBotDiagnostics> {
  const { botToken, webhookSecret } = getTelegramEnv();
  if (!botToken) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };
  }
  const publicUrl = getPublicAppUrl();
  const expectedUrl = publicUrl ? `${publicUrl}/api/telegram/webhook` : null;

  try {
    const [meRes, whRes] = await Promise.all([
      fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/getMe`),
      fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/getWebhookInfo`),
    ]);
    const meData = (await meRes.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { id: number; username?: string; first_name?: string };
    };
    if (!meRes.ok || !meData.ok || !meData.result) {
      return { ok: false, error: meData.description || `getMe failed (${meRes.status})` };
    }
    const whData = (await whRes.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: {
        url?: string;
        pending_update_count?: number;
        allowed_updates?: string[];
        last_error_date?: number;
        last_error_message?: string;
      };
    };
    if (!whRes.ok || !whData.ok || !whData.result) {
      return { ok: false, error: whData.description || `getWebhookInfo failed (${whRes.status})` };
    }

    const currentUrl = whData.result.url || '';
    return {
      ok: true,
      bot: {
        id: meData.result.id,
        username: meData.result.username,
        firstName: meData.result.first_name || 'Bot',
      },
      webhook: {
        url: currentUrl,
        expectedUrl,
        matchesExpected: Boolean(expectedUrl && currentUrl === expectedUrl),
        pendingUpdateCount: whData.result.pending_update_count ?? 0,
        allowedUpdates: Array.isArray(whData.result.allowed_updates) ? whData.result.allowed_updates : [],
        lastErrorDate: whData.result.last_error_date ?? null,
        lastErrorMessage: whData.result.last_error_message ?? null,
        hasSecretConfigured: Boolean(webhookSecret),
      },
    };
  } catch {
    return { ok: false, error: 'Failed to reach Telegram Bot API.' };
  }
}

export async function registerTelegramWebhook(): Promise<{
  ok: boolean;
  webhookUrl?: string;
  error?: string;
}> {
  const { botToken, webhookSecret } = getTelegramEnv();
  if (!botToken) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN is missing.' };
  }
  if (!webhookSecret) {
    return { ok: false, error: 'TELEGRAM_WEBHOOK_SECRET is missing in environment.' };
  }
  const publicUrl = getPublicAppUrl();
  if (!publicUrl || !publicUrl.startsWith('https://')) {
    return { ok: false, error: 'APP_URL must be an HTTPS URL (e.g. https://jgcyv.onrender.com).' };
  }
  const webhookUrl = `${publicUrl}/api/telegram/webhook`;
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ['message', 'callback_query', 'my_chat_member', 'chat_member'],
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || `setWebhook failed (${res.status})` };
    }
    return { ok: true, webhookUrl };
  } catch {
    return { ok: false, error: 'Failed to reach Telegram Bot API.' };
  }
}

