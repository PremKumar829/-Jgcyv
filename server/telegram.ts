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
  const adminIds = new Set(
    adminIdsRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s)),
  );
  return { botToken, groupId, webhookSecret, adminIds };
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

// Strict allowlisted outbound calls only to https://api.telegram.org
export async function sendBackupDocumentToGroup(
  filename: string,
  jsonContent: string,
  caption: string,
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  const { botToken, groupId } = getTelegramEnv();
  if (!botToken || !groupId) {
    return {
      ok: false,
      error: 'Telegram backup group not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_BACKUP_GROUP_ID in Render/Secrets env.',
    };
  }

  try {
    const safeName = filename.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80);
    const form = new FormData();
    form.append('chat_id', groupId);
    form.append('caption', caption.slice(0, 900));
    form.append('document', new Blob([jsonContent], { type: 'application/json' }), safeName);

    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendDocument`, {
      method: 'POST',
      body: form,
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

export interface TelegramInlineButton {
  text: string;
  url?: string;
  callback_data?: string;
}

export interface TelegramSendOptions {
  inlineKeyboard?: TelegramInlineButton[][];
  replyKeyboard?: string[][];
  removeKeyboard?: boolean;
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

function sanitizeInlineKeyboard(rows: TelegramInlineButton[][]): Array<Array<Record<string, string>>> {
  return rows
    .map((row) =>
      row
        .map((btn): Record<string, string> | null => {
          const text = btn.text.slice(0, 64);
          if (btn.callback_data) {
            return { text, callback_data: btn.callback_data.slice(0, 64) };
          }
          if (btn.url) {
            try {
              const parsed = new URL(btn.url);
              if (parsed.protocol === 'https:') {
                return { text, url: btn.url };
              }
            } catch {
              return null;
            }
          }
          return null;
        })
        .filter((item): item is Record<string, string> => item !== null),
    )
    .filter((row) => row.length > 0);
}

function buildReplyMarkup(options?: TelegramSendOptions): Record<string, unknown> | undefined {
  if (!options) return undefined;
  if (options.inlineKeyboard && options.inlineKeyboard.length > 0) {
    const safeRows = sanitizeInlineKeyboard(options.inlineKeyboard);
    if (safeRows.length > 0) return { inline_keyboard: safeRows };
  }
  if (options.replyKeyboard && options.replyKeyboard.length > 0) {
    return {
      keyboard: options.replyKeyboard.map((row) => row.map((label) => ({ text: label.slice(0, 48) }))),
      resize_keyboard: true,
      is_persistent: true,
    };
  }
  if (options.removeKeyboard) {
    return { remove_keyboard: true };
  }
  return undefined;
}

export async function sendChatMessage(
  chatId: number | string,
  text: string,
  options?: TelegramSendOptions,
): Promise<boolean> {
  const { botToken } = getTelegramEnv();
  const safeChatId = String(chatId).trim();
  if (!botToken || !/^-?\d+$/.test(safeChatId)) return false;

  const payload: Record<string, unknown> = {
    chat_id: safeChatId,
    text: text.slice(0, 3500),
    disable_web_page_preview: true,
  };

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
    return res.ok;
  } catch {
    return false;
  }
}

export async function editChatMessage(
  chatId: number | string,
  messageId: number,
  text: string,
  inlineKeyboard?: TelegramInlineButton[][],
): Promise<boolean> {
  const { botToken } = getTelegramEnv();
  const safeChatId = String(chatId).trim();
  if (!botToken || !/^-?\d+$/.test(safeChatId) || !Number.isInteger(messageId)) return false;

  const payload: Record<string, unknown> = {
    chat_id: safeChatId,
    message_id: messageId,
    text: text.slice(0, 3500),
    disable_web_page_preview: true,
  };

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
    return res.ok;
  } catch {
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
