import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={
          compact
            ? 'min-h-[36px] px-3 py-1.5 rounded-xl khata-btn-primary text-white text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap'
            : 'min-h-[44px] px-4 py-2 rounded-xl khata-btn-primary text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap'
        }
      >
        <Download className="w-4 h-4" />
        <span>Install KhataPOS</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className={
          compact
            ? 'min-h-[36px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#273545] khata-surface-muted bg-white dark:bg-[#192330] text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap'
            : 'min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-[#273545] khata-surface-muted bg-white dark:bg-[#192330] text-slate-800 dark:text-slate-100 text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap'
        }
      >
        <Smartphone className="w-4 h-4 khata-text-accent" />
        <span>{isIOS ? 'Install on iPhone' : 'Install App'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-xs"
          onClick={() => setShowGuide(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full sm:max-w-sm khata-card bg-white dark:bg-[#131b24] border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Install KhataPOS on Home Screen
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close"
                className="min-h-[40px] min-w-[40px] -mr-2 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#192330]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-3 p-3 khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl mb-3">
              <img
                src="/pwa-192x192.png"
                alt="KhataPOS App Icon"
                className="w-12 h-12 rounded-xl shrink-0"
              />
              <div>
                <div className="text-sm font-bold text-slate-900 dark:text-slate-100">KhataPOS</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Home screen icon ready · Works offline
                </div>
              </div>
            </div>

            {isIOS ? (
              <ol className="text-sm text-slate-600 dark:text-slate-300 space-y-2 pl-4 list-decimal">
                <li>
                  Tap the <strong>Share</strong> icon in Safari’s bottom toolbar.
                </li>
                <li>
                  Scroll down and tap <strong>Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong>Add</strong> to place the KhataPOS logo on your screen.
                </li>
              </ol>
            ) : (
              <ol className="text-sm text-slate-600 dark:text-slate-300 space-y-2 pl-4 list-decimal">
                <li>
                  Open the browser menu (<strong>⋮</strong> in Chrome or Edge).
                </li>
                <li>
                  Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </li>
                <li>
                  KhataPOS will install with its green ledger logo on your home screen.
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-4 w-full min-h-[44px] khata-btn-primary text-white font-semibold text-sm rounded-xl transition-colors"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
};
