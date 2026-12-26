/**
 * Thin, defensive wrapper around telegram-web-app.js.
 * Every call is optional: the game is fully playable in a normal browser and
 * in Telegram clients that predate a given Bot API method.
 */

export type HapticKind = 'light' | 'medium' | 'heavy' | 'success' | 'error' | 'warning' | 'select';

type TgWebApp = Record<string, any>;

export function getTg(): TgWebApp | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { Telegram?: { WebApp?: TgWebApp } };
  return w.Telegram?.WebApp ?? null;
}

/** SDK versions below the requested one answer with console warnings, so gate first. */
function supports(tg: TgWebApp, version: string): boolean {
  try {
    return typeof tg.isVersionAtLeast !== 'function' || tg.isVersionAtLeast(version);
  } catch {
    return false;
  }
}

export function getTelegramName(): string {
  const tg = getTg();
  const raw = tg?.initDataUnsafe?.user?.first_name;
  if (typeof raw === 'string' && raw.trim()) {
    return Array.from(raw.trim()).slice(0, 20).join('');
  }
  return 'Гонщик';
}

function setCssInsetVar(name: string, value: unknown): void {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    document.documentElement.style.setProperty(name, `${Math.round(value)}px`);
  }
}

function applyInsets(tg: TgWebApp): void {
  const safe = tg.safeAreaInset;
  if (safe && typeof safe === 'object') {
    setCssInsetVar('--tg-safe-area-inset-top', safe.top);
    setCssInsetVar('--tg-safe-area-inset-bottom', safe.bottom);
    setCssInsetVar('--tg-safe-area-inset-left', safe.left);
    setCssInsetVar('--tg-safe-area-inset-right', safe.right);
  }
  const content = tg.contentSafeAreaInset;
  if (content && typeof content === 'object') {
    setCssInsetVar('--tg-content-safe-area-inset-top', content.top);
    setCssInsetVar('--tg-content-safe-area-inset-bottom', content.bottom);
    setCssInsetVar('--tg-content-safe-area-inset-left', content.left);
    setCssInsetVar('--tg-content-safe-area-inset-right', content.right);
  }
}

export interface TelegramInit {
  onThemeChanged?: () => void;
  onViewportChanged?: () => void;
  onDeactivated?: () => void;
  onActivated?: () => void;
}

export function initTelegram(callbacks: TelegramInit = {}): TgWebApp | null {
  const tg = getTg();
  if (!tg) return null;

  try {
    tg.ready?.();
    tg.expand?.();
  } catch {
    /* old client */
  }

  // Paint native bars with the game's palette so the WebView feels like one surface.
  for (const method of ['setHeaderColor', 'setBackgroundColor'] as const) {
    try {
      if (supports(tg, '6.1')) tg[method]?.('#14212B');
    } catch {
      /* method unsupported on this client */
    }
  }

  const refresh = () => {
    applyInsets(tg);
    callbacks.onViewportChanged?.();
  };
  refresh();

  try {
    tg.onEvent?.('themeChanged', () => callbacks.onThemeChanged?.());
    tg.onEvent?.('safeAreaChanged', refresh);
    tg.onEvent?.('contentSafeAreaChanged', refresh);
    tg.onEvent?.('fullscreenChanged', refresh);
    tg.onEvent?.('viewportChanged', refresh);
    tg.onEvent?.('deactivated', () => callbacks.onDeactivated?.());
    tg.onEvent?.('activated', () => {
      refresh();
      callbacks.onActivated?.();
    });
  } catch {
    /* event bus unavailable */
  }

  return tg;
}

/** Asks for fullscreen without blocking the game if the client ignores or rejects it. */
export function requestFullscreenSafe(): void {
  const tg = getTg();
  if (!tg || typeof tg.requestFullscreen !== 'function') return;
  try {
    if (tg.isFullscreen || !tg.isVersionAtLeast?.('8.0')) return;
  } catch {
    return;
  }

  let settled = false;
  let timer = 0;
  const finish = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timer);
    try {
      tg.offEvent?.('fullscreenChanged', onChange);
      tg.offEvent?.('fullscreenFailed', onFailure);
    } catch {
      /* ignore */
    }
  };
  const onChange = () => finish();
  const onFailure = () => finish();

  try {
    tg.onEvent?.('fullscreenChanged', onChange);
    tg.onEvent?.('fullscreenFailed', onFailure);
    timer = window.setTimeout(finish, 1800);
    tg.requestFullscreen();
  } catch {
    finish();
  }
}

export function setRaceClosingConfirmation(enabled: boolean): void {
  const tg = getTg();
  if (!tg || !supports(tg, '6.2')) return;
  try {
    if (enabled) tg.enableClosingConfirmation?.();
    else tg.disableClosingConfirmation?.();
  } catch {
    /* unsupported */
  }
}

export function setVerticalSwipesDisabled(disabled: boolean): void {
  const tg = getTg();
  if (!tg || !supports(tg, '7.7')) return;
  try {
    if (disabled) tg.disableVerticalSwipes?.();
    else tg.enableVerticalSwipes?.();
  } catch {
    /* unsupported */
  }
}

let backHandler: (() => void) | null = null;

export function setTelegramBackButton(visible: boolean, onClick: () => void): void {
  const tg = getTg();
  if (!tg || !supports(tg, '6.1')) return;
  try {
    if (backHandler) tg.BackButton?.offClick?.(backHandler);
  } catch {
    /* unsupported */
  }
  backHandler = null;
  if (!visible) {
    try {
      tg.BackButton?.hide?.();
    } catch {
      /* unsupported */
    }
    return;
  }
  const handler = () => onClick();
  backHandler = handler;
  try {
    tg.BackButton?.onClick?.(handler);
    tg.BackButton?.show?.();
  } catch {
    /* unsupported */
  }
}

export function vibrate(kind: HapticKind, enabled: boolean): void {
  if (!enabled || typeof window === 'undefined') return;
  const tg = getTg();
  try {
    if (tg && supports(tg, '6.1') && tg.HapticFeedback) {
      if (kind === 'select') {
        tg.HapticFeedback.selectionChanged?.();
      } else if (kind === 'success' || kind === 'error' || kind === 'warning') {
        tg.HapticFeedback.notificationOccurred?.(kind);
      } else {
        tg.HapticFeedback.impactOccurred?.(kind);
      }
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const patterns: Record<HapticKind, number | number[]> = {
        light: 8,
        medium: 16,
        heavy: 34,
        success: [12, 30, 20],
        error: [30, 30, 30],
        warning: 24,
        select: 6,
      };
      navigator.vibrate(patterns[kind]);
    }
  } catch {
    /* haptics must never break gameplay */
  }
}

export function cloudGet(key: string): Promise<string | null> {
  const tg = getTg();
  if (!tg || !supports(tg, '6.9')) return Promise.resolve(null);
  const storage = tg.CloudStorage;
  if (!storage || typeof storage.getItem !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 1400);
    try {
      storage.getItem(key, (err: unknown, value: string | null) => {
        finish(err ? null : typeof value === 'string' ? value : null);
      });
    } catch {
      finish(null);
    }
  });
}

export function cloudSet(key: string, value: string): void {
  const tg = getTg();
  if (!tg || !supports(tg, '6.9')) return;
  const storage = tg.CloudStorage;
  if (!storage || typeof storage.setItem !== 'function') return;
  if (value.length > 4096) return;
  try {
    storage.setItem(key, value, () => {
      /* best effort: local copy is already saved */
    });
  } catch {
    /* ignore */
  }
}

export function openTelegramShare(url: string): boolean {
  const tg = getTg();
  try {
    if (tg && supports(tg, '6.1') && typeof tg.openTelegramLink === 'function') {
      tg.openTelegramLink(url);
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}
