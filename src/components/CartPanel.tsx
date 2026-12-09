import React from 'react';
import { Trash2, Plus, Minus, UserPlus, ReceiptText, ShoppingBag } from 'lucide-react';
import { CartItem, Customer, PaymentMode } from '../types';
import { computeCustomerAccounting, formatShareBalanceText } from '../utils/ledgerAccounting';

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
}) => {
  const grandTotal = cart.reduce((sum, item) => sum + item.total, 0);
  const parsedPartial = Number(partialPaidInput || 0);
  const cleanPartial = Number.isFinite(parsedPartial) && parsedPartial > 0 ? Math.round(parsedPartial) : 0;
  const partialExceedsTotal = paymentMode === 'Udhar' && cleanPartial > grandTotal;
  const remainingUdhar = Math.max(0, grandTotal - cleanPartial);

  if (cart.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center">
        <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
          <ShoppingBag className="w-6 h-6" />
        </div>
        <h3 className="text-sm font-bold text-slate-900">Current Bill is Empty</h3>
        <p className="text-xs text-slate-500 mt-1 max-w-[240px] mx-auto">
          Tap any packed item to add 1 unit, or tap a loose item to weigh by KG or Rupees.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col">
      <div className="flex items-center justify-between pb-3 border-b border-slate-100">
        <div>
          <h3 className="text-base font-bold text-slate-900">Current Bill</h3>
          <p className="text-xs text-slate-500 tabular-nums">
            {cart.length} {cart.length === 1 ? 'line item' : 'line items'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClearCart}
          className="min-h-[36px] px-2.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
        >
          Clear
        </button>
      </div>

      <div className="divide-y divide-slate-100 max-h-[280px] overflow-y-auto my-2">
        {cart.map((item) => (
          <div key={item.cartId} className="py-3 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-slate-900 truncate">{item.name}</div>
              <div className="text-xs text-slate-500 tabular-nums">
                {item.qtyLabel} <span aria-hidden="true">×</span> Rs. {item.rate}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {item.type === 'packed' && (
                <div className="flex items-center border border-slate-200 rounded-lg bg-slate-50">
                  <button
                    type="button"
                    onClick={() => onAdjustPackedQty(item.cartId, -1)}
                    aria-label={`Decrease ${item.name} quantity`}
                    className="w-8 h-8 flex items-center justify-center text-slate-600 hover:text-slate-900"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-6 text-center text-xs font-bold tabular-nums">{item.qty}</span>
                  <button
                    type="button"
                    onClick={() => onAdjustPackedQty(item.cartId, 1)}
                    aria-label={`Increase ${item.name} quantity`}
                    className="w-8 h-8 flex items-center justify-center text-slate-600 hover:text-slate-900"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <span className="text-sm font-bold text-slate-900 tabular-nums min-w-[64px] text-right">
                Rs. {item.total.toLocaleString()}
              </span>

              <button
                type="button"
                onClick={() => onRemoveItem(item.cartId)}
                aria-label={`Remove ${item.name}`}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between px-3.5 py-3 bg-slate-50 rounded-xl border border-slate-200/80 mb-4">
        <span className="text-sm font-semibold text-slate-700">Grand Total</span>
        <span className="text-xl font-extrabold text-emerald-700 tabular-nums">
          Rs. {grandTotal.toLocaleString()}
        </span>
      </div>

      <div className="mb-4">
        <span className="block text-xs font-semibold text-slate-600 mb-2">Payment Method</span>
        <div className="grid grid-cols-3 gap-1.5">
          {(['Cash', 'Online', 'Udhar'] as PaymentMode[]).map((mode) => {
            const active = paymentMode === mode;
            const label = mode === 'Online' ? 'JazzCash / Bank' : mode === 'Udhar' ? 'Udhar (Khata)' : 'Cash';
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onPaymentModeChange(mode)}
                className={`min-h-[44px] px-2 py-2 rounded-xl text-xs font-semibold border transition-all whitespace-nowrap truncate ${
                  active
                    ? mode === 'Udhar'
                      ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                      : 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className={`mb-4 p-3 rounded-xl border ${
          paymentMode === 'Udhar'
            ? 'bg-rose-50/60 border-rose-200'
            : 'bg-slate-50 border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <label
            htmlFor="khata-customer-select"
            className={`text-xs font-semibold ${
              paymentMode === 'Udhar' ? 'text-rose-900' : 'text-slate-700'
            }`}
          >
            {paymentMode === 'Udhar' ? 'Select Khata Customer' : 'Customer (Optional · For Khata Receipt)'}
          </label>
          <button
            type="button"
            onClick={onOpenNewCustomer}
            className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 px-2 py-1 rounded-md hover:bg-white transition-colors"
          >
            <UserPlus className="w-3.5 h-3.5" />
            New Customer
          </button>
        </div>

        {customers.length === 0 ? (
          <p className={`text-xs py-1 ${paymentMode === 'Udhar' ? 'text-rose-700' : 'text-slate-500'}`}>
            {paymentMode === 'Udhar'
              ? 'No customers yet — tap New Customer above to add one.'
              : 'Walk-in Customer (add customers anytime to attach receipts to their Khata).'}
          </p>
        ) : (
          <select
            id="khata-customer-select"
            value={selectedCustomerId}
            onChange={(e) => onCustomerChange(e.target.value)}
            className={`w-full min-h-[42px] px-3 py-2 text-sm font-medium bg-white border rounded-xl focus:outline-none focus:ring-2 ${
              paymentMode === 'Udhar'
                ? 'border-rose-200 focus:ring-rose-500'
                : 'border-slate-200 focus:ring-emerald-600'
            }`}
          >
            {paymentMode !== 'Udhar' && <option value="">Walk-in Customer (Cash Sale)</option>}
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
          <div className="mt-2.5 pt-2.5 border-t border-rose-200/70">
            <label
              htmlFor="udhar-partial-paid"
              className="block text-[11px] font-semibold text-rose-900 mb-1"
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
              className="w-full min-h-[40px] px-3 py-1.5 text-sm font-bold tabular-nums bg-white border border-rose-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
            {partialExceedsTotal ? (
              <p className="text-[11px] font-semibold text-rose-700 mt-1">
                Partial payment cannot exceed Rs. {grandTotal.toLocaleString()}.
              </p>
            ) : (
              cleanPartial > 0 && (
                <p className="text-[11px] font-semibold text-slate-700 mt-1 tabular-nums">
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
        className="w-full min-h-[48px] bg-slate-900 hover:bg-slate-800 disabled:opacity-50 active:scale-[0.99] text-white font-bold text-sm rounded-xl flex items-center justify-center gap-2 transition-all shadow-sm"
      >
        <ReceiptText className="w-4 h-4" />
        <span>
          {isSubmittingBill ? 'Saving Bill & Receipt...' : 'Save Bill & Generate Receipt'}
        </span>
      </button>
    </div>
  );
};
