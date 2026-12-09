import type { Bill, Customer, PosSortMode, Product } from '../types.ts';
import { getTotalMarketUdhar, roundCurrency } from './ledgerAccounting.ts';
import {
  getPakistanDateRangeBounds,
  isTimestampInRange,
  type PakistanDatePreset,
} from './pakistanTime.ts';

export type RecordsDateFilter = PakistanDatePreset;

export interface RecordsDashboardMetrics {
  totalDigitalSales: number;
  cashOnlineCollected: number;
  totalOutstandingUdhar: number;
  completedBillCount: number;
}

export function isCompletedBill(bill: Bill | null | undefined): bill is Bill {
  if (!bill || typeof bill !== 'object') return false;
  if (bill.status === 'cancelled') return false;
  const total = Number(bill.total);
  return Number.isFinite(total) && total >= 0;
}

/**
 * Computes the three Records Dashboard summary cards cleanly in Pakistan time (Asia/Karachi):
 * 1. Total Digital Sales: sum of completed bills created in the selected range (all payment modes).
 * 2. Cash / Online Collected: actual Cash + Online money received in the selected range
 *    using payment dates (Cash/Online bills, partial payments on Udhar checkout, and later Khata
 *    payments received on customer ledgers) without double-counting customer checkout payments.
 * 3. Total Outstanding Udhar: always derived from customer ledger net debit balances and stays
 *    constant regardless of the selected date filter.
 */
export function computeRecordsSummary(
  bills: Bill[],
  customers: Customer[],
  filter: RecordsDateFilter,
  nowMs: number = Date.now()
): RecordsDashboardMetrics {
  const bounds = getPakistanDateRangeBounds(filter, nowMs);

  // Deduplicate completed bills by ID so synced/merged records cannot double count
  const validBills: Bill[] = [];
  const seenBillIds = new Set<string>();
  for (const b of Array.isArray(bills) ? bills : []) {
    if (!isCompletedBill(b)) continue;
    const bid = String(b.id || '').trim();
    if (bid) {
      if (seenBillIds.has(bid)) continue;
      seenBillIds.add(bid);
    }
    validBills.push(b);
  }

  let totalDigitalSales = 0;
  let completedBillCount = 0;

  for (const b of validBills) {
    if (isTimestampInRange(b.date, bounds)) {
      totalDigitalSales += Math.max(0, roundCurrency(Number(b.total)));
      completedBillCount += 1;
    }
  }

  // Step 1: Count all unique customer ledger payment entries using each payment's own date,
  // while tracking how much of each bill's checkout payment is already represented in ledgers.
  let cashOnlineCollected = 0;
  const seenPaymentEntryIds = new Set<string>();
  const ledgerPaidByBillId = new Map<string, number>();

  for (const cust of Array.isArray(customers) ? customers : []) {
    const ledger = Array.isArray(cust?.ledger) ? cust.ledger : [];
    for (const entry of ledger) {
      if (!entry || entry.type !== 'payment') continue;
      const entryId = String(entry.id || '').trim();
      if (entryId) {
        if (seenPaymentEntryIds.has(entryId)) continue;
        seenPaymentEntryIds.add(entryId);
      }

      const rawAmt = Number(entry.amount);
      if (!Number.isFinite(rawAmt) || rawAmt <= 0) continue;
      const amt = roundCurrency(rawAmt);

      if (entry.billId) {
        const billKey = String(entry.billId).trim();
        if (billKey) {
          ledgerPaidByBillId.set(billKey, (ledgerPaidByBillId.get(billKey) || 0) + amt);
        }
      }

      if (isTimestampInRange(entry.date, bounds)) {
        cashOnlineCollected += amt;
      }
    }
  }

  // Step 2: Add checkout cash/online receipts not already recorded in a customer's ledger
  // (e.g. walk-in Cash/Online bills or legacy bills lacking a linked ledger payment row).
  for (const b of validBills) {
    const billTotal = Math.max(0, roundCurrency(Number(b.total)));
    const rawCheckoutPaid =
      b.paymentMode === 'Udhar'
        ? Number(b.paidAmount ?? 0)
        : Number(b.paidAmount ?? billTotal);
    const checkoutPaid = Number.isFinite(rawCheckoutPaid)
      ? Math.min(billTotal, Math.max(0, roundCurrency(rawCheckoutPaid)))
      : 0;

    if (checkoutPaid <= 0) continue;

    const bid = String(b.id || '').trim();
    const alreadyInLedger = bid ? ledgerPaidByBillId.get(bid) || 0 : 0;
    const unrepresentedPaid = Math.max(0, checkoutPaid - alreadyInLedger);

    if (unrepresentedPaid > 0 && isTimestampInRange(b.date, bounds)) {
      cashOnlineCollected += unrepresentedPaid;
    }
  }

  // Step 3: Total Outstanding Udhar always reflects net market receivable across customers
  const totalOutstandingUdhar = getTotalMarketUdhar(Array.isArray(customers) ? customers : []);

  return {
    totalDigitalSales: roundCurrency(totalDigitalSales),
    cashOnlineCollected: roundCurrency(cashOnlineCollected),
    totalOutstandingUdhar: roundCurrency(totalOutstandingUdhar),
    completedBillCount,
  };
}

/**
 * Counts how many distinct completed sales bills include each active product.
 * Repeated appearances of the same product inside a single bill count only once.
 */
export function computeProductBillFrequency(
  products: Product[],
  bills: Bill[]
): Map<string, number> {
  const counts = new Map<string, number>();
  const activeIds = new Set<string>();
  const nameToId = new Map<string, string>();

  for (const p of Array.isArray(products) ? products : []) {
    if (!p?.id) continue;
    activeIds.add(p.id);
    counts.set(p.id, 0);
    const normName = String(p.name || '').trim().toLowerCase();
    if (normName && !nameToId.has(normName)) {
      nameToId.set(normName, p.id);
    }
  }

  const seenBillIds = new Set<string>();
  for (const bill of Array.isArray(bills) ? bills : []) {
    if (!isCompletedBill(bill)) continue;
    const bid = String(bill.id || '').trim();
    if (bid) {
      if (seenBillIds.has(bid)) continue;
      seenBillIds.add(bid);
    }

    const distinctProductsInBill = new Set<string>();
    for (const item of Array.isArray(bill.items) ? bill.items : []) {
      if (!item) continue;
      let matchedId: string | undefined;
      if (item.productId && activeIds.has(item.productId)) {
        matchedId = item.productId;
      } else {
        const itemName = String(item.name || '').trim().toLowerCase();
        if (itemName) matchedId = nameToId.get(itemName);
      }
      if (matchedId) {
        distinctProductsInBill.add(matchedId);
      }
    }

    for (const pid of distinctProductsInBill) {
      counts.set(pid, (counts.get(pid) || 0) + 1);
    }
  }

  return counts;
}

/**
 * Sorts active POS products cleanly without mutating the source array:
 * - 'best_selling': distinct completed bill frequency desc, then A-Z, then id.
 * - 'alphabetical': product name A-Z, then id.
 */
export function sortPosProducts(
  products: Product[],
  bills: Bill[],
  mode: PosSortMode = 'best_selling'
): Product[] {
  const copy = [...(Array.isArray(products) ? products : [])];
  if (mode === 'alphabetical') {
    return copy.sort((a, b) => {
      const nameCmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      if (nameCmp !== 0) return nameCmp;
      return a.id.localeCompare(b.id);
    });
  }

  const frequency = computeProductBillFrequency(copy, bills);
  return copy.sort((a, b) => {
    const fa = frequency.get(a.id) || 0;
    const fb = frequency.get(b.id) || 0;
    if (fb !== fa) return fb - fa;
    const nameCmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    if (nameCmp !== 0) return nameCmp;
    return a.id.localeCompare(b.id);
  });
}
