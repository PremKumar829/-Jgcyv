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

export async function sendGroupMessage(text: string): Promise<void> {
  const { botToken, groupId } = getTelegramEnv();
  if (!botToken || !groupId) return;
  try {
    await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: groupId,
        text: text.slice(0, 3500),
      }),
    });
  } catch {
    // Non-fatal notification failure
  }
}
