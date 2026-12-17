import type { AppColorTheme, AppTheme } from '../types.ts';
import { STORAGE_KEY } from '../data/defaultData.ts';

export const THEME_PREFERENCE_STORAGE_KEY = 'khatapos_theme_pref';
export const COLOR_THEME_STORAGE_KEY = 'khatapos_color_theme';

export interface ColorThemePreset {
  id: AppColorTheme;
  name: string;
  tagline: string;
  anchorHex: string;
  gradientCss: string;
  surfacePreviewBg: string;
  cardPreviewBg: string;
  accentHex: string;
  accentTextHex: string;
  lightThemeColor: string;
  darkThemeColor: string;
  lightStatusBarColor: string;
  darkStatusBarColor: string;
  lightNavBarColor: string;
  darkNavBarColor: string;
  lightIconBars: boolean;
  splashBg: string;
  inherentlyDark?: boolean;
}

export const COLOR_THEME_PRESETS: ColorThemePreset[] = [
  {
    id: 'default',
    name: 'Emerald (Default)',
    tagline: 'Classic KhataPOS green',
    anchorHex: '#059669',
    gradientCss: 'linear-gradient(135deg, #10b981 0%, #059669 52%, #047857 100%)',
    surfacePreviewBg: '#f4f5f7',
    cardPreviewBg: '#ffffff',
    accentHex: '#059669',
    accentTextHex: '#047857',
    lightThemeColor: '#059669',
    darkThemeColor: '#0b1117',
    lightStatusBarColor: '#047857',
    darkStatusBarColor: '#0b1117',
    lightNavBarColor: '#ffffff',
    darkNavBarColor: '#131b24',
    lightIconBars: true,
    splashBg: '#047857',
  },
  {
    id: 'blue',
    name: 'Blue',
    tagline: 'Crisp sky & white dashboard',
    anchorHex: '#0ea5e9',
    gradientCss: 'linear-gradient(135deg, #38bdf8 0%, #0ea5e9 48%, #2563eb 100%)',
    surfacePreviewBg: '#eef7ff',
    cardPreviewBg: '#ffffff',
    accentHex: '#0284c7',
    accentTextHex: '#0369a1',
    lightThemeColor: '#0284c7',
    darkThemeColor: '#07111e',
    lightStatusBarColor: '#0369a1',
    darkStatusBarColor: '#07111e',
    lightNavBarColor: '#f0f8ff',
    darkNavBarColor: '#0d1a2d',
    lightIconBars: true,
    splashBg: '#0369a1',
  },
  {
    id: 'violet',
    name: 'Violet',
    tagline: 'Layered royal violet glow',
    anchorHex: '#7c3aed',
    gradientCss: 'linear-gradient(135deg, #a78bfa 0%, #7c3aed 50%, #5b21b6 100%)',
    surfacePreviewBg: '#f5f1ff',
    cardPreviewBg: '#ffffff',
    accentHex: '#7c3aed',
    accentTextHex: '#6d28d9',
    lightThemeColor: '#7c3aed',
    darkThemeColor: '#0d0a1a',
    lightStatusBarColor: '#5b21b6',
    darkStatusBarColor: '#0d0a1a',
    lightNavBarColor: '#faf7ff',
    darkNavBarColor: '#151029',
    lightIconBars: true,
    splashBg: '#5b21b6',
  },
  {
    id: 'gold',
    name: 'Gold',
    tagline: 'Warm gilded amber finish',
    anchorHex: '#d97706',
    gradientCss: 'linear-gradient(135deg, #fbbf24 0%, #d97706 52%, #b45309 100%)',
    surfacePreviewBg: '#fff9ea',
    cardPreviewBg: '#ffffff',
    accentHex: '#d97706',
    accentTextHex: '#92400e',
    lightThemeColor: '#b45309',
    darkThemeColor: '#161108',
    lightStatusBarColor: '#92400e',
    darkStatusBarColor: '#161108',
    lightNavBarColor: '#fffdf5',
    darkNavBarColor: '#1e160a',
    lightIconBars: true,
    splashBg: '#92400e',
  },
  {
    id: 'turquoise',
    name: 'Turquoise',
    tagline: 'Fresh aqua mint gradient',
    anchorHex: '#46F0D2',
    gradientCss: 'linear-gradient(135deg, #46F0D2 0%, #14b8a6 52%, #0f766e 100%)',
    surfacePreviewBg: '#e8fcf7',
    cardPreviewBg: '#ffffff',
    accentHex: '#0d9488',
    accentTextHex: '#0f766e',
    lightThemeColor: '#0d9488',
    darkThemeColor: '#061414',
    lightStatusBarColor: '#0f766e',
    darkStatusBarColor: '#061414',
    lightNavBarColor: '#f0fdfa',
    darkNavBarColor: '#0a1f1e',
    lightIconBars: true,
    splashBg: '#0f766e',
  },
  {
    id: 'midnight',
    name: 'Midnight',
    tagline: 'Deep navy slate elegance',
    anchorHex: '#131321',
    gradientCss: 'linear-gradient(135deg, #6366f1 0%, #3b3b6b 48%, #131321 100%)',
    surfacePreviewBg: '#131321',
    cardPreviewBg: '#1c1c30',
    accentHex: '#6366f1',
    accentTextHex: '#a5b4fc',
    lightThemeColor: '#131321',
    darkThemeColor: '#131321',
    lightStatusBarColor: '#131321',
    darkStatusBarColor: '#131321',
    lightNavBarColor: '#131321',
    darkNavBarColor: '#131321',
    lightIconBars: false,
    splashBg: '#131321',
    inherentlyDark: true,
  },
  {
    id: 'cream',
    name: 'Cream',
    tagline: 'Soft ivory & warm latte',
    anchorHex: '#FBE2B4',
    gradientCss: 'linear-gradient(135deg, #FBE2B4 0%, #e6b86a 55%, #b45309 100%)',
    surfacePreviewBg: '#fdf2dc',
    cardPreviewBg: '#fffdf8',
    accentHex: '#b45309',
    accentTextHex: '#92400e',
    lightThemeColor: '#b45309',
    darkThemeColor: '#17130d',
    lightStatusBarColor: '#92400e',
    darkStatusBarColor: '#17130d',
    lightNavBarColor: '#fffaf0',
    darkNavBarColor: '#211a11',
    lightIconBars: true,
    splashBg: '#92400e',
  },
];

const COLOR_THEME_SET = new Set<AppColorTheme>([
  'default',
  'violet',
  'blue',
  'gold',
  'turquoise',
  'midnight',
  'cream',
]);

export function normalizeAppTheme(value: unknown): AppTheme {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value;
  }
  return 'system';
}

export function normalizeAppColorTheme(value: unknown): AppColorTheme {
  if (typeof value === 'string' && COLOR_THEME_SET.has(value as AppColorTheme)) {
    return value as AppColorTheme;
  }
  return 'default';
}

export function getColorThemePreset(colorTheme: AppColorTheme): ColorThemePreset {
  const normalized = normalizeAppColorTheme(colorTheme);
  return COLOR_THEME_PRESETS.find((preset) => preset.id === normalized) || COLOR_THEME_PRESETS[0];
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
  systemPrefersDark: boolean,
  colorTheme: AppColorTheme = 'default'
): 'light' | 'dark' {
  if (colorTheme === 'midnight') return 'dark';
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

export function readStoredColorThemePreference(): AppColorTheme {
  if (typeof localStorage === 'undefined') return 'default';
  try {
    const direct = localStorage.getItem(COLOR_THEME_STORAGE_KEY);
    if (direct && COLOR_THEME_SET.has(direct as AppColorTheme)) {
      return direct as AppColorTheme;
    }
    const rawState = localStorage.getItem(STORAGE_KEY);
    if (rawState) {
      const parsed = JSON.parse(rawState) as { colorTheme?: unknown };
      return normalizeAppColorTheme(parsed?.colorTheme);
    }
  } catch {
    // ignore storage errors
  }
  return 'default';
}

export function saveStoredColorThemePreference(colorTheme: AppColorTheme): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(COLOR_THEME_STORAGE_KEY, normalizeAppColorTheme(colorTheme));
  } catch {
    // ignore storage quota errors
  }
}

interface CapacitorBridgeLike {
  isNativePlatform?: () => boolean;
  Plugins?: {
    ReceiptBridge?: {
      setSystemBarTheme?: (opts: {
        colorTheme: string;
        statusBarColor: string;
        navigationBarColor: string;
        lightNavIcons: boolean;
        splashBgColor: string;
      }) => Promise<unknown>;
      setLauncherIcon?: (opts: {
        colorTheme: string;
      }) => Promise<unknown>;
    };
  };
}

export function syncNativeLauncherIcon(colorTheme: AppColorTheme): void {
  if (typeof window === 'undefined') return;
  try {
    const cap = (window as unknown as { Capacitor?: CapacitorBridgeLike }).Capacitor;
    if (!cap?.isNativePlatform?.()) return;
    const bridge = cap.Plugins?.ReceiptBridge;
    if (!bridge || typeof bridge.setLauncherIcon !== 'function') return;

    const normalized = normalizeAppColorTheme(colorTheme);
    void bridge.setLauncherIcon({ colorTheme: normalized }).catch(() => undefined);
  } catch {
    // Ignore native launcher icon sync failures on web / unsupported builds
  }
}

export function syncNativeSystemBarTheme(
  colorTheme: AppColorTheme,
  effective: 'light' | 'dark'
): void {
  if (typeof window === 'undefined') return;
  try {
    const cap = (window as unknown as { Capacitor?: CapacitorBridgeLike }).Capacitor;
    if (!cap?.isNativePlatform?.()) return;
    const bridge = cap.Plugins?.ReceiptBridge;
    if (!bridge || typeof bridge.setSystemBarTheme !== 'function') return;

    const preset = getColorThemePreset(colorTheme);
    const isDark = effective === 'dark' || Boolean(preset.inherentlyDark);
    void bridge
      .setSystemBarTheme({
        colorTheme: preset.id,
        statusBarColor: isDark ? preset.darkStatusBarColor : preset.lightStatusBarColor,
        navigationBarColor: isDark ? preset.darkNavBarColor : preset.lightNavBarColor,
        lightNavIcons: !isDark,
        splashBgColor: preset.splashBg,
      })
      .catch(() => undefined);
  } catch {
    // Ignore native system-bar sync failures on web / unsupported builds
  }
}

export function applyThemeToDocument(
  theme: AppTheme,
  systemPrefersDark = getSystemPrefersDark(),
  colorTheme?: AppColorTheme
): 'light' | 'dark' {
  const normalized = normalizeAppTheme(theme);
  const resolvedColorTheme = normalizeAppColorTheme(
    colorTheme !== undefined ? colorTheme : readStoredColorThemePreference()
  );
  const effective = resolveEffectiveTheme(normalized, systemPrefersDark, resolvedColorTheme);
  const preset = getColorThemePreset(resolvedColorTheme);

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('dark', effective === 'dark');
    root.dataset.theme = effective;
    root.dataset.themePreference = normalized;
    root.dataset.colorTheme = resolvedColorTheme;
    root.style.colorScheme = effective;

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute(
        'content',
        effective === 'dark' ? preset.darkThemeColor : preset.lightThemeColor
      );
    }
  }

  syncNativeSystemBarTheme(resolvedColorTheme, effective);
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
