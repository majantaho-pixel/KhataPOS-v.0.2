import React, { useState } from 'react';
import { Trash2, Plus, Minus, UserPlus, ReceiptText, ShoppingBag, ChevronDown, X } from 'lucide-react';
import { CartItem, Customer, PaymentMode } from '../types';
import {
  computeCustomerAccounting,
  formatPaymentModeLabel,
  formatShareBalanceText,
} from '../utils/ledgerAccounting';
import { KhataCustomerList } from './KhataCustomerList';

interface CartPanelProps {
  cart: CartItem[];
  customers: Customer[];
  paymentMode: PaymentMode;
  selectedCustomerId: string;
  partialPaidInput: string;
  onPaymentModeChange: (mode: PaymentMode) => void;
  onCustomerChange: (customerId: string) => void;
  onPartialPaidChange: (value: string) => void;
  onRemoveItem: (cartId: string) => void;
  onAdjustPackedQty: (cartId: string, delta: number) => void;
  onClearCart: () => void;
  onOpenNewCustomer: () => void;
  onFinalizeBill: () => void;
  isSubmittingBill?: boolean;
  compact?: boolean;
}

export const CartPanel: React.FC<CartPanelProps> = ({
  cart,
  customers,
  paymentMode,
  selectedCustomerId,
  partialPaidInput,
  onPaymentModeChange,
  onCustomerChange,
  onPartialPaidChange,
  onRemoveItem,
  onAdjustPackedQty,
  onClearCart,
  onOpenNewCustomer,
  onFinalizeBill,
  isSubmittingBill = false,
  compact = false,
}) => {
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const grandTotal = cart.reduce((sum, item) => sum + item.total, 0);
  const parsedPartial = Number(partialPaidInput || 0);
  const cleanPartial = Number.isFinite(parsedPartial) && parsedPartial > 0 ? Math.round(parsedPartial) : 0;
  const partialExceedsTotal = paymentMode === 'Udhar' && cleanPartial > grandTotal;
  const remainingUdhar = Math.max(0, grandTotal - cleanPartial);
  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId) || null;
  const selectedCustomerAcc = selectedCustomer ? computeCustomerAccounting(selectedCustomer) : null;

  if (cart.length === 0) {
    return (
      <div className="khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-6 text-center">
        <div className="w-12 h-12 rounded-2xl khata-surface-muted bg-slate-100 dark:bg-[#192330] text-slate-400 dark:text-slate-500 flex items-center justify-center mx-auto mb-3">
          <ShoppingBag className="w-6 h-6" />
        </div>
        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Current Bill is Empty</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-[240px] mx-auto">
          Tap any packed item to add 1 unit, or tap a loose item to weigh by KG or Rupees.
        </p>
      </div>
    );
  }

  return (
    <div
      className={`khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl flex flex-col ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      }`}
    >
      <div className={`flex items-center justify-between border-b border-slate-100 dark:border-[#1e2936] ${compact ? 'pb-2' : 'pb-3'}`}>
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Current Bill</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {cart.length} {cart.length === 1 ? 'line item' : 'line items'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClearCart}
          className="min-h-[36px] px-2.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 rounded-lg transition-colors"
        >
          Clear
        </button>
      </div>

      <div className={`divide-y divide-slate-100 dark:divide-[#1e2936] max-h-[280px] overflow-y-auto ${compact ? 'my-1' : 'my-2'}`}>
        {cart.map((item) => (
          <div
            key={item.cartId}
            className={`flex items-center justify-between gap-3 ${compact ? 'py-1.5' : 'py-3'}`}
          >
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{item.name}</div>
              <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {item.qtyLabel} <span aria-hidden="true">×</span> Rs. {item.rate}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {item.type === 'packed' && (
                <div className="flex items-center border border-slate-200 dark:border-[#273545] rounded-lg khata-surface-muted bg-slate-50 dark:bg-[#192330]">
                  <button
                    type="button"
                    onClick={() => onAdjustPackedQty(item.cartId, -1)}
                    aria-label={`Decrease ${item.name} quantity`}
                    className="w-8 h-8 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-6 text-center text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100">{item.qty}</span>
                  <button
                    type="button"
                    onClick={() => onAdjustPackedQty(item.cartId, 1)}
                    aria-label={`Increase ${item.name} quantity`}
                    className="w-8 h-8 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <span className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums min-w-[64px] text-right">
                Rs. {item.total.toLocaleString()}
              </span>

              <button
                type="button"
                onClick={() => onRemoveItem(item.cartId)}
                aria-label={`Remove ${item.name}`}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <div
        className={`flex items-center justify-between px-3.5 khata-surface-muted bg-slate-50 dark:bg-[#192330] rounded-xl border border-slate-200/80 dark:border-[#273545] ${
          compact ? 'py-2 mb-2.5' : 'py-3 mb-4'
        }`}
      >
        <span className="text-sm font-semibold text-slate-700 dark:text-slate-300">Grand Total</span>
        <span className="text-xl font-extrabold khata-text-accent tabular-nums">
          Rs. {grandTotal.toLocaleString()}
        </span>
      </div>

      <div className={compact ? 'mb-2.5' : 'mb-4'}>
        <span className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-2">Payment Method</span>
        <div className="grid grid-cols-3 gap-1.5">
          {(['Cash', 'Online', 'Udhar'] as PaymentMode[]).map((mode) => {
            const active = paymentMode === mode;
            const label = formatPaymentModeLabel(mode);
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onPaymentModeChange(mode)}
                className={`${compact ? 'min-h-[38px] py-1.5' : 'min-h-[44px] py-2'} px-1.5 sm:px-2 rounded-xl text-[11px] sm:text-xs font-semibold border transition-all whitespace-nowrap truncate ${
                  active
                    ? mode === 'Udhar'
                      ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                      : 'khata-tab-active'
                    : 'khata-card bg-white dark:bg-[#192330] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className={`${compact ? 'mb-3 p-2.5' : 'mb-4 p-3'} rounded-xl border ${
          paymentMode === 'Udhar'
            ? 'bg-rose-50/60 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/35'
            : 'khata-surface-muted bg-slate-50 dark:bg-[#192330] border-slate-200 dark:border-[#273545]'
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <label
            htmlFor="khata-customer-select"
            className={`text-xs font-semibold ${
              paymentMode === 'Udhar' ? 'text-rose-900 dark:text-rose-200' : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            {paymentMode === 'Udhar' ? 'Select Khata Customer' : 'Customer (Optional · For Khata Receipt)'}
          </label>
          <button
            type="button"
            onClick={onOpenNewCustomer}
            className="inline-flex items-center gap-1 text-xs font-semibold khata-text-accent px-2 py-1 rounded-md hover:bg-white dark:hover:bg-[#212e3d] transition-colors"
          >
            <UserPlus className="w-3.5 h-3.5" />
            New Customer
          </button>
        </div>

        {customers.length === 0 ? (
          <p className={`text-xs py-1 ${paymentMode === 'Udhar' ? 'text-rose-700 dark:text-rose-300' : 'text-slate-500 dark:text-slate-400'}`}>
            {paymentMode === 'Udhar'
              ? 'No customers yet — tap New Customer above to add one.'
              : 'Walk-in Customer (add customers anytime to attach receipts to their Khata).'}
          </p>
        ) : paymentMode === 'Udhar' ? (
          <button
            id="khata-customer-select"
            type="button"
            onClick={() => setCustomerPickerOpen(true)}
            className="w-full min-h-[42px] px-3 py-2 text-sm font-medium bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-rose-200 dark:border-rose-500/40 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500 flex items-center justify-between gap-2 text-left transition-colors hover:bg-rose-50/40 dark:hover:bg-[#192330]"
          >
            <span className="truncate">
              {selectedCustomer && selectedCustomerAcc
                ? `${selectedCustomer.name} (${formatShareBalanceText(selectedCustomerAcc.netBalance)})`
                : 'Select Khata customer...'}
            </span>
            <ChevronDown className="w-4 h-4 text-rose-500 dark:text-rose-400 shrink-0" />
          </button>
        ) : (
          <select
            id="khata-customer-select"
            value={selectedCustomerId}
            onChange={(e) => onCustomerChange(e.target.value)}
            className="w-full min-h-[42px] px-3 py-2 text-sm font-medium bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none khata-focus"
          >
            <option value="">Walk-in Customer ({formatPaymentModeLabel(paymentMode)})</option>
            {customers.map((c) => {
              const acc = computeCustomerAccounting(c);
              return (
                <option key={c.id} value={c.id}>
                  {c.name} ({formatShareBalanceText(acc.netBalance)})
                </option>
              );
            })}
          </select>
        )}

        {paymentMode === 'Udhar' && (
          <div className="mt-2.5 pt-2.5 border-t border-rose-200/70 dark:border-rose-500/30">
            <label
              htmlFor="udhar-partial-paid"
              className="block text-[11px] font-semibold text-rose-900 dark:text-rose-200 mb-1"
            >
              Cash Paid Now (Optional · Partial Payment)
            </label>
            <input
              id="udhar-partial-paid"
              type="number"
              inputMode="numeric"
              min="0"
              max={grandTotal}
              value={partialPaidInput}
              onChange={(e) => onPartialPaidChange(e.target.value)}
              placeholder="0 (Full amount goes to Udhar)"
              className="w-full min-h-[40px] px-3 py-1.5 text-sm font-bold tabular-nums bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-rose-200 dark:border-rose-500/40 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
            {partialExceedsTotal ? (
              <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-300 mt-1">
                Partial payment cannot exceed Rs. {grandTotal.toLocaleString()}.
              </p>
            ) : (
              cleanPartial > 0 && (
                <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mt-1 tabular-nums">
                  Paid Now: Rs. {cleanPartial.toLocaleString()} · Remaining Udhar: Rs.{' '}
                  {remainingUdhar.toLocaleString()}
                </p>
              )
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        disabled={partialExceedsTotal || isSubmittingBill}
        onClick={onFinalizeBill}
        className="w-full min-h-[48px] khata-btn-primary disabled:opacity-50 active:scale-[0.99] text-white font-bold text-sm rounded-xl flex items-center justify-center gap-2 transition-all shadow-sm"
      >
        <ReceiptText className="w-4 h-4" />
        <span>
          {isSubmittingBill ? 'Saving Bill & Receipt...' : 'Save Bill & Generate Receipt'}
        </span>
      </button>

      {customerPickerOpen && paymentMode === 'Udhar' && (
        <div
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => setCustomerPickerOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="udhar-customer-picker-title"
        >
          <div
            className="w-full sm:max-w-lg khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col max-h-[85dvh] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-[#273545] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3
                  id="udhar-customer-picker-title"
                  className="text-base font-bold text-slate-900 dark:text-slate-100"
                >
                  Select Khata Customer
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Choose a customer to record this Udhar bill
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setCustomerPickerOpen(false);
                    onOpenNewCustomer();
                  }}
                  className="min-h-[36px] px-2.5 py-1 khata-btn-soft text-xs font-semibold rounded-lg inline-flex items-center gap-1 transition-colors"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>New</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCustomerPickerOpen(false)}
                  aria-label="Close customer selector"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#192330]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className={`flex-1 overflow-y-auto p-4 sm:p-5 ${compact ? 'space-y-2.5' : 'space-y-3'}`}>
              <KhataCustomerList
                customers={customers}
                compact={compact}
                selectedCustomerId={selectedCustomerId}
                gridClassName={`grid grid-cols-1 ${compact ? 'gap-2' : 'gap-2.5'}`}
                onSelectCustomer={(customer) => {
                  onCustomerChange(customer.id);
                  setCustomerPickerOpen(false);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
