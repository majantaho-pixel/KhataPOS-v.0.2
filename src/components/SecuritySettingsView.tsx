import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  KeyRound,
  Fingerprint,
  Lock,
  Copy,
  Check,
  AlertTriangle,
} from 'lucide-react';
import { SecuritySettings } from '../types';
import {
  authenticateWithBiometrics,
  checkBiometricAvailability,
  clearFailedSecurityState,
  generateRecoveryKey,
  hashSecretValue,
  isSecurityConfigured,
  isValidPinFormat,
  registerWebBiometricCredential,
  verifySecretHashWithMigration,
} from '../utils/security';

interface SecuritySettingsViewProps {
  security: SecuritySettings;
  onUpdateSecurity: (next: SecuritySettings) => void;
  onLockNow: () => void;
  onNotify: (msg: string) => void;
  compact?: boolean;
}

export const SecuritySettingsView: React.FC<SecuritySettingsViewProps> = ({
  security,
  onUpdateSecurity,
  onLockNow,
  onNotify,
  compact = false,
}) => {
  const [biometricCap, setBiometricCap] = useState<{
    available: boolean;
    strongKeystore?: boolean;
    mode: 'android' | 'webauthn' | 'none';
  }>({ available: false, mode: 'none' });

  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  const [removePinInput, setRemovePinInput] = useState('');
  const [showRemovePin, setShowRemovePin] = useState(false);

  const [generatedRecoveryKey, setGeneratedRecoveryKey] = useState<string | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  const hasPin = Boolean(security.pinHash);
  const configured = isSecurityConfigured(security);

  useEffect(() => {
    void checkBiometricAvailability().then(setBiometricCap);
  }, []);

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pinBusy) return;

    if (hasPin) {
      if (!currentPin.trim()) {
        onNotify('Enter your existing PIN first');
        return;
      }
      const check = await verifySecretHashWithMigration(currentPin, security.pinHash);
      if (!check.valid) {
        onNotify('Existing PIN is incorrect');
        return;
      }
    }

    if (!isValidPinFormat(newPin)) {
      onNotify('PIN must be 4 to 6 numeric digits');
      return;
    }
    if (newPin !== confirmPin) {
      onNotify('PIN confirmation does not match');
      return;
    }

    setPinBusy(true);
    try {
      const pinHash = await hashSecretValue(newPin);
      const recoveryKey = generateRecoveryKey();
      const recoveryCodeHash = await hashSecretValue(recoveryKey);

      onUpdateSecurity({
        ...clearFailedSecurityState(security),
        pinHash,
        recoveryCodeHash,
      });

      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      setGeneratedRecoveryKey(recoveryKey);
      onNotify(hasPin ? 'Security PIN changed' : 'Security PIN created');
    } finally {
      setPinBusy(false);
    }
  };

  const handleRemovePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasPin || pinBusy) return;
    setPinBusy(true);
    try {
      const check = await verifySecretHashWithMigration(removePinInput, security.pinHash);
      if (!check.valid) {
        onNotify('Incorrect PIN');
        return;
      }
      const nextBio = Boolean(security.biometricEnabled);
      onUpdateSecurity({
        ...clearFailedSecurityState(security),
        pinHash: null,
        recoveryCodeHash: null,
        appLockEnabled: nextBio ? security.appLockEnabled : false,
      });
      setRemovePinInput('');
      setShowRemovePin(false);
      onNotify('PIN removed');
    } finally {
      setPinBusy(false);
    }
  };

  const handleToggleBiometric = async () => {
    if (security.biometricEnabled) {
      onUpdateSecurity({
        ...security,
        biometricEnabled: false,
        webCredentialId: null,
        appLockEnabled: security.pinHash ? security.appLockEnabled : false,
      });
      onNotify('Biometric authentication disabled');
      return;
    }

    if (!biometricCap.available) {
      onNotify('Biometric hardware is unavailable on this device/browser');
      return;
    }

    if (biometricCap.mode === 'android') {
      const verified = await authenticateWithBiometrics(
        'Confirm your fingerprint or device biometric to enable KhataPOS Biometric Lock'
      );
      if (!verified) {
        onNotify('Biometric verification cancelled');
        return;
      }
      onUpdateSecurity({
        ...security,
        biometricEnabled: true,
      });
      onNotify('Android Biometric authentication enabled');
      return;
    }

    if (biometricCap.mode === 'webauthn') {
      const credId = await registerWebBiometricCredential();
      if (!credId) {
        onNotify('Device biometric setup was cancelled or unsupported');
        return;
      }
      onUpdateSecurity({
        ...security,
        biometricEnabled: true,
        webCredentialId: credId,
      });
      onNotify('Biometric authentication enabled');
    }
  };

  const handleToggleAppLock = () => {
    if (!security.appLockEnabled && !configured) {
      onNotify('Create a PIN or enable Biometrics before turning on App Lock');
      return;
    }
    const next = !security.appLockEnabled;
    onUpdateSecurity({
      ...security,
      appLockEnabled: next,
    });
    onNotify(next ? 'App Lock enabled on startup' : 'App Lock disabled');
  };

  const handleCopyRecovery = async () => {
    if (!generatedRecoveryKey) return;
    try {
      await navigator.clipboard.writeText(generatedRecoveryKey);
      setCopiedRecovery(true);
      onNotify('Recovery key copied');
      window.setTimeout(() => setCopiedRecovery(false), 1800);
    } catch {
      onNotify('Copy failed — write down the recovery key manually');
    }
  };

  return (
    <div className={compact ? 'space-y-3.5' : 'space-y-5'}>
      {/* Status Banner */}
      <div className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3.5' : 'p-4 sm:p-5'} flex flex-wrap items-center justify-between gap-3`}>
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              configured
                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
            }`}
          >
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 uppercase tracking-tight">
              SECURITY &amp; APP LOCK
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {configured
                ? 'Customer Clear Khata & Delete Customer actions are protected.'
                : 'Configure a PIN or Biometrics to protect destructive Khata actions.'}
            </p>
          </div>
        </div>

        {configured && (
          <button
            type="button"
            onClick={onLockNow}
            className="min-h-[40px] px-3.5 py-1.5 bg-slate-900 dark:bg-[#192330] dark:border dark:border-[#2c3b4e] hover:bg-slate-800 dark:hover:bg-[#212e3d] text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Lock App Now</span>
          </button>
        )}
      </div>

      {/* Recovery Key Alert when newly generated */}
      {generatedRecoveryKey && (
        <div className="bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-2xl p-4 sm:p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200 font-bold text-sm">
            <AlertTriangle className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            <span>Save Your Owner Recovery Key (Shown Once)</span>
          </div>
          <p className="text-xs text-emerald-800 dark:text-emerald-300">
            Keep this recovery key in a safe place. If you ever forget your PIN, you can reset access offline using this key without losing any store data.
          </p>
          <div className="flex items-center gap-2">
            <div className="flex-1 p-2.5 bg-white dark:bg-[#192330] border border-emerald-200 dark:border-emerald-500/40 rounded-xl font-mono text-sm font-bold text-center text-slate-900 dark:text-slate-100 select-all">
              {generatedRecoveryKey}
            </div>
            <button
              type="button"
              onClick={handleCopyRecovery}
              className="min-h-[42px] px-3.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
            >
              {copiedRecovery ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedRecovery ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>
      )}

      {/* A. Enable / Change PIN Lock */}
      <form
        onSubmit={handleSavePin}
        className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3.5 space-y-3' : 'p-4 sm:p-5 space-y-3.5'}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {hasPin ? 'Change Security PIN' : 'Enable PIN Lock'}
            </h4>
          </div>
          <span
            className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
              hasPin
                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-slate-100 dark:bg-[#192330] text-slate-500 dark:text-slate-400'
            }`}
          >
            {hasPin ? 'PIN Active' : 'Not Set'}
          </span>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Your PIN is hashed with a cryptographic salt (PBKDF2) and is never stored in plain text.
        </p>

        {hasPin && (
          <div>
            <label htmlFor="sec-cur-pin" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Existing PIN
            </label>
            <input
              id="sec-cur-pin"
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={currentPin}
              onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, ''))}
              placeholder="Enter current PIN"
              className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="sec-new-pin" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {hasPin ? 'New PIN (4–6 digits)' : 'Create PIN (4–6 digits)'}
            </label>
            <input
              id="sec-new-pin"
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
              placeholder="e.g. 1234"
              className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>
          <div>
            <label htmlFor="sec-confirm-pin" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Confirm PIN
            </label>
            <input
              id="sec-confirm-pin"
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
              placeholder="Re-enter PIN"
              className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="submit"
            disabled={pinBusy}
            className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs sm:text-sm font-bold rounded-xl transition-colors"
          >
            {hasPin ? 'Update PIN' : 'Enable PIN Lock'}
          </button>

          {hasPin && (
            <button
              type="button"
              onClick={() => setShowRemovePin((prev) => !prev)}
              className="min-h-[44px] px-3.5 py-2 bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl"
            >
              Remove PIN
            </button>
          )}
        </div>

        {hasPin && showRemovePin && (
          <div className="p-3 bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 rounded-xl space-y-2">
            <label htmlFor="sec-rm-pin" className="block text-xs font-semibold text-rose-900 dark:text-rose-200">
              Enter current PIN to disable PIN Lock
            </label>
            <div className="flex gap-2">
              <input
                id="sec-rm-pin"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={removePinInput}
                onChange={(e) => setRemovePinInput(e.target.value.replace(/\D/g, ''))}
                placeholder="Current PIN"
                className="flex-1 min-h-[40px] px-3 py-1.5 text-sm bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-rose-200 dark:border-rose-500/40 rounded-lg"
              />
              <button
                type="button"
                onClick={handleRemovePin}
                className="min-h-[40px] px-3.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg"
              >
                Confirm Remove
              </button>
            </div>
          </div>
        )}
      </form>

      {/* B. Biometric & C. App Login Protection */}
      <div className="bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl divide-y divide-slate-100 dark:divide-[#1e2936]">
        <div className={`${compact ? 'p-3.5' : 'p-4 sm:p-5'} flex items-center justify-between gap-4`}>
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#192330] text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0">
              <Fingerprint className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Enable Biometric Authentication
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {biometricCap.available
                  ? biometricCap.mode === 'android'
                    ? biometricCap.strongKeystore
                      ? 'Hardware Android Keystore BiometricPrompt enabled with PIN fallback.'
                      : 'Uses native Android fingerprint / device biometric hardware. PIN remains available as fallback.'
                    : 'Uses your device platform biometric authenticator with PIN fallback.'
                  : 'Device biometric hardware is not detected in this browser — PIN authentication remains active.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(security.biometricEnabled)}
            onClick={handleToggleBiometric}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-colors shrink-0 ${
              security.biometricEnabled
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-100 dark:bg-[#192330] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-[#273545] hover:bg-slate-200 dark:hover:bg-[#212e3d]'
            }`}
          >
            {security.biometricEnabled ? 'Enabled' : 'Enable'}
          </button>
        </div>

        <div className={`${compact ? 'p-3.5' : 'p-4 sm:p-5'} flex items-center justify-between gap-4`}>
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#192330] text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">App Login Protection (App Lock)</h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Require PIN or biometric authentication when opening KhataPOS and when resuming from the background.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(security.appLockEnabled)}
            onClick={handleToggleAppLock}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-colors shrink-0 ${
              security.appLockEnabled
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-100 dark:bg-[#192330] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-[#273545] hover:bg-slate-200 dark:hover:bg-[#212e3d]'
            }`}
          >
            {security.appLockEnabled ? 'On' : 'Off'}
          </button>
        </div>
      </div>
    </div>
  );
};
