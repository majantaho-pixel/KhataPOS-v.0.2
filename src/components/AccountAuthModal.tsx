import React, { useEffect, useState } from 'react';
import {
  X,
  Smartphone,
  KeyRound,
  ShieldCheck,
  Copy,
  Check,
  ArrowRight,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import type { KiranaAppState } from '../types';
import {
  fetchCloudConfig,
  recoverAccountWithKeyRemote,
  requestPhoneOtp,
  verifyPhoneOtpAndAuth,
  type AuthSessionResponse,
} from '../utils/cloudSync';

export type AccountAuthMode = 'register' | 'login' | 'recover';

interface AccountAuthModalProps {
  initialMode: AccountAuthMode;
  state: KiranaAppState;
  onClose: () => void;
  onAuthenticated: (result: AuthSessionResponse) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

function getDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'KhataPOS Device';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'Android Phone';
  if (/iphone|ipad/i.test(ua)) return 'iPhone / iPad';
  if (/windows|macintosh|linux/i.test(ua)) return 'Desktop Browser';
  return 'KhataPOS Device';
}

export const AccountAuthModal: React.FC<AccountAuthModalProps> = ({
  initialMode,
  state,
  onClose,
  onAuthenticated,
  onNotify,
}) => {
  const [mode, setMode] = useState<AccountAuthMode>(initialMode);
  const [phone, setPhone] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [deviceName, setDeviceName] = useState(getDefaultDeviceName);
  const [challengeId, setChallengeId] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [recoveryKeyInput, setRecoveryKeyInput] = useState('');
  const [issuedRecoveryKey, setIssuedRecoveryKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [smsConfigured, setSmsConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void fetchCloudConfig(state.cloudServerUrl)
      .then((cfg) => {
        if (active) setSmsConfigured(cfg.smsConfigured);
      })
      .catch(() => {
        if (active) setSmsConfigured(false);
      });
    return () => {
      active = false;
    };
  }, [state.cloudServerUrl]);

  const switchMode = (nextMode: AccountAuthMode) => {
    setMode(nextMode);
    setChallengeId('');
    setOtpInput('');
    setErrorMsg(null);
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smsConfigured) {
      setErrorMsg(
        'Phone OTP requires valid Twilio or SMS_WEBHOOK_URL credentials configured on the server.'
      );
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      const purpose = mode === 'recover' ? 'recover' : mode;
      const res = await requestPhoneOtp(state.cloudServerUrl, phone, purpose);
      setChallengeId(res.challengeId);
      onNotify(`OTP sent via SMS to ${res.phoneE164}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send OTP');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy(true);
    try {
      const purpose = mode === 'recover' ? 'recover' : mode;
      const result = await verifyPhoneOtpAndAuth(state.cloudServerUrl, {
        phone,
        challengeId,
        otp: otpInput.trim(),
        purpose,
        deviceName: deviceName.trim() || getDefaultDeviceName(),
        ownerName: ownerName.trim(),
        existingStoreId: mode === 'register' ? state.storeId : undefined,
        existingSyncSecret: mode === 'register' ? state.syncSecret : undefined,
      });
      await onAuthenticated(result);
      if (result.recoveryKey) {
        setIssuedRecoveryKey(result.recoveryKey);
      } else {
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'OTP verification failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRecoverWithKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy(true);
    try {
      const result = await recoverAccountWithKeyRemote(state.cloudServerUrl, {
        phone,
        recoveryKey: recoveryKeyInput.trim(),
        deviceName: deviceName.trim() || getDefaultDeviceName(),
      });
      await onAuthenticated(result);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Account recovery failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyRecoveryKey = async () => {
    if (!issuedRecoveryKey) return;
    try {
      await navigator.clipboard.writeText(issuedRecoveryKey);
      setCopiedKey(true);
      onNotify('Recovery key copied securely');
    } catch {
      onNotify('Copy the recovery key manually and store it safely');
    }
  };

  if (issuedRecoveryKey) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
      >
        <div className="w-full max-w-md bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-2xl p-6 shadow-2xl space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-lg font-extrabold text-slate-900 dark:text-slate-100">Account Registered</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">Save your permanent Account Recovery Key</p>
            </div>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            If you ever lose access to SMS OTP after reinstalling the app or changing phones, you can use your phone number + this Recovery Key to restore your entire store, Khata, and receipts.
          </p>

          <div className="p-3.5 rounded-xl bg-slate-900 dark:bg-[#0b1117] dark:border dark:border-[#273545] text-white font-mono text-base font-bold tracking-wider text-center select-all">
            {issuedRecoveryKey}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleCopyRecoveryKey}
              className="flex-1 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#192330] text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5"
            >
              {copiedKey ? <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-4 h-4" />}
              <span>{copiedKey ? 'Copied' : 'Copy Recovery Key'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
            >
              I Saved It
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-md bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-2xl p-6 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
              {mode === 'register'
                ? 'Link Store to Cloud Account'
                : mode === 'login'
                  ? 'Sign In & Restore Store'
                  : 'Recover Cloud Account'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Sync bills, Khata ledgers, and receipts securely across devices
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-slate-400 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-[#192330] rounded-xl text-xs font-semibold">
          {(
            [
              { id: 'register', label: 'New Account' },
              { id: 'login', label: 'Sign In' },
              { id: 'recover', label: 'Recovery Key' },
            ] as { id: AccountAuthMode; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => switchMode(tab.id)}
              className={`min-h-[34px] rounded-lg transition-colors ${
                mode === tab.id ? 'bg-white dark:bg-[#233041] text-slate-900 dark:text-slate-100 shadow-xs' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 text-xs text-rose-800 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        {mode === 'recover' ? (
          <form onSubmit={(e) => void handleRecoverWithKey(e)} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Registered Mobile Number
              </label>
              <div className="relative">
                <Smartphone className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="03001234567 or +923001234567"
                  className="w-full min-h-[44px] pl-10 pr-3.5 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Account Recovery Key
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  required
                  value={recoveryKeyInput}
                  onChange={(e) => setRecoveryKeyInput(e.target.value.toUpperCase())}
                  placeholder="KP-XXXX-XXXX-XXXX"
                  className="w-full min-h-[44px] pl-10 pr-3.5 py-2 text-sm font-mono bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Device Name
              </label>
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Shop Counter Phone"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[46px] bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2"
            >
              {busy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
              <span>{busy ? 'Recovering Store...' : 'Recover & Restore Store'}</span>
            </button>
          </form>
        ) : !challengeId ? (
          <form onSubmit={(e) => void handleRequestOtp(e)} className="space-y-3">
            {smsConfigured === false && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 text-xs text-amber-900 dark:text-amber-200 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">SMS Provider Not Configured</p>
                    <p className="mt-0.5 leading-relaxed">
                      Phone OTP authentication is disabled until valid Twilio credentials (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER) or SMS_WEBHOOK_URL are set on the backend server.
                    </p>
                  </div>
                </div>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => switchMode('recover')}
                    className="text-xs font-bold text-amber-950 dark:text-amber-100 underline"
                  >
                    Use Recovery Key instead &rarr;
                  </button>
                )}
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Mobile Phone Number
              </label>
              <div className="relative">
                <Smartphone className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="tel"
                  required
                  disabled={smsConfigured === false}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="03001234567 or +923001234567"
                  className="w-full min-h-[44px] pl-10 pr-3.5 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-50 dark:disabled:bg-[#151e29] disabled:text-slate-400 dark:disabled:text-slate-500"
                />
              </div>
            </div>
            {mode === 'register' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Owner Name (Optional)
                </label>
                <input
                  type="text"
                  disabled={smsConfigured === false}
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="e.g. Haji Tariq"
                  className="w-full min-h-[42px] px-3.5 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-50 dark:disabled:bg-[#151e29] disabled:text-slate-400 dark:disabled:text-slate-500"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Device Name
              </label>
              <input
                type="text"
                disabled={smsConfigured === false}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Shop Counter Phone"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-50 dark:disabled:bg-[#151e29] disabled:text-slate-400 dark:disabled:text-slate-500"
              />
            </div>
            <button
              type="submit"
              disabled={busy || smsConfigured !== true}
              className="w-full min-h-[46px] bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2"
            >
              <span>
                {smsConfigured === null
                  ? 'Checking SMS service...'
                  : smsConfigured === false
                    ? 'SMS Provider Required'
                    : busy
                      ? 'Sending OTP...'
                      : 'Send Verification OTP'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handleVerifyOtp(e)} className="space-y-3">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] text-xs text-slate-600 dark:text-slate-300">
              Enter the 6-digit OTP sent to <strong className="text-slate-900 dark:text-slate-100">{phone}</strong>.
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                6-Digit OTP Code
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                className="w-full min-h-[46px] px-4 py-2 text-center font-mono text-lg font-extrabold tracking-[0.35em] bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setChallengeId('');
                  setOtpInput('');
                  setErrorMsg(null);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-[#273545] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#192330]"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={busy || otpInput.length !== 6}
                className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2"
              >
                {busy && <RefreshCw className="w-4 h-4 animate-spin" />}
                <span>
                  {busy
                    ? 'Verifying...'
                    : mode === 'register'
                      ? 'Verify & Link Store'
                      : 'Verify & Restore Data'}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
