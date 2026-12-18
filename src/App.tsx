import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  ShoppingBag,
  Users,
  Package,
  BarChart3,
  Search,
  Wifi,
  WifiOff,
  RefreshCw,
  X,
  ArrowRight,
  Settings,
  FileText,
  ArrowUpDown,
  Lock,
} from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import {
  AppColorTheme,
  AppDensity,
  AppLanguage,
  AppTheme,
  Bill,
  BillItem,
  CartItem,
  Customer,
  KiranaAppState,
  LedgerAttachment,
  LedgerEntry,
  PaymentMode,
  PosSortMode,
  Product,
  ProfitPeriodRecord,
  SecuritySettings,
  SettingsSubScreen,
  SharingPreference,
  StockLot,
  TabId,
} from './types';
import {
  applyThemeToDocument,
  getColorThemePreset,
  getSystemPrefersDark,
  normalizeAppColorTheme,
  normalizeAppTheme,
  readStoredColorThemePreference,
  saveStoredColorThemePreference,
  saveStoredThemePreference,
  subscribeToSystemThemeChange,
  syncNativeLauncherIcon,
} from './utils/themeManager';
import {
  initUniversalClickFeedback,
  playClickSound,
  readStoredClickSoundEnabled,
  saveStoredClickSoundEnabled,
} from './utils/clickFeedback';
import {
  STORAGE_KEY,
  LEGACY_STORAGE_KEY,
  createEmptyStoreState,
  normalizeKiranaState,
  formatWeight,
} from './data/defaultData';
import {
  computeCustomerAccounting,
  deleteCustomerLedgerEntry,
  roundCurrency,
  roundWeightKg,
  updateCustomerLedgerEntry,
  type LedgerEntryUpdateInput,
} from './utils/ledgerAccounting';
import {
  clearCustomerKhataRemote,
  deleteCustomerRemote,
  deleteProductRemote,
  fetchAttachmentFromCloud,
  fetchLocalServerConfig,
  generateSyncIdempotencyKey,
  isLocalServerReachable,
  requestCustomerShareLink,
  revokeCustomerShareLink,
  syncAttachmentsToCloud,
  syncStoreToLocalServer,
} from './utils/cloudSync';
import { mirrorStoreSummaryToFirestore, testFirestoreConnection } from './lib/firebase';
import {
  clearAllAttachmentsStorage,
  deleteAttachmentById,
  deleteAttachmentsForCustomer,
  getAllAttachments,
  getAttachmentById,
  markAttachmentsSyncStatus,
  saveAttachmentNonOverwriting,
  upsertAutoReceiptAttachment,
  type CompressedUploadResult,
} from './utils/attachmentStorage';
import {
  applyEditedInvoiceUpdate,
  buildBillSnapshotForLedgerEntry,
  type EditableInvoiceLine,
} from './utils/invoiceEditor';
import {
  generateReceiptCanvasData,
  resolveThemeReceiptAccentColor,
} from './utils/receiptGenerator';
import {
  buildCompleteBackupEnvelope,
  formatBackupTimestampFilename,
  getBackupFolderStatus,
  listFolderBackups,
  runOncePerLaunchAutoBackup,
  saveAutoLaunchBackup,
  saveBackupToConfiguredFolder,
  type BackupKind,
  type ValidatedBackupResult,
} from './utils/backupStorage';
import { getInstalledAppInfo } from './utils/appUpdater';
import type { PreUpdateSafetyBackupResult } from './components/AppUpdateModal';
import {
  isBiometricPromptActive,
  isSecurityConfigured,
  isTxActionProofValid,
  resolveProtectedTabAccess,
  type ProtectedTxAction,
  type VerifiedTxActionProof,
} from './utils/security';
import { sortPosProducts } from './utils/recordsMetrics';
import {
  allocateFifoCostForLine,
  applyProductSaveToLots,
  ensureProfitPeriods,
  reconcileOpeningStockLots,
  startNewProfitPeriod,
} from './utils/profitAndLots';
import { LooseCalculatorModal } from './components/LooseCalculatorModal';
import { CartPanel } from './components/CartPanel';
import { ReceiptModal } from './components/ReceiptModal';
import { RateListModal } from './components/RateListModal';
import { AttachmentPreviewModal } from './components/AttachmentPreviewModal';
import { AppUpdateModal } from './components/AppUpdateModal';
import {
  checkForAppUpdate,
  type UpdateCheckResult,
} from './utils/appUpdater';
import { KhataView } from './components/KhataView';
import { StockView, type NewShipmentInput } from './components/StockView';
import { RecordsView } from './components/RecordsView';
import { SettingsView } from './components/SettingsView';
import { AddCustomerModal } from './components/AddCustomerModal';
import { AuthGateModal } from './components/AuthGateModal';
import { DeleteWarningModal } from './components/DeleteWarningModal';
import { PopupCalculatorModal } from './components/PopupCalculatorModal';
import { GlassCalculatorIcon } from './components/GlassCalculatorIcon';
import { BrandMark, SplashLogo } from './components/SplashLogo';

function loadInitialState(): KiranaAppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.products) && Array.isArray(parsed.customers)) {
        const normalized = normalizeKiranaState(parsed, false);
        if (parsed.colorTheme === undefined) {
          normalized.colorTheme = readStoredColorThemePreference();
        }
        return normalized;
      }
    }
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const legacyParsed = JSON.parse(legacyRaw);
      if (legacyParsed && Array.isArray(legacyParsed.products)) {
        const migrated = normalizeKiranaState(legacyParsed, true);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
        return migrated;
      }
    }
  } catch {
    // ignore storage read errors and fall back to clean store
  }
  return createEmptyStoreState();
}

type ProtectedWorkflow =
  | { action: 'clear-khata'; customer: Customer; step: 'confirm' | 'auth' }
  | { action: 'delete-customer'; customer: Customer; step: 'confirm' | 'auth' | 'final-confirm' }
  | { action: 'clear-all-data'; step: 'confirm' | 'auth' | 'final-confirm' }
  | null;

interface VerifiedActionProof {
  nonce: string;
  action: 'clear-khata' | 'delete-customer' | 'clear-all-data';
  customerId: string;
  issuedAt: number;
}

interface PendingTxAuthRequest {
  action: ProtectedTxAction;
  customer: Customer;
  entry: LedgerEntry;
  onVerified: () => void;
}

function generateActionNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sec_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export default function App() {
  const [state, setState] = useState<KiranaAppState>(loadInitialState);
  const stateRef = useRef<KiranaAppState>(state);
  stateRef.current = state;

  const [activeTab, setActiveTab] = useState<TabId>('pos');
  const [settingsSubScreen, setSettingsSubScreen] = useState<SettingsSubScreen>('menu');
  const [posFilter, setPosFilter] = useState<'all' | 'loose' | 'packed'>('all');
  const [posSearch, setPosSearch] = useState('');
  const posSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('Cash');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [partialPaidInput, setPartialPaidInput] = useState<string>('');

  const [browserOffline, setBrowserOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [simulatedOffline, setSimulatedOffline] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [isSubmittingBill, setIsSubmittingBill] = useState<boolean>(false);

  const [looseProduct, setLooseProduct] = useState<Product | null>(null);
  const [mobileCartOpen, setMobileCartOpen] = useState<boolean>(false);
  const [activeReceipt, setActiveReceipt] = useState<Bill | null>(null);
  const [rateListOpen, setRateListOpen] = useState<boolean>(false);
  const [attachmentMap, setAttachmentMap] = useState<Record<string, LedgerAttachment>>({});
  const [previewAttachmentState, setPreviewAttachmentState] = useState<{
    attachment: LedgerAttachment;
    title: string;
    subtitle?: string;
    amountLabel?: string;
  } | null>(null);
  const [newCustomerContext, setNewCustomerContext] = useState<'none' | 'cart' | 'khata'>('none');
  const [portalExternallyReachable, setPortalExternallyReachable] = useState<boolean | null>(null);
  const [showSplash, setShowSplash] = useState<boolean>(true);
  const [isAppLocked, setIsAppLocked] = useState<boolean>(() =>
    Boolean(state.security?.appLockEnabled && isSecurityConfigured(state.security))
  );
  const [protectedTabUnlocked, setProtectedTabUnlocked] = useState<boolean>(false);
  const [pendingTabAuth, setPendingTabAuth] = useState<{
    tab: TabId;
    subScreen?: SettingsSubScreen;
  } | null>(null);
  const [calculatorOpen, setCalculatorOpen] = useState<boolean>(false);
  const [autoUpdateLaunchResult, setAutoUpdateLaunchResult] = useState<UpdateCheckResult | null>(null);
  const startupAutoUpdateCheckedRef = useRef<boolean>(false);
  const [protectedWorkflow, setProtectedWorkflow] = useState<ProtectedWorkflow>(null);
  const authProofRef = useRef<VerifiedActionProof | null>(null);
  const [pendingTxAuth, setPendingTxAuth] = useState<PendingTxAuthRequest | null>(null);
  const txAuthProofRef = useRef<VerifiedTxActionProof | null>(null);
  const lastBackgroundAtRef = useRef<number | null>(null);
  const isSubmittingBillRef = useRef<boolean>(false);
  const syncRevisionRef = useRef<number>(0);
  const syncQueueRef = useRef<Promise<KiranaAppState>>(Promise.resolve(state));

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());
  const [clickSoundEnabled, setClickSoundEnabled] = useState<boolean>(() =>
    readStoredClickSoundEnabled()
  );

  const offline = simulatedOffline || browserOffline;
  const securityConfigured = isSecurityConfigured(state.security);
  const activeThemePreference: AppTheme = normalizeAppTheme(state.theme);
  const activeColorTheme: AppColorTheme =
    state.colorTheme !== undefined
      ? normalizeAppColorTheme(state.colorTheme)
      : readStoredColorThemePreference();

  useEffect(() => {
    return subscribeToSystemThemeChange(setSystemPrefersDark);
  }, []);

  useEffect(() => {
    return initUniversalClickFeedback();
  }, []);

  useEffect(() => {
    applyThemeToDocument(activeThemePreference, systemPrefersDark, activeColorTheme);
    saveStoredThemePreference(activeThemePreference);
    saveStoredColorThemePreference(activeColorTheme);
  }, [activeThemePreference, activeColorTheme, systemPrefersDark]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.density =
        state.appearanceDensity === 'compact' ? 'compact' : 'comfortable';
    }
  }, [state.appearanceDensity]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, 2600);
  }, []);

  const saveToLocal = useCallback((next: KiranaAppState) => {
    stateRef.current = next;
    setState(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const syncPendingAttachments = useCallback(
    async (targetState: KiranaAppState) => {
      if (simulatedOffline || browserOffline) return;
      if (!targetState.storeId || !targetState.syncSecret) return;
      if (!isLocalServerReachable(targetState.cloudServerUrl)) return;

      try {
        const all = await getAllAttachments();
        const pending = all.filter((att) => att.syncStatus !== 'synced');
        if (pending.length === 0) return;

        for (let i = 0; i < pending.length; i += 10) {
          const batch = pending.slice(i, i + 10);
          const result = await syncAttachmentsToCloud(targetState, batch);
          if (result.syncedIds.length > 0) {
            await markAttachmentsSyncStatus(result.syncedIds, 'synced');
            setAttachmentMap((prev) => {
              const next = { ...prev };
              for (const id of result.syncedIds) {
                if (next[id]) next[id] = { ...next[id], syncStatus: 'synced' };
              }
              return next;
            });
          }
        }
      } catch {
        // Keep attachments safely queued locally in IndexedDB
      }
    },
    [simulatedOffline, browserOffline]
  );

  // Hydrate offline receipt & handwritten bill attachments from IndexedDB at startup
  useEffect(() => {
    let active = true;
    // Strict Local Mode: only attempt optional cloud connection validation when an account is linked and online
    if (!simulatedOffline && !browserOffline && stateRef.current.account) {
      void testFirestoreConnection();
    }
    if (isLocalServerReachable(state.cloudServerUrl)) {
      void fetchLocalServerConfig(state.cloudServerUrl)
        .then((cfg) => {
          if (active) setPortalExternallyReachable(cfg.portalExternallyReachable);
        })
        .catch(() => undefined);
    }

    void (async () => {
      try {
        const list = await getAllAttachments();
        if (!active) return;
        const map: Record<string, LedgerAttachment> = {};
        for (const att of list) {
          map[att.id] = att;
        }
        setAttachmentMap(map);
      } catch {
        // Ignore storage read failure gracefully
      }
    })();
    return () => {
      active = false;
    };
  }, [state.cloudServerUrl]);

  // Silent one-time metadata check on native Android app launch (never downloads APK automatically)
  useEffect(() => {
    if (showSplash || (isAppLocked && securityConfigured)) return;
    if (simulatedOffline || browserOffline) return;
    if (startupAutoUpdateCheckedRef.current) return;
    startupAutoUpdateCheckedRef.current = true;

    let cancelled = false;
    void (async () => {
      try {
        const result = await checkForAppUpdate();
        if (cancelled) return;
        if (
          result.installedInfo.isNativeAndroid &&
          result.installedInfo.nativePluginAvailable &&
          result.updateAvailable &&
          result.updateKind !== 'none'
        ) {
          setAutoUpdateLaunchResult(result);
        }
      } catch {
        // Silent background metadata check never blocks or interrupts offline/POS usage
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [showSplash, isAppLocked, securityConfigured, simulatedOffline, browserOffline]);

  // Automatic full backup once per genuine app launch (singleton guard prevents duplicates)
  useEffect(() => {
    if (showSplash || (isAppLocked && securityConfigured)) return;

    let cancelled = false;
    void runOncePerLaunchAutoBackup(async () => {
      const attachments = await getAllAttachments().catch(() => []);
      const appInfo = await getInstalledAppInfo().catch(() => null);
      const appVersion = appInfo?.versionName || '1.0.0';

      let existingNames: Set<string> | undefined;
      try {
        const listed = await listFolderBackups();
        if (listed.status.configured && listed.status.accessible && listed.files.length > 0) {
          existingNames = new Set(listed.files.map((f) => f.fileName));
        }
      } catch {
        // Safe fallback if listing is skipped or unsupported
      }

      const now = new Date();
      const fileName = formatBackupTimestampFilename(now, 'auto_launch', existingNames);
      const { jsonContent } = await buildCompleteBackupEnvelope({
        state: stateRef.current,
        attachments,
        appVersion,
        kind: 'auto_launch',
        now,
      });

      return saveAutoLaunchBackup({ fileName, jsonContent });
    }).then((res) => {
      if (!cancelled && res?.saved) {
        showToast('Auto-backup saved');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [showSplash, isAppLocked, securityConfigured, showToast]);

  const executeCloudSync = useCallback(
    async (targetState?: KiranaAppState, showSuccessToast = false): Promise<KiranaAppState> => {
      const runTask = async (): Promise<KiranaAppState> => {
        const fallbackCandidate = targetState || stateRef.current;
        if (simulatedOffline || browserOffline) {
          if (showSuccessToast) showToast('Saved locally on this device');
          return fallbackCandidate;
        }
        if (!isLocalServerReachable(fallbackCandidate.cloudServerUrl)) {
          if (showSuccessToast) {
            showToast('Backup saved locally on this device');
          }
          return fallbackCandidate;
        }

        const snapshotRevision = syncRevisionRef.current;
        const latestBeforeSend = stateRef.current;
        const payloadState: KiranaAppState = {
          ...latestBeforeSend,
          pendingSyncKey: latestBeforeSend.pendingSyncKey || generateSyncIdempotencyKey(),
        };

        setIsSyncing(true);
        try {
          const res = await syncStoreToLocalServer(payloadState);
          const current = stateRef.current;
          const hasNewerEdits = syncRevisionRef.current !== snapshotRevision;
          const syncedCustomers = current.customers.map((c) => ({
            ...c,
            shareToken: res.activeTokens[c.id] ?? c.shareToken ?? null,
            shareUrl: res.shareUrls[c.id] ?? c.shareUrl ?? null,
          }));
          const synced: KiranaAppState = {
            ...current,
            storeId: res.storeId,
            syncSecret: res.syncSecret || current.syncSecret,
            customers: syncedCustomers,
            deletedProductIds: hasNewerEdits ? current.deletedProductIds : [],
            pendingSync: hasNewerEdits ? Math.max(1, current.pendingSync || 1) : 0,
            pendingSyncKey: hasNewerEdits
              ? current.pendingSyncKey || generateSyncIdempotencyKey()
              : undefined,
            lastSync: res.lastSync,
          };
          saveToLocal(synced);
          await syncPendingAttachments(synced);
          void mirrorStoreSummaryToFirestore(synced).catch(() => undefined);
          if (showSuccessToast && !hasNewerEdits) showToast('Local backup saved!');
          return synced;
        } catch {
          const current = stateRef.current;
          const pendingFallback: KiranaAppState = {
            ...current,
            pendingSync: Math.max(1, current.pendingSync || 0),
            pendingSyncKey: current.pendingSyncKey || generateSyncIdempotencyKey(),
          };
          saveToLocal(pendingFallback);
          if (showSuccessToast) showToast('Saved to device storage');
          return pendingFallback;
        } finally {
          setIsSyncing(false);
        }
      };

      const queued = syncQueueRef.current.then(runTask, runTask);
      syncQueueRef.current = queued;
      return queued;
    },
    [simulatedOffline, browserOffline, saveToLocal, showToast, syncPendingAttachments]
  );

  const persistState = useCallback(
    (nextState: KiranaAppState, recordPending = true) => {
      if (recordPending) {
        syncRevisionRef.current += 1;
      }
      const updated: KiranaAppState = {
        ...nextState,
        pendingSync: recordPending ? (nextState.pendingSync || 0) + 1 : nextState.pendingSync,
        pendingSyncKey: recordPending
          ? generateSyncIdempotencyKey()
          : nextState.pendingSyncKey,
      };
      saveToLocal(updated);

      if (recordPending && !offline && isLocalServerReachable(updated.cloudServerUrl)) {
        void executeCloudSync(undefined, false);
      }
    },
    [offline, saveToLocal, executeCloudSync]
  );

  const runCloudSync = useCallback(() => {
    void executeCloudSync(stateRef.current, true);
  }, [executeCloudSync]);

  // Phase 1: Automatic App Lock when returning from background / screen lock
  useEffect(() => {
    const markBackground = () => {
      if (isBiometricPromptActive()) return;
      lastBackgroundAtRef.current = Date.now();
    };

    const handleResume = (requireDelayMs: number) => {
      if (isBiometricPromptActive()) {
        lastBackgroundAtRef.current = null;
        return;
      }
      const sec = stateRef.current.security;
      const shouldProtect = Boolean(sec?.appLockEnabled && isSecurityConfigured(sec));
      if (!shouldProtect) {
        lastBackgroundAtRef.current = null;
        return;
      }
      const hiddenAt = lastBackgroundAtRef.current;
      lastBackgroundAtRef.current = null;
      if (hiddenAt !== null && Date.now() - hiddenAt >= requireDelayMs) {
        setCalculatorOpen(false);
        setProtectedTabUnlocked(false);
        setPendingTabAuth(null);
        setPendingTxAuth(null);
        txAuthProofRef.current = null;
        setIsAppLocked(true);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        markBackground();
      } else if (document.visibilityState === 'visible') {
        handleResume(2000);
      }
    };

    const onNativePause = () => markBackground();
    const onNativeResume = () => handleResume(0);

    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('pause', onNativePause);
    document.addEventListener('resume', onNativeResume);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('pause', onNativePause);
      document.removeEventListener('resume', onNativeResume);
    };
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setBrowserOffline(false);
      if (!simulatedOffline) {
        if (stateRef.current.pendingSync > 0) {
          void executeCloudSync(stateRef.current, true);
        } else {
          void syncPendingAttachments(stateRef.current);
        }
      }
    };
    const handleOffline = () => {
      setBrowserOffline(true);
      showToast('Internet lost — Working Offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [simulatedOffline, executeCloudSync, syncPendingAttachments, showToast]);

  // Background retry timer for queued local server mutations and pending image attachments
  useEffect(() => {
    if (offline) return;
    const runPendingFlush = async () => {
      const current = stateRef.current;
      if (!isLocalServerReachable(current.cloudServerUrl)) return;
      if (current.pendingSync > 0) {
        await executeCloudSync(current, false);
      } else if (current.storeId && current.syncSecret) {
        await syncPendingAttachments(current);
      }
    };
    void runPendingFlush();
    const timer = window.setInterval(() => {
      void runPendingFlush();
    }, 25000);
    return () => window.clearInterval(timer);
  }, [offline, executeCloudSync, syncPendingAttachments]);

  const toggleNetworkSimulation = () => {
    const nextSimOffline = !simulatedOffline;
    setSimulatedOffline(nextSimOffline);
    if (!nextSimOffline && !browserOffline) {
      if (stateRef.current.pendingSync > 0) {
        void executeCloudSync(stateRef.current, true);
      } else {
        void syncPendingAttachments(stateRef.current);
        showToast('Online Mode Active');
      }
    } else {
      showToast(
        nextSimOffline || browserOffline
          ? 'Offline Mode: Saving locally'
          : 'Online Mode Active'
      );
    }
  };

  /* ---------------- POS HANDLERS ---------------- */
  const handleProductTap = (product: Product) => {
    if (product.stock <= 0) {
      showToast('Out of stock! Update in Stock tab');
      return;
    }
    if (product.type === 'packed') {
      const existing = cart.find((c) => c.productId === product.id);
      if (existing) {
        if (existing.qty + 1 > product.stock) {
          showToast('Not enough stock available');
          return;
        }
        setCart((prev) =>
          prev.map((c) =>
            c.productId === product.id
              ? {
                  ...c,
                  qty: c.qty + 1,
                  qtyLabel: `${c.qty + 1} pc`,
                  total: (c.qty + 1) * product.price,
                }
              : c
          )
        );
      } else {
        setCart((prev) => [
          ...prev,
          {
            cartId: `ci_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            productId: product.id,
            name: product.name,
            type: 'packed',
            rate: product.price,
            costPrice: product.costPrice,
            qty: 1,
            qtyLabel: '1 pc',
            total: product.price,
          },
        ]);
      }
      if (posSearch) setPosSearch('');
      showToast(`Added ${product.name}`);
    } else {
      setLooseProduct(product);
    }
  };

  const handleAddLooseItem = (qtyKg: number, totalRs: number) => {
    if (!looseProduct) return;
    setCart((prev) => [
      ...prev,
      {
        cartId: `ci_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        productId: looseProduct.id,
        name: looseProduct.name,
        type: 'loose',
        rate: looseProduct.price,
        costPrice: looseProduct.costPrice,
        qty: qtyKg,
        qtyLabel: formatWeight(qtyKg),
        total: totalRs,
      },
    ]);
    if (posSearch) setPosSearch('');
    showToast(`Added ${formatWeight(qtyKg)} ${looseProduct.name}`);
    setLooseProduct(null);
  };

  const handleAdjustPackedQty = (cartId: string, delta: number) => {
    const item = cart.find((c) => c.cartId === cartId);
    if (!item) return;
    const product = state.products.find((p) => p.id === item.productId);
    const nextQty = item.qty + delta;
    if (nextQty <= 0) {
      setCart((prev) => prev.filter((c) => c.cartId !== cartId));
      return;
    }
    if (product && nextQty > product.stock) {
      showToast(`Only ${product.stock} pcs in stock`);
      return;
    }
    setCart((prev) =>
      prev.map((c) =>
        c.cartId === cartId
          ? {
              ...c,
              qty: nextQty,
              qtyLabel: `${nextQty} pc`,
              total: nextQty * c.rate,
            }
          : c
      )
    );
  };

  const handleRemoveCartItem = (cartId: string) => {
    setCart((prev) => {
      const next = prev.filter((c) => c.cartId !== cartId);
      if (next.length === 0) setMobileCartOpen(false);
      return next;
    });
  };

  const handlePaymentModeChange = (mode: PaymentMode) => {
    setPaymentMode(mode);
    if (mode === 'Udhar') {
      if (!selectedCustomerId && stateRef.current.customers[0]?.id) {
        setSelectedCustomerId(stateRef.current.customers[0].id);
      }
    } else {
      setPartialPaidInput('');
    }
  };

  const handleFinalizeBill = async () => {
    if (cart.length === 0 || isSubmittingBillRef.current) return;
    isSubmittingBillRef.current = true;
    setIsSubmittingBill(true);
    try {
      const currentState = stateRef.current;
      const activeCustId =
        paymentMode === 'Udhar'
          ? selectedCustomerId || currentState.customers[0]?.id || ''
          : selectedCustomerId || '';

      if (paymentMode === 'Udhar' && !activeCustId) {
        showToast('Please add or select a customer for Udhar');
        return;
      }

      // Aggregate requested quantity per product across ALL cart lines to prevent overselling
      const requestedByProduct = new Map<string, number>();
      for (const item of cart) {
        const currentReq = requestedByProduct.get(item.productId) || 0;
        requestedByProduct.set(
          item.productId,
          item.type === 'loose'
            ? roundWeightKg(currentReq + item.qty)
            : Math.round(currentReq + item.qty)
        );
      }

      for (const [productId, reqQty] of requestedByProduct.entries()) {
        const prod = currentState.products.find((p) => p.id === productId);
        if (!prod) {
          showToast('One of the items in your bill is no longer in inventory');
          return;
        }
        const avail = prod.type === 'loose' ? roundWeightKg(prod.stock) : Math.round(prod.stock);
        if (reqQty > avail) {
          showToast(
            `Not enough "${prod.name}" in stock (Available: ${
              prod.type === 'loose' ? formatWeight(avail) : `${avail} pcs`
            })`
          );
          return;
        }
      }

      const total = roundCurrency(cart.reduce((sum, item) => sum + roundCurrency(item.total), 0));
      if (!Number.isFinite(total) || total <= 0) {
        showToast('Bill total must be greater than Rs. 0');
        return;
      }

      let paidAmount = total;
      if (paymentMode === 'Udhar') {
        const rawPartial = partialPaidInput.trim() === '' ? 0 : Number(partialPaidInput);
        if (!Number.isFinite(rawPartial) || rawPartial < 0) {
          showToast('Enter a valid non-negative partial cash amount');
          return;
        }
        paidAmount = roundCurrency(rawPartial);
        if (paidAmount > total) {
          showToast(`Partial payment cannot exceed Rs. ${total.toLocaleString()}`);
          return;
        }
      }

      const nowIso = new Date().toISOString();
      const existingBillIds = new Set(currentState.bills.map((b) => b.id));
      let maxBillNum = 1000;
      for (const b of currentState.bills) {
        const match = /^B-(\d+)$/.exec(b.id);
        if (match) {
          const num = parseInt(match[1], 10);
          if (num > maxBillNum) maxBillNum = num;
        }
      }
      let candidateNum = Math.max(maxBillNum + 1, 1001 + currentState.bills.length);
      while (existingBillIds.has(`B-${candidateNum}`)) {
        candidateNum += 1;
      }
      const billId = `B-${candidateNum}`;

      const workingLots = reconcileOpeningStockLots(
        currentState.products,
        currentState.stockLots,
        nowIso
      );
      const productByIdLookup = new Map(currentState.products.map((p) => [p.id, p]));

      const nextProducts = currentState.products.map((p) => {
        const deducted = requestedByProduct.get(p.id) || 0;
        if (deducted === 0) return p;
        const remaining =
          p.type === 'loose'
            ? Math.max(0, roundWeightKg(p.stock - deducted))
            : Math.max(0, Math.round(p.stock - deducted));
        return {
          ...p,
          stock: remaining,
        };
      });

      const billItems: BillItem[] = cart.map((c) => {
        const cleanTotal = roundCurrency(c.total);
        const cleanQty = c.type === 'loose' ? roundWeightKg(c.qty) : c.qty;
        const matchedProd = productByIdLookup.get(c.productId);
        let unitCostSnapshot = c.costPrice;
        let itemProfit = Math.round(cleanTotal - c.costPrice * cleanQty);
        let lotAllocations: BillItem['lotAllocations'] = undefined;

        if (matchedProd) {
          const fifo = allocateFifoCostForLine({
            workingLots,
            product: matchedProd,
            qty: cleanQty,
            lineTotal: cleanTotal,
          });
          unitCostSnapshot = fifo.weightedUnitCost;
          itemProfit = fifo.profit;
          if (fifo.allocations.length > 0) {
            lotAllocations = fifo.allocations;
          }
        }

        return {
          productId: c.productId,
          name: c.name,
          type: c.type,
          qty: cleanQty,
          qtyLabel: c.qtyLabel,
          rate: c.rate,
          costPrice: unitCostSnapshot,
          total: cleanTotal,
          profit: itemProfit,
          ...(lotAllocations ? { lotAllocations } : {}),
        };
      });

      const targetCustomer = activeCustId
        ? currentState.customers.find((c) => c.id === activeCustId) || null
        : null;

      const customerName = targetCustomer ? targetCustomer.name : 'Walk-in Customer';
      const billCustId = targetCustomer ? targetCustomer.id : null;

      const resolvedColorTheme =
        currentState.colorTheme !== undefined
          ? normalizeAppColorTheme(currentState.colorTheme)
          : readStoredColorThemePreference();
      const themeAccentColor = resolveThemeReceiptAccentColor(resolvedColorTheme);

      const newBill: Bill = {
        id: billId,
        date: nowIso,
        paymentMode,
        customerName,
        customerId: billCustId,
        total,
        paidAmount,
        totalProfit: billItems.reduce((sum, it) => sum + (it.profit || 0), 0),
        status: 'completed',
        themeAccentColor,
        items: billItems,
      };

      let nextCustomers = currentState.customers;
      let createdAttachment: LedgerAttachment | null = null;

      if (targetCustomer) {
        const billEntryId = `l_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const attachmentId = `att_${billEntryId}`;

        const billLedgerEntry: LedgerEntry = {
          id: billEntryId,
          type: 'bill',
          date: nowIso,
          amount: total,
          billId,
          entrySource: 'pos_bill',
          attachmentId,
          attachmentType: 'AUTO_RECEIPT',
          themeAccentColor,
          items: cart.map((ci) => ({
            name: ci.name,
            qtyLabel: ci.qtyLabel,
            total: roundCurrency(ci.total),
          })),
        };

        const addedEntries: LedgerEntry[] = [];
        if (paidAmount > 0) {
          addedEntries.push({
            id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            type: 'payment',
            date: nowIso,
            amount: paidAmount,
            billId,
            entrySource: 'payment',
            themeAccentColor,
            note:
              paymentMode === 'Udhar'
                ? `Cash paid with Bill #${billId}`
                : `${paymentMode} paid · Bill #${billId}`,
          });
        }
        addedEntries.push(billLedgerEntry);

        const nextLedger = [...addedEntries, ...targetCustomer.ledger];
        const acc = computeCustomerAccounting({ ledger: nextLedger });
        const updatedTargetSnapshot: Customer = {
          ...targetCustomer,
          balance: acc.netBalance,
          ledger: nextLedger,
        };

        // Generate unified digital receipt and permanently attach it to this transaction
        try {
          const receiptArtifact = generateReceiptCanvasData({
            shopName: currentState.shopName || '',
            bill: newBill,
            customer: updatedTargetSnapshot,
          });
          createdAttachment = {
            id: attachmentId,
            customerId: targetCustomer.id,
            transactionId: billEntryId,
            billId,
            type: 'AUTO_RECEIPT',
            mimeType: receiptArtifact.mimeType,
            dataUrl: receiptArtifact.dataUrl,
            width: receiptArtifact.width,
            height: receiptArtifact.height,
            createdAt: nowIso,
            syncStatus: 'pending',
          };
        } catch {
          // Receipt modal will still generate on demand if canvas allocation fails
        }

        nextCustomers = currentState.customers.map((c) =>
          c.id === targetCustomer.id ? updatedTargetSnapshot : c
        );
      }

      if (createdAttachment) {
        const att = createdAttachment;
        setAttachmentMap((prev) => (prev[att.id] ? prev : { ...prev, [att.id]: att }));
        await saveAttachmentNonOverwriting(att);
      }

      const nextBills = [newBill, ...currentState.bills];
      const ensuredPeriods = ensureProfitPeriods(
        currentState.profitPeriods,
        nextBills,
        currentState.activeProfitPeriodId
      );

      const nextState: KiranaAppState = {
        ...currentState,
        products: nextProducts,
        stockLots: workingLots,
        profitPeriods: ensuredPeriods.profitPeriods,
        activeProfitPeriodId: ensuredPeriods.activeProfitPeriodId,
        customers: nextCustomers,
        bills: nextBills,
      };

      persistState(nextState, true);
      setCart([]);
      setPartialPaidInput('');
      setMobileCartOpen(false);
      setActiveReceipt(newBill);
      showToast(offline ? 'Bill saved locally (Offline)' : 'Bill saved & syncing!');
    } finally {
      window.setTimeout(() => {
        isSubmittingBillRef.current = false;
        setIsSubmittingBill(false);
      }, 250);
    }
  };

  /* ---------------- KHATA & STOCK HANDLERS ---------------- */
  const handleSaveNewCustomer = (name: string, phone: string) => {
    const cleanPrefix = (name.replace(/[^a-zA-Z]/g, '').slice(0, 3) || 'CUS').toUpperCase();
    const newCustomer: Customer = {
      id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      phone,
      balance: 0,
      portalCode: `${cleanPrefix}-${Math.floor(1000 + Math.random() * 9000)}`,
      ledger: [],
    };
    const nextState: KiranaAppState = {
      ...state,
      customers: [newCustomer, ...state.customers],
    };
    persistState(nextState, true);
    setSelectedCustomerId(newCustomer.id);
    setNewCustomerContext('none');
    showToast('Customer added');
  };

  const handleUpdateCustomer = (customerId: string, name: string, phone: string) => {
    const nextCustomers = state.customers.map((c) =>
      c.id === customerId ? { ...c, name, phone } : c
    );
    const nextBills = state.bills.map((b) =>
      b.customerId === customerId ? { ...b, customerName: name } : b
    );
    persistState({ ...state, customers: nextCustomers, bills: nextBills }, true);
    showToast('Customer details updated');
  };

  const handleReceivePayment = (customerId: string, amount: number, note: string) => {
    const cleanAmt = roundCurrency(amount);
    if (!Number.isFinite(amount) || cleanAmt <= 0) {
      showToast('Enter a valid positive payment amount');
      return;
    }
    const paymentThemeColorTheme =
      stateRef.current.colorTheme !== undefined
        ? normalizeAppColorTheme(stateRef.current.colorTheme)
        : readStoredColorThemePreference();
    const paymentThemeAccentColor = resolveThemeReceiptAccentColor(paymentThemeColorTheme);

    const nextCustomers = stateRef.current.customers.map((c) => {
      if (c.id !== customerId) return c;
      const nextLedger = [
        {
          id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          type: 'payment' as const,
          date: new Date().toISOString(),
          amount: cleanAmt,
          themeAccentColor: paymentThemeAccentColor,
          note,
        },
        ...c.ledger,
      ];
      const acc = computeCustomerAccounting({ ledger: nextLedger });
      return {
        ...c,
        balance: acc.netBalance,
        ledger: nextLedger,
      };
    });
    persistState({ ...stateRef.current, customers: nextCustomers }, true);
    showToast(`Payment Rs. ${cleanAmt.toLocaleString()} recorded`);
  };

  const handleSaveManualUdhar = async (
    customerId: string,
    amount: number,
    image: CompressedUploadResult
  ) => {
    const cleanAmt = roundCurrency(amount);
    if (!Number.isFinite(amount) || cleanAmt <= 0 || !image?.dataUrl) {
      showToast('Valid handwritten bill image and positive amount are required');
      return;
    }

    const nowIso = new Date().toISOString();
    const entryId = `mu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const attachmentId = `att_${entryId}`;

    const manualAttachment: LedgerAttachment = {
      id: attachmentId,
      customerId,
      transactionId: entryId,
      type: 'MANUAL_UDHAR_BILL',
      mimeType: image.mimeType,
      dataUrl: image.dataUrl,
      width: image.width,
      height: image.height,
      createdAt: nowIso,
      syncStatus: 'pending',
    };

    await saveAttachmentNonOverwriting(manualAttachment);
    setAttachmentMap((prev) =>
      prev[manualAttachment.id] ? prev : { ...prev, [manualAttachment.id]: manualAttachment }
    );

    const nextCustomers = stateRef.current.customers.map((c) => {
      if (c.id !== customerId) return c;
      const manualEntry: LedgerEntry = {
        id: entryId,
        type: 'bill',
        date: nowIso,
        amount: cleanAmt,
        note: 'Manual handwritten Udhar bill',
        entrySource: 'manual_udhar',
        attachmentId,
        attachmentType: 'MANUAL_UDHAR_BILL',
      };
      const nextLedger = [manualEntry, ...c.ledger];
      const acc = computeCustomerAccounting({ ledger: nextLedger });
      return {
        ...c,
        balance: acc.netBalance,
        ledger: nextLedger,
      };
    });

    persistState({ ...stateRef.current, customers: nextCustomers }, true);
    showToast(`Manual Udhar bill Rs. ${cleanAmt.toLocaleString()} saved`);
  };

  const syncLinkedBillPaidAmount = (
    bills: Bill[],
    customers: Customer[],
    billId?: string
  ): Bill[] => {
    const cleanBillId = String(billId || '').trim();
    if (!cleanBillId) return bills;
    const totalLedgerPaid = customers.reduce((sum, cust) => {
      return (
        sum +
        (cust.ledger || []).reduce((cSum, entry) => {
          if (entry?.type === 'payment' && entry.billId === cleanBillId) {
            return cSum + Math.max(0, roundCurrency(Number(entry.amount)));
          }
          return cSum;
        }, 0)
      );
    }, 0);
    let changed = false;
    const updatedBills = bills.map((b) => {
      if (b.id !== cleanBillId) return b;
      const nextPaid = Math.min(Math.max(0, roundCurrency(Number(b.total))), totalLedgerPaid);
      if (b.paidAmount === nextPaid) return b;
      changed = true;
      return { ...b, paidAmount: nextPaid };
    });
    return changed ? updatedBills : bills;
  };

  const handleRequestTransactionAuth = useCallback((req: PendingTxAuthRequest) => {
    txAuthProofRef.current = null;
    setPendingTxAuth(req);
  }, []);

  const handleClearTransactionAuth = useCallback(() => {
    txAuthProofRef.current = null;
  }, []);

  const handleUpdateKhataTransaction = (
    customerId: string,
    entryId: string,
    updates: LedgerEntryUpdateInput
  ) => {
    const current = stateRef.current;
    if (
      !isTxActionProofValid({
        proof: txAuthProofRef.current,
        action: 'edit-tx',
        customerId,
        entryId,
        security: current.security,
        appLocked: isAppLocked,
      })
    ) {
      showToast('PIN or Biometric verification required before editing transaction');
      return;
    }

    if (updates.amount !== undefined) {
      const cleanAmt = roundCurrency(Number(updates.amount));
      if (!Number.isFinite(Number(updates.amount)) || cleanAmt <= 0) {
        showToast('Enter a valid positive transaction amount');
        return;
      }
    }
    let found = false;
    let previousEntry: LedgerEntry | null = null;
    let updatedEntry: LedgerEntry | null = null;

    const nextCustomers = current.customers.map((c) => {
      if (c.id !== customerId) return c;
      previousEntry = (c.ledger || []).find((e) => e.id === entryId) || null;
      const result = updateCustomerLedgerEntry(c.ledger || [], entryId, updates);
      if (!result.found) return c;
      found = true;
      updatedEntry = result.updatedEntry;
      return {
        ...c,
        balance: result.accounting.netBalance,
        ledger: result.nextLedger,
      };
    });

    if (!found) {
      showToast('Transaction not found');
      return;
    }

    let nextBills = current.bills;
    const linkedBillId =
      (updatedEntry as LedgerEntry | null)?.billId || (previousEntry as LedgerEntry | null)?.billId;
    const touchesPayment =
      (updatedEntry as LedgerEntry | null)?.type === 'payment' ||
      (previousEntry as LedgerEntry | null)?.type === 'payment';
    if (linkedBillId && touchesPayment) {
      nextBills = syncLinkedBillPaidAmount(current.bills, nextCustomers, linkedBillId);
    }

    txAuthProofRef.current = null;
    persistState({ ...current, customers: nextCustomers, bills: nextBills }, true);
    showToast('Transaction updated');
  };

  const handleUpdateKhataUdharInvoice = async (params: {
    customerId: string;
    entryId: string;
    editedLines: EditableInvoiceLine[];
    nextDateIso?: string;
    nextNote?: string;
  }): Promise<boolean> => {
    const current = stateRef.current;
    if (
      !isTxActionProofValid({
        proof: txAuthProofRef.current,
        action: 'edit-tx',
        customerId: params.customerId,
        entryId: params.entryId,
        security: current.security,
        appLocked: isAppLocked,
      })
    ) {
      showToast('PIN or Biometric verification required before editing invoice');
      return false;
    }
    const result = applyEditedInvoiceUpdate({
      customers: current.customers,
      bills: current.bills,
      products: current.products,
      customerId: params.customerId,
      entryId: params.entryId,
      editedLines: params.editedLines,
      nextDateIso: params.nextDateIso,
      nextNote: params.nextNote,
    });

    if (!result.ok || !result.updatedCustomer || !result.updatedBill || !result.updatedEntry) {
      showToast(result.error || 'Unable to save updated invoice');
      return false;
    }

    const updatedEntry = result.updatedEntry;
    const updatedBill = result.updatedBill;
    const updatedCustomer = result.updatedCustomer;

    let regeneratedAttachment: LedgerAttachment | null = null;
    if (
      updatedEntry.entrySource !== 'manual_udhar' &&
      updatedEntry.attachmentId &&
      updatedEntry.attachmentType !== 'MANUAL_UDHAR_BILL'
    ) {
      try {
        const artifact = generateReceiptCanvasData({
          shopName: current.shopName || '',
          bill: updatedBill,
          customer: updatedCustomer,
        });
        regeneratedAttachment = {
          id: updatedEntry.attachmentId,
          customerId: updatedCustomer.id,
          transactionId: updatedEntry.id,
          billId: updatedBill.id,
          type: 'AUTO_RECEIPT',
          mimeType: artifact.mimeType,
          dataUrl: artifact.dataUrl,
          width: artifact.width,
          height: artifact.height,
          createdAt: new Date().toISOString(),
          syncStatus: 'pending',
        };
      } catch {
        // ReceiptModal remains able to render dynamically from updated Bill & Customer
      }
    }

    if (regeneratedAttachment) {
      const savedAtt = await upsertAutoReceiptAttachment(regeneratedAttachment);
      setAttachmentMap((prev) => ({ ...prev, [savedAtt.id]: savedAtt }));
      setPreviewAttachmentState((prev) =>
        prev && prev.attachment.id === savedAtt.id
          ? {
              ...prev,
              attachment: savedAtt,
              amountLabel: `Rs. ${updatedEntry.amount.toLocaleString()}`,
            }
          : prev
      );
    }

    setActiveReceipt((prev) => (prev && prev.id === updatedBill.id ? updatedBill : prev));

    persistState(
      {
        ...current,
        customers: result.nextCustomers,
        bills: result.nextBills,
      },
      true
    );

    txAuthProofRef.current = null;
    const diffLabel =
      result.difference === 0
        ? 'No balance change'
        : `${result.difference > 0 ? '+' : '-'}Rs. ${Math.abs(result.difference).toLocaleString()}`;
    showToast(`Invoice updated (Rs. ${result.newTotal.toLocaleString()} · ${diffLabel})`);
    return true;
  };

  const handleOpenKhataBillReceipt = (customerId: string, entry: LedgerEntry) => {
    const customer = stateRef.current.customers.find((c) => c.id === customerId);
    if (!customer) return;
    const matchedBill = entry.billId
      ? stateRef.current.bills.find((b) => b.id === entry.billId) || null
      : null;
    const snapshot = buildBillSnapshotForLedgerEntry({
      bill: matchedBill,
      customer,
      entry,
      products: stateRef.current.products,
    });
    setActiveReceipt(snapshot);
  };

  const handleDeleteKhataTransaction = (customerId: string, entryId: string) => {
    const current = stateRef.current;
    if (
      !isTxActionProofValid({
        proof: txAuthProofRef.current,
        action: 'delete-tx',
        customerId,
        entryId,
        security: current.security,
        appLocked: isAppLocked,
      })
    ) {
      showToast('PIN or Biometric verification required before deleting transaction');
      return;
    }

    let removedEntry: LedgerEntry | null = null;

    const nextCustomers = current.customers.map((c) => {
      if (c.id !== customerId) return c;
      const result = deleteCustomerLedgerEntry(c.ledger || [], entryId);
      if (!result.found) return c;
      removedEntry = result.removedEntry;
      return {
        ...c,
        balance: result.accounting.netBalance,
        ledger: result.nextLedger,
      };
    });

    if (!removedEntry) {
      showToast('Transaction not found');
      return;
    }

    const deleted = removedEntry as LedgerEntry;
    let nextBills = current.bills;
    if (deleted.billId && deleted.type === 'payment') {
      nextBills = syncLinkedBillPaidAmount(current.bills, nextCustomers, deleted.billId);
    } else if (deleted.billId && deleted.type === 'bill') {
      const stillReferencedAsBill = nextCustomers.some((c) =>
        (c.ledger || []).some((e) => e.type === 'bill' && e.billId === deleted.billId)
      );
      if (!stillReferencedAsBill) {
        nextBills = current.bills.map((b) =>
          b.id === deleted.billId ? { ...b, status: 'cancelled' as const } : b
        );
        setActiveReceipt((prev) =>
          prev && (prev.id === deleted.billId || prev.receiptTransactionId === deleted.id)
            ? null
            : prev
        );
      }
    }

    if (deleted.attachmentId) {
      const attId = deleted.attachmentId;
      const stillReferenced = nextCustomers.some((c) =>
        (c.ledger || []).some((e) => e.attachmentId === attId)
      );
      if (!stillReferenced) {
        void deleteAttachmentById(attId);
        setAttachmentMap((prev) => {
          if (!prev[attId]) return prev;
          const next = { ...prev };
          delete next[attId];
          return next;
        });
      }
    }

    txAuthProofRef.current = null;
    persistState({ ...current, customers: nextCustomers, bills: nextBills }, true);
    showToast('Transaction deleted');
  };

  const handleOpenAttachmentPreview = async (params: {
    attachmentId: string;
    title: string;
    subtitle?: string;
    amountLabel?: string;
  }) => {
    const { attachmentId, title, subtitle, amountLabel } = params;
    let found: LedgerAttachment | null =
      attachmentMap[attachmentId] || (await getAttachmentById(attachmentId));

    if (!found && !offline) {
      try {
        found = await fetchAttachmentFromCloud(stateRef.current, attachmentId);
        if (found) {
          await saveAttachmentNonOverwriting(found);
          setAttachmentMap((prev) => ({ ...prev, [found!.id]: found! }));
        }
      } catch {
        found = null;
      }
    }

    if (!found) {
      showToast('Attached bill image not available locally yet');
      return;
    }

    setPreviewAttachmentState({
      attachment: found,
      title,
      subtitle,
      amountLabel,
    });
  };

  const consumeValidProof = (
    action: 'clear-khata' | 'delete-customer' | 'clear-all-data' | 'delete-account',
    customerId: string,
    nonce: string
  ): boolean => {
    const proof = authProofRef.current;
    if (!proof) return false;
    const isFresh = Date.now() - proof.issuedAt <= 5 * 60 * 1000;
    const matches =
      proof.nonce === nonce &&
      proof.action === action &&
      proof.customerId === customerId &&
      isFresh &&
      isSecurityConfigured(stateRef.current.security);
    if (matches) {
      authProofRef.current = null;
      return true;
    }
    return false;
  };

  const executeAuthorizedDeleteCustomer = async (customerId: string, nonce: string) => {
    if (!consumeValidProof('delete-customer', customerId, nonce)) {
      showToast('Security verification required before deleting customer');
      return;
    }
    const current = stateRef.current;
    if (!offline && current.storeId && current.syncSecret) {
      try {
        await deleteCustomerRemote(current, customerId);
      } catch {
        // still proceed locally and mark pending sync
      }
    }
    void deleteAttachmentsForCustomer(customerId);
    setAttachmentMap((prev) => {
      const next: Record<string, LedgerAttachment> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v.customerId !== customerId) next[k] = v;
      }
      return next;
    });
    const nextCustomers = stateRef.current.customers.filter((c) => c.id !== customerId);
    if (selectedCustomerId === customerId) {
      setSelectedCustomerId('');
    }
    persistState({ ...stateRef.current, customers: nextCustomers }, true);
    showToast('Customer deleted');
  };

  const executeAuthorizedClearKhata = async (customerId: string, nonce: string) => {
    if (!consumeValidProof('clear-khata', customerId, nonce)) {
      showToast('Security verification required before clearing Khata');
      return;
    }
    const current = stateRef.current;
    if (!offline && current.storeId && current.syncSecret) {
      try {
        await clearCustomerKhataRemote(current, customerId);
      } catch {
        // fall back to sync queue
      }
    }
    void deleteAttachmentsForCustomer(customerId);
    setAttachmentMap((prev) => {
      const next: Record<string, LedgerAttachment> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v.customerId !== customerId) next[k] = v;
      }
      return next;
    });
    const nextCustomers = stateRef.current.customers.map((c) =>
      c.id === customerId
        ? {
            ...c,
            balance: 0,
            ledger: [],
          }
        : c
    );
    persistState({ ...stateRef.current, customers: nextCustomers }, true);
    showToast('Customer Khata cleared to Rs. 0');
  };

  const executeAuthorizedClearAllData = (nonce: string) => {
    if (!consumeValidProof('clear-all-data', '__STORE__', nonce)) {
      showToast('Security verification required before erasing store data');
      return;
    }
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    void clearAllAttachmentsStorage();
    setAttachmentMap({});
    const fresh = createEmptyStoreState();
    saveToLocal(fresh);
    setCart([]);
    setPartialPaidInput('');
    setSelectedCustomerId('');
    setProtectedTabUnlocked(false);
    setPendingTabAuth(null);
    setActiveTab('pos');
    setIsAppLocked(false);
    showToast('All store data erased');
  };

  const handleRequestClearKhata = (customer: Customer) => {
    authProofRef.current = null;
    setProtectedWorkflow({ action: 'clear-khata', customer, step: 'confirm' });
  };

  const handleRequestDeleteCustomer = (customer: Customer) => {
    authProofRef.current = null;
    setProtectedWorkflow({ action: 'delete-customer', customer, step: 'confirm' });
  };

  const handleRequestClearAllData = () => {
    authProofRef.current = null;
    setProtectedWorkflow({ action: 'clear-all-data', step: 'confirm' });
  };

  const handleEnsureCustomerShareLink = useCallback(
    async (customerId: string, regenerate = false): Promise<string | null> => {
      const baseState = stateRef.current;
      if (offline || !isLocalServerReachable(baseState.cloudServerUrl)) return null;
      try {
        let current = baseState;
        if (!current.storeId || !current.syncSecret || current.pendingSync > 0) {
          current = await executeCloudSync(current, false);
        }
        const result = await requestCustomerShareLink(current, customerId, regenerate);
        const latest = stateRef.current;
        const nextCustomers = latest.customers.map((c) =>
          c.id === customerId
            ? { ...c, shareToken: result.token, shareUrl: result.shareUrl }
            : c
        );
        saveToLocal({ ...latest, customers: nextCustomers });
        return result.shareUrl;
      } catch {
        return null;
      }
    },
    [offline, executeCloudSync, saveToLocal]
  );

  const handleRevokeCustomerShareLink = useCallback(
    async (customerId: string) => {
      const current = stateRef.current;
      if (offline) {
        showToast('Connect to internet to revoke active cloud link');
        return;
      }
      try {
        await revokeCustomerShareLink(current, customerId);
        const nextCustomers = stateRef.current.customers.map((c) =>
          c.id === customerId ? { ...c, shareToken: null, shareUrl: null } : c
        );
        saveToLocal({ ...stateRef.current, customers: nextCustomers });
        showToast('Personal ledger link revoked');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to revoke link');
      }
    },
    [offline, saveToLocal, showToast]
  );

  const handleSaveProduct = (
    productData: Omit<Product, 'id'>,
    existingId?: string,
    newShipment?: NewShipmentInput | null
  ) => {
    const current = stateRef.current;
    const baseLots = reconcileOpeningStockLots(current.products, current.stockLots);
    const previousProduct = existingId
      ? current.products.find((p) => p.id === existingId) || null
      : null;

    const savedProduct: Product = existingId
      ? { id: existingId, ...productData }
      : { id: `p_${Date.now()}`, ...productData };

    const nextProducts = existingId
      ? current.products.map((p) => (p.id === existingId ? savedProduct : p))
      : [savedProduct, ...current.products];

    const nextLots = applyProductSaveToLots({
      savedProduct,
      previousProduct,
      existingLots: baseLots,
      newShipment,
      activeProfitPeriodId: current.activeProfitPeriodId,
    });

    persistState({ ...current, products: nextProducts, stockLots: nextLots }, true);
    showToast(
      newShipment && newShipment.qty > 0
        ? 'New stock shipment & FIFO cost batch saved'
        : 'Inventory updated'
    );
  };

  const handleDeleteProduct = (productId: string) => {
    const current = stateRef.current;
    const nextProducts = current.products.filter((p) => p.id !== productId);
    const nextDeletedIds = Array.from(new Set([...(current.deletedProductIds || []), productId]));
    const nextLots = (current.stockLots || []).filter((l) => l.productId !== productId);
    setCart((prev) => prev.filter((c) => c.productId !== productId));
    if (!offline && current.storeId && current.syncSecret) {
      void deleteProductRemote(current, productId);
    }
    persistState(
      {
        ...current,
        products: nextProducts,
        deletedProductIds: nextDeletedIds,
        stockLots: nextLots,
      },
      true
    );
    showToast('Product deleted');
  };

  const handleStartNewProfitPeriod = (
    startDateStr: string,
    periodName?: string
  ): { ok: boolean; error?: string } => {
    const current = stateRef.current;
    const res = startNewProfitPeriod({
      periods: current.profitPeriods || [],
      activeProfitPeriodId: current.activeProfitPeriodId,
      bills: current.bills,
      products: current.products,
      startDateStr,
      periodName,
    });
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    persistState(
      {
        ...current,
        profitPeriods: res.profitPeriods,
        activeProfitPeriodId: res.activeProfitPeriodId,
      },
      true
    );
    return { ok: true };
  };

  const handleUpdateShopName = (name: string) => {
    persistState({ ...state, shopName: name }, true);
    showToast(name ? `Shop name set to "${name}"` : 'Using default KhataPOS name');
  };

  const handleUpdateSharingPreference = (pref: SharingPreference) => {
    persistState({ ...state, sharingPreference: pref }, true);
    showToast(
      pref === 'sms'
        ? 'Customer sharing set to SMS'
        : 'Customer sharing set to WhatsApp'
    );
  };

  const handleUpdateCustomShareTemplate = (template: string) => {
    persistState({ ...state, customShareTemplate: template }, true);
    showToast(template ? 'Custom message template saved' : 'Default message template restored');
  };

  const handleUpdateLanguage = (language: AppLanguage) => {
    persistState({ ...stateRef.current, language }, false);
    showToast(language === 'ur' ? 'English + Urdu labels active' : 'English labels active');
  };

  const handleUpdateAppearanceDensity = (appearanceDensity: AppDensity) => {
    persistState({ ...stateRef.current, appearanceDensity }, false);
    showToast(appearanceDensity === 'compact' ? 'Compact display active' : 'Comfortable display active');
  };

  const handleUpdateTheme = (theme: AppTheme) => {
    const cleanTheme = normalizeAppTheme(theme);
    applyThemeToDocument(cleanTheme, systemPrefersDark, activeColorTheme);
    saveStoredThemePreference(cleanTheme);
    persistState({ ...stateRef.current, theme: cleanTheme }, false);
    showToast(
      cleanTheme === 'dark'
        ? 'Dark Theme active'
        : cleanTheme === 'light'
          ? 'Light Theme active'
          : 'Default (System) theme active'
    );
  };

  const handleUpdateColorTheme = (colorTheme: AppColorTheme) => {
    const cleanColorTheme = normalizeAppColorTheme(colorTheme);
    const preset = getColorThemePreset(cleanColorTheme);
    saveStoredColorThemePreference(cleanColorTheme);
    applyThemeToDocument(activeThemePreference, systemPrefersDark, cleanColorTheme);
    syncNativeLauncherIcon(cleanColorTheme);
    persistState({ ...stateRef.current, colorTheme: cleanColorTheme }, false);
    showToast(`${preset.name} theme active`);
  };

  const handleUpdateShowPopupCalculator = (showPopupCalculator: boolean) => {
    if (!showPopupCalculator) setCalculatorOpen(false);
    persistState({ ...stateRef.current, showPopupCalculator }, false);
    showToast(showPopupCalculator ? 'Popup Calculator shown in header' : 'Popup Calculator hidden');
  };

  const handleUpdateClickSoundEnabled = (enabled: boolean) => {
    const clean = saveStoredClickSoundEnabled(enabled);
    setClickSoundEnabled(clean);
    if (clean) {
      playClickSound(true);
    }
    showToast(clean ? 'Click sound enabled' : 'Click sound muted');
  };

  const handleUpdatePosSortMode = (posSortMode: PosSortMode) => {
    persistState({ ...stateRef.current, posSortMode }, true);
  };

  const handleUpdateSecurity = (nextSecurity: SecuritySettings) => {
    const current = stateRef.current;
    const wasConfigured = isSecurityConfigured(current.security);
    const nextConfigured = isSecurityConfigured(nextSecurity);
    if (!wasConfigured && nextConfigured && (activeTab === 'stock' || activeTab === 'settings')) {
      setProtectedTabUnlocked(true);
    } else if (wasConfigured && !nextConfigured) {
      setProtectedTabUnlocked(false);
    }
    const updated: KiranaAppState = {
      ...current,
      security: nextSecurity,
    };
    saveToLocal(updated);
  };

  const createBackupSnapshot = useCallback(
    async (
      kind: BackupKind = 'manual',
      options?: { allowFallbackSaveDialog?: boolean }
    ): Promise<{
      ok: boolean;
      cancelled?: boolean;
      fileName?: string;
      folderLabel?: string;
      sizeBytes?: number;
      method?: 'android_saf' | 'web_fs_directory' | 'picker' | 'download';
      attachmentCount?: number;
      createdAt?: string;
      error?: string;
    }> => {
      try {
        const attachments = await getAllAttachments().catch(() => []);
        const appInfo = await getInstalledAppInfo().catch(() => null);
        const appVersion = appInfo?.versionName || '1.0.0';

        let existingNames: Set<string> | undefined;
        try {
          const listed = await listFolderBackups();
          if (listed.status.configured && listed.status.accessible && listed.files.length > 0) {
            existingNames = new Set(listed.files.map((f) => f.fileName));
          }
        } catch {
          // Safe fallback if listing is skipped or unsupported
        }

        const now = new Date();
        const fileName = formatBackupTimestampFilename(now, kind, existingNames);
        const { envelope, jsonContent } = await buildCompleteBackupEnvelope({
          state: stateRef.current,
          attachments,
          appVersion,
          kind,
          now,
        });

        const result = await saveBackupToConfiguredFolder({
          fileName,
          jsonContent,
          allowFallbackSaveDialog: options?.allowFallbackSaveDialog,
        });

        if (result.cancelled) {
          return { ok: false, cancelled: true };
        }
        if (!result.saved) {
          return { ok: false, error: 'Backup file could not be verified after saving.' };
        }

        return {
          ok: true,
          fileName: result.fileName,
          folderLabel: result.folderLabel,
          sizeBytes: result.sizeBytes,
          method: result.method,
          attachmentCount: envelope.attachments.length,
          createdAt: envelope.createdAt,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to save backup file.',
        };
      }
    },
    []
  );

  const handleTryPreUpdateSafetyBackup =
    useCallback(async (): Promise<PreUpdateSafetyBackupResult> => {
      try {
        const status = await getBackupFolderStatus();
        if (!status.configured || !status.accessible) {
          return {
            attempted: false,
            saved: false,
            folderSelected: Boolean(status.configured),
            error: status.error,
          };
        }
        const snap = await createBackupSnapshot('pre_update_safety', {
          allowFallbackSaveDialog: false,
        });
        return {
          attempted: true,
          saved: Boolean(snap.ok),
          folderSelected: true,
          fileName: snap.fileName,
          folderLabel: snap.folderLabel || status.folderLabel,
          error: snap.error,
        };
      } catch (err) {
        return {
          attempted: true,
          saved: false,
          folderSelected: true,
          error: err instanceof Error ? err.message : 'Pre-update safety backup failed.',
        };
      }
    }, [createBackupSnapshot]);

  const handleRestoreValidatedBackup = useCallback(
    async (
      validated: ValidatedBackupResult,
      options?: { fromFolder?: boolean }
    ): Promise<{
      ok: boolean;
      safetyBackupFileName?: string;
      restoredProducts?: number;
      restoredCustomers?: number;
      restoredBills?: number;
      restoredAttachments?: number;
      error?: string;
    }> => {
      let safetyBackupFileName: string | undefined;

      try {
        const folderStatus = await getBackupFolderStatus();
        if (folderStatus.configured && folderStatus.accessible) {
          const safety = await createBackupSnapshot('pre_restore_safety', {
            allowFallbackSaveDialog: false,
          });
          if (!safety.ok) {
            return {
              ok: false,
              error:
                safety.error ||
                'Unable to create pre-restore safety backup in the selected folder. Restore aborted to protect live data.',
            };
          }
          safetyBackupFileName = safety.fileName;
        } else if (options?.fromFolder) {
          return {
            ok: false,
            error:
              folderStatus.error ||
              'Selected backup folder is no longer writable for a pre-restore safety backup. Please re-select your backup folder.',
          };
        }
      } catch (err) {
        if (options?.fromFolder) {
          return {
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : 'Unable to create pre-restore safety backup. Restore aborted.',
          };
        }
      }

      const current = stateRef.current;
      const normalized = normalizeKiranaState(validated.state, false);
      const merged: KiranaAppState = {
        ...normalized,
        storeId: current.storeId,
        syncSecret: current.syncSecret,
        cloudServerUrl: normalized.cloudServerUrl || current.cloudServerUrl || '',
        security: current.security,
      };

      let restoredAttachments = 0;
      if (Array.isArray(validated.attachments) && validated.attachments.length > 0) {
        for (const att of validated.attachments) {
          try {
            if (att.type === 'AUTO_RECEIPT') {
              await upsertAutoReceiptAttachment({ ...att, syncStatus: 'synced' });
            } else {
              await saveAttachmentNonOverwriting({ ...att, syncStatus: 'synced' });
            }
            restoredAttachments += 1;
          } catch {
            // Continue restoring remaining attachments without aborting core ledger restore
          }
        }
        try {
          const refreshed = await getAllAttachments();
          const map: Record<string, LedgerAttachment> = {};
          for (const item of refreshed) {
            map[item.id] = item;
          }
          setAttachmentMap(map);
        } catch {
          // Non-fatal UI cache refresh failure
        }
      }

      setCart([]);
      setSelectedCustomerId(merged.customers[0]?.id || '');
      persistState(merged, true);
      if (merged.account && !offline) {
        void mirrorStoreSummaryToFirestore(merged).catch(() => undefined);
      }

      const attMsg = restoredAttachments > 0 ? `, ${restoredAttachments} receipts` : '';
      showToast(
        `Backup restored (${merged.products.length} items, ${merged.customers.length} customers${attMsg})`
      );

      return {
        ok: true,
        safetyBackupFileName,
        restoredProducts: merged.products.length,
        restoredCustomers: merged.customers.length,
        restoredBills: merged.bills.length,
        restoredAttachments,
      };
    },
    [createBackupSnapshot, offline, persistState, showToast]
  );

  /* ---------------- FILTERED & SORTED POS PRODUCTS ---------------- */
  const posSortMode: PosSortMode =
    state.posSortMode === 'alphabetical' ? 'alphabetical' : 'best_selling';
  const sortedProducts = sortPosProducts(state.products, state.bills, posSortMode);
  const filteredProducts = sortedProducts.filter((p) => {
    const matchFilter = posFilter === 'all' || p.type === posFilter;
    const matchSearch = p.name.toLowerCase().includes(posSearch.toLowerCase());
    return matchFilter && matchSearch;
  });

  const cartTotal = cart.reduce((sum, item) => sum + item.total, 0);
  const receiptCustomer = activeReceipt?.customerId
    ? state.customers.find((c) => c.id === activeReceipt.customerId) || null
    : null;

  const navItems: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: 'pos', label: 'Billing', icon: <ShoppingBag className="w-5 h-5" /> },
    { id: 'khata', label: 'Khata', icon: <Users className="w-5 h-5" /> },
    { id: 'stock', label: 'Stock', icon: <Package className="w-5 h-5" /> },
    { id: 'dashboard', label: 'Records', icon: <BarChart3 className="w-5 h-5" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-5 h-5" /> },
  ];

  const shopName = state.shopName || '';
  const displayBrand = shopName.trim() || 'KhataPOS';
  const language: AppLanguage = state.language === 'ur' ? 'ur' : 'en';
  const appearanceDensity: AppDensity =
    state.appearanceDensity === 'compact' ? 'compact' : 'comfortable';
  const showPopupCalculator = state.showPopupCalculator !== false;
  const isCompact = appearanceDensity === 'compact';

  const stockAccess = resolveProtectedTabAccess({
    targetTab: 'stock',
    security: state.security,
    sessionUnlocked: protectedTabUnlocked,
    appLocked: isAppLocked,
  });
  const settingsAccess = resolveProtectedTabAccess({
    targetTab: 'settings',
    security: state.security,
    sessionUnlocked: protectedTabUnlocked,
    appLocked: isAppLocked,
  });

  const handleSelectNavTab = (tab: TabId, targetSubScreen?: SettingsSubScreen) => {
    const access = resolveProtectedTabAccess({
      targetTab: tab,
      security: stateRef.current.security,
      sessionUnlocked: protectedTabUnlocked,
      appLocked: isAppLocked,
    });
    if (access.requiresAuth) {
      setPendingTabAuth({
        tab,
        subScreen: tab === 'settings' ? targetSubScreen || 'menu' : undefined,
      });
      return;
    }
    setActiveTab(tab);
    if (tab === 'settings') {
      setSettingsSubScreen(targetSubScreen || 'menu');
    }
  };

  const activeNavIndex = Math.max(
    0,
    navItems.findIndex((item) => item.id === activeTab)
  );

  return (
    <div className="min-h-dvh khata-app-canvas dark:bg-[#0b1117] text-slate-900 dark:text-slate-100 flex flex-col">
      <AnimatePresence>
        {showSplash && (
          <SplashLogo shopName={shopName} onFinish={() => setShowSplash(false)} />
        )}
      </AnimatePresence>

      {/* Sticky Top Bar (3-zone on desktop, compact 2-zone on mobile) */}
      <header className="sticky top-0 z-30 h-14 khata-header backdrop-blur-md border-b no-print">
        <div className="max-w-7xl mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-6">
          <button
            type="button"
            onClick={() => handleSelectNavTab('pos')}
            className="flex items-center gap-2 sm:gap-2.5 text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 text-left min-w-0"
          >
            <BrandMark className="w-8 h-8 shrink-0" />
            <span className="truncate max-w-[130px] sm:max-w-[240px]">{displayBrand}</span>
          </button>

          <nav className="hidden md:flex items-center gap-6" aria-label="Primary navigation">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectNavTab(item.id)}
                  className={`relative py-2 text-sm font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'khata-text-accent'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute inset-x-0 -bottom-[11px] h-0.5 rounded-full khata-nav-bubble" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {showPopupCalculator && (
              <button
                type="button"
                onClick={() => setCalculatorOpen((prev) => !prev)}
                aria-label="Open Quick Calculator"
                title="Quick Calculator"
                className={`min-h-[36px] min-w-[36px] px-2.5 rounded-xl border flex items-center justify-center transition-all shrink-0 ${
                  calculatorOpen
                    ? 'khata-btn-primary text-white'
                    : 'khata-surface-muted hover:opacity-90 text-slate-700 dark:text-slate-200'
                }`}
              >
                <GlassCalculatorIcon className="w-5 h-5" active={calculatorOpen} />
              </button>
            )}

            <button
              type="button"
              onClick={toggleNetworkSimulation}
              title="Tap to simulate Offline / Online mode"
              className={`min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                isSyncing
                  ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-500/35'
                  : offline
                    ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/35'
                    : 'khata-badge-accent'
              }`}
            >
              {isSyncing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : offline ? (
                <WifiOff className="w-3.5 h-3.5" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              <span className="tabular-nums">
                {isSyncing
                  ? 'Syncing...'
                  : offline
                    ? state.pendingSync > 0
                      ? `Offline · ${state.pendingSync} Pending`
                      : 'Offline · Local'
                    : state.pendingSync > 0
                      ? `Online · ${state.pendingSync} Pending`
                      : 'Online · Synced'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Toast Notification */}
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-50 bg-slate-900 dark:bg-[#192330] dark:border dark:border-[#2c3b4e] text-white text-xs font-semibold px-4 py-2 rounded-full shadow-lg whitespace-nowrap no-print"
        >
          {toastMsg}
        </div>
      )}

      {/* Main Content */}
      <main
        className={`flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 no-print ${
          isCompact ? 'py-3 sm:py-4' : 'py-4 sm:py-6'
        } ${
          activeTab === 'pos' && cart.length > 0 ? 'pb-44 md:pb-8' : 'pb-28 md:pb-8'
        }`}
      >
        {activeTab === 'pos' && (
          <div className="lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
            {/* Product Catalog Column */}
            <div className={`lg:col-span-8 ${isCompact ? 'space-y-2.5' : 'space-y-4'}`}>
              <div className={`flex flex-col sm:flex-row sm:items-center ${isCompact ? 'gap-2' : 'gap-3'}`}>
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={posSearchInputRef}
                    type="text"
                    value={posSearch}
                    onChange={(e) => setPosSearch(e.target.value)}
                    placeholder="Search items (Chini, Atta, Oil...)"
                    className={`w-full pl-10 pr-10 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 khata-focus shadow-2xs ${
                      isCompact ? 'min-h-[40px] py-2' : 'min-h-[44px] py-2.5'
                    }`}
                  />
                  {posSearch.length > 0 && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setPosSearch('');
                        posSearchInputRef.current?.focus();
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#243242] transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1 p-1 khata-surface-muted border rounded-xl shrink-0">
                  {(
                    [
                      { id: 'all', label: `All (${state.products.length})` },
                      { id: 'loose', label: 'Loose / Khula' },
                      { id: 'packed', label: 'Packed' },
                    ] as { id: 'all' | 'loose' | 'packed'; label: string }[]
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setPosFilter(tab.id)}
                      className={`min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
                        posFilter === tab.id
                          ? 'khata-tab-active'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {state.products.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 p-1 khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-xl">
                    <span className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <ArrowUpDown className="w-3 h-3" />
                      <span>Sort:</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleUpdatePosSortMode('best_selling')}
                      aria-pressed={posSortMode === 'best_selling'}
                      className={`min-h-[30px] px-2.5 py-1 text-xs font-semibold rounded-lg transition-all ${
                        posSortMode === 'best_selling'
                          ? 'khata-tab-active'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#192330]'
                      }`}
                    >
                      Best Selling
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdatePosSortMode('alphabetical')}
                      aria-pressed={posSortMode === 'alphabetical'}
                      className={`min-h-[30px] px-2.5 py-1 text-xs font-semibold rounded-lg transition-all ${
                        posSortMode === 'alphabetical'
                          ? 'khata-tab-active'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#192330]'
                      }`}
                    >
                      A–Z
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setRateListOpen(true)}
                    className="min-h-[36px] px-3 py-1.5 khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] hover:opacity-90 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5 khata-text-accent" />
                    <span>Rate List PDF</span>
                  </button>
                </div>
              )}

              {state.products.length === 0 ? (
                <div className="khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 sm:p-10 text-center">
                  <div className="w-12 h-12 rounded-2xl khata-badge-accent border flex items-center justify-center mx-auto mb-3">
                    <Package className="w-6 h-6" />
                  </div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Your Store is Ready</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-xs mx-auto">
                    Add your own products in Stock (Per KG or Per Item) to start billing customers immediately.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleSelectNavTab('stock')}
                    className="mt-4 min-h-[44px] px-5 py-2.5 khata-btn-primary text-white text-sm font-semibold rounded-xl inline-flex items-center gap-2 transition-all"
                  >
                    <span>Add Products in Stock</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  No items found matching "{posSearch}".
                </div>
              ) : (
                <div className={`grid grid-cols-2 sm:grid-cols-3 ${isCompact ? 'gap-2' : 'gap-3'}`}>
                  {filteredProducts.map((p) => {
                    const isLoose = p.type === 'loose';
                    const isLow = p.stock <= p.lowLimit;
                    const inCartCount = cart
                      .filter((c) => c.productId === p.id)
                      .reduce((s, c) => s + (isLoose ? 1 : c.qty), 0);

                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleProductTap(p)}
                        className={`text-left khata-card-interactive dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl flex flex-col justify-between active:scale-[0.98] ${
                          isCompact ? 'px-3 py-2.5 gap-1.5' : 'p-3.5 sm:p-4 gap-3'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2 text-[11px] font-semibold mb-1">
                            <span
                              className={`px-2 py-0.5 rounded-md ${
                                isLoose
                                  ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  : 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                              }`}
                            >
                              {isLoose ? 'Loose / KG' : 'Packed'}
                            </span>
                            {inCartCount > 0 && (
                              <span className="khata-text-accent font-bold tabular-nums">
                                {isLoose ? `${inCartCount}× in bill` : `${inCartCount} in bill`}
                              </span>
                            )}
                          </div>
                          <div className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-snug">
                            {p.name}
                          </div>
                        </div>

                        <div>
                          <div className="text-base font-extrabold khata-text-accent tabular-nums">
                            Rs. {p.price}
                            {isLoose ? '/kg' : ''}
                          </div>
                          <div
                            className={`text-[11px] mt-0.5 tabular-nums ${
                              isLow ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            Stock: {isLoose ? formatWeight(p.stock) : `${p.stock} pcs`}
                            {isLow ? ' · Low' : ''}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Desktop Docked Live Bill Panel */}
            <aside className="hidden lg:block lg:col-span-4 lg:sticky lg:top-20">
              <CartPanel
                cart={cart}
                customers={state.customers}
                paymentMode={paymentMode}
                selectedCustomerId={selectedCustomerId}
                partialPaidInput={partialPaidInput}
                onPaymentModeChange={handlePaymentModeChange}
                onCustomerChange={setSelectedCustomerId}
                onPartialPaidChange={setPartialPaidInput}
                onRemoveItem={handleRemoveCartItem}
                onAdjustPackedQty={handleAdjustPackedQty}
                onClearCart={() => {
                  setCart([]);
                  setPartialPaidInput('');
                }}
                onOpenNewCustomer={() => setNewCustomerContext('cart')}
                onFinalizeBill={handleFinalizeBill}
                isSubmittingBill={isSubmittingBill}
                compact={isCompact}
              />
            </aside>
          </div>
        )}

        {activeTab === 'khata' && (
          <KhataView
            shopName={shopName}
            customers={state.customers}
            products={state.products}
            bills={state.bills}
            sharingPreference={state.sharingPreference || 'whatsapp'}
            customShareTemplate={state.customShareTemplate || ''}
            offline={offline}
            pendingSync={state.pendingSync}
            portalExternallyReachable={portalExternallyReachable}
            compact={isCompact}
            securityConfigured={securityConfigured}
            attachmentMap={attachmentMap}
            onOpenNewCustomer={() => setNewCustomerContext('khata')}
            onReceivePayment={handleReceivePayment}
            onSaveManualUdhar={handleSaveManualUdhar}
            onUpdateTransaction={handleUpdateKhataTransaction}
            onUpdateUdharInvoice={handleUpdateKhataUdharInvoice}
            onOpenBillReceipt={handleOpenKhataBillReceipt}
            onDeleteTransaction={handleDeleteKhataTransaction}
            onOpenAttachmentPreview={handleOpenAttachmentPreview}
            onUpdateCustomer={handleUpdateCustomer}
            onRequestDeleteCustomer={handleRequestDeleteCustomer}
            onRequestClearKhata={handleRequestClearKhata}
            onRequestTransactionAuth={handleRequestTransactionAuth}
            onClearTransactionAuth={handleClearTransactionAuth}
            onEnsureShareLink={handleEnsureCustomerShareLink}
            onRevokeShareLink={handleRevokeCustomerShareLink}
            onNotify={showToast}
          />
        )}

        {activeTab === 'stock' &&
          (stockAccess.requiresAuth ? (
            <div className="khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 text-center space-y-3 max-w-md mx-auto mt-6">
              <div className="w-12 h-12 rounded-2xl khata-badge-accent border flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Stock Section Protected</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Verify your owner PIN or Biometric Lock to view and edit inventory, product costs, and stock batches.
              </p>
              <div className="flex items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleSelectNavTab('pos')}
                  className="min-h-[42px] px-4 py-2 khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-xl"
                >
                  Back to Billing
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectNavTab('stock')}
                  className="min-h-[42px] px-4 py-2 khata-btn-primary text-white text-xs font-bold rounded-xl"
                >
                  Verify Identity
                </button>
              </div>
            </div>
          ) : (
            <StockView
              products={state.products}
              bills={state.bills}
              stockLots={state.stockLots || []}
              compact={isCompact}
              securityConfigured={securityConfigured}
              onOpenSecuritySetup={() => handleSelectNavTab('settings', 'security')}
              onOpenRateList={() => setRateListOpen(true)}
              onSaveProduct={handleSaveProduct}
              onDeleteProduct={handleDeleteProduct}
              onNotify={showToast}
            />
          ))}

        {activeTab === 'dashboard' && (
          <RecordsView
            bills={state.bills}
            customers={state.customers}
            onOpenReceipt={(bill) => setActiveReceipt(bill)}
            compact={isCompact}
          />
        )}

        {activeTab === 'settings' &&
          (settingsAccess.requiresAuth ? (
            <div className="khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 text-center space-y-3 max-w-md mx-auto mt-6">
              <div className="w-12 h-12 rounded-2xl khata-badge-accent border flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Settings Section Protected</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Verify your owner PIN or Biometric Lock to access Profit Analysis, Backups, Security, and Store Settings.
              </p>
              <div className="flex items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleSelectNavTab('pos')}
                  className="min-h-[42px] px-4 py-2 khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-xl"
                >
                  Back to Billing
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectNavTab('settings')}
                  className="min-h-[42px] px-4 py-2 khata-btn-primary text-white text-xs font-bold rounded-xl"
                >
                  Verify Identity
                </button>
              </div>
            </div>
          ) : (
            <SettingsView
              subScreen={settingsSubScreen}
              onSubScreenChange={setSettingsSubScreen}
              shopName={shopName}
              themePreference={activeThemePreference}
              colorThemePreference={activeColorTheme}
              sharingPreference={state.sharingPreference || 'whatsapp'}
              customShareTemplate={state.customShareTemplate || ''}
              language={language}
              appearanceDensity={appearanceDensity}
              showPopupCalculator={showPopupCalculator}
              clickSoundEnabled={clickSoundEnabled}
              security={state.security || {}}
              securityConfigured={securityConfigured}
              products={state.products}
              customers={state.customers}
              bills={state.bills}
              profitPeriods={state.profitPeriods}
              activeProfitPeriodId={state.activeProfitPeriodId}
              onStartNewProfitPeriod={handleStartNewProfitPeriod}
              pendingSync={state.pendingSync}
              lastSync={state.lastSync}
              offline={offline}
              isSyncing={isSyncing}
              storeId={state.storeId}
              onUpdateShopName={handleUpdateShopName}
              onUpdateTheme={handleUpdateTheme}
              onUpdateColorTheme={handleUpdateColorTheme}
              onUpdateSharingPreference={handleUpdateSharingPreference}
              onUpdateCustomShareTemplate={handleUpdateCustomShareTemplate}
              onUpdateLanguage={handleUpdateLanguage}
              onUpdateAppearanceDensity={handleUpdateAppearanceDensity}
              onUpdateShowPopupCalculator={handleUpdateShowPopupCalculator}
              onUpdateClickSoundEnabled={handleUpdateClickSoundEnabled}
              onUpdateSecurity={handleUpdateSecurity}
              onLockNow={() => {
                setProtectedTabUnlocked(false);
                setPendingTabAuth(null);
                setIsAppLocked(true);
              }}
              onReplaySplash={() => setShowSplash(true)}
              onSyncNow={runCloudSync}
              onCreateFolderBackup={createBackupSnapshot}
              onRestoreValidatedBackup={handleRestoreValidatedBackup}
              onTryPreUpdateSafetyBackup={handleTryPreUpdateSafetyBackup}
              onRequestClearAllData={handleRequestClearAllData}
              onOpenReceipt={(bill) => setActiveReceipt(bill)}
              onNotify={showToast}
            />
          ))}
      </main>

      {/* Mobile Sticky Cart Trigger (POS only, hidden on lg desktop, floats cleanly above pill nav) */}
      {activeTab === 'pos' && cart.length > 0 && (
        <div className="lg:hidden fixed bottom-[88px] inset-x-3 z-30 no-print">
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            className="w-full min-h-[54px] px-4 py-2.5 bg-slate-900 dark:bg-[#192330] dark:border dark:border-[#2c3b4e] text-white rounded-2xl shadow-xl flex items-center justify-between gap-3 active:scale-[0.99] transition-transform"
          >
            <div className="text-left">
              <div className="text-[11px] text-slate-300 dark:text-slate-400 tabular-nums">
                {cart.length} {cart.length === 1 ? 'Item' : 'Items'} in Bill
              </div>
              <div className="text-base font-extrabold tabular-nums">
                Rs. {cartTotal.toLocaleString()}
              </div>
            </div>
            <span className="px-3.5 py-2 khata-btn-primary rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap">
              <span>View Bill</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </span>
          </button>
        </div>
      )}

      {/* Animated Floating Pill Mobile Bottom Tab Bar */}
      <div className="md:hidden fixed bottom-[max(env(safe-area-inset-bottom,0px),0.75rem)] inset-x-3 z-40 pointer-events-none no-print">
        <nav
          className="pointer-events-auto max-w-lg mx-auto h-16 rounded-full khata-nav-pill backdrop-blur-xl px-1.5 grid grid-cols-5 items-center relative overflow-hidden"
          aria-label="Mobile navigation"
        >
          {/* Smooth sliding gradient pill indicator */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-1.5 left-1.5 right-1.5">
            <div
              className="h-full w-1/5 rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none khata-nav-bubble"
              style={{ transform: `translateX(${activeNavIndex * 100}%)` }}
            />
          </div>

          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectNavTab(item.id)}
                className={`relative z-10 min-h-[48px] flex flex-col items-center justify-center gap-0.5 text-[11px] rounded-full transition-all duration-200 ${
                  active
                    ? 'text-white font-bold scale-[1.03]'
                    : 'text-slate-500 dark:text-slate-400 font-semibold hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <span className="transition-transform duration-200">{item.icon}</span>
                <span className="leading-tight tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Mobile Checkout Sheet Modal */}
      {mobileCartOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex items-end bg-slate-950/50 dark:bg-slate-950/75 backdrop-blur-xs no-print"
          onClick={() => setMobileCartOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full khata-card bg-white dark:bg-[#131b24] border-t border-slate-200 dark:border-[#273545] rounded-t-3xl p-4 pb-6 max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto" />
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                aria-label="Close bill drawer"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#192330]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <CartPanel
              cart={cart}
              customers={state.customers}
              paymentMode={paymentMode}
              selectedCustomerId={selectedCustomerId}
              partialPaidInput={partialPaidInput}
              onPaymentModeChange={handlePaymentModeChange}
              onCustomerChange={setSelectedCustomerId}
              onPartialPaidChange={setPartialPaidInput}
              onRemoveItem={handleRemoveCartItem}
              onAdjustPackedQty={handleAdjustPackedQty}
              onClearCart={() => {
                setCart([]);
                setPartialPaidInput('');
                setMobileCartOpen(false);
              }}
              onOpenNewCustomer={() => setNewCustomerContext('cart')}
              onFinalizeBill={handleFinalizeBill}
              isSubmittingBill={isSubmittingBill}
              compact={isCompact}
            />
          </div>
        </div>
      )}

      {/* Loose Item Calculator Modal */}
      {looseProduct && (
        <LooseCalculatorModal
          product={looseProduct}
          onClose={() => setLooseProduct(null)}
          onAdd={handleAddLooseItem}
          onNotify={showToast}
        />
      )}

      {/* Add Customer Modal */}
      {newCustomerContext !== 'none' && (
        <AddCustomerModal
          onClose={() => setNewCustomerContext('none')}
          onSave={handleSaveNewCustomer}
          onNotify={showToast}
        />
      )}

      {/* Digital Receipt Modal */}
      {activeReceipt && (
        <ReceiptModal
          shopName={shopName}
          bill={activeReceipt}
          customer={receiptCustomer}
          onClose={() => setActiveReceipt(null)}
          onNotify={showToast}
        />
      )}

      {/* Customer Rate List (A4 PDF) Modal */}
      {rateListOpen && (
        <RateListModal
          shopName={shopName}
          products={state.products}
          onClose={() => setRateListOpen(false)}
          onNotify={showToast}
        />
      )}

      {/* Ledger Receipt / Handwritten Bill Full Preview Modal */}
      {previewAttachmentState && (
        <AttachmentPreviewModal
          attachment={previewAttachmentState.attachment}
          title={previewAttachmentState.title}
          subtitle={previewAttachmentState.subtitle}
          amountLabel={previewAttachmentState.amountLabel}
          onClose={() => setPreviewAttachmentState(null)}
          onNotify={showToast}
        />
      )}

      {/* Floating Popup Calculator Modal (Session-only scratchpad, zero financial persistence) */}
      {showPopupCalculator && calculatorOpen && (
        <PopupCalculatorModal onClose={() => setCalculatorOpen(false)} />
      )}

      {/* Step 1: Confirmation Warning before Security Auth Gate */}
      {protectedWorkflow?.step === 'confirm' && (
        <DeleteWarningModal
          title={
            protectedWorkflow.action === 'clear-khata'
              ? `Clear Khata for "${protectedWorkflow.customer.name}"?`
              : protectedWorkflow.action === 'delete-customer'
                ? `Delete Customer "${protectedWorkflow.customer.name}"?`
                : 'Erase All Store Data?'
          }
          warningMessage={
            protectedWorkflow.action === 'clear-khata'
              ? `Are you sure you want to clear all ${protectedWorkflow.customer.ledger.length} transaction entries for "${protectedWorkflow.customer.name}" and reset their balance to Rs. 0? You will be asked to verify with PIN or Biometric authentication next.`
              : protectedWorkflow.action === 'delete-customer'
                ? `Warning: This will permanently delete "${protectedWorkflow.customer.name}", all ${protectedWorkflow.customer.ledger.length} Khata entries, and revoke any shared web links. Owner authentication is required before deletion.`
                : `Warning: This will permanently erase all ${state.products.length} products, all ${state.customers.length} customers & Khata ledgers, and all ${state.bills.length} saved bills from this device. Owner PIN or Biometric authentication is required.`
          }
          confirmLabel={
            protectedWorkflow.action === 'clear-khata'
              ? 'Continue to Verify'
              : 'Continue to Authenticate'
          }
          requireAck={false}
          onCancel={() => {
            authProofRef.current = null;
            setProtectedWorkflow(null);
          }}
          onConfirm={() => {
            setProtectedWorkflow((prev) => (prev ? { ...prev, step: 'auth' } : null));
          }}
        />
      )}

      {/* Step 2: Mandatory Owner Security Authentication Gate (Clear Khata / Delete Customer / Erase All Data) */}
      {protectedWorkflow?.step === 'auth' && (
        <AuthGateModal
          mode="action-verify"
          title={
            protectedWorkflow.action === 'clear-khata'
              ? 'Verify to Clear Customer Khata'
              : protectedWorkflow.action === 'delete-customer'
                ? 'Verify to Delete Customer'
                : 'Verify to Erase All Store Data'
          }
          subtitle={
            protectedWorkflow.action === 'clear-all-data'
              ? `Confirm store owner identity for "${displayBrand}"`
              : `Confirm identity for "${protectedWorkflow.customer.name}"`
          }
          security={state.security || {}}
          onUpdateSecurity={handleUpdateSecurity}
          onCancel={() => {
            authProofRef.current = null;
            setProtectedWorkflow(null);
          }}
          onOpenSecuritySettings={() => {
            authProofRef.current = null;
            setProtectedWorkflow(null);
            handleSelectNavTab('settings', 'security');
          }}
          onVerified={() => {
            if (!isSecurityConfigured(stateRef.current.security)) {
              authProofRef.current = null;
              setProtectedWorkflow(null);
              showToast('Security configuration required first');
              return;
            }
            const nonce = generateActionNonce();
            const target = protectedWorkflow;
            const targetEntityId =
              target.action === 'clear-all-data' ? '__STORE__' : target.customer.id;
            authProofRef.current = {
              nonce,
              action: target.action,
              customerId: targetEntityId,
              issuedAt: Date.now(),
            };
            if (target.action === 'clear-khata') {
              setProtectedWorkflow(null);
              void executeAuthorizedClearKhata(target.customer.id, nonce);
            } else if (target.action === 'delete-customer') {
              setProtectedWorkflow({
                action: 'delete-customer',
                customer: target.customer,
                step: 'final-confirm',
              });
            } else {
              setProtectedWorkflow({
                action: 'clear-all-data',
                step: 'final-confirm',
              });
            }
          }}
        />
      )}

      {/* Step 3: Final Irreversible Confirmation (Delete Customer / Erase Store after Authentication) */}
      {protectedWorkflow?.step === 'final-confirm' &&
        protectedWorkflow.action === 'delete-customer' && (
          <DeleteWarningModal
            title={`Final Confirmation: Delete "${protectedWorkflow.customer.name}"?`}
            warningMessage={`Authentication verified. Confirm permanent deletion of "${protectedWorkflow.customer.name}" and all associated Khata history. This cannot be undone.`}
            confirmLabel="Delete Permanently"
            requireAck
            onCancel={() => {
              authProofRef.current = null;
              setProtectedWorkflow(null);
            }}
            onConfirm={() => {
              const nonce = authProofRef.current?.nonce || '';
              const targetId = protectedWorkflow.customer.id;
              setProtectedWorkflow(null);
              void executeAuthorizedDeleteCustomer(targetId, nonce);
            }}
          />
        )}

      {protectedWorkflow?.step === 'final-confirm' &&
        protectedWorkflow.action === 'clear-all-data' && (
          <DeleteWarningModal
            title="Final Confirmation: Erase All Store Data?"
            warningMessage="Authentication verified. Confirm permanent erasure of all products, customers, Khata records, and bills from this device. Download a JSON backup first if you need a copy."
            confirmLabel="Erase Everything"
            requireAck
            onCancel={() => {
              authProofRef.current = null;
              setProtectedWorkflow(null);
            }}
            onConfirm={() => {
              const nonce = authProofRef.current?.nonce || '';
              setProtectedWorkflow(null);
              executeAuthorizedClearAllData(nonce);
            }}
          />
        )}

      {/* Protected Section Access Verification Gate (Stock / Settings) */}
      {pendingTabAuth && !isAppLocked && securityConfigured && (
        <AuthGateModal
          mode="action-verify"
          title={
            pendingTabAuth.tab === 'stock'
              ? 'Verify to Open Stock'
              : 'Verify to Open Settings'
          }
          subtitle={
            pendingTabAuth.tab === 'stock'
              ? 'Authenticate to view inventory, product costs & batches'
              : 'Authenticate to access profit analysis, backups & store settings'
          }
          security={state.security || {}}
          onUpdateSecurity={handleUpdateSecurity}
          onCancel={() => {
            setPendingTabAuth(null);
          }}
          onVerified={() => {
            const target = pendingTabAuth;
            setProtectedTabUnlocked(true);
            setPendingTabAuth(null);
            if (target) {
              setActiveTab(target.tab);
              if (target.tab === 'settings') {
                setSettingsSubScreen(target.subScreen || 'menu');
              }
            }
          }}
        />
      )}

      {/* Khata Transaction Edit / Delete Security Verification Gate */}
      {pendingTxAuth && !isAppLocked && (
        <AuthGateModal
          mode="action-verify"
          title={
            pendingTxAuth.action === 'edit-tx'
              ? 'Verify to Edit Transaction'
              : 'Verify to Delete Transaction'
          }
          subtitle={`${pendingTxAuth.customer.name} · Rs. ${Math.round(
            Number(pendingTxAuth.entry.amount || 0)
          ).toLocaleString()}`}
          security={state.security || {}}
          onUpdateSecurity={handleUpdateSecurity}
          onCancel={() => {
            txAuthProofRef.current = null;
            setPendingTxAuth(null);
          }}
          onOpenSecuritySettings={() => {
            txAuthProofRef.current = null;
            setPendingTxAuth(null);
            handleSelectNavTab('settings', 'security');
          }}
          onVerified={() => {
            if (!isSecurityConfigured(stateRef.current.security)) {
              txAuthProofRef.current = null;
              setPendingTxAuth(null);
              showToast('Security configuration required first');
              return;
            }
            const target = pendingTxAuth;
            txAuthProofRef.current = {
              nonce: generateActionNonce(),
              action: target.action,
              customerId: target.customer.id,
              entryId: target.entry.id,
              issuedAt: Date.now(),
            };
            setPendingTxAuth(null);
            target.onVerified();
          }}
        />
      )}

      {/* Automatic Main-Source Update Modal (triggered silently on Android when a newer build is released) */}
      {autoUpdateLaunchResult && !showSplash && !(isAppLocked && securityConfigured) && (
        <AppUpdateModal
          initialCheckResult={autoUpdateLaunchResult}
          onBeforeNativeUpdate={handleTryPreUpdateSafetyBackup}
          onClose={() => setAutoUpdateLaunchResult(null)}
          onNotify={showToast}
        />
      )}

      {/* App Login Protection Lock Screen (shown right after splash finishes & on background resume) */}
      {!showSplash && isAppLocked && securityConfigured && (
        <AuthGateModal
          mode="app-lock"
          title={`${displayBrand} Locked`}
          subtitle="Verify your identity to access your store"
          security={state.security || {}}
          onUpdateSecurity={handleUpdateSecurity}
          onVerified={() => setIsAppLocked(false)}
        />
      )}
    </div>
  );
}
