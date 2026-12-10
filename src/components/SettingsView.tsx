import React, { useRef, useState } from 'react';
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
  Download,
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
} from 'lucide-react';
import {
  AppDensity,
  AppLanguage,
  Bill,
  Customer,
  KiranaAppState,
  Product,
  ProfitPeriodRecord,
  SecuritySettings,
  SettingsSubScreen,
  SharingPreference,
} from '../types';
import { formatDate, validateBackupData } from '../data/defaultData';
import { DEFAULT_SHARE_TEMPLATE } from '../utils/ledgerAccounting';
import { PWAInstallButton } from './PWAInstallButton';
import { DeleteWarningModal } from './DeleteWarningModal';
import { ProfitAnalysisView } from './ProfitAnalysisView';
import { BusinessHistoryView } from './BusinessHistoryView';
import { SecuritySettingsView } from './SecuritySettingsView';
import { AppUpdateModal } from './AppUpdateModal';
import { getInstalledAppInfo } from '../utils/appUpdater';

interface SettingsViewProps {
  subScreen: SettingsSubScreen;
  onSubScreenChange: (screen: SettingsSubScreen) => void;
  shopName: string;
  sharingPreference: SharingPreference;
  customShareTemplate: string;
  language: AppLanguage;
  appearanceDensity: AppDensity;
  showPopupCalculator: boolean;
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
  onUpdateSharingPreference: (pref: SharingPreference) => void;
  onUpdateCustomShareTemplate: (template: string) => void;
  onUpdateLanguage: (lang: AppLanguage) => void;
  onUpdateAppearanceDensity: (density: AppDensity) => void;
  onUpdateShowPopupCalculator: (show: boolean) => void;
  onUpdateSecurity: (next: SecuritySettings) => void;
  onLockNow: () => void;
  onReplaySplash: () => void;
  onSyncNow: () => void;
  onDownloadBackup: () => void | Promise<void>;
  onRestoreBackup: (parsed: KiranaAppState) => void;
  onRequestClearAllData: () => void;
  onOpenReceipt: (bill: Bill) => void;
  onNotify: (msg: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  subScreen,
  onSubScreenChange,
  shopName,
  sharingPreference,
  customShareTemplate,
  language,
  appearanceDensity,
  showPopupCalculator,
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
  onUpdateSharingPreference,
  onUpdateCustomShareTemplate,
  onUpdateLanguage,
  onUpdateAppearanceDensity,
  onUpdateShowPopupCalculator,
  onUpdateSecurity,
  onLockNow,
  onReplaySplash,
  onSyncNow,
  onDownloadBackup,
  onRestoreBackup,
  onRequestClearAllData,
  onOpenReceipt,
  onNotify,
}) => {
  const [shopInput, setShopInput] = useState(shopName);
  const [templateInput, setTemplateInput] = useState(
    customShareTemplate || DEFAULT_SHARE_TEMPLATE
  );
  const [showStoreDanger, setShowStoreDanger] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [installedVersionLabel, setInstalledVersionLabel] = useState('v1.0.0');
  const [pendingRestoreState, setPendingRestoreState] = useState<KiranaAppState | null>(null);
  const restoreFileRef = useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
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

  const handleTriggerDownloadBackup = async () => {
    if (downloadingBackup) return;
    setDownloadingBackup(true);
    try {
      await onDownloadBackup();
    } finally {
      setDownloadingBackup(false);
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const validation = validateBackupData(parsed);
      if (!validation.ok) {
        onNotify(validation.error);
        return;
      }
      setPendingRestoreState(validation.state);
    } catch {
      onNotify('Invalid or unreadable JSON backup file');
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
      iconTone: 'bg-emerald-50 text-emerald-700',
    },
    {
      id: 'history',
      title: 'Business History',
      subtitle: 'View all bills and business transactions.',
      icon: <History className="w-5 h-5" />,
      iconTone: 'bg-blue-50 text-blue-700',
    },
    {
      id: 'backup',
      title: 'Backup & Restore',
      subtitle: 'Export JSON backups, restore data, and manage local database.',
      icon: <HardDriveDownload className="w-5 h-5" />,
      iconTone: 'bg-indigo-50 text-indigo-700',
    },
    {
      id: 'sharing',
      title: 'Sharing Preferences',
      subtitle: 'Manage WhatsApp, SMS, and customer messages.',
      icon: <MessageCircle className="w-5 h-5" />,
      iconTone: 'bg-emerald-50 text-[#1ebe5d]',
    },
    {
      id: 'security',
      title: 'Security & App Lock',
      subtitle: 'Configure PIN lock, biometric authentication, and protection.',
      icon: <ShieldCheck className="w-5 h-5" />,
      iconTone: 'bg-rose-50 text-rose-700',
    },
    {
      id: 'preferences',
      title: 'App Preferences',
      subtitle: 'Language, appearance, and general application preferences.',
      icon: <SlidersHorizontal className="w-5 h-5" />,
      iconTone: 'bg-slate-100 text-slate-700',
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
      <div className="space-y-4">
        <div>
          <h2 className="text-xl font-extrabold text-slate-900">Settings</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {language === 'ur'
              ? 'کاروباری رپورٹس، بیک اپ، شیئرنگ اور ایپ سیٹنگز'
              : 'Analytics, complete history, backup, sharing, security & preferences'}
          </p>
        </div>

        {!securityConfigured && (
          <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900">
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

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {menuCards.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSubScreenChange(item.id)}
                className="w-full text-left bg-white border border-slate-200 hover:border-emerald-300 rounded-2xl p-4 flex items-center justify-between gap-3 transition-all active:scale-[0.99]"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${item.iconTone}`}
                  >
                    {item.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm sm:text-base text-slate-900 truncate">
                      {item.title}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">
                      {item.subtitle}
                    </div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-200/80">
            <button
              type="button"
              onClick={() => setUpdateModalOpen(true)}
              className="w-full text-left bg-white border border-slate-200 hover:border-emerald-300 rounded-2xl p-4 flex items-center justify-between gap-3 transition-all active:scale-[0.99]"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 bg-emerald-50 text-emerald-700">
                  <ArrowDownToLine className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm sm:text-base text-slate-900 truncate">
                    Auto Update
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 truncate">
                    Automatically check &amp; update from main source · {installedVersionLabel}
                  </div>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          </div>

          {updateModalOpen && (
            <AppUpdateModal
              onClose={() => setUpdateModalOpen(false)}
              onNotify={onNotify}
            />
          )}
        </div>
      );
    }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onSubScreenChange('menu')}
          aria-label="Back to Settings"
          className="min-h-[42px] min-w-[42px] rounded-xl bg-white border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div>
          <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
            {subTitles[subScreen]}
          </h2>
          <p className="text-xs text-slate-500">Settings &rsaquo; {subTitles[subScreen]}</p>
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
        />
      )}

      {subScreen === 'history' && (
        <BusinessHistoryView
          bills={bills}
          customers={customers}
          onOpenReceipt={onOpenReceipt}
          compact={appearanceDensity === 'compact'}
        />
      )}

      {subScreen === 'backup' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Local Backup &amp; Store Data
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                All products, Khata ledgers, bills, and receipt photos are saved offline on this device. Export a JSON backup file anytime to keep an extra copy.
              </p>

              <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <span className="block text-slate-500">Storage Mode</span>
                  <span
                    className={`font-bold mt-0.5 block ${
                      offline ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {offline ? 'Offline (Device Storage)' : 'Local Database Active'}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <span className="block text-slate-500">Pending Local Save</span>
                  <span className="font-bold text-slate-900 tabular-nums mt-0.5 block">
                    {pendingSync}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <span className="block text-slate-500">Last Saved</span>
                  <span className="font-bold text-slate-900 tabular-nums mt-0.5 block">
                    {formatDate(lastSync) || 'Saved locally'}
                  </span>
                </div>
              </div>

              {storeId && (
                <div className="mt-2 text-[11px] text-slate-500 font-mono">
                  Local Store ID: {storeId}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-4">
                <button
                  type="button"
                  onClick={onSyncNow}
                  disabled={isSyncing}
                  className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors"
                >
                  <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>{isSyncing ? 'Saving...' : 'Save Local Backup'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleTriggerDownloadBackup()}
                  disabled={downloadingBackup}
                  className="min-h-[44px] px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-60 text-slate-800 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>{downloadingBackup ? 'Saving...' : 'Download JSON Backup'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => restoreFileRef.current?.click()}
                  className="min-h-[44px] px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors"
                >
                  <Upload className="w-4 h-4" />
                  <span>Restore Backup</span>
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

            <div className="pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowStoreDanger((prev) => !prev)}
                className="w-full min-h-[40px] px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center justify-between rounded-xl hover:bg-slate-50 transition-colors"
              >
                <span>Advanced / Erase Store Data</span>
                {showStoreDanger ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>

              {showStoreDanger && (
                <div className="mt-2 space-y-2.5">
                  <div className="p-3.5 bg-rose-50/70 border border-rose-200 rounded-xl flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-rose-900">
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
        </div>
      )}

      {subScreen === 'sharing' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900 uppercase tracking-tight">
                CUSTOMER SHARING PREFERENCES
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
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
                    ? 'border-[#25D366] bg-emerald-50/70 ring-1 ring-[#25D366]'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="w-9 h-9 rounded-xl bg-[#25D366] text-white flex items-center justify-center shrink-0">
                  <MessageCircle className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-bold text-slate-900">WhatsApp Sharing</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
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
                    ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-bold text-slate-900">SMS Sharing</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Opens your phone's default SMS messaging app with statement link
                  </div>
                </div>
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 space-y-2">
              <label htmlFor="share-msg-template" className="block text-xs font-semibold text-slate-700">
                Editable Message Template
              </label>
              <textarea
                id="share-msg-template"
                rows={5}
                value={templateInput}
                onChange={(e) => setTemplateInput(e.target.value)}
                className="w-full p-3 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 leading-relaxed"
              />
              <p className="text-[11px] text-slate-500">
                Placeholders: <code>{'{customerName}'}</code>, <code>{'{businessName}'}</code>,{' '}
                <code>{'{balance}'}</code>, <code>{'{ledgerLink}'}</code>
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onUpdateCustomShareTemplate(templateInput.trim())}
                  className="min-h-[40px] px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors"
                >
                  Save Message Template
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTemplateInput(DEFAULT_SHARE_TEMPLATE);
                    onUpdateCustomShareTemplate('');
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors"
                >
                  Reset Default
                </button>
              </div>
            </div>

            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex items-start gap-3">
              <Link2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <div className="text-xs text-slate-600 leading-relaxed">
                <strong className="text-slate-900">Customer Ledger Link Sharing:</strong> Every customer gets a private read-only web link showing their top Customer View summary and complete ledger. Manage or revoke individual customer links anytime from Khata &rarr; Customer Settings.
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
        />
      )}

      {subScreen === 'preferences' && (
        <div className="space-y-5">
          {/* Business Identity */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="KhataPOS Logo"
                  className="w-11 h-11 rounded-xl border border-slate-200 shrink-0"
                />
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Store Name &amp; App Install
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Shop name is optional — leave blank to display KhataPOS on receipts &amp; header
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <PWAInstallButton compact />
                <button
                  type="button"
                  onClick={onReplaySplash}
                  className="min-h-[36px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-700" />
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
                <Store className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={shopInput}
                  onChange={(e) => setShopInput(e.target.value)}
                  placeholder="Optional: e.g. Al-Madina Kirana, Bismillah Store..."
                  aria-label="Shop name optional"
                  className="w-full min-h-[44px] pl-10 pr-4 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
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
                    className="min-h-[44px] px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl transition-colors whitespace-nowrap"
                  >
                    Clear
                  </button>
                )}
              </div>
            </form>
          </div>

          {/* Language & Appearance Preferences */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">Language &amp; Appearance</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Customize owner interface labels and list spacing
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <span className="block text-xs font-semibold text-slate-700 mb-1.5">
                  App Language Labels
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onUpdateLanguage('en')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      language === 'en'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    English (Default)
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateLanguage('ur')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      language === 'ur'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    English + Urdu Labels
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Display Density
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onUpdateAppearanceDensity('comfortable')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      appearanceDensity === 'comfortable'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    Comfortable (Standard)
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateAppearanceDensity('compact')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                      appearanceDensity === 'compact'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    Compact Lists
                  </button>
                </div>
              </div>

              {/* Popup Calculator Toggle */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                    <Calculator className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">Popup Calculator</div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Show or hide the floating calculator button in the application header.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showPopupCalculator}
                  aria-label="Popup Calculator"
                  onClick={() => onUpdateShowPopupCalculator(!showPopupCalculator)}
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-emerald-600 ${
                    showPopupCalculator ? 'bg-emerald-600' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition duration-200 ${
                      showPopupCalculator ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingRestoreState && (
        <DeleteWarningModal
          title="Restore Store Backup?"
          warningMessage={`Validated backup contains ${pendingRestoreState.products.length} products, ${pendingRestoreState.customers.length} customers, and ${pendingRestoreState.bills.length} bills. Restoring will replace current inventory, bills, and customer Khata entries while keeping your PIN & biometric settings.`}
          confirmLabel="Restore Backup Now"
          onCancel={() => setPendingRestoreState(null)}
          onConfirm={() => {
            const restored = pendingRestoreState;
            setPendingRestoreState(null);
            onRestoreBackup(restored);
          }}
        />
      )}
    </div>
  );
};
