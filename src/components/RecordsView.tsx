import React, { useMemo, useState } from 'react';
import { Bill, Customer } from '../types';
import { computeRecordsSummary, type RecordsDateFilter } from '../utils/recordsMetrics';
import { BusinessHistoryView } from './BusinessHistoryView';

interface RecordsViewProps {
  bills: Bill[];
  customers: Customer[];
  onOpenReceipt: (bill: Bill) => void;
  compact?: boolean;
}

const DATE_FILTER_OPTIONS: { id: RecordsDateFilter; label: string; subtitle: string }[] = [
  { id: 'all', label: 'All Time', subtitle: 'All Time' },
  { id: 'today', label: 'Today', subtitle: 'Today' },
  { id: 'yesterday', label: 'Yesterday', subtitle: 'Yesterday' },
  { id: '7d', label: 'Last 7 Days', subtitle: 'Last 7 Days' },
  { id: 'monthly', label: 'Monthly', subtitle: 'Last 30 Days' },
];

export const RecordsView: React.FC<RecordsViewProps> = ({
  bills,
  customers,
  onOpenReceipt,
  compact = false,
}) => {
  const [dateFilter, setDateFilter] = useState<RecordsDateFilter>('all');

  const summary = useMemo(
    () => computeRecordsSummary(bills, customers, dateFilter),
    [bills, customers, dateFilter]
  );

  const rangeLabel = useMemo(
    () => DATE_FILTER_OPTIONS.find((opt) => opt.id === dateFilter)?.subtitle || 'All Time',
    [dateFilter]
  );

  return (
    <div className={compact ? 'space-y-3.5' : 'space-y-5'}>
      {/* Pakistan Standard Time (Asia/Karachi) Date Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {DATE_FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setDateFilter(opt.id)}
              aria-pressed={dateFilter === opt.id}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                dateFilter === opt.id
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white dark:bg-[#131b24] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#273545] hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
          {rangeLabel} (Pakistan Time)
        </span>
      </div>

      {/* Three Summary Cards Only */}
      <div className={`grid grid-cols-1 sm:grid-cols-3 ${compact ? 'gap-2' : 'gap-3'}`}>
        <div className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3' : 'p-4'}`}>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Total Digital Sales</span>
          <div className="text-xl font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
            Rs. {summary.totalDigitalSales.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 tabular-nums">
            {summary.completedBillCount}{' '}
            {summary.completedBillCount === 1 ? 'bill' : 'bills'} ({rangeLabel})
          </div>
        </div>

        <div className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3' : 'p-4'}`}>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Cash / Online Collected</span>
          <div className="text-xl font-extrabold text-slate-900 dark:text-slate-100 tabular-nums mt-1">
            Rs. {summary.cashOnlineCollected.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
            Payments received ({rangeLabel})
          </div>
        </div>

        <div className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3' : 'p-4'}`}>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Total Outstanding Udhar</span>
          <div className="text-xl font-extrabold text-rose-600 dark:text-rose-400 tabular-nums mt-1">
            Rs. {summary.totalOutstandingUdhar.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
            All customer accounts receivable
          </div>
        </div>
      </div>

      <BusinessHistoryView
        bills={bills}
        customers={customers}
        onOpenReceipt={onOpenReceipt}
        compact={compact}
      />
    </div>
  );
};
