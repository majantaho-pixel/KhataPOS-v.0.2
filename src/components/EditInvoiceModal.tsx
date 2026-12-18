import React, { useMemo, useState } from 'react';
import {
  FileText,
  History,
  Plus,
  Save,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Bill,
  Customer,
  CustomProductOrder,
  LedgerEntry,
  PosSortMode,
  Product,
} from '../types';
import {
  computeCustomerAccounting,
  formatBalanceSummary,
  isSettledSaleLedgerEntry,
  roundCurrency,
} from '../utils/ledgerAccounting';
import { BillingProductList } from './BillingProductList';
import {
  INVOICE_UNIT_OPTIONS,
  buildEditableInvoiceLines,
  computeEditableLineTotal,
  createInvoiceLineId,
  inferProductTypeFromUnit,
  normalizeInvoiceUnit,
  type EditableInvoiceLine,
} from '../utils/invoiceEditor';

interface EditInvoiceModalProps {
  customer: Customer;
  entry: LedgerEntry;
  bill: Bill | null;
  products: Product[];
  bills: Bill[];
  posSortMode: PosSortMode;
  customProductOrder?: CustomProductOrder;
  onChangePosSortMode: (mode: PosSortMode) => void;
  onReorderCustomOrder: (nextOrder: CustomProductOrder) => void;
  compact?: boolean;
  onClose: () => void;
  onSave: (params: {
    customerId: string;
    entryId: string;
    editedLines: EditableInvoiceLine[];
    nextDateIso: string;
    nextNote: string;
  }) => Promise<boolean>;
  onNotify: (msg: string) => void;
}

function formatIsoToDatetimeLocal(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const EditInvoiceModal: React.FC<EditInvoiceModalProps> = ({
  customer,
  entry,
  bill,
  products,
  bills,
  posSortMode,
  customProductOrder,
  onChangePosSortMode,
  onReorderCustomOrder,
  compact = false,
  onClose,
  onSave,
  onNotify,
}) => {
  const [lines, setLines] = useState<EditableInvoiceLine[]>(() =>
    buildEditableInvoiceLines({ bill, entry, products })
  );
  const [dateDraft, setDateDraft] = useState(() => formatIsoToDatetimeLocal(entry.date));
  const [noteDraft, setNoteDraft] = useState(() => entry.note || '');
  const [catalogPickerOpen, setCatalogPickerOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'loose' | 'packed'>('all');
  const [saving, setSaving] = useState(false);

  const previousTotal = roundCurrency(entry.amount);
  const originalRecordedTotal =
    entry.editHistory && entry.editHistory.length > 0 && typeof entry.editHistory[0].originalTotal === 'number'
      ? roundCurrency(entry.editHistory[0].originalTotal)
      : previousTotal;

  const updatedTotal = useMemo(
    () =>
      roundCurrency(
        lines.reduce((sum, line) => sum + computeEditableLineTotal(line), 0)
      ),
    [lines]
  );

  const isSettledSale = isSettledSaleLedgerEntry(entry);
  const difference = updatedTotal - previousTotal;
  const khataAdjustment = isSettledSale ? 0 : difference;

  const currentAccounting = useMemo(
    () => computeCustomerAccounting(customer),
    [customer]
  );
  const projectedBalance = currentAccounting.netBalance + khataAdjustment;

  const linkedPaidForBill = useMemo(() => {
    if (!entry.billId) return 0;
    return (customer.ledger || [])
      .filter((e) => e.type === 'payment' && e.billId === entry.billId)
      .reduce((sum, e) => sum + Math.max(0, roundCurrency(Number(e.amount))), 0);
  }, [customer.ledger, entry.billId]);

  const handleUpdateLine = (
    lineId: string,
    patch: Partial<EditableInvoiceLine>
  ) => {
    setLines((prev) =>
      prev.map((line) => {
        if (line.lineId !== lineId) return line;
        const nextUnit = patch.unit !== undefined ? patch.unit : line.unit;
        const nextType = inferProductTypeFromUnit(nextUnit, line.type);
        return {
          ...line,
          ...patch,
          unit: nextUnit,
          type: patch.type ?? nextType,
        };
      })
    );
  };

  const handleDeleteLine = (lineId: string) => {
    setLines((prev) => {
      if (prev.length <= 1) {
        onNotify('An invoice must contain at least one product');
        return prev;
      }
      return prev.filter((l) => l.lineId !== lineId);
    });
  };

  const addedCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const line of lines) {
      if (!line.productId) continue;
      const isLoose = line.type === 'loose';
      counts[line.productId] = (counts[line.productId] || 0) + (isLoose ? 1 : Number(line.qty) || 1);
    }
    return counts;
  }, [lines]);

  const handleAddProductFromList = (prod: Product) => {
    const defaultUnit = prod.type === 'loose' ? 'kg' : 'pc';
    setLines((prev) => [
      ...prev,
      {
        lineId: createInvoiceLineId(),
        productId: prod.id,
        name: prod.name,
        type: prod.type,
        qty: 1,
        unit: defaultUnit,
        rate: roundCurrency(prod.price),
        costPrice: roundCurrency(prod.costPrice),
      },
    ]);
    if (catalogSearch) setCatalogSearch('');
    onNotify(`Added ${prod.name}`);
  };

  const handleAddCustomLine = () => {
    setLines((prev) => [
      ...prev,
      {
        lineId: createInvoiceLineId(),
        name: '',
        type: 'packed',
        qty: 1,
        unit: 'pc',
        rate: 0,
      },
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    if (lines.length === 0) {
      onNotify('Add at least one product before saving');
      return;
    }

    for (const line of lines) {
      if (!line.name.trim()) {
        onNotify('Enter a product name for every line item');
        return;
      }
      if (!Number.isFinite(Number(line.qty)) || Number(line.qty) <= 0) {
        onNotify(`Enter a valid positive quantity for "${line.name.trim()}"`);
        return;
      }
      if (!Number.isFinite(Number(line.rate)) || Number(line.rate) < 0) {
        onNotify(`Enter a valid rate for "${line.name.trim()}"`);
        return;
      }
    }

    if (updatedTotal <= 0) {
      onNotify('Updated invoice Grand Total must be greater than Rs. 0');
      return;
    }

    let nextDateIso = entry.date;
    if (dateDraft.trim()) {
      const parsed = new Date(dateDraft);
      if (Number.isNaN(parsed.getTime())) {
        onNotify('Enter a valid invoice date and time');
        return;
      }
      nextDateIso = parsed.toISOString();
    }

    setSaving(true);
    try {
      const ok = await onSave({
        customerId: customer.id,
        entryId: entry.id,
        editedLines: lines.map((l) => ({
          ...l,
          name: l.name.trim(),
          unit: normalizeInvoiceUnit(l.unit, l.type),
          qty: Number(l.qty),
          rate: roundCurrency(Number(l.rate)),
        })),
        nextDateIso,
        nextNote: noteDraft.trim(),
      });
      if (ok) {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-950/65 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-invoice-modal-title"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-2xl khata-card dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col max-h-[94dvh] overflow-hidden"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-[#273545] flex items-start justify-between gap-3 shrink-0">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="edit-invoice-modal-title" className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <FileText className="w-4 h-4 khata-text-accent" />
                <span>
                  {entry.entrySource === 'cash_sale'
                    ? 'Edit Cash Sale Invoice'
                    : entry.entrySource === 'account_sale'
                      ? 'Edit Account Sale Invoice'
                      : 'Edit Udhar Invoice'}
                </span>
              </h3>
              {(entry.billId || bill?.id) && (
                <span className="text-[11px] font-mono font-bold px-2 py-0.5 khata-surface-muted text-slate-700 dark:text-slate-200 rounded-md">
                  Bill #{entry.billId || bill?.id}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {customer.name} · Updating items recalculates this bill, digital receipt, PDF &amp; Khata balance.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invoice editor"
            className="min-h-[40px] min-w-[40px] -mr-1 -mt-1 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {entry.editHistory && entry.editHistory.length > 0 && (
            <div className="p-3 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 rounded-xl text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <History className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
              <div>
                <span className="font-bold">Previously Edited ({entry.editHistory.length}×)</span>
                <span className="text-amber-800 dark:text-amber-300">
                  {' '}
                  · Original recorded bill was Rs. {originalRecordedTotal.toLocaleString()}. Audit history is preserved.
                </span>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wide">
                Invoice Products ({lines.length})
              </h4>
              <button
                type="button"
                onClick={handleAddCustomLine}
                className="min-h-[34px] px-2.5 py-1 khata-btn-soft text-xs font-bold rounded-lg inline-flex items-center gap-1 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Custom Product</span>
              </button>
            </div>

            {products.length > 0 && (
              <button
                type="button"
                onClick={() => setCatalogPickerOpen(true)}
                className="w-full min-h-[42px] px-3 py-2 khata-surface-muted border border-slate-200 dark:border-[#273545] hover:border-[var(--khata-accent)] rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2 transition-colors"
              >
                <span className="inline-flex items-center gap-2 min-w-0 truncate">
                  <ShoppingBag className="w-4 h-4 khata-text-accent shrink-0" />
                  <span className="truncate">Add Product from Billing List ({products.length})</span>
                </span>
                <span className="px-2 py-0.5 rounded-lg khata-btn-primary text-white text-[11px] font-bold shrink-0 inline-flex items-center gap-1">
                  <Plus className="w-3 h-3" />
                  <span>Browse</span>
                </span>
              </button>
            )}

            <div className="space-y-2.5">
              {lines.map((line, index) => {
                const lineTotal = computeEditableLineTotal(line);
                const normUnit = normalizeInvoiceUnit(line.unit, line.type);
                const hasCustomUnit = !INVOICE_UNIT_OPTIONS.some((u) => u.value === normUnit);
                const rateHint =
                  normUnit === 'g' || normUnit === 'kg'
                    ? 'Rate (Rs./kg)'
                    : `Rate (Rs./${normUnit})`;

                return (
                  <div
                    key={line.lineId}
                    className="p-3 khata-surface-muted border border-slate-200 dark:border-[#273545] rounded-xl space-y-2.5 shadow-2xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-bold text-slate-400 dark:text-slate-500 tabular-nums w-5 shrink-0">
                        #{index + 1}
                      </span>
                      <input
                        type="text"
                        aria-label={`Product ${index + 1} name`}
                        value={line.name}
                        onChange={(e) => handleUpdateLine(line.lineId, { name: e.target.value })}
                        placeholder="Product name (e.g. Sugar / Atta)"
                        className="flex-1 min-h-[40px] px-3 py-1.5 text-sm font-semibold bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-lg khata-focus"
                      />
                      <button
                        type="button"
                        onClick={() => handleDeleteLine(line.lineId)}
                        disabled={lines.length <= 1}
                        aria-label={`Delete product ${line.name || `#${index + 1}`}`}
                        title={
                          lines.length <= 1
                            ? 'At least one product must remain on the invoice'
                            : 'Remove product from invoice'
                        }
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 disabled:opacity-35 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/35 transition-colors shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-12 gap-2 items-end pl-7">
                      <div className="col-span-4 sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                          Qty
                        </label>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="any"
                          min="0.001"
                          aria-label={`Product ${index + 1} quantity`}
                          value={line.qty === 0 ? '' : line.qty}
                          onChange={(e) => {
                            const val = e.target.value === '' ? 0 : Number(e.target.value);
                            handleUpdateLine(line.lineId, {
                              qty: Number.isFinite(val) ? val : 0,
                            });
                          }}
                          className="w-full min-h-[40px] px-2.5 py-1.5 text-sm font-bold tabular-nums bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-lg khata-focus"
                        />
                      </div>

                      <div className="col-span-4 sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                          Unit
                        </label>
                        <select
                          aria-label={`Product ${index + 1} unit`}
                          value={normUnit}
                          onChange={(e) => handleUpdateLine(line.lineId, { unit: e.target.value })}
                          className="w-full min-h-[40px] px-2 py-1.5 text-sm font-semibold bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-lg khata-focus"
                        >
                          {INVOICE_UNIT_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                          {hasCustomUnit && (
                            <option value={normUnit}>{normUnit}</option>
                          )}
                        </select>
                      </div>

                      <div className="col-span-4 sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1 truncate">
                          {rateHint}
                        </label>
                        <input
                          type="number"
                          inputMode="numeric"
                          step="1"
                          min="0"
                          aria-label={`Product ${index + 1} rate`}
                          value={line.rate}
                          onChange={(e) => {
                            const val = e.target.value === '' ? 0 : Number(e.target.value);
                            handleUpdateLine(line.lineId, {
                              rate: Number.isFinite(val) ? Math.max(0, val) : 0,
                            });
                          }}
                          className="w-full min-h-[40px] px-2.5 py-1.5 text-sm font-bold tabular-nums bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-lg khata-focus"
                        />
                      </div>

                      <div className="col-span-12 sm:col-span-3 flex sm:block items-center justify-between pt-1 sm:pt-0 text-right">
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 sm:block">
                          Line Total
                        </span>
                        <span className="text-sm font-extrabold text-slate-900 dark:text-slate-100 tabular-nums">
                          Rs. {lineTotal.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="edit-inv-date" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Invoice Date &amp; Time
              </label>
              <input
                id="edit-inv-date"
                type="datetime-local"
                value={dateDraft}
                onChange={(e) => setDateDraft(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 text-sm tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
              />
            </div>

            <div>
              <label htmlFor="edit-inv-note" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Correction / Invoice Note (Optional)
              </label>
              <input
                id="edit-inv-note"
                type="text"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="e.g. Adjusted sugar weight or rate"
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
              />
            </div>
          </div>

          <div className="p-3.5 khata-surface-muted border border-slate-200 dark:border-[#273545] rounded-2xl space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
              <span>Previous Invoice Total</span>
              <span className="font-semibold tabular-nums">Rs. {previousTotal.toLocaleString()}</span>
            </div>
            <div className="flex items-center justify-between text-slate-900 dark:text-slate-100 text-sm font-extrabold">
              <span>Updated Invoice Grand Total</span>
              <span className="tabular-nums khata-text-accent">
                Rs. {updatedTotal.toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-700 dark:text-slate-300 pt-1 border-t border-slate-200 dark:border-[#273545]">
              <span>Khata Balance Adjustment</span>
              <span
                className={`font-bold tabular-nums ${
                  khataAdjustment > 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : khataAdjustment < 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {khataAdjustment === 0
                  ? 'No change'
                  : `${khataAdjustment > 0 ? '+' : '-'} Rs. ${Math.abs(khataAdjustment).toLocaleString()}`}
              </span>
            </div>
            {linkedPaidForBill > 0 && (
              <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                <span>Existing Payment on This Bill (Preserved)</span>
                <span className="font-bold tabular-nums">Rs. {linkedPaidForBill.toLocaleString()}</span>
              </div>
            )}
            <div className="flex items-center justify-between text-slate-800 dark:text-slate-200 font-bold">
              <span>New Projected Customer Balance</span>
              <span
                className={`tabular-nums ${
                  projectedBalance > 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : projectedBalance < 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {formatBalanceSummary(projectedBalance)}
              </span>
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-5 border-t border-slate-200 dark:border-[#273545] grid grid-cols-2 gap-2.5 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="min-h-[46px] px-4 py-2 khata-surface-muted hover:opacity-90 text-slate-800 dark:text-slate-100 text-sm font-semibold rounded-xl transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || updatedTotal <= 0}
            className="min-h-[46px] px-4 py-2 khata-btn-primary disabled:opacity-50 text-white text-sm font-bold rounded-xl inline-flex items-center justify-center gap-2 transition-colors shadow-xs"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Updating Receipt...' : 'Save Updated Invoice'}</span>
          </button>
        </div>
      </form>

      {catalogPickerOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-950/65 dark:bg-slate-950/85 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => setCatalogPickerOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-invoice-product-picker-title"
        >
          <div
            className="w-full sm:max-w-3xl khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col max-h-[88dvh] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-[#273545] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3
                  id="edit-invoice-product-picker-title"
                  className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2"
                >
                  <ShoppingBag className="w-4 h-4 khata-text-accent" />
                  <span>Add Products to Invoice</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Tap any product card to add it to this invoice
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCatalogPickerOpen(false)}
                className="min-h-[38px] px-3.5 py-1.5 khata-btn-primary text-white text-xs font-bold rounded-xl shrink-0 transition-colors"
              >
                Done
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              <BillingProductList
                products={products}
                bills={bills}
                sortMode={posSortMode}
                customProductOrder={customProductOrder}
                onChangeSortMode={onChangePosSortMode}
                onReorderCustomOrder={onReorderCustomOrder}
                onSelectProduct={handleAddProductFromList}
                addedCounts={addedCounts}
                search={catalogSearch}
                onSearchChange={setCatalogSearch}
                filter={catalogFilter}
                onFilterChange={setCatalogFilter}
                compact={compact}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
