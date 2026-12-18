import React, { useEffect, useRef, useState } from 'react';
import { Fingerprint, KeyRound, Lock, ShieldAlert, X } from 'lucide-react';
import { SecuritySettings } from '../types';
import {
  authenticateWithBiometrics,
  clearFailedSecurityState,
  computeNextFailedSecurityState,
  generateRecoveryKey,
  getLockoutRemainingSeconds,
  hashSecretValue,
  isValidPinFormat,
  verifySecretHashWithMigration,
} from '../utils/security';

interface AuthGateModalProps {
  mode: 'app-lock' | 'action-verify';
  title: string;
  subtitle: string;
  security: SecuritySettings;
  onUpdateSecurity: (next: SecuritySettings) => void;
  onVerified: () => void;
  onCancel?: () => void;
  onOpenSecuritySettings?: () => void;
}

const BIO_SUCCESS_DURATION_MS = 1150;
const BIO_SUCCESS_REDUCED_DURATION_MS = 280;

const BiometricSuccessIndicator: React.FC = () => (
  <svg
    viewBox="0 0 88 88"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="w-20 h-20 mx-auto"
    role="img"
    aria-label="Fingerprint authentication successful"
  >
    <circle cx="44" cy="44" r="38" className="khata-bio-success-fill" />
    <circle
      cx="44"
      cy="44"
      r="38"
      strokeWidth="4"
      strokeLinecap="round"
      transform="rotate(-90 44 44)"
      className="khata-bio-success-ring"
    />
    <path
      d="M27.5 45.2L38.4 56.1L61 33.5"
      strokeWidth="4.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="khata-bio-success-check"
    />
  </svg>
);

export const AuthGateModal: React.FC<AuthGateModalProps> = ({
  mode,
  title,
  subtitle,
  security,
  onUpdateSecurity,
  onVerified,
  onCancel,
  onOpenSecuritySettings,
}) => {
  const [pinInput, setPinInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [bioSuccess, setBioSuccess] = useState(false);
  const bioTimerRef = useRef<number | null>(null);
  const onVerifiedRef = useRef(onVerified);
  onVerifiedRef.current = onVerified;
  const [lockSeconds, setLockSeconds] = useState(() =>
    getLockoutRemainingSeconds(security)
  );

  // Recovery flow state
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [issuedRecoveryKey, setIssuedRecoveryKey] = useState<string | null>(null);

  const hasPin = Boolean(security.pinHash);
  const hasBiometric = Boolean(security.biometricEnabled);
  const isConfigured = hasPin || hasBiometric;

  useEffect(() => {
    const updateTimer = () => {
      setLockSeconds(getLockoutRemainingSeconds(security));
    };
    updateTimer();
    const id = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(id);
  }, [security]);

  useEffect(() => {
    return () => {
      if (bioTimerRef.current !== null) {
        window.clearTimeout(bioTimerRef.current);
        bioTimerRef.current = null;
      }
    };
  }, []);

  const tryBiometricAuth = async () => {
    if (!hasBiometric || busy || bioSuccess) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const ok = await authenticateWithBiometrics(subtitle, security.webCredentialId);
      if (ok) {
        onUpdateSecurity(clearFailedSecurityState(security));
        if (mode === 'app-lock') {
          setBioSuccess(true);
          const prefersReduced =
            typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          const delayMs = prefersReduced
            ? BIO_SUCCESS_REDUCED_DURATION_MS
            : BIO_SUCCESS_DURATION_MS;
          bioTimerRef.current = window.setTimeout(() => {
            bioTimerRef.current = null;
            onVerifiedRef.current();
          }, delayMs);
        } else {
          onVerified();
        }
      } else {
        setErrorMsg(
          hasPin
            ? 'Biometric check not completed. Enter your PIN below.'
            : 'Biometric authentication failed. Please try again.'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (hasBiometric && lockSeconds === 0) {
      void tryBiometricAuth();
    }
    // Run once on mount when modal opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasPin || busy || bioSuccess) return;

    const remaining = getLockoutRemainingSeconds(security);
    if (remaining > 0) {
      setLockSeconds(remaining);
      setErrorMsg(`Too many attempts. Try again in ${remaining}s.`);
      return;
    }

    if (!pinInput.trim()) {
      setErrorMsg('Enter your security PIN');
      return;
    }

    setBusy(true);
    setErrorMsg('');
    try {
      const check = await verifySecretHashWithMigration(pinInput, security.pinHash);
      if (check.valid) {
        onUpdateSecurity({
          ...clearFailedSecurityState(security),
          ...(check.migratedHash ? { pinHash: check.migratedHash } : {}),
        });
        setPinInput('');
        onVerified();
      } else {
        const nextSec = computeNextFailedSecurityState(security);
        onUpdateSecurity(nextSec);
        const nextWait = getLockoutRemainingSeconds(nextSec);
        setPinInput('');
        setErrorMsg(
          nextWait > 0
            ? `Incorrect PIN. Locked for ${nextWait}s to prevent unauthorized attempts.`
            : `Incorrect PIN (${Math.max(0, 5 - (nextSec.failedAttempts || 0))} attempts remaining before cooldown).`
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRecoverPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!security.recoveryCodeHash) {
      setErrorMsg('No recovery key was configured for this store.');
      return;
    }
    if (!isValidPinFormat(newPinInput)) {
      setErrorMsg('New PIN must be 4 to 6 numeric digits.');
      return;
    }
    if (newPinInput !== confirmPinInput) {
      setErrorMsg('New PIN confirmation does not match.');
      return;
    }

    setBusy(true);
    setErrorMsg('');
    try {
      const normalizedKey = recoveryInput.trim().toUpperCase();
      const recCheck = await verifySecretHashWithMigration(normalizedKey, security.recoveryCodeHash);
      if (!recCheck.valid) {
        setErrorMsg('Invalid Owner Recovery Key.');
        return;
      }

      const nextPinHash = await hashSecretValue(newPinInput);
      const nextRecoveryKey = generateRecoveryKey();
      const nextRecoveryHash = await hashSecretValue(nextRecoveryKey);

      onUpdateSecurity({
        ...clearFailedSecurityState(security),
        pinHash: nextPinHash,
        recoveryCodeHash: nextRecoveryHash,
      });
      setIssuedRecoveryKey(nextRecoveryKey);
    } finally {
      setBusy(false);
    }
  };

  if (!isConfigured) {
    return (
      <div
        className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/65 dark:bg-slate-950/80 backdrop-blur-xs p-4"
        role="dialog"
        aria-modal="true"
      >
        <div className="w-full max-w-md khata-card bg-white dark:bg-[#131b24] border dark:border-[#273545] rounded-2xl p-6 shadow-2xl space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Security Setup Required</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Protected Customer Action</p>
              </div>
            </div>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                aria-label="Close"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d]"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 rounded-xl p-3.5">
            To protect customer accounts against accidental or unauthorized clearing or deletion, please configure a PIN or Biometric Lock in{' '}
            <strong>Settings &rarr; Security &amp; App Lock</strong> first.
          </p>

          <div className="grid grid-cols-2 gap-2.5">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="min-h-[44px] px-4 py-2 khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-100 text-sm font-semibold rounded-xl"
              >
                Cancel
              </button>
            )}
              {onOpenSecuritySettings && (
              <button
                type="button"
                onClick={onOpenSecuritySettings}
                className="min-h-[44px] px-4 py-2 khata-btn-primary text-white text-sm font-bold rounded-xl"
              >
                Open Security Setup
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`fixed inset-0 z-[90] flex items-center justify-center p-4 ${
        mode === 'app-lock'
          ? 'khata-lock-backdrop backdrop-blur-md'
          : 'bg-slate-950/65 dark:bg-slate-950/80 backdrop-blur-xs'
      }`}
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-sm khata-card bg-white dark:bg-[#131b24] border dark:border-[#273545] rounded-2xl p-6 shadow-2xl space-y-4">
        {bioSuccess && mode === 'app-lock' ? (
          <div className="py-6 flex flex-col items-center justify-center text-center gap-4" role="status" aria-live="polite">
            <BiometricSuccessIndicator />
            <div className="space-y-1">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Authenticated
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Opening KhataPOS...
              </p>
            </div>
          </div>
        ) : (
        <>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl khata-badge-accent border flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">{title}</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
            </div>
          </div>
          {mode === 'action-verify' && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel verification"
              className="min-h-[40px] min-w-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {errorMsg && (
          <div className="p-3 bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 rounded-xl text-xs font-semibold text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        {issuedRecoveryKey ? (
          <div className="space-y-3">
            <div className="p-3.5 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-xl space-y-1.5">
              <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                PIN Reset Complete · Save Your New Recovery Key
              </p>
              <div className="p-2.5 bg-white dark:bg-[#0e151d] border border-emerald-200 dark:border-emerald-500/35 rounded-lg font-mono text-sm font-bold text-center text-slate-900 dark:text-slate-100 select-all">
                {issuedRecoveryKey}
              </div>
              <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                Write this key down safely. It is shown once and lets you reset your PIN if forgotten.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setIssuedRecoveryKey(null);
                setRecoveryMode(false);
                onVerified();
              }}
              className="w-full min-h-[44px] khata-btn-primary text-white text-sm font-bold rounded-xl"
            >
              Continue
            </button>
          </div>
        ) : recoveryMode ? (
          <form onSubmit={handleRecoverPin} className="space-y-3">
            <div>
              <label htmlFor="sec-rec-key" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Owner Recovery Key
              </label>
              <input
                id="sec-rec-key"
                type="text"
                value={recoveryInput}
                onChange={(e) => setRecoveryInput(e.target.value)}
                placeholder="KP-XXXX-XXXX"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono uppercase bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
              />
            </div>
            <div>
              <label htmlFor="sec-rec-pin" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                New 4–6 Digit PIN
              </label>
              <input
                id="sec-rec-pin"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={newPinInput}
                onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, ''))}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
              />
            </div>
            <div>
              <label htmlFor="sec-rec-pin2" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Confirm New PIN
              </label>
              <input
                id="sec-rec-pin2"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={confirmPinInput}
                onChange={(e) => setConfirmPinInput(e.target.value.replace(/\D/g, ''))}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setRecoveryMode(false);
                  setErrorMsg('');
                }}
                className="min-h-[42px] khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-xl"
              >
                Back to PIN
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[42px] khata-btn-primary text-white text-xs font-bold rounded-xl"
              >
                Reset PIN
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            {hasBiometric && (
              <button
                type="button"
                disabled={busy || lockSeconds > 0}
                onClick={tryBiometricAuth}
                className="w-full min-h-[46px] px-4 py-2.5 khata-btn-soft border text-sm font-bold rounded-xl flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
              >
                <Fingerprint className="w-5 h-5" />
                <span>{busy ? 'Waiting for Biometric...' : 'Verify with Biometric'}</span>
              </button>
            )}

            {hasPin && (
              <form onSubmit={handlePinSubmit} className="space-y-3">
                <div>
                  <label htmlFor="auth-pin-input" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Enter Security PIN
                  </label>
                  <input
                    id="auth-pin-input"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={pinInput}
                    disabled={lockSeconds > 0}
                    onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="4–6 digit PIN"
                    autoFocus={!hasBiometric}
                    className="w-full min-h-[46px] px-3.5 py-2 text-lg font-bold tracking-[0.3em] text-center tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
                  />
                </div>

                <button
                  type="submit"
                  disabled={busy || lockSeconds > 0}
                  className="w-full min-h-[46px] khata-btn-primary disabled:opacity-50 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2 transition-colors"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>
                    {lockSeconds > 0 ? `Locked (${lockSeconds}s)` : 'Verify PIN'}
                  </span>
                </button>
              </form>
            )}

            {hasPin && security.recoveryCodeHash && (
              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryMode(true);
                    setErrorMsg('');
                  }}
                  className="text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 underline underline-offset-4"
                >
                  Forgot PIN? Use Owner Recovery Key
                </button>
              </div>
            )}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
};
