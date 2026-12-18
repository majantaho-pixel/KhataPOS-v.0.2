import type { KiranaAppState, ProfitPeriodRecord, StockLot } from '../types.ts';
import { computeLedgerAccounting, roundCurrency, roundWeightKg } from '../utils/ledgerAccounting.ts';
import { ensureProfitPeriods, reconcileOpeningStockLots } from '../utils/profitAndLots.ts';
import { normalizeCustomProductOrder, normalizePosSortMode } from '../utils/recordsMetrics.ts';

export const STORAGE_KEY = 'khatapos_live_v2';
export const LEGACY_STORAGE_KEY = 'kirana_pos_prototype_v1';

const DEMO_PRODUCT_IDS = new Set([
  'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10',
]);
const DEMO_CUSTOMER_IDS = new Set(['c1', 'c2', 'c3']);
const DEMO_BILL_IDS = new Set(['B-1001', 'B-1002']);

export function createEmptyStoreState(): KiranaAppState {
  return {
    shopName: '',
    sharingPreference: 'whatsapp',
    customShareTemplate: '',
    cloudServerUrl: '',
    language: 'en',
    appearanceDensity: 'comfortable',
    theme: 'system',
    colorTheme: 'default',
    showPopupCalculator: true,
    posSortMode: 'best_selling',
    customProductOrder: { loose: [], packed: [] },
    security: {
      pinHash: null,
      biometricEnabled: false,
      webCredentialId: null,
      appLockEnabled: false,
      recoveryCodeHash: null,
      failedAttempts: 0,
      lockoutUntil: 0,
    },
    products: [],
    deletedProductIds: [],
    stockLots: [],
    profitPeriods: [],
    activeProfitPeriodId: undefined,
    customers: [],
    bills: [],
    account: null,
    pendingSync: 0,
    lastSync: new Date().toISOString(),
  };
}

export function normalizeKiranaState(
  raw: KiranaAppState,
  stripLegacyDemo = false
): KiranaAppState {
  const rawProducts = Array.isArray(raw.products) ? raw.products : [];
  const rawCustomers = Array.isArray(raw.customers) ? raw.customers : [];
  const rawBills = Array.isArray(raw.bills) ? raw.bills : [];

  const filteredProducts = stripLegacyDemo
    ? rawProducts.filter((p) => !DEMO_PRODUCT_IDS.has(p.id))
    : rawProducts;

  const filteredCustomers = stripLegacyDemo
    ? rawCustomers.filter((c) => !DEMO_CUSTOMER_IDS.has(c.id))
    : rawCustomers;

  const filteredBills = stripLegacyDemo
    ? rawBills.filter((b) => !DEMO_BILL_IDS.has(b.id))
    : rawBills;

  const seenProductIds = new Set<string>();
  const products = filteredProducts
    .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.id.trim().length > 0)
    .filter((p) => {
      if (seenProductIds.has(p.id)) return false;
      seenProductIds.add(p.id);
      return true;
    })
    .map((p) => {
      const type = p.type === 'packed' ? 'packed' as const : 'loose' as const;
      const price = Number.isFinite(Number(p.price)) && Number(p.price) > 0 ? roundCurrency(Number(p.price)) : 0;
      const rawStock = Number(p.stock);
      const stock = Number.isFinite(rawStock) && rawStock > 0
        ? (type === 'loose' ? roundWeightKg(rawStock) : Math.round(rawStock))
        : 0;
      const rawLow = Number(p.lowLimit);
      const lowLimit = Number.isFinite(rawLow) && rawLow >= 0
        ? (type === 'loose' ? roundWeightKg(rawLow) : Math.round(rawLow))
        : 5;
      const costPrice =
        typeof p.costPrice === 'number' && Number.isFinite(p.costPrice) && p.costPrice >= 0
          ? roundCurrency(p.costPrice)
          : Math.round(price * 0.88);
      return {
        ...p,
        name: String(p.name || '').trim(),
        type,
        price,
        costPrice,
        stock,
        lowLimit,
      };
    });

  const seenCustomerIds = new Set<string>();
  const customers = filteredCustomers
    .filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && c.id.trim().length > 0)
    .filter((c) => {
      if (seenCustomerIds.has(c.id)) return false;
      seenCustomerIds.add(c.id);
      return true;
    })
    .map((c) => {
      const rawLedger = Array.isArray(c.ledger) ? c.ledger : [];
      const seenEntryIds = new Set<string>();
      const ledger = rawLedger.filter((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const entryId = String(entry.id || '').trim();
        if (entryId) {
          if (seenEntryIds.has(entryId)) return false;
          seenEntryIds.add(entryId);
        }
        return entry.type === 'bill' || entry.type === 'payment';
      });
      const acc = computeLedgerAccounting(ledger);
      return {
        ...c,
        name: String(c.name || '').trim(),
        phone: typeof c.phone === 'string' ? c.phone : '',
        portalCode: typeof c.portalCode === 'string' ? c.portalCode : 'CUS-0000',
        ledger: acc.computedLedger.map(({
          runningNetBalance: _rnb,
          runningStatus: _rs,
          runningAbsAmount: _raa,
          runningFormatted: _rf,
          ...base
        }) => base),
        balance: acc.netBalance,
      };
    });

  const productByName = new Map(products.map((p) => [p.name, p]));
  const productById = new Map(products.map((p) => [p.id, p]));

  const seenBillIds = new Set<string>();
  let maxBillNumber = 1000;
  for (const b of filteredBills) {
    const match = /^B-(\d+)$/.exec(String(b?.id || ''));
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxBillNumber) maxBillNumber = n;
    }
  }

  const bills = filteredBills
    .filter((b) => b && typeof b === 'object')
    .map((b) => {
      let uniqueId = String(b.id || '').trim();
      if (!uniqueId || seenBillIds.has(uniqueId)) {
        do {
          maxBillNumber += 1;
          uniqueId = `B-${maxBillNumber}`;
        } while (seenBillIds.has(uniqueId));
      }
      seenBillIds.add(uniqueId);

      const items = (Array.isArray(b.items) ? b.items : []).map((item) => {
        const matched =
          (item.productId ? productById.get(item.productId) : undefined) ||
          productByName.get(item.name);
        const type = item.type || matched?.type;
        const rawQty =
          typeof item.qty === 'number' && Number.isFinite(item.qty) && item.qty > 0
            ? item.qty
            : item.rate > 0
              ? item.total / item.rate
              : 1;
        const qty = type === 'loose' ? roundWeightKg(rawQty) : Math.round(rawQty * 1000) / 1000;
        const costPrice =
          typeof item.costPrice === 'number' && Number.isFinite(item.costPrice) && item.costPrice >= 0
            ? item.costPrice
            : matched
              ? matched.costPrice
              : Math.round(item.rate * 0.88);
        const total = Number.isFinite(Number(item.total)) ? roundCurrency(Number(item.total)) : 0;
        const profit =
          typeof item.profit === 'number' && Number.isFinite(item.profit)
            ? roundCurrency(item.profit)
            : Math.round(total - costPrice * qty);
        return {
          ...item,
          productId: item.productId || matched?.id,
          type,
          qty,
          costPrice,
          total,
          profit,
        };
      });

      const computedTotal =
        typeof b.total === 'number' && Number.isFinite(b.total) && b.total >= 0
          ? roundCurrency(b.total)
          : items.reduce((sum, it) => sum + it.total, 0);
      const totalProfit =
        typeof b.totalProfit === 'number' && Number.isFinite(b.totalProfit)
          ? roundCurrency(b.totalProfit)
          : items.reduce((sum, it) => sum + (it.profit || 0), 0);

      return { ...b, id: uniqueId, total: computedTotal, items, totalProfit };
    });

  const rawSec = raw.security && typeof raw.security === 'object' ? raw.security : {};

  const deletedProductIds = Array.isArray(raw.deletedProductIds)
    ? Array.from(
        new Set(
          raw.deletedProductIds
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim())
        )
      )
    : [];

  const rawAccount = raw.account && typeof raw.account === 'object' ? raw.account : null;
  const account =
    rawAccount &&
    typeof rawAccount.accountId === 'string' &&
    typeof rawAccount.phone === 'string' &&
    typeof rawAccount.deviceId === 'string'
      ? {
          accountId: rawAccount.accountId,
          phone: rawAccount.phone,
          ownerName: typeof rawAccount.ownerName === 'string' ? rawAccount.ownerName : '',
          deviceId: rawAccount.deviceId,
          deviceName: typeof rawAccount.deviceName === 'string' ? rawAccount.deviceName : 'Owner Device',
          linkedAt: typeof rawAccount.linkedAt === 'string' ? rawAccount.linkedAt : new Date().toISOString(),
        }
      : null;

  const rawLots = Array.isArray(raw.stockLots) ? (raw.stockLots as StockLot[]) : undefined;
  const stockLots = reconcileOpeningStockLots(
    products,
    rawLots,
    typeof raw.lastSync === 'string' && raw.lastSync ? raw.lastSync : undefined
  );

  const rawPeriods = Array.isArray(raw.profitPeriods)
    ? (raw.profitPeriods as ProfitPeriodRecord[])
    : undefined;
  const ensuredPeriods =
    (rawPeriods && rawPeriods.length > 0) || bills.length > 0
      ? ensureProfitPeriods(rawPeriods, bills, raw.activeProfitPeriodId)
      : { profitPeriods: [], activeProfitPeriodId: undefined };

  return {
    storeId: typeof raw.storeId === 'string' ? raw.storeId : undefined,
    syncSecret: typeof raw.syncSecret === 'string' ? raw.syncSecret : undefined,
    account,
    shopName: typeof raw.shopName === 'string' ? raw.shopName : '',
    sharingPreference: raw.sharingPreference === 'sms' ? 'sms' : 'whatsapp',
    customShareTemplate:
      typeof raw.customShareTemplate === 'string' ? raw.customShareTemplate : '',
    cloudServerUrl:
      typeof raw.cloudServerUrl === 'string' ? raw.cloudServerUrl : '',
    language: raw.language === 'ur' ? 'ur' : 'en',
    appearanceDensity: raw.appearanceDensity === 'compact' ? 'compact' : 'comfortable',
    theme:
      raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
        ? raw.theme
        : 'system',
    colorTheme:
      raw.colorTheme === 'violet' ||
      raw.colorTheme === 'blue' ||
      raw.colorTheme === 'gold' ||
      raw.colorTheme === 'turquoise' ||
      raw.colorTheme === 'midnight' ||
      raw.colorTheme === 'cream' ||
      raw.colorTheme === 'default'
        ? raw.colorTheme
        : 'default',
    showPopupCalculator: raw.showPopupCalculator !== false,
    posSortMode: normalizePosSortMode(raw.posSortMode),
    customProductOrder: normalizeCustomProductOrder(raw.customProductOrder),
    security: {
      pinHash: typeof rawSec.pinHash === 'string' ? rawSec.pinHash : null,
      biometricEnabled: Boolean(rawSec.biometricEnabled),
      webCredentialId:
        typeof rawSec.webCredentialId === 'string' ? rawSec.webCredentialId : null,
      appLockEnabled: Boolean(rawSec.appLockEnabled),
      recoveryCodeHash:
        typeof rawSec.recoveryCodeHash === 'string' ? rawSec.recoveryCodeHash : null,
      failedAttempts: typeof rawSec.failedAttempts === 'number' ? rawSec.failedAttempts : 0,
      lockoutUntil: typeof rawSec.lockoutUntil === 'number' ? rawSec.lockoutUntil : 0,
    },
    products,
    deletedProductIds,
    stockLots,
    profitPeriods: ensuredPeriods.profitPeriods,
    activeProfitPeriodId: ensuredPeriods.activeProfitPeriodId,
    customers,
    bills,
    pendingSync: typeof raw.pendingSync === 'number' && raw.pendingSync >= 0 ? raw.pendingSync : 0,
    pendingSyncKey: typeof raw.pendingSyncKey === 'string' ? raw.pendingSyncKey : undefined,
    lastSync: raw.lastSync || new Date().toISOString(),
  };
}

export function validateBackupData(
  raw: unknown
): { ok: true; state: KiranaAppState } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Backup file must contain a valid KhataPOS JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.products) || !Array.isArray(obj.customers) || !Array.isArray(obj.bills)) {
    return {
      ok: false,
      error: 'Incomplete backup: missing products, customers, or bills arrays.',
    };
  }

  for (let i = 0; i < obj.products.length; i += 1) {
    const p = obj.products[i] as Record<string, unknown> | null;
    if (
      !p ||
      typeof p !== 'object' ||
      typeof p.id !== 'string' ||
      !p.id.trim() ||
      typeof p.name !== 'string' ||
      !p.name.trim() ||
      (p.type !== 'loose' && p.type !== 'packed') ||
      typeof p.price !== 'number' ||
      !Number.isFinite(p.price) ||
      p.price <= 0 ||
      typeof p.stock !== 'number' ||
      !Number.isFinite(p.stock) ||
      p.stock < 0
    ) {
      return {
        ok: false,
        error: `Invalid product record at index ${i}. Backup restore cancelled.`,
      };
    }
  }

  for (let i = 0; i < obj.customers.length; i += 1) {
    const c = obj.customers[i] as Record<string, unknown> | null;
    if (
      !c ||
      typeof c !== 'object' ||
      typeof c.id !== 'string' ||
      !c.id.trim() ||
      typeof c.name !== 'string' ||
      !c.name.trim()
    ) {
      return {
        ok: false,
        error: `Invalid customer record at index ${i}. Backup restore cancelled.`,
      };
    }
    if (c.ledger !== undefined) {
      if (!Array.isArray(c.ledger)) {
        return {
          ok: false,
          error: `Corrupted ledger history for "${c.name}". Backup restore cancelled.`,
        };
      }
      for (const entry of c.ledger as Record<string, unknown>[]) {
        if (
          !entry ||
          typeof entry !== 'object' ||
          typeof entry.id !== 'string' ||
          (entry.type !== 'bill' && entry.type !== 'payment') ||
          typeof entry.date !== 'string' ||
          typeof entry.amount !== 'number' ||
          !Number.isFinite(entry.amount) ||
          entry.amount < 0
        ) {
          return {
            ok: false,
            error: `Invalid ledger transaction inside "${c.name}". Backup restore cancelled.`,
          };
        }
      }
    }
  }

  for (let i = 0; i < obj.bills.length; i += 1) {
    const b = obj.bills[i] as Record<string, unknown> | null;
    if (
      !b ||
      typeof b !== 'object' ||
      typeof b.id !== 'string' ||
      !b.id.trim() ||
      typeof b.date !== 'string' ||
      typeof b.total !== 'number' ||
      !Number.isFinite(b.total) ||
      b.total < 0 ||
      !Array.isArray(b.items)
    ) {
      return {
        ok: false,
        error: `Invalid bill record at index ${i}. Backup restore cancelled.`,
      };
    }
  }

  const normalized = normalizeKiranaState(raw as KiranaAppState, false);
  return { ok: true, state: normalized };
}

export function formatWeight(kg: number): string {
  if (kg < 1) return `${Math.round(kg * 1000)} g`;
  return `${Number(kg.toFixed(3))} kg`;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString([], { day: '2-digit', month: 'short' })}, ${formatTime(iso)}`;
}

export function formatWaPhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('03')) return `92${digits.slice(1)}`;
  return digits;
}

export function isValidPhone(phone: string): boolean {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}
