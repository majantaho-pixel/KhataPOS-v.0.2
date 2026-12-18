import type {
  Bill,
  BillItem,
  Customer,
  InvoiceEditAuditEntry,
  InvoiceEditAuditItemSnapshot,
  LedgerEntry,
  LedgerItem,
  Product,
  ProductType,
} from '../types.ts';
import {
  computeCustomerAccounting,
  isSettledSaleLedgerEntry,
  roundCurrency,
  roundWeightKg,
} from './ledgerAccounting.ts';

export const INVOICE_UNIT_OPTIONS = [
  { value: 'kg', label: 'kg' },
  { value: 'g', label: 'g' },
  { value: 'pc', label: 'pc' },
  { value: 'pkt', label: 'pkt' },
  { value: 'ltr', label: 'ltr' },
  { value: 'dz', label: 'dz' },
  { value: 'box', label: 'box' },
] as const;

export interface EditableInvoiceLine {
  lineId: string;
  productId?: string;
  name: string;
  type: ProductType;
  qty: number;
  unit: string;
  rate: number;
  costPrice?: number;
}

export function createInvoiceLineId(): string {
  return `line_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeInvoiceUnit(rawUnit: string | undefined, type?: ProductType): string {
  const clean = String(rawUnit || '').trim().toLowerCase();
  if (!clean) return type === 'loose' ? 'kg' : 'pc';
  if (clean === 'gm' || clean === 'gms' || clean === 'gram' || clean === 'grams') return 'g';
  if (clean === 'kgs' || clean === 'kilo' || clean === 'kilogram') return 'kg';
  if (clean === 'pcs' || clean === 'piece' || clean === 'pieces' || clean === 'unit') return 'pc';
  if (clean === 'packet' || clean === 'packets' || clean === 'pkts') return 'pkt';
  if (clean === 'l' || clean === 'liter' || clean === 'liters' || clean === 'litre') return 'ltr';
  if (clean === 'dozen' || clean === 'doz') return 'dz';
  if (clean === 'boxes') return 'box';
  return clean;
}

export function inferProductTypeFromUnit(unit: string, fallbackType?: ProductType): ProductType {
  const norm = normalizeInvoiceUnit(unit, fallbackType);
  if (norm === 'kg' || norm === 'g') return 'loose';
  if (norm === 'pc' || norm === 'pkt' || norm === 'dz' || norm === 'box') return 'packed';
  return fallbackType === 'loose' ? 'loose' : 'packed';
}

export function parseQtyLabelToQtyAndUnit(
  qtyLabel: string | undefined,
  itemType?: ProductType,
  fallbackQty?: number
): { qty: number; unit: string } {
  const raw = String(qtyLabel || '').trim();
  const match = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]+)?$/.exec(raw);
  if (match) {
    const parsedNum = Number(match[1]);
    if (Number.isFinite(parsedNum) && parsedNum > 0) {
      const parsedUnit = normalizeInvoiceUnit(match[2], itemType);
      return {
        qty: parsedUnit === 'g' ? Math.round(parsedNum * 100) / 100 : Math.round(parsedNum * 1000) / 1000,
        unit: parsedUnit,
      };
    }
  }

  const cleanFallback =
    typeof fallbackQty === 'number' && Number.isFinite(fallbackQty) && fallbackQty > 0
      ? fallbackQty
      : 1;
  if (itemType === 'loose' && cleanFallback < 1) {
    return {
      qty: Math.round(cleanFallback * 1000),
      unit: 'g',
    };
  }
  return {
    qty: Math.round(cleanFallback * 1000) / 1000,
    unit: itemType === 'loose' ? 'kg' : 'pc',
  };
}

export function computeEditableLineEffectiveQty(line: Pick<EditableInvoiceLine, 'qty' | 'unit'>): number {
  const rawQty = Number(line.qty);
  const safeQty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
  const normUnit = normalizeInvoiceUnit(line.unit);
  if (normUnit === 'g') {
    return roundWeightKg(safeQty / 1000);
  }
  return Math.round(safeQty * 1000) / 1000;
}

export function computeEditableLineTotal(
  line: Pick<EditableInvoiceLine, 'qty' | 'unit' | 'rate'>
): number {
  const rawQty = Number(line.qty);
  const rawRate = Number(line.rate);
  if (!Number.isFinite(rawQty) || rawQty <= 0 || !Number.isFinite(rawRate) || rawRate < 0) {
    return 0;
  }
  const normUnit = normalizeInvoiceUnit(line.unit);
  if (normUnit === 'g') {
    return roundCurrency((rawQty / 1000) * rawRate);
  }
  return roundCurrency(rawQty * rawRate);
}

export function formatEditableQtyLabel(qty: number, unit: string): string {
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
  const normUnit = normalizeInvoiceUnit(unit);
  if (normUnit === 'g') {
    const roundedG = Math.round(safeQty * 100) / 100;
    return `${roundedG} g`;
  }
  if (normUnit === 'kg') {
    return `${Number(safeQty.toFixed(3))} kg`;
  }
  return `${Number(safeQty.toFixed(3))} ${normUnit}`;
}

export function buildEditableInvoiceLines(params: {
  bill?: Bill | null;
  entry: LedgerEntry;
  products?: Product[];
}): EditableInvoiceLine[] {
  const { bill, entry, products = [] } = params;
  const byId = new Map(products.map((p) => [p.id, p]));
  const byName = new Map(products.map((p) => [p.name.trim().toLowerCase(), p]));

  if (bill && Array.isArray(bill.items) && bill.items.length > 0) {
    return bill.items.map((item) => {
      const matched =
        (item.productId ? byId.get(item.productId) : undefined) ||
        byName.get(String(item.name || '').trim().toLowerCase());
      const resolvedType: ProductType =
        item.type || matched?.type || (/\b(kg|g)\b/i.test(item.qtyLabel || '') ? 'loose' : 'packed');
      const { qty, unit } = parseQtyLabelToQtyAndUnit(item.qtyLabel, resolvedType, item.qty);
      const effectiveQty = computeEditableLineEffectiveQty({ qty, unit });
      const fallbackRate =
        effectiveQty > 0
          ? roundCurrency(Number(item.total || 0) / effectiveQty)
          : roundCurrency(Number(item.total || 0));
      const rate =
        typeof item.rate === 'number' && Number.isFinite(item.rate) && item.rate >= 0
          ? roundCurrency(item.rate)
          : fallbackRate;

      return {
        lineId: createInvoiceLineId(),
        productId: item.productId || matched?.id,
        name: String(item.name || '').trim() || 'Item',
        type: resolvedType,
        qty,
        unit,
        rate,
        costPrice:
          typeof item.costPrice === 'number' && Number.isFinite(item.costPrice) && item.costPrice >= 0
            ? roundCurrency(item.costPrice)
            : matched?.costPrice,
      };
    });
  }

  if (Array.isArray(entry.items) && entry.items.length > 0) {
    return entry.items.map((item) => {
      const matched = byName.get(String(item.name || '').trim().toLowerCase());
      const resolvedType: ProductType =
        matched?.type || (/\b(kg|g)\b/i.test(item.qtyLabel || '') ? 'loose' : 'packed');
      const { qty, unit } = parseQtyLabelToQtyAndUnit(item.qtyLabel, resolvedType);
      const effectiveQty = computeEditableLineEffectiveQty({ qty, unit });
      const derivedRate =
        effectiveQty > 0
          ? roundCurrency(Number(item.total || 0) / effectiveQty)
          : roundCurrency(Number(item.total || 0));

      return {
        lineId: createInvoiceLineId(),
        productId: matched?.id,
        name: String(item.name || '').trim() || 'Item',
        type: resolvedType,
        qty,
        unit,
        rate: derivedRate,
        costPrice: matched?.costPrice,
      };
    });
  }

  const fallbackTotal = Math.max(0, roundCurrency(Number(entry.amount || 0)));
  const legacySummary =
    typeof (entry as { itemsSummary?: unknown }).itemsSummary === 'string'
      ? String((entry as { itemsSummary?: unknown }).itemsSummary).trim()
      : '';
  const fallbackName =
    String(entry.note || '').trim() ||
    legacySummary ||
    (entry.entrySource === 'cash_sale'
      ? 'Cash Sale'
      : entry.entrySource === 'account_sale'
        ? 'Account Sale'
        : entry.entrySource === 'manual_udhar'
          ? 'Manual Udhar Bill'
          : 'Ration Items (Udhar)');
  return [
    {
      lineId: createInvoiceLineId(),
      name: fallbackName,
      type: 'packed',
      qty: 1,
      unit: 'pc',
      rate: fallbackTotal,
    },
  ];
}

export function buildBillSnapshotForLedgerEntry(params: {
  bill?: Bill | null;
  customer: Customer;
  entry: LedgerEntry;
  products?: Product[];
}): Bill {
  const { bill, customer, entry, products = [] } = params;

  if (entry.type === 'payment') {
    const payAmount = Math.max(0, roundCurrency(Number(entry.amount || 0)));
    const description =
      String(entry.note || '').trim() ||
      (entry.billId ? `Payment for Bill #${entry.billId}` : 'Khata Payment Received');
    return {
      id: entry.billId ? `${entry.billId}-PAY` : entry.id,
      date: entry.date,
      paymentMode: 'Cash',
      customerName: customer.name,
      customerId: customer.id,
      total: payAmount,
      paidAmount: payAmount,
      status: 'completed',
      receiptKind: 'payment',
      receiptTransactionId: entry.id,
      ...(entry.themeAccentColor ? { themeAccentColor: entry.themeAccentColor } : {}),
      ...(entry.note ? { note: entry.note } : {}),
      items: [
        {
          name: description,
          type: 'packed',
          qty: 1,
          qtyLabel: '1',
          rate: payAmount,
          total: payAmount,
        },
      ],
      editHistory: entry.editHistory,
    };
  }

  const receiptKind = entry.entrySource === 'manual_udhar' ? 'manual_udhar' : 'bill';

  if (bill) {
    const resolvedThemeAccentColor = bill.themeAccentColor || entry.themeAccentColor;
    return {
      ...bill,
      customerName: customer.name || bill.customerName,
      receiptKind,
      receiptTransactionId: entry.id,
      ...(resolvedThemeAccentColor ? { themeAccentColor: resolvedThemeAccentColor } : {}),
      ...(entry.note ? { note: entry.note } : {}),
    };
  }

  const lines = buildEditableInvoiceLines({ entry, products });
  const items: BillItem[] = lines.map((line) => {
    const effectiveQty = computeEditableLineEffectiveQty(line);
    const total = computeEditableLineTotal(line);
    const unitCost =
      typeof line.costPrice === 'number' && Number.isFinite(line.costPrice) && line.costPrice >= 0
        ? roundCurrency(line.costPrice)
        : Math.round(line.rate * 0.88);
    return {
      productId: line.productId,
      name: line.name,
      type: line.type,
      qty: effectiveQty,
      qtyLabel: formatEditableQtyLabel(line.qty, line.unit),
      rate: roundCurrency(line.rate),
      costPrice: unitCost,
      total,
      profit: roundCurrency(total - unitCost * effectiveQty),
    };
  });

  const entryTotal = Math.max(0, roundCurrency(Number(entry.amount || 0)));
  const isSettledSale = isSettledSaleLedgerEntry(entry);
  const resolvedPaymentMode =
    entry.paymentMode ||
    (entry.entrySource === 'cash_sale'
      ? 'Cash'
      : entry.entrySource === 'account_sale'
        ? 'Online'
        : 'Udhar');
  const paidFromSameBill = isSettledSale
    ? entryTotal
    : (customer.ledger || [])
        .filter((e) => e.type === 'payment' && entry.billId && e.billId === entry.billId)
        .reduce((sum, e) => sum + Math.max(0, roundCurrency(Number(e.amount))), 0);

  return {
    id: entry.billId || entry.id,
    date: entry.date,
    paymentMode: resolvedPaymentMode,
    customerName: customer.name,
    customerId: customer.id,
    total: entryTotal,
    paidAmount: Math.min(entryTotal, paidFromSameBill),
    totalProfit: items.reduce((sum, it) => sum + (it.profit || 0), 0),
    status: 'completed',
    receiptKind,
    receiptTransactionId: entry.id,
    ...(entry.themeAccentColor ? { themeAccentColor: entry.themeAccentColor } : {}),
    ...(entry.note ? { note: entry.note } : {}),
    items,
    editHistory: entry.editHistory,
  };
}

export interface ApplyEditedInvoiceParams {
  customers: Customer[];
  bills: Bill[];
  products?: Product[];
  customerId: string;
  entryId: string;
  editedLines: EditableInvoiceLine[];
  nextDateIso?: string;
  nextNote?: string;
  editedAt?: string;
}

export interface ApplyEditedInvoiceResult {
  ok: boolean;
  error?: string;
  nextCustomers: Customer[];
  nextBills: Bill[];
  updatedCustomer: Customer | null;
  updatedBill: Bill | null;
  updatedEntry: LedgerEntry | null;
  previousTotal: number;
  newTotal: number;
  difference: number;
}

export function applyEditedInvoiceUpdate(
  params: ApplyEditedInvoiceParams
): ApplyEditedInvoiceResult {
  const {
    customers,
    bills,
    products = [],
    customerId,
    entryId,
    editedLines,
    nextDateIso,
    nextNote,
    editedAt = new Date().toISOString(),
  } = params;

  const customer = customers.find((c) => c.id === customerId) || null;
  if (!customer) {
    return {
      ok: false,
      error: 'Customer not found',
      nextCustomers: customers,
      nextBills: bills,
      updatedCustomer: null,
      updatedBill: null,
      updatedEntry: null,
      previousTotal: 0,
      newTotal: 0,
      difference: 0,
    };
  }

  const targetEntry = (customer.ledger || []).find((e) => e.id === entryId) || null;
  if (!targetEntry || targetEntry.type !== 'bill') {
    return {
      ok: false,
      error: 'Original Udhar invoice entry not found',
      nextCustomers: customers,
      nextBills: bills,
      updatedCustomer: null,
      updatedBill: null,
      updatedEntry: null,
      previousTotal: 0,
      newTotal: 0,
      difference: 0,
    };
  }

  if (!Array.isArray(editedLines) || editedLines.length === 0) {
    return {
      ok: false,
      error: 'Invoice must contain at least one product',
      nextCustomers: customers,
      nextBills: bills,
      updatedCustomer: null,
      updatedBill: null,
      updatedEntry: null,
      previousTotal: roundCurrency(targetEntry.amount),
      newTotal: 0,
      difference: 0,
    };
  }

  const byId = new Map(products.map((p) => [p.id, p]));
  const byName = new Map(products.map((p) => [p.name.trim().toLowerCase(), p]));

  const billItems: BillItem[] = [];
  const ledgerItems: LedgerItem[] = [];

  for (const rawLine of editedLines) {
    const cleanName = String(rawLine.name || '').trim();
    if (!cleanName) {
      return {
        ok: false,
        error: 'Every product on the invoice must have a name',
        nextCustomers: customers,
        nextBills: bills,
        updatedCustomer: null,
        updatedBill: null,
        updatedEntry: null,
        previousTotal: roundCurrency(targetEntry.amount),
        newTotal: 0,
        difference: 0,
      };
    }

    const numericQty = Number(rawLine.qty);
    const numericRate = Number(rawLine.rate);
    if (!Number.isFinite(numericQty) || numericQty <= 0) {
      return {
        ok: false,
        error: `Enter a valid positive quantity for "${cleanName}"`,
        nextCustomers: customers,
        nextBills: bills,
        updatedCustomer: null,
        updatedBill: null,
        updatedEntry: null,
        previousTotal: roundCurrency(targetEntry.amount),
        newTotal: 0,
        difference: 0,
      };
    }
    if (!Number.isFinite(numericRate) || numericRate < 0) {
      return {
        ok: false,
        error: `Enter a valid rate for "${cleanName}"`,
        nextCustomers: customers,
        nextBills: bills,
        updatedCustomer: null,
        updatedBill: null,
        updatedEntry: null,
        previousTotal: roundCurrency(targetEntry.amount),
        newTotal: 0,
        difference: 0,
      };
    }

    const matchedProduct =
      (rawLine.productId ? byId.get(rawLine.productId) : undefined) ||
      byName.get(cleanName.toLowerCase());
    const cleanUnit = normalizeInvoiceUnit(rawLine.unit, rawLine.type || matchedProduct?.type);
    const resolvedType = inferProductTypeFromUnit(cleanUnit, rawLine.type || matchedProduct?.type);
    const cleanRate = roundCurrency(numericRate);
    const effectiveQty = computeEditableLineEffectiveQty({ qty: numericQty, unit: cleanUnit });
    const lineTotal = computeEditableLineTotal({ qty: numericQty, unit: cleanUnit, rate: cleanRate });
    const qtyLabel = formatEditableQtyLabel(numericQty, cleanUnit);

    const unitCost =
      typeof rawLine.costPrice === 'number' &&
      Number.isFinite(rawLine.costPrice) &&
      rawLine.costPrice >= 0
        ? roundCurrency(rawLine.costPrice)
        : matchedProduct
          ? roundCurrency(matchedProduct.costPrice)
          : Math.round(cleanRate * 0.88);
    const profit = roundCurrency(lineTotal - unitCost * effectiveQty);

    billItems.push({
      productId: rawLine.productId || matchedProduct?.id,
      name: cleanName,
      type: resolvedType,
      qty: effectiveQty,
      qtyLabel,
      rate: cleanRate,
      costPrice: unitCost,
      total: lineTotal,
      profit,
    });

    ledgerItems.push({
      name: cleanName,
      qtyLabel,
      total: lineTotal,
    });
  }

  const newTotal = roundCurrency(billItems.reduce((sum, item) => sum + item.total, 0));
  if (newTotal <= 0) {
    return {
      ok: false,
      error: 'Updated invoice Grand Total must be greater than Rs. 0',
      nextCustomers: customers,
      nextBills: bills,
      updatedCustomer: null,
      updatedBill: null,
      updatedEntry: null,
      previousTotal: roundCurrency(targetEntry.amount),
      newTotal: 0,
      difference: 0,
    };
  }

  const previousTotal = roundCurrency(targetEntry.amount);
  const difference = newTotal - previousTotal;

  let resolvedDate = targetEntry.date;
  if (typeof nextDateIso === 'string' && nextDateIso.trim()) {
    const parsedTs = Date.parse(nextDateIso.trim());
    if (!Number.isNaN(parsedTs)) {
      resolvedDate = new Date(parsedTs).toISOString();
    }
  }

  const resolvedNote =
    nextNote !== undefined ? nextNote.trim() || undefined : targetEntry.note;

  const matchedExistingBill = targetEntry.billId
    ? bills.find((b) => b.id === targetEntry.billId) || null
    : null;

  const existingHistory = Array.isArray(targetEntry.editHistory)
    ? targetEntry.editHistory
    : matchedExistingBill && Array.isArray(matchedExistingBill.editHistory)
      ? matchedExistingBill.editHistory
      : [];

  let originalSnapshotItems: InvoiceEditAuditItemSnapshot[] | undefined;
  if (existingHistory.length === 0) {
    if (matchedExistingBill && Array.isArray(matchedExistingBill.items) && matchedExistingBill.items.length > 0) {
      originalSnapshotItems = matchedExistingBill.items.map((item) => ({
        name: item.name,
        qtyLabel: item.qtyLabel,
        rate: roundCurrency(item.rate || 0),
        total: roundCurrency(item.total),
      }));
    } else if (Array.isArray(targetEntry.items) && targetEntry.items.length > 0) {
      originalSnapshotItems = targetEntry.items.map((item) => ({
        name: item.name,
        qtyLabel: item.qtyLabel,
        rate: roundCurrency(item.total),
        total: roundCurrency(item.total),
      }));
    }
  }

  const auditRecord: InvoiceEditAuditEntry = {
    editedAt,
    previousTotal,
    newTotal,
    difference,
    ...(existingHistory.length === 0
      ? {
          originalTotal: previousTotal,
          ...(originalSnapshotItems ? { originalItems: originalSnapshotItems } : {}),
        }
      : {}),
    ...(resolvedNote ? { note: resolvedNote } : {}),
  };

  const nextEditHistory = [...existingHistory, auditRecord];

  const isManualUdhar = targetEntry.entrySource === 'manual_udhar';
  const nextAttachmentId = isManualUdhar
    ? targetEntry.attachmentId
    : targetEntry.attachmentId || `att_${targetEntry.id}`;
  const nextAttachmentType = isManualUdhar
    ? targetEntry.attachmentType || 'MANUAL_UDHAR_BILL'
    : 'AUTO_RECEIPT';

  const updatedEntry: LedgerEntry = {
    ...targetEntry,
    date: resolvedDate,
    amount: newTotal,
    items: ledgerItems,
    ...(nextAttachmentId ? { attachmentId: nextAttachmentId } : {}),
    ...(nextAttachmentType ? { attachmentType: nextAttachmentType } : {}),
    editHistory: nextEditHistory,
    ...(resolvedNote !== undefined ? { note: resolvedNote } : {}),
  };
  if (resolvedNote === undefined) {
    delete updatedEntry.note;
  }

  // Update ONLY the target Udhar bill entry; never touch or delete any payment entry.
  const nextLedger = (customer.ledger || []).map((entry) =>
    entry.id === entryId ? updatedEntry : entry
  );
  const accounting = computeCustomerAccounting({ ledger: nextLedger });

  const updatedCustomer: Customer = {
    ...customer,
    balance: accounting.netBalance,
    ledger: nextLedger,
  };

  const nextCustomers = customers.map((c) =>
    c.id === customerId ? updatedCustomer : c
  );

  const isSettledSale = isSettledSaleLedgerEntry(targetEntry);
  const resolvedSettledMode =
    targetEntry.paymentMode ||
    (targetEntry.entrySource === 'cash_sale'
      ? 'Cash'
      : targetEntry.entrySource === 'account_sale'
        ? 'Online'
        : 'Udhar');

  let updatedBillRecord: Bill | null = null;
  const nextBills = matchedExistingBill
    ? bills.map((b) => {
        if (b.id !== matchedExistingBill.id) return b;
        updatedBillRecord = {
          ...b,
          date: resolvedDate,
          total: newTotal,
          ...(isSettledSale ? { paidAmount: newTotal } : {}),
          totalProfit: billItems.reduce((sum, it) => sum + (it.profit || 0), 0),
          items: billItems,
          editHistory: nextEditHistory,
        };
        return updatedBillRecord;
      })
    : bills;

  const resolvedBillForReceipt: Bill =
    updatedBillRecord ||
    ({
      id: targetEntry.billId || targetEntry.id,
      date: resolvedDate,
      paymentMode: resolvedSettledMode,
      customerName: updatedCustomer.name,
      customerId: updatedCustomer.id,
      total: newTotal,
      paidAmount: isSettledSale ? newTotal : 0,
      totalProfit: billItems.reduce((sum, it) => sum + (it.profit || 0), 0),
      status: 'completed',
      ...(targetEntry.themeAccentColor ? { themeAccentColor: targetEntry.themeAccentColor } : {}),
      items: billItems,
      editHistory: nextEditHistory,
    } satisfies Bill);

  return {
    ok: true,
    nextCustomers,
    nextBills,
    updatedCustomer,
    updatedBill: resolvedBillForReceipt,
    updatedEntry,
    previousTotal,
    newTotal,
    difference: isSettledSale ? 0 : difference,
  };
}
