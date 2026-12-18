import React, { useMemo, useRef, useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import type { Customer } from '../types';
import { formatDate } from '../data/defaultData';
import {
  computeCustomerAccounting,
  formatPlainRupees,
  getCustomerLatestTransactionInfo,
  sortCustomersByLatestTransaction,
} from '../utils/ledgerAccounting';

interface KhataCustomerListProps {
  customers: Customer[];
  compact?: boolean;
  onSelectCustomer: (customer: Customer) => void;
  /** Optional controlled search query */
  search?: string;
  onSearchChange?: (value: string) => void;
  /** Optional grid column override for modal/popup contexts */
  gridClassName?: string;
  selectedCustomerId?: string;
}

const khataListBalanceToneClass = (status: 'CREDIT' | 'DEBIT' | 'ZERO') => {
  if (status === 'CREDIT') return 'text-[#43B879]';
  if (status === 'DEBIT') return 'text-[#D94350]';
  return 'text-slate-600 dark:text-slate-300';
};

export const KhataCustomerList: React.FC<KhataCustomerListProps> = ({
  customers,
  compact = false,
  onSelectCustomer,
  search: controlledSearch,
  onSearchChange,
  gridClassName,
  selectedCustomerId,
}) => {
  const [internalSearch, setInternalSearch] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const search = controlledSearch !== undefined ? controlledSearch : internalSearch;
  const setSearch = onSearchChange ?? setInternalSearch;

  const filtered = useMemo(
    () =>
      sortCustomersByLatestTransaction(
        customers.filter(
          (c) =>
            c.name.toLowerCase().includes(search.toLowerCase()) ||
            c.phone.includes(search)
        )
      ),
    [customers, search]
  );

  return (
    <>
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={searchInputRef}
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search customer name or phone..."
          className={`w-full pl-10 pr-10 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 khata-focus ${
            compact ? 'min-h-[40px] py-2' : 'min-h-[44px] py-2.5'
          }`}
        />
        {search.length > 0 && (
          <button
            type="button"
            aria-label="Clear search"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setSearch('');
              searchInputRef.current?.focus();
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#243242] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="khata-card bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          No customers matched "{search}".
        </div>
      ) : (
        <div
          className={
            gridClassName ||
            `grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 ${compact ? 'gap-2' : 'gap-3'}`
          }
        >
          {filtered.map((c) => {
            const acc = computeCustomerAccounting(c);
            const { latestDateIso } = getCustomerLatestTransactionInfo(c);
            const isSelected = Boolean(selectedCustomerId && selectedCustomerId === c.id);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCustomer(c)}
                className={`w-full text-left khata-card-interactive bg-white dark:bg-[#131b24] border rounded-2xl flex items-center justify-between gap-3 transition-all active:scale-[0.99] ${
                  isSelected
                    ? 'border-[var(--khata-accent)] ring-1 ring-[var(--khata-accent)]'
                    : 'border-slate-200 dark:border-[#273545]'
                } ${compact ? 'px-3 py-2.5' : 'p-4'}`}
              >
                <div className="min-w-0">
                  <div className="font-bold text-slate-900 dark:text-slate-100 truncate">{c.name}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
                    {c.phone ? c.phone : 'No phone added'} <span aria-hidden="true">·</span> {c.ledger.length} entries
                  </div>
                  <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 tabular-nums truncate">
                    {latestDateIso
                      ? `Last tx: ${formatDate(latestDateIso) || latestDateIso.slice(0, 16)}`
                      : 'No transactions yet'}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right">
                    <div className={`text-lg font-extrabold tabular-nums ${khataListBalanceToneClass(acc.status)}`}>
                      {formatPlainRupees(acc.netBalance)}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
};
