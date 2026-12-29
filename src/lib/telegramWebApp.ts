export interface TelegramWebAppUser {
  id: string;
  username?: string;
  firstName: string;
  lastName?: string;
  displayName: string;
  photoUrl?: string;
  isTelegramVerified: boolean;
}

interface RawTelegramWebApp {
  initData?: string;
  initDataUnsafe?: {
    user?: {
      id?: number;
      first_name?: string;
      last_name?: string;
      username?: string;
      photo_url?: string;
    };
  };
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  colorScheme?: 'light' | 'dark';
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: RawTelegramWebApp;
    };
  }
}

export function getTelegramWebApp(): RawTelegramWebApp | null {
  if (typeof window === 'undefined') return null;
  const tg = window.Telegram?.WebApp;
  return tg && typeof tg === 'object' ? tg : null;
}

export function isInsideTelegramMiniApp(): boolean {
  const tg = getTelegramWebApp();
  return Boolean(tg && ((tg.initData && tg.initData.length > 0) || tg.initDataUnsafe?.user?.id));
}

export function initTelegramMiniAppUI() {
  const tg = getTelegramWebApp();
  if (!tg) return;
  try {
    tg.ready?.();
    tg.expand?.();
    if (tg.initData) {
      tg.setHeaderColor?.('#1D4ED8');
      tg.setBackgroundColor?.('#EEF2FF');
    }
  } catch {
    // Non-fatal in older Telegram WebView versions
  }
}

/**
 * Verifies signed `initData` on our server via HMAC-SHA256 (`POST /api/telegram/auth`)
 * and returns verified Telegram profile details including avatar URL fallback.
 */
export async function syncTelegramProfile(): Promise<TelegramWebAppUser | null> {
  const tg = getTelegramWebApp();
  const initData = tg?.initData?.trim() || '';
  if (!initData) {
    return null;
  }

  try {
    const res = await fetch('/api/telegram/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      user?: {
        id: string;
        username?: string;
        firstName: string;
        lastName?: string;
        displayName: string;
        photoUrl?: string;
      };
    };
    if (!data.ok || !data.user?.id) return null;
    return {
      id: data.user.id,
      username: data.user.username,
      firstName: data.user.firstName,
      lastName: data.user.lastName,
      displayName: data.user.displayName,
      photoUrl: data.user.photoUrl,
      isTelegramVerified: true,
    };
  } catch {
    return null;
  }
}
