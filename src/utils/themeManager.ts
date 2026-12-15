import type { AppTheme } from '../types.ts';
import { STORAGE_KEY } from '../data/defaultData.ts';

export const THEME_PREFERENCE_STORAGE_KEY = 'khatapos_theme_pref';

export function normalizeAppTheme(value: unknown): AppTheme {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value;
  }
  return 'system';
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function resolveEffectiveTheme(
  theme: AppTheme,
  systemPrefersDark: boolean
): 'light' | 'dark' {
  if (theme === 'light') return 'light';
  if (theme === 'dark') return 'dark';
  return systemPrefersDark ? 'dark' : 'light';
}

export function readStoredThemePreference(): AppTheme {
  if (typeof localStorage === 'undefined') return 'system';
  try {
    const direct = localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY);
    if (direct === 'light' || direct === 'dark' || direct === 'system') {
      return direct;
    }
    const rawState = localStorage.getItem(STORAGE_KEY);
    if (rawState) {
      const parsed = JSON.parse(rawState) as { theme?: unknown };
      return normalizeAppTheme(parsed?.theme);
    }
  } catch {
    // ignore storage errors
  }
  return 'system';
}

export function saveStoredThemePreference(theme: AppTheme): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(THEME_PREFERENCE_STORAGE_KEY, normalizeAppTheme(theme));
  } catch {
    // ignore storage quota errors
  }
}

export function applyThemeToDocument(
  theme: AppTheme,
  systemPrefersDark = getSystemPrefersDark()
): 'light' | 'dark' {
  const normalized = normalizeAppTheme(theme);
  const effective = resolveEffectiveTheme(normalized, systemPrefersDark);

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('dark', effective === 'dark');
    root.dataset.theme = effective;
    root.dataset.themePreference = normalized;
    root.style.colorScheme = effective;

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', effective === 'dark' ? '#0b1117' : '#059669');
    }
  }

  return effective;
}

export function subscribeToSystemThemeChange(
  onChange: (prefersDark: boolean) => void
): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  let mql: MediaQueryList;
  try {
    mql = window.matchMedia('(prefers-color-scheme: dark)');
  } catch {
    return () => {};
  }

  const handler = (event?: MediaQueryListEvent) => {
    const next = typeof event?.matches === 'boolean' ? event.matches : mql.matches;
    onChange(next);
  };

  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler);
    return () => {
      mql.removeEventListener('change', handler);
    };
  }

  // Legacy Android WebView compatibility
  const legacyMql = mql as MediaQueryList & {
    addListener?: (cb: (e: MediaQueryListEvent) => void) => void;
    removeListener?: (cb: (e: MediaQueryListEvent) => void) => void;
  };
  if (typeof legacyMql.addListener === 'function') {
    legacyMql.addListener(handler);
    return () => {
      legacyMql.removeListener?.(handler);
    };
  }

  return () => {};
}
