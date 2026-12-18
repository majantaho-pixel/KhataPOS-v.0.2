import crypto from 'node:crypto';
import type {
  Bill,
  Customer,
  LedgerEntry,
  Product,
  ProfitPeriodRecord,
  StockLot,
} from '../../src/types.ts';
import { computeLedgerAccounting } from '../../src/utils/ledgerAccounting.ts';

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RATE_WINDOW_MS = 10 * 60 * 1000;
export const OTP_RATE_MAX_PER_WINDOW = 5;
export const MAX_SNAPSHOT_RETENTION = 7;

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashScryptValue(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 32).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyScryptValue(plain: string, stored: string): boolean {
  const raw = String(stored || '');
  const sep = raw.startsWith('scrypt$') ? '$' : ':';
  const parts = raw.split(sep);
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(plain, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function normalizePhoneE164(raw: string): string | null {
  const cleaned = String(raw || '').replace(/[\s()-]/g, '').trim();
  if (!cleaned) return null;
  let digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  if (!/^\d{7,15}$/.test(digits)) return null;
  if (!cleaned.startsWith('+')) {
    if (digits.startsWith('03') && digits.length === 11) {
      digits = `92${digits.slice(1)}`;
    } else if (digits.startsWith('00')) {
      digits = digits.slice(2);
    }
  }
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

export function generateRecoveryKeyPlain(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  let raw = '';
  for (let i = 0; i < 12; i += 1) {
    raw += alphabet[bytes[i] % alphabet.length];
  }
  return `KP-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export function normalizeRecoveryKeyInput(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function mergeLedgerEntries(
  existing: LedgerEntry[],
  incoming: LedgerEntry[]
): LedgerEntry[] {
  const map = new Map<string, LedgerEntry>();
  for (const e of existing) {
    if (!e || typeof e !== 'object') continue;
    if (e.id) map.set(e.id, e);
  }
  for (const e of incoming) {
    if (!e || typeof e !== 'object') continue;
    if (!e.id) continue;
    const prev = map.get(e.id);
    if (!prev) {
      map.set(e.id, e);
    } else {
      map.set(e.id, {
        ...prev,
        ...e,
        attachmentId: prev.attachmentId || e.attachmentId,
        attachmentType: prev.attachmentType || e.attachmentType,
        entrySource: prev.entrySource || e.entrySource,
        billId: prev.billId || e.billId,
        themeAccentColor: prev.themeAccentColor || e.themeAccentColor,
      });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );
}

export function mergeProducts(
  existing: Product[],
  incoming: Product[],
  deletedProductIds: Set<string>
): Product[] {
  const map = new Map<string, Product>();
  for (const p of existing) {
    if (p && typeof p.id === 'string' && !deletedProductIds.has(p.id)) {
      map.set(p.id, p);
    }
  }
  for (const p of incoming) {
    if (p && typeof p.id === 'string' && !deletedProductIds.has(p.id)) {
      map.set(p.id, p);
    }
  }
  return Array.from(map.values());
}

export function mergeBills(existing: Bill[], incoming: Bill[]): Bill[] {
  const map = new Map<string, Bill>();
  for (const b of existing) {
    if (b && typeof b.id === 'string') map.set(b.id, b);
  }
  for (const b of incoming) {
    if (b && typeof b.id === 'string') {
      const prev = map.get(b.id);
      const preservedThemeColor = prev?.themeAccentColor || b.themeAccentColor;
      map.set(
        b.id,
        preservedThemeColor ? { ...b, themeAccentColor: preservedThemeColor } : b
      );
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );
}

export function mergeStockLots(
  existing: StockLot[],
  incoming: StockLot[],
  deletedProductIds: Set<string>
): StockLot[] {
  const map = new Map<string, StockLot>();
  for (const lot of Array.isArray(existing) ? existing : []) {
    if (lot && typeof lot.id === 'string' && !deletedProductIds.has(lot.productId)) {
      map.set(lot.id, lot);
    }
  }
  for (const lot of Array.isArray(incoming) ? incoming : []) {
    if (lot && typeof lot.id === 'string' && !deletedProductIds.has(lot.productId)) {
      const prev = map.get(lot.id);
      map.set(
        lot.id,
        prev
          ? {
              ...prev,
              ...lot,
              // When both devices sold from the same lot offline, preserve the lower remaining quantity
              remainingQty: Math.min(Number(prev.remainingQty || 0), Number(lot.remainingQty || 0)),
            }
          : lot
      );
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt)
  );
}

export function mergeProfitPeriods(
  existing: ProfitPeriodRecord[],
  incoming: ProfitPeriodRecord[]
): ProfitPeriodRecord[] {
  const map = new Map<string, ProfitPeriodRecord>();
  for (const p of Array.isArray(existing) ? existing : []) {
    if (p && typeof p.id === 'string') map.set(p.id, p);
  }
  for (const p of Array.isArray(incoming) ? incoming : []) {
    if (!p || typeof p.id !== 'string') continue;
    const prev = map.get(p.id);
    if (!prev) {
      map.set(p.id, p);
    } else {
      map.set(p.id, {
        ...prev,
        ...p,
        endAt: p.endAt ?? prev.endAt,
        closedAt: p.closedAt ?? prev.closedAt,
        closedSummary: p.closedSummary ?? prev.closedSummary,
      });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => Date.parse(a.startAt) - Date.parse(b.startAt)
  );
}

export function buildMergedCustomerRecord(params: {
  existing?: { name: string; phone: string; portalCode: string; ledger: LedgerEntry[] };
  incoming: Customer;
}): {
  name: string;
  phone: string;
  portalCode: string;
  ledger: LedgerEntry[];
  balance: number;
} {
  const incomingLedger = Array.isArray(params.incoming.ledger) ? params.incoming.ledger : [];
  const mergedLedger = params.existing
    ? mergeLedgerEntries(params.existing.ledger, incomingLedger)
    : mergeLedgerEntries([], incomingLedger);
  const computed = computeLedgerAccounting(mergedLedger);

  const cleanPhone =
    String(params.incoming.phone || '').trim() || params.existing?.phone || '';
  const cleanName =
    String(params.incoming.name || 'Customer').trim() ||
    params.existing?.name ||
    'Customer';
  const cleanPortalCode =
    String(params.incoming.portalCode || '').trim() ||
    params.existing?.portalCode ||
    'CUS-0000';

  return {
    name: cleanName,
    phone: cleanPhone,
    portalCode: cleanPortalCode,
    ledger: mergedLedger,
    balance: computed.netBalance,
  };
}
