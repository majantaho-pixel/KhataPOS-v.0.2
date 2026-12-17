import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {
  applyThemeToDocument,
  getColorThemePreset,
  getSystemPrefersDark,
  readStoredColorThemePreference,
  readStoredThemePreference,
} from './utils/themeManager';

const initialColorTheme = readStoredColorThemePreference();
const initialPreset = getColorThemePreset(initialColorTheme);
applyThemeToDocument(readStoredThemePreference(), getSystemPrefersDark(), initialColorTheme);
document.documentElement.style.setProperty('--khata-boot-bg', initialPreset.splashBg);
document.documentElement.style.backgroundColor = initialPreset.splashBg;
const initialRoot = document.getElementById('root');
if (initialRoot) {
  initialRoot.style.backgroundColor = initialPreset.splashBg;
}

try {
  const isNativeCapacitor = Boolean(
    (window as unknown as {Capacitor?: {isNativePlatform?: () => boolean}}).Capacitor?.isNativePlatform?.()
  );
  if (!isNativeCapacitor && 'serviceWorker' in navigator) {
    registerSW({
      immediate: true,
      onRegisterError() {
        // Ignore SW registration errors in restricted iframe contexts
      },
    });
  }
} catch {
  // Ignore SW setup errors in restricted environments
}

createRoot(document.getElementById('root')!).render(<App />);
