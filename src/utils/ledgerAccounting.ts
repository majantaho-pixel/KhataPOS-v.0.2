import type { BalanceStatus, Customer, LedgerEntry, LedgerItem, PaymentMode } from '../types.ts';

export interface ComputedLedgerEntry extends LedgerEntry {
  runningNetBalance: number;
  runningStatus: BalanceStatus;
  runningAbsAmount: number;
  runningFormatted: string;
}

export interface CustomerAccounting {
  totalPayments: number;
  totalSupplied: number;
  /** Net Balance = Total Goods Supplied - Total Payments Received. Positive = DEBIT (Red), Negative = CREDIT (Green), 0 = ZERO. */
  netBalance: number;
  status: BalanceStatus;
  absAmount: number;
  formattedSummary: string;
  computedLedger: ComputedLedgerEntry[];
}

export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value);
}

export function roundWeightKg(value: number): number {
  if (!Number.isFinite(value)) return 0;
  // Use integer gram scaling (1000g = 1kg) to eliminate IEEE-754 floating-point drift
  return Math.round(value * 1000) / 1000;
}

export function getBalanceStatus(netBalance: number): BalanceStatus {
  if (netBalance > 0) return 'DEBIT';
  if (netBalance < 0) return 'CREDIT';
  return 'ZERO';
}

export function formatBalanceSummary(netBalance: number): string {
  const abs = Math.abs(Math.round(netBalance));
  if (netBalance > 0) return `Rs. ${abs.toLocaleString('en-US')} DEBIT`;
  if (netBalance < 0) return `Rs. ${abs.toLocaleString('en-US')} CREDIT`;
  return 'ZERO';
}

export function formatPlainRupees(netBalance: number): string {
  const abs = Math.abs(Math.round(netBalance));
  return `Rs. ${abs.toLocaleString('en-US')}`;
}

export function formatPaymentModeLabel(mode: PaymentMode): string {
  if (mode === 'Online') return 'In Account';
  if (mode === 'Udhar') return 'Udhar (Khata)';
  return 'Cash by Hand';
}

export function isSettledSaleLedgerEntry(
  entry: Pick<LedgerEntry, 'entrySource'> | null | undefined
): boolean {
  return entry?.entrySource === 'cash_sale' || entry?.entrySource === 'account_sale';
}

export function getLedgerEntryDisplayTitle(
  entry: Pick<LedgerEntry, 'type' | 'entrySource'>
): string {
  if (entry.entrySource === 'cash_sale') return 'Cash Sale';
  if (entry.entrySource === 'account_sale') return 'Account Sale';
  if (entry.entrySource === 'manual_udhar') return 'Ration Taken (Manual Udhar)';
  if (entry.type === 'bill') return 'Ration Taken (Udhar)';
  return 'Payment Received';
}

export function buildCheckoutLedgerEntries(params: {
  billId: string;
  dateIso: string;
  paymentMode: PaymentMode;
  total: number;
  paidAmount: number;
  items: LedgerItem[];
  billEntryId: string;
  attachmentId: string;
  paymentEntryId?: string;
  themeAccentColor?: string;
}): LedgerEntry[] {
  const {
    billId,
    dateIso,
    paymentMode,
    total,
    paidAmount,
    items,
    billEntryId,
    attachmentId,
    paymentEntryId,
    themeAccentColor,
  } = params;
  const cleanTotal = Math.max(0, roundCurrency(total));
  const cleanPaid = Math.min(cleanTotal, Math.max(0, roundCurrency(paidAmount)));

  if (paymentMode === 'Cash' || paymentMode === 'Online') {
    const isCash = paymentMode === 'Cash';
    return [
      {
        id: billEntryId,
        type: 'bill',
        date: dateIso,
        amount: cleanTotal,
        billId,
        paymentMode,
        entrySource: isCash ? 'cash_sale' : 'account_sale',
        attachmentId,
        attachmentType: 'AUTO_RECEIPT',
        ...(themeAccentColor ? { themeAccentColor } : {}),
        note: `${formatPaymentModeLabel(paymentMode)} · Bill #${billId}`,
        items,
      },
    ];
  }

  const billEntry: LedgerEntry = {
    id: billEntryId,
    type: 'bill',
    date: dateIso,
    amount: cleanTotal,
    billId,
    paymentMode: 'Udhar',
    entrySource: 'pos_bill',
    attachmentId,
    attachmentType: 'AUTO_RECEIPT',
    ...(themeAccentColor ? { themeAccentColor } : {}),
    items,
  };

  const added: LedgerEntry[] = [];
  if (cleanPaid > 0 && paymentEntryId) {
    added.push({
      id: paymentEntryId,
      type: 'payment',
      date: dateIso,
      amount: cleanPaid,
      billId,
      entrySource: 'payment',
      ...(themeAccentColor ? { themeAccentColor } : {}),
      note: `Cash paid with Bill #${billId}`,
    });
  }
  added.push(billEntry);
  return added;
}

export function computeLedgerAccounting(ledger: LedgerEntry[]): CustomerAccounting {
  const rawLedger = Array.isArray(ledger) ? ledger : [];

  // Deduplicate exact repeated transaction IDs while preserving first occurrence
  const seenIds = new Set<string>();
  const safeLedger: LedgerEntry[] = [];
  for (const entry of rawLedger) {
    if (!entry || typeof entry !== 'object') continue;
    const idStr = String(entry.id || '').trim();
    if (idStr) {
      if (seenIds.has(idStr)) continue;
      seenIds.add(idStr);
    }
    safeLedger.push(entry);
  }

  let totalPayments = 0;
  let totalSupplied = 0;

  for (const entry of safeLedger) {
    if (isSettledSaleLedgerEntry(entry)) {
      // Settled Cash by Hand / In Account sales preserve history & receipt access
      // without altering customer outstanding Udhar or repayment totals.
      continue;
    }
    const rawAmt = Number(entry.amount);
    const amt = Number.isFinite(rawAmt) ? Math.max(0, Math.round(rawAmt)) : 0;
    if (entry.type === 'payment') {
      totalPayments += amt;
    } else {
      totalSupplied += amt;
    }
  }

  // Sort chronologically (oldest first). Ledger arrays store newest entries at index 0,
  // so for identical timestamps, higher array index was created earlier.
  const indexed = safeLedger.map((entry, index) => {
    const parsed = Date.parse(entry.date);
    return {
      entry,
      index,
      ts: Number.isNaN(parsed) ? 0 : parsed,
    };
  });

  indexed.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return b.index - a.index;
  });

  // Net Balance = Total Goods Supplied - Total Payments Received
  let runningNet = 0;
  const computedByIndex = new Map<number, ComputedLedgerEntry>();

  for (const item of indexed) {
    const rawAmt = Number(item.entry.amount);
    const amt = Number.isFinite(rawAmt) ? Math.max(0, Math.round(rawAmt)) : 0;
    if (!isSettledSaleLedgerEntry(item.entry)) {
      runningNet += item.entry.type === 'bill' ? amt : -amt;
    }
    const runningStatus = getBalanceStatus(runningNet);
    computedByIndex.set(item.index, {
      ...item.entry,
      amount: amt,
      runningNetBalance: runningNet,
      runningStatus,
      runningAbsAmount: Math.abs(runningNet),
      runningFormatted: formatBalanceSummary(runningNet),
    });
  }

  // Preserve display order (newest-first)
  const computedLedger = safeLedger.map((_, idx) => computedByIndex.get(idx)!);
  const netBalance = totalSupplied - totalPayments;
  const status = getBalanceStatus(netBalance);

  return {
    totalPayments,
    totalSupplied,
    netBalance,
    status,
    absAmount: Math.abs(netBalance),
    formattedSummary: formatBalanceSummary(netBalance),
    computedLedger,
  };
}

export function computeCustomerAccounting(customer: Pick<Customer, 'ledger'>): CustomerAccounting {
  return computeLedgerAccounting(customer.ledger || []);
}

export interface LedgerEntryUpdateInput {
  amount?: number;
  note?: string;
  date?: string;
  type?: 'bill' | 'payment';
}

export function updateCustomerLedgerEntry(
  ledger: LedgerEntry[],
  entryId: string,
  updates: LedgerEntryUpdateInput
): {
  found: boolean;
  nextLedger: LedgerEntry[];
  updatedEntry: LedgerEntry | null;
  accounting: CustomerAccounting;
} {
  const source = Array.isArray(ledger) ? ledger : [];
  const idx = source.findIndex((e) => e && e.id === entryId);
  if (idx === -1) {
    return {
      found: false,
      nextLedger: [...source],
      updatedEntry: null,
      accounting: computeLedgerAccounting(source),
    };
  }

  const current = source[idx];
  const nextType: 'bill' | 'payment' =
    updates.type === 'bill' || updates.type === 'payment' ? updates.type : current.type;

  let nextAmount = Number.isFinite(Number(current.amount))
    ? Math.max(0, roundCurrency(Number(current.amount)))
    : 0;
  if (updates.amount !== undefined) {
    const parsedAmt = roundCurrency(Number(updates.amount));
    if (Number.isFinite(Number(updates.amount)) && parsedAmt > 0) {
      nextAmount = parsedAmt;
    }
  }

  let nextDate = current.date;
  if (typeof updates.date === 'string' && updates.date.trim()) {
    const parsedTs = Date.parse(updates.date.trim());
    if (!Number.isNaN(parsedTs)) {
      nextDate = new Date(parsedTs).toISOString();
    }
  }

  let nextNote = current.note;
  if (updates.note !== undefined) {
    const trimmed = updates.note.trim();
    nextNote = trimmed || undefined;
  }

  let nextEntrySource = current.entrySource;
  if (nextType !== current.type && !isSettledSaleLedgerEntry(current)) {
    if (nextType === 'payment') {
      nextEntrySource = current.billId ? 'payment' : undefined;
    } else if (current.entrySource === 'payment') {
      nextEntrySource = undefined;
    }
  }

  const updatedEntry: LedgerEntry = {
    ...current,
    type: nextType,
    amount: nextAmount,
    date: nextDate,
    ...(nextNote !== undefined ? { note: nextNote } : {}),
    ...(nextEntrySource !== undefined ? { entrySource: nextEntrySource } : {}),
  };
  if (nextNote === undefined) {
    delete updatedEntry.note;
  }
  if (nextEntrySource === undefined) {
    delete updatedEntry.entrySource;
  }

  const nextLedger = source.map((item, i) => (i === idx ? updatedEntry : item));
  const accounting = computeLedgerAccounting(nextLedger);

  return {
    found: true,
    nextLedger,
    updatedEntry,
    accounting,
  };
}

export function deleteCustomerLedgerEntry(
  ledger: LedgerEntry[],
  entryId: string
): {
  found: boolean;
  nextLedger: LedgerEntry[];
  removedEntry: LedgerEntry | null;
  accounting: CustomerAccounting;
} {
  const source = Array.isArray(ledger) ? ledger : [];
  const idx = source.findIndex((e) => e && e.id === entryId);
  if (idx === -1) {
    return {
      found: false,
      nextLedger: [...source],
      removedEntry: null,
      accounting: computeLedgerAccounting(source),
    };
  }

  const removedEntry = source[idx];
  const nextLedger = source.filter((_, i) => i !== idx);
  const accounting = computeLedgerAccounting(nextLedger);

  return {
    found: true,
    nextLedger,
    removedEntry,
    accounting,
  };
}

export function getTotalMarketUdhar(customers: Customer[]): number {
  return customers.reduce((sum, customer) => {
    const acc = computeCustomerAccounting(customer);
    return acc.status === 'DEBIT' ? sum + acc.absAmount : sum;
  }, 0);
}

export function getTotalCustomerAdvanceCredit(customers: Customer[]): number {
  return customers.reduce((sum, customer) => {
    const acc = computeCustomerAccounting(customer);
    return acc.status === 'CREDIT' ? sum + acc.absAmount : sum;
  }, 0);
}

export function getCustomerLatestTransactionInfo(
  customer: Pick<Customer, 'ledger'>
): { latestTimestamp: number; latestDateIso: string | null } {
  const ledger = Array.isArray(customer.ledger) ? customer.ledger : [];
  let bestTs = 0;
  let bestIso: string | null = null;

  for (const entry of ledger) {
    if (!entry || typeof entry.date !== 'string') continue;
    const parsed = Date.parse(entry.date);
    if (!Number.isNaN(parsed)) {
      if (bestIso === null || parsed > bestTs) {
        bestTs = parsed;
        bestIso = entry.date;
      }
    } else if (bestIso === null && entry.date.trim()) {
      bestIso = entry.date;
    }
  }

  return {
    latestTimestamp: bestTs,
    latestDateIso: bestIso,
  };
}

export function sortCustomersByLatestTransaction<
  T extends Pick<Customer, 'id' | 'name' | 'ledger'>
>(customers: T[]): T[] {
  const list = Array.isArray(customers) ? [...customers] : [];
  if (list.length <= 1) return list;

  const tsByCustomerId = new Map<string, number>();
  for (const c of list) {
    tsByCustomerId.set(c.id, getCustomerLatestTransactionInfo(c).latestTimestamp);
  }

  return list.sort((a, b) => {
    const ta = tsByCustomerId.get(a.id) ?? 0;
    const tb = tsByCustomerId.get(b.id) ?? 0;
    return tb - ta;
  });
}

export function formatShareBalanceText(netBalance: number): string {
  const abs = Math.abs(Math.round(netBalance));
  if (netBalance > 0) return `Rs. ${abs.toLocaleString('en-US')} (Payable)`;
  if (netBalance < 0) return `Rs. ${abs.toLocaleString('en-US')} (Advance)`;
  return 'Rs. 0';
}

export const DEFAULT_SHARE_TEMPLATE = [
  '*{businessName}* · Customer View',
  'Customer: {customerName}',
  'Current Balance: {balance}',
  '',
  'Assalam o Alaikum {customerName},',
  'You can view your complete transaction history, payments, and live ledger details below:',
  '',
  '{ledgerLink}',
  '',
  'Thank you!',
].join('\n');

export function buildCustomerShareMessage(params: {
  businessName: string;
  customer: Customer;
  ledgerUrl?: string | null;
  template?: string;
}): string {
  const { businessName, customer, ledgerUrl, template } = params;
  const displayBiz = businessName.trim() || 'KhataPOS';
  const acc = computeCustomerAccounting(customer);
  const balanceText = formatShareBalanceText(acc.netBalance);
  const safeLink = ledgerUrl?.trim() || '';

  const baseTemplate = template && template.trim() ? template : DEFAULT_SHARE_TEMPLATE;

  let msg = baseTemplate
    .replace(/\{customerName\}|\[Customer Name\]/gi, customer.name)
    .replace(/\{businessName\}|\[Business Name\]/gi, displayBiz)
    .replace(/\{balance\}|Rs\.\s*\[Amount\]|\[Amount\]/gi, balanceText)
    .replace(/\{ledgerLink\}|\[PERSONAL LEDGER LINK\]/gi, safeLink);

  if (template && template.trim()) {
    const hasName = msg.toLowerCase().includes(customer.name.toLowerCase());
    const hasBal =
      msg.includes(balanceText) ||
      (acc.absAmount > 0 && msg.includes(acc.absAmount.toLocaleString('en-US')));
    const hasLink = !safeLink || msg.includes(safeLink);

    const extras: string[] = [];
    if (!hasName) extras.push(`Customer: ${customer.name}`);
    if (!hasBal) extras.push(`Current Balance: ${balanceText}`);
    if (!hasLink && safeLink) extras.push(`View Ledger: ${safeLink}`);

    if (extras.length > 0) {
      msg = `${msg.trim()}\n\n${extras.join('\n')}`;
    }
  }

  return msg
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
