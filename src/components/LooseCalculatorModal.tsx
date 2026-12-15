import React, { useState } from 'react';
import { X, Scale, Banknote } from 'lucide-react';
import { Product } from '../types';
import { formatWeight } from '../data/defaultData';
import { roundCurrency, roundWeightKg } from '../utils/ledgerAccounting';

interface LooseCalculatorModalProps {
  product: Product;
  onClose: () => void;
  onAdd: (qtyKg: number, totalRs: number) => void;
  onNotify: (msg: string) => void;
}

export const LooseCalculatorModal: React.FC<LooseCalculatorModalProps> = ({
  product,
  onClose,
  onAdd,
  onNotify,
}) => {
  const [mode, setMode] = useState<'weight' | 'amount'>('weight');
  const [weightUnit, setWeightUnit] = useState<'kg' | 'g'>('kg');
  const [weightVal, setWeightVal] = useState<string>('1');
  const [amountVal, setAmountVal] = useState<string>('200');

  const rawWeight = Number(weightVal);
  const rawAmount = Number(amountVal);
  const parsedWeight = Number.isFinite(rawWeight) && rawWeight > 0 ? rawWeight : 0;
  const parsedAmount = Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : 0;

  const grams =
    mode === 'weight'
      ? Math.round(weightUnit === 'g' ? parsedWeight : parsedWeight * 1000)
      : product.price > 0
        ? Math.round((parsedAmount / product.price) * 1000)
        : 0;

  const calcKg = roundWeightKg(grams / 1000);
  const calcRs =
    mode === 'weight'
      ? roundCurrency((grams * product.price) / 1000)
      : roundCurrency(parsedAmount);

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!Number.isFinite(calcKg) || !Number.isFinite(calcRs) || calcKg <= 0 || calcRs <= 0) {
      onNotify('Enter a valid positive weight or amount');
      return;
    }
    if (calcKg > roundWeightKg(product.stock)) {
      onNotify(`Only ${formatWeight(product.stock)} available in stock`);
      return;
    }
    onAdd(calcKg, calcRs);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 dark:bg-slate-950/75 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="loose-calc-title"
    >
      <div
        className="w-full sm:max-w-md bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl max-h-[90dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto mb-3 sm:hidden" />

        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h3 id="loose-calc-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {product.name}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              Rate: Rs. {product.price}/kg <span aria-hidden="true">·</span> Stock: {formatWeight(product.stock)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calculator"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d] hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#192330] rounded-xl mb-4">
          <button
            type="button"
            onClick={() => setMode('weight')}
            className={`min-h-[44px] flex items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-all whitespace-nowrap ${
              mode === 'weight'
                ? 'bg-white dark:bg-[#233041] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Scale className="w-4 h-4" />
            <span>By Weight (وزن)</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('amount')}
            className={`min-h-[44px] flex items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-all whitespace-nowrap ${
              mode === 'amount'
                ? 'bg-white dark:bg-[#233041] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Banknote className="w-4 h-4" />
            <span>By Rupees (روپے)</span>
          </button>
        </div>

        <form onSubmit={handleConfirm}>
          {mode === 'weight' ? (
            <>
              <div className="mb-3">
                <div className="flex items-center justify-between mb-2">
                  <label htmlFor="loose-weight-input" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Enter Weight
                  </label>
                  <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#192330] p-0.5 rounded-lg">
                    <button
                      type="button"
                      onClick={() => {
                        setWeightUnit('kg');
                        setWeightVal('1');
                      }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                        weightUnit === 'kg'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      KG
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setWeightUnit('g');
                        setWeightVal('500');
                      }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                        weightUnit === 'g'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Grams
                    </button>
                  </div>
                </div>
                <input
                  id="loose-weight-input"
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={weightVal}
                  onChange={(e) => setWeightVal(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 py-2.5 text-lg font-semibold tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-3 gap-2 mb-4">
                {[
                  { label: '250g', kg: 0.25 },
                  { label: '500g', kg: 0.5 },
                  { label: '750g', kg: 0.75 },
                  { label: '1 kg', kg: 1 },
                  { label: '2 kg', kg: 2 },
                  { label: '5 kg', kg: 5 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setWeightUnit('kg');
                      setWeightVal(String(preset.kg));
                    }}
                    className="min-h-[44px] px-3 py-2 text-sm font-semibold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl hover:bg-emerald-50 dark:hover:bg-emerald-500/15 hover:border-emerald-300 dark:hover:border-emerald-500/40 hover:text-emerald-800 dark:hover:text-emerald-300 active:scale-[0.98] transition-all tabular-nums"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="mb-3">
                <label htmlFor="loose-amount-input" className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                  Customer Amount (Rs.)
                </label>
                <input
                  id="loose-amount-input"
                  type="number"
                  inputMode="numeric"
                  value={amountVal}
                  onChange={(e) => setAmountVal(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 py-2.5 text-lg font-semibold tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-3 gap-2 mb-4">
                {[50, 100, 200, 500, 1000, 2000].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmountVal(String(amt))}
                    className="min-h-[44px] px-3 py-2 text-sm font-semibold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl hover:bg-emerald-50 dark:hover:bg-emerald-500/15 hover:border-emerald-300 dark:hover:border-emerald-500/40 hover:text-emerald-800 dark:hover:text-emerald-300 active:scale-[0.98] transition-all tabular-nums"
                  >
                    Rs. {amt}
                  </button>
                ))}
              </div>
            </>
          )}

          <div className="flex items-center justify-between px-4 py-3.5 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 rounded-xl mb-4">
            <div>
              <span className="block text-xs text-emerald-800/80 dark:text-emerald-300/85 font-medium">Calculated Weight</span>
              <span className="text-base font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatWeight(calcKg)}
              </span>
            </div>
            <div className="text-right">
              <span className="block text-xs text-emerald-800/80 dark:text-emerald-300/85 font-medium">Total Price</span>
              <span className="text-xl font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                Rs. {calcRs.toLocaleString()}
              </span>
            </div>
          </div>

          <button
            type="submit"
            className="w-full min-h-[48px] bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold text-sm rounded-xl transition-all shadow-sm"
          >
            Add to Bill
          </button>
        </form>
      </div>
    </div>
  );
};
