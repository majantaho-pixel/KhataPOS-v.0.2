import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  applyPwaIncrementalUpdate,
  cancelNativeApkDownload,
  checkForAppUpdate,
  formatApkFileSize,
  installCachedAndroidApk,
  openAndroidInstallPermissionSettings,
  startNativeApkDownloadAndInstall,
  startNativeOtaDeltaUpdate,
  subscribeInstallStatus,
  subscribeUpdateDownloadProgress,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
} from '../utils/appUpdater';
import { formatDate } from '../data/defaultData';

export interface PreUpdateSafetyBackupResult {
  attempted: boolean;
  saved: boolean;
  folderSelected: boolean;
  fileName?: string;
  folderLabel?: string;
  error?: string;
}

interface AppUpdateModalProps {
  initialCheckResult?: UpdateCheckResult | null;
  onBeforeNativeUpdate?: () => Promise<PreUpdateSafetyBackupResult>;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

type UpdatePhase =
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'needs_permission'
  | 'installing'
  | 'installed'
  | 'error';

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  initialCheckResult = null,
  onBeforeNativeUpdate,
  onClose,
  onNotify,
}) => {
  const [phase, setPhase] = useState<UpdatePhase>(() => {
    if (initialCheckResult?.updateAvailable) {
      return 'available';
    }
    if (initialCheckResult && !initialCheckResult.updateAvailable) {
      return 'up_to_date';
    }
    return 'checking';
  });
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(initialCheckResult);
  const [progress, setProgress] = useState<UpdateDownloadProgress>({
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    phase: 'downloading',
  });
  const [installNote, setInstallNote] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [preUpdateBackupResult, setPreUpdateBackupResult] =
    useState<PreUpdateSafetyBackupResult | null>(null);
  const mountedRef = useRef(true);
  const checkInProgressRef = useRef(false);
  const downloadActionLockRef = useRef(false);
  const installUnsubRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (installUnsubRef.current) {
        void installUnsubRef.current().catch(() => undefined);
        installUnsubRef.current = null;
      }
    };
  }, []);

  const ensureInstallStatusListener = useCallback(async () => {
    if (installUnsubRef.current) {
      await installUnsubRef.current().catch(() => undefined);
      installUnsubRef.current = null;
    }
    installUnsubRef.current = await subscribeInstallStatus((ev) => {
      if (!mountedRef.current) return;
      if (ev.status === 'pending_user_action') {
        setInstallNote(
          ev.message || 'Tap Update in the Android confirmation dialog to install over the existing app.'
        );
        setPhase('installing');
      } else if (ev.status === 'success') {
        setInstallNote(ev.message || 'Update installed! All existing store & Khata data were preserved.');
        setPhase('installed');
      } else if (ev.status === 'error') {
        if (/cancel/i.test(ev.message || '')) {
          setErrorMessage('');
          setInstallNote('');
          setPhase('available');
          onNotify?.('Installation cancelled — downloaded APK saved for reuse.');
        } else {
          setErrorMessage(ev.message || 'Android PackageInstaller could not complete the update.');
          setPhase('error');
        }
      }
    });
  }, [onNotify]);

  const startDownloadAndInstall = useCallback(
    async (targetResult: UpdateCheckResult) => {
      if (!targetResult.updateAvailable || targetResult.updateKind === 'none') {
        setPhase('up_to_date');
        return;
      }
      if (downloadActionLockRef.current) {
        return;
      }
      downloadActionLockRef.current = true;
      try {

      // Best-effort pre-update safety backup into the configured backup folder (never blocks update)
      if (onBeforeNativeUpdate) {
        try {
          const backupRes = await onBeforeNativeUpdate();
          if (mountedRef.current) {
            setPreUpdateBackupResult(backupRes);
          }
        } catch {
          // Never block app updates if pre-update safety backup fails
        }
      }

      // 1. Native Android OTA Delta Update (downloads ONLY changed files in background)
      if (targetResult.updateKind === 'ota_delta' && targetResult.otaManifest) {
        setErrorMessage('');
        setInstallNote('');
        setProgress({
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 0,
          phase: 'delta_downloading',
        });
        setPhase('downloading');

        let progressUnsub: (() => Promise<void>) | null = null;
        try {
          progressUnsub = await subscribeUpdateDownloadProgress((p) => {
            if (mountedRef.current) {
              setProgress(p);
            }
          });

          const otaRes = await startNativeOtaDeltaUpdate(
            targetResult.otaManifest,
            targetResult.bundleZipAsset
          );
          if (!mountedRef.current) return;

          if (otaRes.applied) {
            const changedLabel =
              otaRes.changedFilesCount === 1
                ? '1 changed file'
                : `${otaRes.changedFilesCount} changed files`;
            const dlSize = formatApkFileSize(otaRes.downloadedBytes);
            setInstallNote(
              `Updated ${changedLabel}${dlSize ? ` (${dlSize})` : ''} and reused ${otaRes.reusedFilesCount} unchanged files locally. Reloading KhataPOS...`
            );
            setPhase('installed');
            onNotify?.('App updated in background!');
          } else {
            setErrorMessage('Background delta update could not be applied.');
            setPhase('error');
          }
        } catch (err) {
          if (!mountedRef.current) return;
          const msg = err instanceof Error ? err.message : 'Background update failed.';
          if (/cancel/i.test(msg)) {
            setPhase('available');
            onNotify?.('Update cancelled');
          } else {
            setErrorMessage(msg);
            setPhase('error');
          }
        } finally {
          if (progressUnsub) {
            await progressUnsub().catch(() => undefined);
          }
        }
        return;
      }

      // 2. Web / PWA incremental Service Worker update (never downloads full APK)
      if (targetResult.updateKind === 'pwa_sw') {
        setErrorMessage('');
        setInstallNote('Updating changed app files in background...');
        setProgress({
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 65,
          phase: 'delta_downloading',
        });
        setPhase('downloading');
        try {
          await applyPwaIncrementalUpdate();
          if (!mountedRef.current) return;
          setInstallNote('Updated app files applied. Reloading...');
          setPhase('installed');
        } catch (err) {
          if (!mountedRef.current) return;
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to apply web update.'
          );
          setPhase('error');
        }
        return;
      }

      // 3. Native APK fallback (only for older pre-OTA APKs or native shell upgrades)
      const asset = targetResult.apkAsset;
      if (!asset) return;

      if (!targetResult.installedInfo.isNativeAndroid) {
        onNotify?.('Web app is managed incrementally via Service Worker.');
        setPhase('up_to_date');
        return;
      }

      if (!targetResult.installedInfo.nativePluginAvailable) {
        setErrorMessage(
          'In-app Android updater bridge is unavailable in this older APK build.'
        );
        setPhase('error');
        return;
      }

      setErrorMessage('');
      setInstallNote('');
      setProgress({
        downloadedBytes: 0,
        totalBytes: asset.size || 0,
        percent: 0,
        phase: 'downloading',
      });
      setPhase('downloading');

      let progressUnsub: (() => Promise<void>) | null = null;
      try {
        await ensureInstallStatusListener();
        progressUnsub = await subscribeUpdateDownloadProgress((p) => {
          if (mountedRef.current) {
            setProgress(p);
          }
        });

        const res = await startNativeApkDownloadAndInstall(
          asset,
          targetResult.latestVersionLabel,
          {
            expectedVersionCode: targetResult.latestVersionCode ?? undefined,
            expectedSha256: targetResult.apkSha256 ?? undefined,
          }
        );
        if (!mountedRef.current) return;

        if (res.needsInstallPermission) {
          setPhase('needs_permission');
        } else if (res.started) {
          setPhase((prev) => (prev === 'installed' || prev === 'error' ? prev : 'installing'));
        } else {
          setErrorMessage('Unable to start Android PackageInstaller.');
          setPhase('error');
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const msg = err instanceof Error ? err.message : 'Download failed. Please try again.';
        if (/cancel/i.test(msg)) {
          setPhase('available');
          onNotify?.('Update download cancelled');
        } else {
          setErrorMessage(msg);
          setPhase('error');
        }
      } finally {
        if (progressUnsub) {
          await progressUnsub().catch(() => undefined);
        }
      }
      } finally {
        downloadActionLockRef.current = false;
      }
    },
    [ensureInstallStatusListener, onBeforeNativeUpdate, onNotify]
  );

  const runUpdateCheck = useCallback(async () => {
    if (checkInProgressRef.current || downloadActionLockRef.current) {
      return;
    }
    checkInProgressRef.current = true;
    setPhase('checking');
    setErrorMessage('');
    try {
      const result = await checkForAppUpdate();
      if (!mountedRef.current) return;
      setCheckResult(result);
      // Metadata check NEVER auto-downloads: user must explicitly tap "Update Now".
      if (result.updateAvailable && result.updateKind !== 'none') {
        setPhase('available');
      } else {
        setPhase('up_to_date');
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMessage(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to check for updates. Please try again.'
      );
      setPhase('error');
    } finally {
      checkInProgressRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (initialCheckResult) {
      setCheckResult(initialCheckResult);
      setPhase(
        initialCheckResult.updateAvailable && initialCheckResult.updateKind !== 'none'
          ? 'available'
          : 'up_to_date'
      );
      return;
    }
    void runUpdateCheck();
  }, [initialCheckResult, runUpdateCheck]);

  const handleDownloadAndInstall = async () => {
    if (!checkResult || !checkResult.updateAvailable || checkResult.updateKind === 'none') return;
    await startDownloadAndInstall(checkResult);
  };

  const handleCancelDownload = async () => {
    await cancelNativeApkDownload().catch(() => undefined);
  };

  const handleGrantInstallPermission = async () => {
    setPermissionBusy(true);
    try {
      await ensureInstallStatusListener();
      const res = await openAndroidInstallPermissionSettings();
      if (!mountedRef.current) return;
      if (res.granted) {
        const installRes = await installCachedAndroidApk({
          assetId: checkResult?.apkAsset?.id,
          expectedVersionCode: checkResult?.latestVersionCode ?? undefined,
          expectedSha256: checkResult?.apkSha256 ?? undefined,
        });
        if (!mountedRef.current) return;
        if (installRes.started) {
          setPhase((prev) => (prev === 'installed' || prev === 'error' ? prev : 'installing'));
        } else if (installRes.needsInstallPermission) {
          onNotify?.('Enable "Allow from this source" in Android Settings first');
        }
      } else {
        onNotify?.('Enable "Allow from this source" and tap Install Downloaded Update');
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to open install permission settings.'
      );
      setPhase('error');
    } finally {
      if (mountedRef.current) {
        setPermissionBusy(false);
      }
    }
  };

  const handleRetryCachedInstall = async () => {
    try {
      await ensureInstallStatusListener();
      const installRes = await installCachedAndroidApk({
        assetId: checkResult?.apkAsset?.id,
        expectedVersionCode: checkResult?.latestVersionCode ?? undefined,
        expectedSha256: checkResult?.apkSha256 ?? undefined,
      });
      if (!mountedRef.current) return;
      if (installRes.needsInstallPermission) {
        setPhase('needs_permission');
      } else if (installRes.started) {
        setPhase((prev) => (prev === 'installed' || prev === 'error' ? prev : 'installing'));
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to open Android PackageInstaller.');
      setPhase('error');
    }
  };

  const isDeltaFlow =
    checkResult?.updateKind === 'ota_delta' ||
    checkResult?.updateKind === 'pwa_sw' ||
    progress.phase === 'delta_downloading' ||
    progress.phase === 'applying';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 dark:bg-slate-950/75 backdrop-blur-xs p-0 sm:p-4 no-print"
      onClick={phase === 'downloading' ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-update-modal-title"
    >
      <div
        className="w-full sm:max-w-md bg-white dark:bg-[#131b24] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#273545] max-h-[90dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto mb-3 sm:hidden" />

        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h3 id="app-update-modal-title" className="text-base font-extrabold text-slate-900 dark:text-slate-100">
                Auto Update
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isDeltaFlow ? 'Background Delta Sync' : 'Main Update Source'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={phase === 'downloading'}
            aria-label="Close auto update dialog"
            className="min-h-[40px] min-w-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d] disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Version Comparison Bar */}
        {checkResult && (
          <div className="grid grid-cols-2 gap-2.5 mb-4 text-xs">
            <div className="p-3 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl">
              <span className="block text-slate-500 dark:text-slate-400">Installed Version</span>
              <span className="font-bold text-slate-900 dark:text-slate-100 mt-0.5 block tabular-nums">
                {checkResult.currentVersionLabel}
              </span>
            </div>
            <div className="p-3 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl">
              <span className="block text-slate-500 dark:text-slate-400">Latest Version</span>
              <span className="font-bold text-slate-900 dark:text-slate-100 mt-0.5 block tabular-nums">
                {checkResult.latestVersionLabel}
              </span>
            </div>
          </div>
        )}

        {preUpdateBackupResult && preUpdateBackupResult.saved && preUpdateBackupResult.fileName && (
          <div className="mb-3 p-3 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-xl text-[11px] text-emerald-900 dark:text-emerald-200">
            <strong>Safety Backup Saved:</strong> {preUpdateBackupResult.fileName}
            {preUpdateBackupResult.folderLabel ? ` in ${preUpdateBackupResult.folderLabel}` : ''}
          </div>
        )}

        {preUpdateBackupResult &&
          !preUpdateBackupResult.saved &&
          checkResult?.updateKind === 'native_apk' && (
            <div className="mb-3 p-3 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 rounded-xl text-[11px] text-amber-900 dark:text-amber-200">
              {preUpdateBackupResult.folderSelected
                ? `Could not auto-save pre-update safety backup (${preUpdateBackupResult.error || 'folder unreachable'}). Existing app data stays preserved on compatible updates.`
                : 'Tip: Select a Backup Folder in Settings › Backup & Restore to keep automatic safety copies before future APK upgrades.'}
            </div>
          )}

        {/* Phase 1: Checking */}
        {phase === 'checking' && (
          <div className="p-5 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-2xl text-center space-y-2.5">
            <RefreshCw className="w-6 h-6 text-emerald-600 dark:text-emerald-400 animate-spin mx-auto" />
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Checking for updates...
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Checking published version metadata cleanly.
            </p>
          </div>
        )}

        {/* Phase 2: Up to Date / Installed Newer */}
        {phase === 'up_to_date' && (
          <div className="space-y-4">
            <div className="p-4 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-2xl flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                  {checkResult?.isInstalledNewer
                    ? 'Installed version is newer than the published version.'
                    : <>You&apos;re using the latest version.</>}
                </p>
                <p className="text-xs text-emerald-800 dark:text-emerald-300">
                  {checkResult?.isInstalledNewer
                    ? 'Downgrade is disabled to protect your installed app and store data.'
                    : checkResult?.publishedAt
                      ? `Published: ${formatDate(checkResult.publishedAt) || checkResult.publishedAt.slice(0, 10)}`
                      : 'No newer version is currently available.'}
                </p>
              </div>
            </div>

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => void runUpdateCheck()}
                className="flex-1 min-h-[44px] px-4 py-2 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-100 text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Check Again</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-5 py-2 bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white text-sm font-semibold rounded-xl"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Phase 3: Update Available (shown only if download cancelled or manual trigger needed) */}
        {phase === 'available' && checkResult && (
          <div className="space-y-4">
            <div className="p-4 bg-emerald-50/70 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-2xl space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                  New Update Available
                </span>
                {checkResult.updateKind === 'native_apk' && checkResult.apkAsset?.size ? (
                  <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 tabular-nums">
                    {formatApkFileSize(checkResult.apkAsset.size)}
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-emerald-800 dark:text-emerald-300">
                {checkResult.reason}
              </p>
              {checkResult.releaseNotes && (
                <p className="text-xs text-slate-700 dark:text-slate-200 bg-white/80 dark:bg-[#131b24]/90 border border-emerald-100 dark:border-emerald-500/25 rounded-xl p-2.5 whitespace-pre-line max-h-28 overflow-y-auto">
                  {checkResult.releaseNotes}
                </p>
              )}
            </div>

            <div className="p-3 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
              <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                <strong className="text-slate-900 dark:text-slate-100">Your data is safe:</strong> Updating applies
                in-place and preserves all Khata ledgers, bills, products, stock, settings, and local files.
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleDownloadAndInstall()}
              className="w-full min-h-[46px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2 transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>Update Now</span>
            </button>
          </div>
        )}

        {/* Phase 4: Downloading Delta / Update */}
        {phase === 'downloading' && (
          <div className="space-y-4">
            <div className="p-4 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-2xl space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200">
                <span>
                  {progress.phase === 'verifying'
                    ? 'Verifying updated files...'
                    : progress.phase === 'applying'
                      ? 'Applying update in-place...'
                      : progress.phase === 'delta_downloading'
                        ? 'Downloading only changed files...'
                        : 'Downloading native app update...'}
                </span>
                <span className="tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                  {progress.percent}%
                </span>
              </div>
              <div className="w-full h-2.5 bg-slate-200 dark:bg-[#273545] rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-600 transition-all duration-150"
                  style={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }}
                />
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums flex justify-between gap-2">
                <span>
                  {progress.downloadedBytes > 0
                    ? `${formatApkFileSize(progress.downloadedBytes)} downloaded`
                    : 'Comparing local files...'}
                </span>
                {progress.totalBytes > 0 && (
                  <span>
                    {isDeltaFlow ? 'Delta size' : 'APK size'}: {formatApkFileSize(progress.totalBytes)}
                  </span>
                )}
              </div>
              {typeof progress.changedFilesCount === 'number' &&
                typeof progress.reusedFilesCount === 'number' && (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                    {progress.changedFilesCount} changed file{progress.changedFilesCount === 1 ? '' : 's'} ·{' '}
                    {progress.reusedFilesCount} unchanged reused locally
                    {progress.savedBytes && progress.savedBytes > 0
                      ? ` (saved ${formatApkFileSize(progress.savedBytes)})`
                      : ''}
                  </p>
                )}
            </div>

            {checkResult?.installedInfo.isNativeAndroid && (
              <button
                type="button"
                onClick={() => void handleCancelDownload()}
                className="w-full min-h-[42px] px-4 py-2 bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl"
              >
                Cancel Update
              </button>
            )}
          </div>
        )}

        {/* Phase 5: Android Unknown App Install Permission Needed (only when native APK upgrade is required) */}
        {phase === 'needs_permission' && (
          <div className="space-y-4">
            <div className="p-4 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 rounded-2xl space-y-2 text-xs text-amber-900 dark:text-amber-200">
              <p className="text-sm font-bold">Install Permission Required</p>
              <p>
                This release updates native Android components. Android requires permission once for
                KhataPOS to complete the update:
              </p>
              <ol className="list-decimal pl-4 space-y-1">
                <li>Tap <strong>Allow App Installs</strong> below.</li>
                <li>Turn on <strong>Allow from this source</strong> and go back.</li>
                <li>Tap <strong>Install Update</strong>.</li>
              </ol>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                disabled={permissionBusy}
                onClick={() => void handleGrantInstallPermission()}
                className="w-full min-h-[44px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold rounded-xl"
              >
                {permissionBusy ? 'Opening Settings...' : 'Allow App Installs'}
              </button>
              <button
                type="button"
                onClick={() => void handleRetryCachedInstall()}
                className="w-full min-h-[42px] px-4 py-2 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-xl"
              >
                Install Update
              </button>
            </div>
          </div>
        )}

        {/* Phase 6: Native PackageInstaller Launched */}
        {phase === 'installing' && (
          <div className="space-y-4">
            <div className="p-4 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-2xl space-y-2 text-xs text-emerald-900 dark:text-emerald-200">
              <p className="text-sm font-bold">Android PackageInstaller Ready</p>
              {installNote && (
                <p className="font-medium text-emerald-950 dark:text-emerald-100">{installNote}</p>
              )}
              <ul className="list-disc pl-4 space-y-1">
                <li>
                  Tap <strong>Update</strong> in the Android system confirmation dialog.
                </li>
                <li>
                  <strong>Do not uninstall</strong> KhataPOS — updating in-place preserves all
                  Khata ledgers, bills, stock, and local files.
                </li>
              </ul>
            </div>

            <div className="flex gap-2.5">
              {checkResult?.installedInfo.isNativeAndroid && (
                <button
                  type="button"
                  onClick={() => void handleRetryCachedInstall()}
                  className="flex-1 min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
                >
                  Open PackageInstaller Again
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className={`${
                  checkResult?.installedInfo.isNativeAndroid ? '' : 'flex-1 '
                }min-h-[44px] px-5 py-2 bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white text-sm font-semibold rounded-xl`}
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Phase 6b: Install Completed */}
        {phase === 'installed' && (
          <div className="space-y-4">
            <div className="p-4 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-2xl flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-emerald-900 dark:text-emerald-200">App Updated Successfully</p>
                <p className="text-xs text-emerald-800 dark:text-emerald-300">
                  {installNote || 'All existing Khata records, bills, stock, and settings were preserved.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[44px] px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-xl"
            >
              Done
            </button>
          </div>
        )}

        {/* Phase 7: Error State */}
        {phase === 'error' && (
          <div className="space-y-4">
            <div className="p-4 bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 rounded-2xl flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-rose-900 dark:text-rose-200">Update Check Failed</p>
                <p className="text-xs text-rose-800 dark:text-rose-300">{errorMessage}</p>
              </div>
            </div>

            {/signing migration|signing certificate/i.test(errorMessage) && (
              <div className="p-3.5 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 rounded-2xl text-xs text-amber-950 dark:text-amber-200 space-y-1.5">
                <p className="font-bold text-amber-900 dark:text-amber-100">Safe One-Time Migration Steps</p>
                <ol className="list-decimal pl-4 space-y-1 text-amber-900 dark:text-amber-200">
                  <li>
                    Open <strong>Settings &rsaquo; Backup &amp; Restore</strong> and save a verified backup to your folder.
                  </li>
                  <li>
                    Install the new permanently signed release APK once (needed only once when moving off an older temporary-key build).
                  </li>
                  <li>
                    Restore your saved backup — every future update installs automatically in-place.
                  </li>
                </ol>
              </div>
            )}

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => void runUpdateCheck()}
                className="flex-1 min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Retry</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-5 py-2 bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-100 text-sm font-semibold rounded-xl"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
