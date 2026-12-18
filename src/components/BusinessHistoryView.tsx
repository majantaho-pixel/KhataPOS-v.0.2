import React, { useMemo, useRef, useState } from 'react';
import { Receipt, Search, ArrowUpDown, Calendar, X } from 'lucide-react';
import { Bill, Customer } from '../types';
import { formatPaymentModeLabel } from '../utils/ledgerAccounting';

interface BusinessHistoryViewProps {
  bills: Bill[];
  customers: Customer[];
  onOpenReceipt: (bill: Bill) => void;
  compact?: boolean;
}

type DateFilterPreset = 'all' | 'today' | 'yesterday' | '7d' | '30d' | 'custom';
type SortOrder = 'newest' | 'oldest';

function formatExactDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getPaymentStatusBadge(bill: Bill): {
  label: 'Paid' | 'Partial' | 'Udhar';
  cls: string;
} {
  if (
    typeof bill.paidAmount === 'number' &&
    bill.paidAmount > 0 &&
    bill.paidAmount < bill.total
  ) {
    return {
      label: 'Partial',
      cls: 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/35',
    };
  }
  if (bill.paymentMode === 'Udhar') {
    return {
      label: 'Udhar',
      cls: 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/35',
    };
  }
  return {
    label: 'Paid',
    cls: 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/35',
  };
}

export const BusinessHistoryView: React.FC<BusinessHistoryViewProps> = ({
  bills,
  customers,
  onOpenReceipt,
  compact = false,
}) => {
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');
  const [datePreset, setDatePreset] = useState<DateFilterPreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [customerFilter, setCustomerFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const filteredAndSortedBills = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const oneDayMs = 24 * 60 * 60 * 1000;

    const list = bills.filter((b) => {
      if (b.status === 'cancelled') return false;
      const ts = Date.parse(b.date);
      if (Number.isNaN(ts)) return datePreset === 'all';

      if (datePreset === 'today') {
        if (ts < startOfToday) return false;
      } else if (datePreset === 'yesterday') {
        const startYesterday = startOfToday - oneDayMs;
        if (ts < startYesterday || ts >= startOfToday) return false;
      } else if (datePreset === '7d') {
        if (ts < startOfToday - 6 * oneDayMs) return false;
      } else if (datePreset === '30d') {
        if (ts < startOfToday - 29 * oneDayMs) return false;
      } else if (datePreset === 'custom') {
        if (customFrom) {
          const fromTs = new Date(`${customFrom}T00:00:00`).getTime();
          if (!Number.isNaN(fromTs) && ts < fromTs) return false;
        }
        if (customTo) {
          const toTs = new Date(`${customTo}T23:59:59.999`).getTime();
          if (!Number.isNaN(toTs) && ts > toTs) return false;
        }
      }

      if (customerFilter === 'walk-in') {
        if (b.customerId) return false;
      } else if (customerFilter !== 'all') {
        if (b.customerId !== customerFilter && b.customerName !== customerFilter) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const hit =
          b.id.toLowerCase().includes(q) ||
          b.customerName.toLowerCase().includes(q) ||
          b.paymentMode.toLowerCase().includes(q) ||
          formatPaymentModeLabel(b.paymentMode).toLowerCase().includes(q);
        if (!hit) return false;
      }

      return true;
    });

    return [...list].sort((a, b) => {
      const ta = Date.parse(a.date) || 0;
      const tb = Date.parse(b.date) || 0;
      return sortOrder === 'newest' ? tb - ta : ta - tb;
    });
  }, [bills, datePreset, customFrom, customTo, customerFilter, searchQuery, sortOrder]);

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      <div className={`khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3 space-y-2.5' : 'p-4 space-y-3'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              All Business Bills ({filteredAndSortedBills.length}
              {filteredAndSortedBills.length !== bills.length ? ` of ${bills.length}` : ''})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Tap any bill to inspect full itemized receipt and payment details
            </p>
          </div>

          <button
            type="button"
            onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
            className="min-h-[38px] px-3 py-1.5 khata-surface-muted bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] border border-slate-200/70 dark:border-[#273545] text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            <span>{sortOrder === 'newest' ? 'Newest First' : 'Oldest First'}</span>
          </button>
        </div>

        <div className={`grid grid-cols-1 sm:grid-cols-2 ${compact ? 'gap-2' : 'gap-2.5'}`}>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search bill # or customer..."
              className="w-full min-h-[42px] pl-10 pr-10 py-2 text-xs sm:text-sm khata-surface-muted bg-slate-50 dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
            />
            {searchQuery.length > 0 && (
              <button
                type="button"
                aria-label="Clear search"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-[#243242] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <select
            aria-label="Filter bills by customer"
            value={customerFilter}
            onChange={(e) => setCustomerFilter(e.target.value)}
            className="w-full min-h-[42px] px-3 py-2 text-xs sm:text-sm font-medium khata-surface-muted bg-slate-50 dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl khata-focus"
          >
            <option value="all">All Customers</option>
            <option value="walk-in">Walk-in Customers</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(
            [
              { id: 'all', label: 'All Time' },
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: '7d', label: 'Last 7 Days' },
              { id: '30d', label: 'Last 30 Days' },
              { id: 'custom', label: 'Custom Date Range' },
            ] as { id: DateFilterPreset; label: string }[]
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setDatePreset(preset.id)}
              className={`min-h-[36px] px-3 py-1 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                datePreset === preset.id
                  ? 'khata-tab-active'
                  : 'khata-card bg-white dark:bg-[#192330] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#273545] hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {datePreset === 'custom' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3 khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl">
            <div>
              <label htmlFor="hist-date-from" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                From Date
              </label>
              <div className="relative">
                <Calendar className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="hist-date-from"
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-lg khata-focus"
                />
              </div>
            </div>
            <div>
              <label htmlFor="hist-date-to" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                To Date
              </label>
              <div className="relative">
                <Calendar className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="hist-date-to"
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-lg khata-focus"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {filteredAndSortedBills.length === 0 ? (
        <div className="khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          {bills.length === 0
            ? 'No bills recorded yet. Complete a sale in Billing to see history here.'
            : 'No bills match the selected date or customer filter.'}
        </div>
      ) : (
        <div className={`grid grid-cols-1 md:grid-cols-2 ${compact ? 'gap-2' : 'gap-3'}`}>
          {filteredAndSortedBills.map((b, idx) => {
            const status = getPaymentStatusBadge(b);
            return (
              <button
                key={`${b.id}-${b.date}-${idx}`}
                type="button"
                onClick={() => {
                  if (searchQuery) setSearchQuery('');
                  onOpenReceipt(b);
                }}
                className={`w-full text-left khata-card-interactive bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl flex items-center justify-between gap-3 transition-all active:scale-[0.99] ${
                  compact ? 'px-3 py-2.5' : 'p-4'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`${compact ? 'w-8 h-8' : 'w-10 h-10'} rounded-xl khata-surface-muted bg-slate-100 dark:bg-[#192330] text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0`}>
                    <Receipt className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-slate-100 truncate text-sm">
                      {b.id} <span aria-hidden="true">·</span> {b.customerName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                      {formatExactDateTime(b.date)}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 tabular-nums">
                      {b.items.length} {b.items.length === 1 ? 'item' : 'items'} · Mode: {formatPaymentModeLabel(b.paymentMode)}
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0 flex flex-col items-end gap-1">
                  <div className="font-extrabold text-slate-900 dark:text-slate-100 tabular-nums text-sm sm:text-base">
                    Rs. {b.total.toLocaleString()}
                  </div>
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${status.cls}`}
                  >
                    {status.label}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
