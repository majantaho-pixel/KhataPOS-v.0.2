import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  TrendingUp,
  History,
  MessageCircle,
  MessageSquare,
  SlidersHorizontal,
  ShieldCheck,
  ChevronRight,
  ArrowLeft,
  RefreshCw,
  Upload,
  Store,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Trash2,
  Link2,
  Calculator,
  HardDriveDownload,
  ArrowDownToLine,
  FolderOpen,
  FolderCheck,
  AlertCircle,
  CheckCircle2,
  FileJson,
  RotateCcw,
  Sun,
  Moon,
  Smartphone,
  Volume2,
  Palette,
  Check,
} from 'lucide-react';
import {
  AppColorTheme,
  AppDensity,
  AppLanguage,
  AppTheme,
  Bill,
  Customer,
  Product,
  ProfitPeriodRecord,
  SecuritySettings,
  SettingsSubScreen,
  SharingPreference,
} from '../types';
import { COLOR_THEME_PRESETS } from '../utils/themeManager';
import { BrandMark } from './SplashLogo';
import { formatDate } from '../data/defaultData';
import { DEFAULT_SHARE_TEMPLATE } from '../utils/ledgerAccounting';
import {
  formatBackupFileSize,
  getBackupFolderStatus,
  listFolderBackups,
  parseAndVerifyBackupPayload,
  readBackupFromConfiguredFolder,
  selectPersistentBackupFolder,
  type BackupFileItem,
  type BackupFolderStatus,
  type BackupKind,
  type ValidatedBackupResult,
} from '../utils/backupStorage';
import { DeleteWarningModal } from './DeleteWarningModal';
import { ProfitAnalysisView } from './ProfitAnalysisView';
import { BusinessHistoryView } from './BusinessHistoryView';
import { SecuritySettingsView } from './SecuritySettingsView';
import { AppUpdateModal, type PreUpdateSafetyBackupResult } from './AppUpdateModal';
import { getInstalledAppInfo } from '../utils/appUpdater';

interface FolderBackupActionResult {
  ok: boolean;
  cancelled?: boolean;
  fileName?: string;
  folderLabel?: string;
  sizeBytes?: number;
  method?: 'android_saf' | 'web_fs_directory' | 'picker' | 'download';
  attachmentCount?: number;
  createdAt?: string;
  error?: string;
}

interface RestoreOutcome {
  ok: boolean;
  safetyBackupFileName?: string;
  restoredProducts?: number;
  restoredCustomers?: number;
  restoredBills?: number;
  restoredAttachments?: number;
  error?: string;
}

interface SettingsViewProps {
  subScreen: SettingsSubScreen;
  onSubScreenChange: (screen: SettingsSubScreen) => void;
  shopName: string;
  themePreference: AppTheme;
  colorThemePreference?: AppColorTheme;
  sharingPreference: SharingPreference;
  customShareTemplate: string;
  language: AppLanguage;
  appearanceDensity: AppDensity;
  showPopupCalculator: boolean;
  clickSoundEnabled: boolean;
  security: SecuritySettings;
  securityConfigured?: boolean;
  products: Product[];
  customers: Customer[];
  bills: Bill[];
  profitPeriods?: ProfitPeriodRecord[];
  activeProfitPeriodId?: string;
  onStartNewProfitPeriod?: (
    startDateStr: string,
    periodName?: string
  ) => { ok: boolean; error?: string } | void;
  pendingSync: number;
  lastSync: string;
  offline: boolean;
  isSyncing: boolean;
  storeId?: string;
  onUpdateShopName: (name: string) => void;
  onUpdateTheme: (theme: AppTheme) => void;
  onUpdateColorTheme?: (colorTheme: AppColorTheme) => void;
  onUpdateSharingPreference: (pref: SharingPreference) => void;
  onUpdateCustomShareTemplate: (template: string) => void;
  onUpdateLanguage: (lang: AppLanguage) => void;
  onUpdateAppearanceDensity: (density: AppDensity) => void;
  onUpdateShowPopupCalculator: (show: boolean) => void;
  onUpdateClickSoundEnabled: (enabled: boolean) => void;
  onUpdateSecurity: (next: SecuritySettings) => void;
  onLockNow: () => void;
  onReplaySplash: () => void;
  onSyncNow: () => void;
  onCreateFolderBackup: (
    kind?: BackupKind,
    options?: { allowFallbackSaveDialog?: boolean }
  ) => Promise<FolderBackupActionResult>;
  onRestoreValidatedBackup: (
    validated: ValidatedBackupResult,
    options?: { fromFolder?: boolean }
  ) => Promise<RestoreOutcome>;
  onTryPreUpdateSafetyBackup: () => Promise<PreUpdateSafetyBackupResult>;
  onRequestClearAllData: () => void;
  onOpenReceipt: (bill: Bill) => void;
  onNotify: (msg: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  subScreen,
  onSubScreenChange,
  shopName,
  themePreference,
  colorThemePreference = 'default',
  sharingPreference,
  customShareTemplate,
  language,
  appearanceDensity,
  showPopupCalculator,
  clickSoundEnabled,
  security,
  securityConfigured = true,
  products,
  customers,
  bills,
  profitPeriods,
  activeProfitPeriodId,
  onStartNewProfitPeriod,
  pendingSync,
  lastSync,
  offline,
  isSyncing,
  storeId,
  onUpdateShopName,
  onUpdateTheme,
  onUpdateColorTheme,
  onUpdateSharingPreference,
  onUpdateCustomShareTemplate,
  onUpdateLanguage,
  onUpdateAppearanceDensity,
  onUpdateShowPopupCalculator,
  onUpdateClickSoundEnabled,
  onUpdateSecurity,
  onLockNow,
  onReplaySplash,
  onSyncNow,
  onCreateFolderBackup,
  onRestoreValidatedBackup,
  onTryPreUpdateSafetyBackup,
  onRequestClearAllData,
  onOpenReceipt,
  onNotify,
}) => {
  const isCompact = appearanceDensity === 'compact';
  const [shopInput, setShopInput] = useState(shopName);
  const [templateInput, setTemplateInput] = useState(
    customShareTemplate || DEFAULT_SHARE_TEMPLATE
  );
  const [showStoreDanger, setShowStoreDanger] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [installedVersionLabel, setInstalledVersionLabel] = useState('v1.0.0');

  // Persistent Folder Backup & Restore state
  const [folderStatus, setFolderStatus] = useState<BackupFolderStatus | null>(null);
  const [folderBackups, setFolderBackups] = useState<BackupFileItem[]>([]);
  const [loadingFolderHistory, setLoadingFolderHistory] = useState(false);
  const [selectingFolder, setSelectingFolder] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [readingBackupId, setReadingBackupId] = useState<string | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [backupBanner, setBackupBanner] = useState<{
    tone: 'success' | 'error';
    title: string;
    detail: string;
  } | null>(null);
  const [pendingRestoreCandidate, setPendingRestoreCandidate] = useState<{
    fileName: string;
    fromFolder: boolean;
    validated: ValidatedBackupResult;
  } | null>(null);
  const backupLockRef = useRef(false);
  const restoreFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    void getInstalledAppInfo()
      .then((info) => {
        if (!active) return;
        setInstalledVersionLabel(
          info.isNativeAndroid
            ? `v${info.versionName} (Build ${info.versionCode})`
            : `v${info.versionName}`
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const refreshFolderAndHistory = useCallback(async () => {
    setLoadingFolderHistory(true);
    try {
      const listed = await listFolderBackups();
      setFolderStatus(listed.status);
      setFolderBackups(listed.files);
    } catch (err) {
      try {
        const st = await getBackupFolderStatus();
        setFolderStatus(st);
      } catch {
        // Keep current status
      }
      setBackupBanner({
        tone: 'error',
        title: 'Unable to read backup folder',
        detail: err instanceof Error ? err.message : 'Folder listing failed.',
      });
    } finally {
      setLoadingFolderHistory(false);
    }
  }, []);

  useEffect(() => {
    if (subScreen === 'backup') {
      void refreshFolderAndHistory();
    }
  }, [subScreen, refreshFolderAndHistory]);

  const handleSelectBackupFolder = async () => {
    if (selectingFolder) return;
    setSelectingFolder(true);
    setBackupBanner(null);
    try {
      const res = await selectPersistentBackupFolder();
      if (res.cancelled) return;
      if (res.selected) {
        await refreshFolderAndHistory();
        setBackupBanner({
          tone: 'success',
          title: 'Backup Folder Selected',
          detail: `Backups will save directly to "${res.folderLabel || 'Selected Folder'}". Existing backups remain untouched.`,
        });
        onNotify(`Backup folder set: ${res.folderLabel || 'Selected Folder'}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to select backup folder.';
      setBackupBanner({
        tone: 'error',
        title: 'Folder Selection Failed',
        detail: msg,
      });
      onNotify(msg);
    } finally {
      setSelectingFolder(false);
    }
  };

  const handleTriggerFolderBackupNow = async () => {
    if (backupLockRef.current || creatingBackup) return;
    backupLockRef.current = true;
    setCreatingBackup(true);
    setBackupBanner(null);

    try {
      let currentStatus = folderStatus || (await getBackupFolderStatus());
      // On Android SAF / desktop browsers with folder support, guide first-time users to select folder once
      if (currentStatus.canPickFolder && (!currentStatus.configured || !currentStatus.accessible)) {
        const picked = await selectPersistentBackupFolder();
        if (picked.cancelled || !picked.selected) {
          return;
        }
        currentStatus = await getBackupFolderStatus();
        setFolderStatus(currentStatus);
      }

      const res = await onCreateFolderBackup('manual', {
        allowFallbackSaveDialog: !currentStatus.canPickFolder,
      });

      if (res.cancelled) {
        return;
      }

      if (!res.ok) {
        const msg = res.error || 'Backup could not be saved.';
        setBackupBanner({
          tone: 'error',
          title: 'Backup Failed',
          detail: msg,
        });
        onNotify(msg);
        return;
      }

      const sizeText = typeof res.sizeBytes === 'number' ? formatBackupFileSize(res.sizeBytes) : '';
      const folderText = res.folderLabel || currentStatus.folderLabel || 'selected location';
      const attText =
        typeof res.attachmentCount === 'number' && res.attachmentCount > 0
          ? ` · ${res.attachmentCount} receipts/photos included`
          : '';
      const detail = `Saved "${res.fileName}" (${sizeText}${attText}) to ${folderText}.`;
      setBackupBanner({
        tone: 'success',
        title: 'Backup Saved & Verified',
        detail,
      });
      onNotify(`Backup saved: ${res.fileName}`);

      if (currentStatus.canPickFolder) {
        await refreshFolderAndHistory();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete backup.';
      setBackupBanner({
        tone: 'error',
        title: 'Backup Failed',
        detail: msg,
      });
      onNotify(msg);
    } finally {
      backupLockRef.current = false;
      setCreatingBackup(false);
    }
  };

  const handleInspectFolderBackup = async (item: BackupFileItem) => {
    if (readingBackupId || restoringBackup) return;
    setReadingBackupId(item.id);
    setBackupBanner(null);
    try {
      const fileData = await readBackupFromConfiguredFolder(item.documentUri);
      const verification = await parseAndVerifyBackupPayload(fileData.jsonContent);
      if (!verification.ok) {
        setBackupBanner({
          tone: 'error',
          title: `Cannot Restore "${item.fileName}"`,
          detail: verification.error,
        });
        onNotify(verification.error);
        return;
      }
      setPendingRestoreCandidate({
        fileName: fileData.fileName || item.fileName,
        fromFolder: true,
        validated: verification,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read backup file from folder.';
      setBackupBanner({
        tone: 'error',
        title: 'Failed to Read Backup',
        detail: msg,
      });
      onNotify(msg);
    } finally {
      setReadingBackupId(null);
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupBanner(null);
    try {
      const text = await file.text();
      const verification = await parseAndVerifyBackupPayload(text);
      if (!verification.ok) {
        setBackupBanner({
          tone: 'error',
          title: `Invalid Backup "${file.name}"`,
          detail: verification.error,
        });
        onNotify(verification.error);
        return;
      }
      setPendingRestoreCandidate({
        fileName: file.name,
        fromFolder: false,
        validated: verification,
      });
    } catch {
      onNotify('Invalid or unreadable JSON backup file');
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestoreCandidate || restoringBackup) return;
    const candidate = pendingRestoreCandidate;
    setRestoringBackup(true);
    try {
      const outcome = await onRestoreValidatedBackup(candidate.validated, {
        fromFolder: candidate.fromFolder,
      });
      setPendingRestoreCandidate(null);
      if (!outcome.ok) {
        const msg = outcome.error || 'Restore cancelled.';
        setBackupBanner({
          tone: 'error',
          title: 'Restore Failed (Current Data Untouched)',
          detail: msg,
        });
        onNotify(msg);
        return;
      }

      const safetyNote = outcome.safetyBackupFileName
        ? ` Safety copy saved first as "${outcome.safetyBackupFileName}".`
        : '';
      const attNote =
        outcome.restoredAttachments && outcome.restoredAttachments > 0
          ? `, ${outcome.restoredAttachments} receipts/photos`
          : '';
      setBackupBanner({
        tone: 'success',
        title: 'Store Data Restored',
        detail: `Restored ${outcome.restoredProducts ?? 0} products, ${outcome.restoredCustomers ?? 0} customers, ${outcome.restoredBills ?? 0} bills${attNote} from "${candidate.fileName}".${safetyNote}`,
      });
      if (folderStatus?.canPickFolder) {
        await refreshFolderAndHistory();
      }
    } finally {
      setRestoringBackup(false);
    }
  };

  const menuCards: {
    id: Exclude<SettingsSubScreen, 'menu'>;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
    iconTone: string;
  }[] = [
    {
      id: 'profit',
      title: 'Profit & Loss Analysis',
      subtitle: 'Analyze business performance and profitability.',
      icon: <TrendingUp className="w-5 h-5" />,
      iconTone: 'khata-badge-accent',
    },
    {
      id: 'history',
      title: 'Business History',
      subtitle: 'View all bills and business transactions.',
      icon: <History className="w-5 h-5" />,
      iconTone: 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400',
    },
    {
      id: 'backup',
      title: 'Backup & Restore',
      subtitle: 'Export JSON backups, restore data, and manage local database.',
      icon: <HardDriveDownload className="w-5 h-5" />,
      iconTone: 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-400',
    },
    {
      id: 'sharing',
      title: 'Sharing Preferences',
      subtitle: 'Manage WhatsApp, SMS, and customer messages.',
      icon: <MessageCircle className="w-5 h-5" />,
      iconTone: 'bg-emerald-50 dark:bg-emerald-500/15 text-[#1ebe5d] dark:text-emerald-400',
    },
    {
      id: 'security',
      title: 'Security & App Lock',
      subtitle: 'Configure PIN lock, biometric authentication, and protection.',
      icon: <ShieldCheck className="w-5 h-5" />,
      iconTone: 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-400',
    },
    {
      id: 'preferences',
      title: 'App Preferences',
      subtitle: 'Language, appearance, and general application preferences.',
      icon: <SlidersHorizontal className="w-5 h-5" />,
      iconTone: 'khata-surface-muted text-slate-700 dark:text-slate-300',
    },
  ];

  const subTitles: Record<Exclude<SettingsSubScreen, 'menu'>, string> = {
    profit: 'Profit & Loss Analysis',
    history: 'Business History',
    backup: 'Backup & Restore',
    sharing: 'Sharing Preferences',
    security: 'Security & App Lock',
    preferences: 'App Preferences',
  };

  if (subScreen === 'menu') {
    return (
      <div className={isCompact ? 'space-y-3' : 'space-y-4'}>
        <div>
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-slate-100">Settings</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {language === 'ur'
              ? 'کاروباری رپورٹس، بیک اپ، شیئرنگ اور ایپ سیٹنگز'
              : 'Analytics, complete history, backup, sharing, security & preferences'}
          </p>
        </div>

        {!securityConfigured && (
          <div className="p-3.5 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldCheck className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900 dark:text-amber-200">
                <strong>Set Up Owner Security:</strong> Add a 4–6 digit PIN or Biometric Lock in{' '}
                <strong>Security &amp; App Lock</strong> to protect Stock &amp; Settings.
              </div>
            </div>
            <button
              type="button"
              onClick={() => onSubScreenChange('security')}
              className="min-h-[36px] px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold rounded-xl whitespace-nowrap"
            >
              Open Security Setup
            </button>
          </div>
        )}

          <div className={`grid grid-cols-1 md:grid-cols-2 ${isCompact ? 'gap-2' : 'gap-3'}`}>
            {menuCards.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSubScreenChange(item.id)}
                className={`w-full text-left khata-card-interactive dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl flex items-center justify-between gap-3 active:scale-[0.99] ${
                  isCompact ? 'px-3.5 py-2.5' : 'p-4'
                }`}
              >
                <div className={`flex items-center min-w-0 ${isCompact ? 'gap-3' : 'gap-3.5'}`}>
                  <div
                    className={`${isCompact ? 'w-9 h-9' : 'w-11 h-11'} rounded-xl flex items-center justify-center shrink-0 ${item.iconTone}`}
                  >
                    {item.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm sm:text-base text-slate-900 dark:text-slate-100 truncate">
                      {item.title}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                      {item.subtitle}
                    </div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
              </button>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-200/80 dark:border-[#273545]">
            <button
              type="button"
              onClick={() => setUpdateModalOpen(true)}
              className={`w-full text-left khata-card-interactive dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl flex items-center justify-between gap-3 active:scale-[0.99] ${
                isCompact ? 'px-3.5 py-2.5' : 'p-4'
              }`}
            >
              <div className={`flex items-center min-w-0 ${isCompact ? 'gap-3' : 'gap-3.5'}`}>
                <div className={`${isCompact ? 'w-9 h-9' : 'w-11 h-11'} rounded-xl flex items-center justify-center shrink-0 khata-badge-accent`}>
                  <ArrowDownToLine className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm sm:text-base text-slate-900 dark:text-slate-100 truncate">
                    Auto Update
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    Automatically check &amp; update from main source · {installedVersionLabel}
                  </div>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
            </button>
          </div>

          {updateModalOpen && (
            <AppUpdateModal
              onBeforeNativeUpdate={onTryPreUpdateSafetyBackup}
              onClose={() => setUpdateModalOpen(false)}
              onNotify={onNotify}
            />
          )}
        </div>
      );
    }

  return (
    <div className={isCompact ? 'space-y-3.5' : 'space-y-5'}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onSubScreenChange('menu')}
          aria-label="Back to Settings"
          className="min-h-[42px] min-w-[42px] rounded-xl khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] hover:opacity-90 flex items-center justify-center text-slate-700 dark:text-slate-200 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div>
          <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-slate-100">
            {subTitles[subScreen]}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">Settings &rsaquo; {subTitles[subScreen]}</p>
        </div>
      </div>

      {subScreen === 'profit' && (
        <ProfitAnalysisView
          products={products}
          bills={bills}
          profitPeriods={profitPeriods}
          activeProfitPeriodId={activeProfitPeriodId}
          onStartNewProfitPeriod={onStartNewProfitPeriod}
          onNotify={onNotify}
          compact={isCompact}
        />
      )}

      {subScreen === 'history' && (
        <BusinessHistoryView
          bills={bills}
          customers={customers}
          onOpenReceipt={onOpenReceipt}
          compact={isCompact}
        />
      )}

      {subScreen === 'backup' && (
        <div className={isCompact ? 'space-y-3.5' : 'space-y-5'}>
          {backupBanner && (
            <div
              className={`rounded-2xl p-4 border flex items-start gap-3 ${
                backupBanner.tone === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/35 text-emerald-900 dark:text-emerald-200'
                  : 'bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/35 text-rose-900 dark:text-rose-200'
              }`}
            >
              {backupBanner.tone === 'success' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 text-xs space-y-0.5">
                <div className="font-bold text-sm">{backupBanner.title}</div>
                <p className="break-words leading-relaxed">{backupBanner.detail}</p>
              </div>
            </div>
          )}

          {/* Persistent Backup Folder & Backup Now Card */}
          <div className={`khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${isCompact ? 'p-3.5 space-y-3' : 'p-4 sm:p-5 space-y-4'}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Folder Backup &amp; Store Data
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Save complete timestamped backups (products, Khata ledgers, bills &amp; receipts) directly into your chosen folder without overwriting older backups.
                </p>
              </div>
              {folderStatus?.canPickFolder && (
                <button
                  type="button"
                  onClick={() => void handleSelectBackupFolder()}
                  disabled={selectingFolder || creatingBackup}
                  className="min-h-[40px] px-3.5 py-2 khata-surface-muted bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d] disabled:opacity-60 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <FolderOpen className="w-4 h-4 khata-text-accent" />
                  <span>
                    {selectingFolder
                      ? 'Opening...'
                      : folderStatus.configured
                        ? 'Change Folder'
                        : 'Select Backup Folder'}
                  </span>
                </button>
              )}
            </div>

            {/* Folder Status Panel */}
            {folderStatus?.canPickFolder && (
              <div
                className={`p-3.5 rounded-xl border flex items-start justify-between gap-3 ${
                  folderStatus.configured && folderStatus.accessible
                    ? 'bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/35'
                    : folderStatus.configured
                      ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/35'
                      : 'khata-surface-muted bg-slate-50 dark:bg-[#192330] border-slate-200 dark:border-[#273545]'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {folderStatus.configured && folderStatus.accessible ? (
                    <FolderCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <FolderOpen
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        folderStatus.configured ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    />
                  )}
                  <div className="min-w-0 text-xs">
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      {folderStatus.configured && folderStatus.accessible
                        ? `Backup Folder: ${folderStatus.folderLabel || 'Selected Folder'}`
                        : folderStatus.configured
                          ? 'Folder Permission Needed'
                          : 'No Backup Folder Selected'}
                    </div>
                    <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                      {folderStatus.configured && folderStatus.accessible
                        ? 'Backups save directly into this folder with unique timestamped filenames.'
                        : folderStatus.error ||
                          'Select a permanent device folder once so all manual and pre-restore safety backups are stored automatically.'}
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className={`grid grid-cols-1 sm:grid-cols-3 text-xs ${isCompact ? 'gap-2' : 'gap-2.5'}`}>
              <div className={`${isCompact ? 'p-2.5' : 'p-3'} khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl`}>
                <span className="block text-slate-500 dark:text-slate-400">Storage Mode</span>
                <span
                  className={`font-bold mt-0.5 block ${
                    offline ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {offline ? 'Offline (Device Storage)' : 'Local Database Active'}
                </span>
              </div>
              <div className={`${isCompact ? 'p-2.5' : 'p-3'} khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl`}>
                <span className="block text-slate-500 dark:text-slate-400">Pending Local Save</span>
                <span className="font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5 block">
                  {pendingSync}
                </span>
              </div>
              <div className={`${isCompact ? 'p-2.5' : 'p-3'} khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl`}>
                <span className="block text-slate-500 dark:text-slate-400">Last Saved</span>
                <span className="font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5 block">
                  {formatDate(lastSync) || 'Saved locally'}
                </span>
              </div>
            </div>

            {storeId && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                Local Store ID: {storeId}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => void handleTriggerFolderBackupNow()}
                disabled={creatingBackup || restoringBackup}
                className="min-h-[44px] px-4 py-2 khata-btn-primary disabled:opacity-60 text-white text-sm font-bold rounded-xl flex items-center justify-center gap-2 transition-all"
              >
                <HardDriveDownload
                  className={`w-4 h-4 ${creatingBackup ? 'animate-pulse' : ''}`}
                />
                <span>{creatingBackup ? 'Saving Backup...' : 'Backup Now'}</span>
              </button>

              <button
                type="button"
                onClick={() => restoreFileRef.current?.click()}
                disabled={restoringBackup}
                className="min-h-[44px] px-4 py-2 khata-surface-muted border border-slate-200 dark:border-[#273545] hover:opacity-90 disabled:opacity-60 text-slate-800 dark:text-slate-200 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors"
              >
                <Upload className="w-4 h-4" />
                <span>Import Backup File...</span>
              </button>

              <button
                type="button"
                onClick={onSyncNow}
                disabled={isSyncing}
                className="min-h-[44px] px-4 py-2 khata-surface-muted border border-slate-200 dark:border-[#273545] hover:opacity-90 disabled:opacity-60 text-slate-800 dark:text-slate-200 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Saving...' : 'Save Local DB'}</span>
              </button>

              <input
                ref={restoreFileRef}
                type="file"
                accept=".json,application/json,text/plain"
                onChange={handleRestoreFileChange}
                className="hidden"
              />
            </div>
          </div>

          {/* Backup History directly from Selected Folder */}
          {folderStatus?.canPickFolder && (
            <div className={`khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${isCompact ? 'p-3.5 space-y-2.5' : 'p-4 sm:p-5 space-y-3.5'}`}>
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Backup History
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {folderStatus.configured && folderStatus.accessible
                      ? `Showing ${folderBackups.length} backup file${folderBackups.length === 1 ? '' : 's'} in ${folderStatus.folderLabel || 'selected folder'} (newest first)`
                      : 'Select a backup folder above to view and restore previous backups directly.'}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {folderBackups.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleInspectFolderBackup(folderBackups[0])}
                      disabled={Boolean(readingBackupId) || restoringBackup}
                      className="min-h-[38px] px-3.5 py-1.5 khata-btn-primary disabled:opacity-60 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Restore Latest Backup</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void refreshFolderAndHistory()}
                    disabled={loadingFolderHistory}
                    aria-label="Refresh backup folder history"
                    className="min-h-[38px] px-3 py-1.5 khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] disabled:opacity-60 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${loadingFolderHistory ? 'animate-spin' : ''}`}
                    />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              {loadingFolderHistory && folderBackups.length === 0 ? (
                <div className="p-5 khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-center text-xs text-slate-500 dark:text-slate-400">
                  Scanning backup folder...
                </div>
              ) : !folderStatus.configured || !folderStatus.accessible ? (
                <div className="p-5 khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-center space-y-2.5">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {folderStatus.error || 'No accessible backup folder selected yet.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleSelectBackupFolder()}
                    disabled={selectingFolder}
                    className="min-h-[40px] px-4 py-2 khata-btn-primary text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-4 h-4" />
                    <span>{folderStatus.configured ? 'Re-select Backup Folder' : 'Select Backup Folder'}</span>
                  </button>
                </div>
              ) : folderBackups.length === 0 ? (
                <div className="p-5 khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-center text-xs text-slate-500 dark:text-slate-400">
                  No <code>.json</code> backup files found in this folder yet. Tap <strong>Backup Now</strong> above to create your first verified backup.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-[#1e2936] border border-slate-200 dark:border-[#273545] rounded-xl overflow-hidden">
                  {folderBackups.map((item, idx) => {
                    const isReadingThis = readingBackupId === item.id;
                    const typeTag =
                      item.kind === 'safety'
                        ? 'Safety Copy'
                        : item.kind === 'auto'
                          ? 'Auto Backup'
                          : item.kind === 'manual'
                            ? 'Store Backup'
                            : 'Legacy JSON';
                    return (
                      <div
                        key={item.id}
                        className={`${isCompact ? 'px-3 py-2' : 'p-3 sm:px-4'} khata-card bg-white dark:bg-[#131b24] flex flex-wrap items-center justify-between gap-3`}
                      >
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="w-9 h-9 rounded-xl khata-surface-muted border bg-slate-100 dark:bg-[#192330] text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0 mt-0.5">
                            <FileJson className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 break-all">
                                {item.fileName}
                              </span>
                              {idx === 0 && (
                                <span className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border khata-badge-accent">
                                  Latest
                                </span>
                              )}
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#192330] text-slate-600 dark:text-slate-400">
                                {typeTag}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                              {item.createdAtIso
                                ? formatDate(item.createdAtIso) || item.createdAtIso.slice(0, 16)
                                : 'Saved backup'}{' '}
                              · {formatBackupFileSize(item.sizeBytes)}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleInspectFolderBackup(item)}
                          disabled={Boolean(readingBackupId) || restoringBackup}
                          className="min-h-[38px] px-3.5 py-1.5 khata-card-interactive bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] disabled:opacity-60 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors whitespace-nowrap"
                        >
                          <RotateCcw className={`w-3.5 h-3.5 ${isReadingThis ? 'animate-spin' : ''}`} />
                          <span>{isReadingThis ? 'Verifying...' : 'Restore'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Danger Zone preserved cleanly */}
          <div className={`khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${isCompact ? 'p-3.5' : 'p-4 sm:p-5'}`}>
            <button
              type="button"
              onClick={() => setShowStoreDanger((prev) => !prev)}
              className="w-full min-h-[40px] px-2 py-1 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 flex items-center justify-between rounded-xl hover:bg-slate-50 dark:hover:bg-[#192330] transition-colors"
            >
              <span>Advanced / Erase Store Data</span>
              {showStoreDanger ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>

            {showStoreDanger && (
              <div className="mt-3 space-y-2.5">
                <div className="p-3.5 bg-rose-50/70 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 rounded-xl flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-rose-900 dark:text-rose-200">
                    Permanently erase all products, customers, Khata records, and bills from this device. PIN or Biometric verification is required.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setShowStoreDanger(false);
                      onRequestClearAllData();
                    }}
                    className="min-h-[40px] px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Erase Local Data...</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {subScreen === 'sharing' && (
        <div className={isCompact ? 'space-y-3.5' : 'space-y-5'}>
          <div className={`khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${isCompact ? 'p-3.5 space-y-3' : 'p-4 sm:p-5 space-y-4'}`}>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 uppercase tracking-tight">
                CUSTOMER SHARING PREFERENCES
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Choose the default channel used when sharing a customer's personal Khata ledger
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onUpdateSharingPreference('whatsapp')}
                aria-pressed={sharingPreference === 'whatsapp'}
                className={`p-3.5 rounded-2xl border text-left flex items-start gap-3 transition-all ${
                  sharingPreference === 'whatsapp'
                    ? 'border-[#25D366] bg-emerald-50/70 dark:bg-emerald-500/15 ring-1 ring-[#25D366]'
                    : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                }`}
              >
                <div className="w-9 h-9 rounded-xl bg-[#25D366] text-white flex items-center justify-center shrink-0">
                  <MessageCircle className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100">WhatsApp Sharing</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Default sharing method with rich website preview card
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onUpdateSharingPreference('sms')}
                aria-pressed={sharingPreference === 'sms'}
                className={`p-3.5 rounded-2xl border text-left flex items-start gap-3 transition-all ${
                  sharingPreference === 'sms'
                    ? 'border-blue-600 dark:border-blue-400 bg-blue-50/70 dark:bg-blue-500/15 ring-1 ring-blue-600 dark:ring-blue-400'
                    : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                }`}
              >
                <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100">SMS Sharing</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Opens your phone's default SMS messaging app with statement link
                  </div>
                </div>
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-[#1e2936] space-y-2">
              <label htmlFor="share-msg-template" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Editable Message Template
              </label>
              <textarea
                id="share-msg-template"
                rows={5}
                value={templateInput}
                onChange={(e) => setTemplateInput(e.target.value)}
                className="w-full p-3 text-xs bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus leading-relaxed"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Placeholders: <code>{'{customerName}'}</code>, <code>{'{businessName}'}</code>,{' '}
                <code>{'{balance}'}</code>, <code>{'{ledgerLink}'}</code>
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onUpdateCustomShareTemplate(templateInput.trim())}
                  className="min-h-[40px] px-4 py-1.5 khata-btn-primary text-white text-xs font-semibold rounded-xl transition-all"
                >
                  Save Message Template
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTemplateInput(DEFAULT_SHARE_TEMPLATE);
                    onUpdateCustomShareTemplate('');
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl transition-colors"
                >
                  Reset Default
                </button>
              </div>
            </div>

            <div className="p-3.5 khata-surface-muted border border-slate-200 dark:border-[#273545] rounded-xl flex items-start gap-3">
              <Link2 className="w-4 h-4 khata-text-accent shrink-0 mt-0.5" />
              <div className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                <strong className="text-slate-900 dark:text-slate-100">Customer Ledger Link Sharing:</strong> Every customer gets a private read-only web link showing their top Customer View summary and complete ledger. Manage or revoke individual customer links anytime from Khata &rarr; Customer Settings.
              </div>
            </div>
          </div>
        </div>
      )}

      {subScreen === 'security' && (
        <SecuritySettingsView
          security={security}
          onUpdateSecurity={onUpdateSecurity}
          onLockNow={onLockNow}
          onNotify={onNotify}
          compact={isCompact}
        />
      )}

      {subScreen === 'preferences' && (
        <div className={isCompact ? 'space-y-3.5' : 'space-y-5'}>
          {/* Business Identity & Theme Options */}
          <div className={`khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${isCompact ? 'p-3.5 space-y-3' : 'p-4 sm:p-5 space-y-4'}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div
                  className="w-11 h-11 rounded-xl border border-slate-200 dark:border-[#273545] shrink-0 overflow-hidden"
                  role="img"
                  aria-label="KhataPOS Logo"
                >
                  <BrandMark className="w-full h-full" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Store Name &amp; Theme
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Shop name is optional — leave blank to display KhataPOS on receipts &amp; header
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onReplaySplash}
                  className="min-h-[36px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#273545] khata-surface-muted text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5 khata-text-accent" />
                  <span>Preview Launch Logo</span>
                </button>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                onUpdateShopName(shopInput.trim());
              }}
              className="flex flex-col sm:flex-row gap-2.5"
            >
              <div className="relative flex-1">
                <Store className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={shopInput}
                  onChange={(e) => setShopInput(e.target.value)}
                  placeholder="Optional: e.g. Al-Madina Kirana, Bismillah Store..."
                  aria-label="Shop name optional"
                  className="w-full min-h-[44px] pl-10 pr-4 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
                />
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 khata-btn-primary text-white text-sm font-semibold rounded-xl transition-all whitespace-nowrap"
                >
                  Save Shop Name
                </button>
                {shopName.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setShopInput('');
                      onUpdateShopName('');
                    }}
                    className="min-h-[44px] px-3.5 py-2 khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-700 dark:text-slate-200 text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
                  >
                    Clear
                  </button>
                )}
              </div>
            </form>

            {/* Color Theme Palette Selector (6 New Layered Gradient Themes + Default Emerald) */}
            <div className="pt-3 border-t border-slate-100 dark:border-[#1e2936]">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5">
                  <Palette className="w-3.5 h-3.5 khata-text-accent" />
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Color Theme Palette
                  </span>
                </div>
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Applies immediately across all screens
                </span>
              </div>

              <div
                className="grid grid-cols-2 sm:grid-cols-4 gap-2.5"
                role="group"
                aria-label="Color Theme Palette"
              >
                {COLOR_THEME_PRESETS.map((preset) => {
                  const selected = colorThemePreference === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onUpdateColorTheme?.(preset.id)}
                      className={`group text-left rounded-2xl border p-2 transition-all active:scale-[0.98] ${
                        selected
                          ? 'khata-option-active border-2'
                          : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] hover:border-slate-300 dark:hover:border-[#36495f]'
                      }`}
                    >
                      {/* Miniature layered preview card */}
                      <div
                        className="relative h-14 rounded-xl overflow-hidden border border-black/10 dark:border-white/10 p-1.5 flex flex-col justify-between mb-2"
                        style={{ background: preset.surfacePreviewBg }}
                      >
                        <div
                          className="h-2.5 w-full rounded-full shadow-2xs"
                          style={{ background: preset.gradientCss }}
                        />
                        <div className="flex items-center justify-between gap-1.5">
                          <div
                            className="h-5 flex-1 rounded-lg border border-black/5 px-1.5 flex items-center gap-1"
                            style={{ backgroundColor: preset.cardPreviewBg }}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ background: preset.gradientCss }}
                            />
                            <span
                              className="h-1.5 w-8 rounded-full opacity-55"
                              style={{
                                backgroundColor: preset.id === 'midnight' ? '#cbd5e1' : '#475569',
                              }}
                            />
                          </div>
                          <span
                            className="h-5 w-6 rounded-lg shadow-2xs shrink-0"
                            style={{ background: preset.gradientCss }}
                          />
                        </div>
                        {selected && (
                          <span
                            className="absolute top-1 right-1 w-4 h-4 rounded-full bg-white text-slate-900 shadow-xs flex items-center justify-center"
                            aria-hidden="true"
                          >
                            <Check className="w-2.5 h-2.5 stroke-[3]" />
                          </span>
                        )}
                      </div>

                      <div className="px-0.5">
                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {preset.name}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {preset.tagline}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Three Brightness Theme Options (replaces Install App button cleanly) */}
            <div className="pt-3 border-t border-slate-100 dark:border-[#1e2936]">
              <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                App Theme
              </span>
              <div className="grid grid-cols-3 gap-2" role="group" aria-label="App Theme">
                {(
                  [
                    {
                      id: 'light',
                      label: 'Light',
                      icon: <Sun className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'dark',
                      label: 'Dark',
                      icon: <Moon className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'system',
                      label: 'Default (System)',
                      icon: <Smartphone className="w-3.5 h-3.5 shrink-0" />,
                    },
                  ] as { id: AppTheme; label: string; icon: React.ReactNode }[]
                ).map((opt) => {
                  const selected = themePreference === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onUpdateTheme(opt.id)}
                      className={`min-h-[42px] px-2.5 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                        selected
                          ? 'khata-option-active'
                          : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                      }`}
                    >
                      {opt.icon}
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                {themePreference === 'system'
                  ? 'Automatically matches your Android system Light or Dark appearance.'
                  : themePreference === 'dark'
                    ? 'Dark Theme active across all screens and dialogs.'
                    : 'Light Theme active.'}
              </p>
            </div>
          </div>

          {/* Language & Appearance Preferences */}
          <div className={`khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${isCompact ? 'p-3.5 space-y-3' : 'p-4 sm:p-5 space-y-4'}`}>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Language &amp; Appearance</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Customize owner interface labels and list spacing
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  App Language Labels
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-pressed={language === 'en'}
                    onClick={() => onUpdateLanguage('en')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      language === 'en'
                        ? 'khata-option-active'
                        : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                    }`}
                  >
                    English (Default)
                  </button>
                  <button
                    type="button"
                    aria-pressed={language === 'ur'}
                    onClick={() => onUpdateLanguage('ur')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      language === 'ur'
                        ? 'khata-option-active'
                        : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                    }`}
                  >
                    English + Urdu Labels
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Display Density
                </span>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Display Density">
                  <button
                    type="button"
                    aria-pressed={appearanceDensity === 'comfortable'}
                    onClick={() => onUpdateAppearanceDensity('comfortable')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      appearanceDensity === 'comfortable'
                        ? 'khata-option-active'
                        : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                    }`}
                  >
                    Comfortable (Standard)
                  </button>
                  <button
                    type="button"
                    aria-pressed={appearanceDensity === 'compact'}
                    onClick={() => onUpdateAppearanceDensity('compact')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      appearanceDensity === 'compact'
                        ? 'khata-option-active'
                        : 'khata-surface-muted border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                    }`}
                  >
                    Compact Lists
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                  {appearanceDensity === 'compact'
                    ? 'Compact spacing active across Billing, Khata, Stock, Records, and Settings.'
                    : 'Standard comfortable row height and padding.'}
                </p>
              </div>

              {/* Popup Calculator Toggle */}
              <div className="pt-3 border-t border-slate-100 dark:border-[#1e2936] flex items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl khata-badge-accent flex items-center justify-center shrink-0 mt-0.5">
                    <Calculator className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 dark:text-slate-100">Quick Calculator</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Show or hide the floating calculator button in the application header.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showPopupCalculator}
                  aria-label="Quick Calculator"
                  onClick={() => onUpdateShowPopupCalculator(!showPopupCalculator)}
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 khata-focus ${
                    showPopupCalculator ? 'khata-switch-on' : 'bg-slate-300 dark:bg-[#2c3b4e]'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition duration-200 ${
                      showPopupCalculator ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Click Sound Toggle */}
              <div className="pt-3 border-t border-slate-100 dark:border-[#1e2936] flex items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl khata-badge-accent flex items-center justify-center shrink-0 mt-0.5">
                    <Volume2 className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 dark:text-slate-100">Click Sound</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Play a subtle sound whenever an interactive element is tapped.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={clickSoundEnabled}
                  aria-label="Click Sound"
                  data-skip-global-click-sound="true"
                  onClick={() => onUpdateClickSoundEnabled(!clickSoundEnabled)}
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 khata-focus ${
                    clickSoundEnabled ? 'khata-switch-on' : 'bg-slate-300 dark:bg-[#2c3b4e]'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition duration-200 ${
                      clickSoundEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingRestoreCandidate && (
        <DeleteWarningModal
          title="Restore Store Backup?"
          warningMessage={`Verified "${pendingRestoreCandidate.fileName}" (${
            pendingRestoreCandidate.validated.schemaVersion === 2 ? 'v2 Integrity Verified' : 'Legacy v1 Backup'
          }) contains ${pendingRestoreCandidate.validated.summary.products} products, ${pendingRestoreCandidate.validated.summary.customers} customers, ${pendingRestoreCandidate.validated.summary.bills} bills, and ${pendingRestoreCandidate.validated.summary.attachments} receipt attachments. A pre-restore safety backup will be saved first if your backup folder is active, and your PIN & biometric lock stay intact.`}
          confirmLabel={restoringBackup ? 'Restoring...' : 'Create Safety Backup & Restore'}
          onCancel={() => {
            if (!restoringBackup) setPendingRestoreCandidate(null);
          }}
          onConfirm={() => void handleConfirmRestore()}
        />
      )}
    </div>
  );
};
