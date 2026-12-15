import React, { useMemo, useState } from 'react';
import { Calendar, History, PlusCircle, X } from 'lucide-react';
import { Bill, Product, ProfitPeriodRecord } from '../types';
import { formatWeight } from '../data/defaultData';
import {
  computeProfitSummaryFromBills,
  ensureProfitPeriods,
  filterBillsByProfitTimeFilter,
  filterBillsForProfitPeriod,
  type ProfitTimeFilter,
} from '../utils/profitAndLots';
import {
  formatPakistanShortDate,
  getPakistanDateParts,
} from '../utils/pakistanTime';

interface ProfitAnalysisViewProps {
  products: Product[];
  bills: Bill[];
  profitPeriods?: ProfitPeriodRecord[];
  activeProfitPeriodId?: string;
  onStartNewProfitPeriod?: (
    startDateStr: string,
    periodName?: string
  ) => { ok: boolean; error?: string } | void;
  onNotify?: (msg: string) => void;
  compact?: boolean;
}

interface AggregatedItemStat {
  key: string;
  name: string;
  unitLabel: string;
  qtySold: number;
  isLoose: boolean;
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number;
  billCount: number;
}

export const ProfitAnalysisView: React.FC<ProfitAnalysisViewProps> = ({
  products,
  bills,
  profitPeriods: propPeriods,
  activeProfitPeriodId: propActiveId,
  onStartNewProfitPeriod,
  onNotify,
  compact = false,
}) => {
  const [periodFilter, setPeriodFilter] = useState<ProfitTimeFilter>('monthly');
  const [scopeMode, setScopeMode] = useState<'current' | 'overall'>('current');
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [selectedHistoryPeriod, setSelectedHistoryPeriod] =
    useState<ProfitPeriodRecord | null>(null);

  const [newPeriodDate, setNewPeriodDate] = useState(() => getPakistanDateParts().dateKey);
  const [newPeriodName, setNewPeriodName] = useState('');
  const [periodFormError, setPeriodFormError] = useState('');

  const { profitPeriods, activeProfitPeriodId } = useMemo(
    () => ensureProfitPeriods(propPeriods, bills, propActiveId),
    [propPeriods, bills, propActiveId]
  );

  const activePeriod = useMemo(
    () => profitPeriods.find((p) => p.id === activeProfitPeriodId) || profitPeriods[profitPeriods.length - 1],
    [profitPeriods, activeProfitPeriodId]
  );

  const historicalPeriods = useMemo(
    () =>
      profitPeriods
        .filter((p) => p.id !== activePeriod?.id && p.endAt !== null)
        .slice()
        .sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt)),
    [profitPeriods, activePeriod]
  );

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );
  const productByName = useMemo(
    () => new Map(products.map((p) => [p.name, p])),
    [products]
  );

  const scopedBills = useMemo(() => {
    if (scopeMode === 'overall' || !activePeriod) {
      return bills;
    }
    return filterBillsForProfitPeriod(bills, activePeriod);
  }, [bills, scopeMode, activePeriod]);

  const filteredBills = useMemo(
    () => filterBillsByProfitTimeFilter(scopedBills, periodFilter),
    [scopedBills, periodFilter]
  );

  const summaryStats = useMemo(
    () => computeProfitSummaryFromBills(filteredBills, products),
    [filteredBills, products]
  );

  // Separate breakdown metrics: Current Period Profit vs Historical Periods Profit vs Overall All-Time Profit
  const cycleBreakdown = useMemo(() => {
    const currentBills = activePeriod ? filterBillsForProfitPeriod(bills, activePeriod) : bills;
    const currentOverall = computeProfitSummaryFromBills(currentBills, products);

    let historicalProfit = 0;
    let historicalRevenue = 0;
    let historicalBillsCount = 0;
    for (const hp of historicalPeriods) {
      const hpSummary =
        hp.closedSummary ||
        computeProfitSummaryFromBills(filterBillsForProfitPeriod(bills, hp), products);
      historicalProfit += hpSummary.profit;
      historicalRevenue += hpSummary.revenue;
      historicalBillsCount += hpSummary.billCount;
    }

    const overallAllTime = computeProfitSummaryFromBills(bills, products);

    return {
      currentOverall,
      historicalProfit: Math.round(historicalProfit),
      historicalRevenue: Math.round(historicalRevenue),
      historicalBillsCount,
      overallAllTime,
    };
  }, [bills, products, activePeriod, historicalPeriods]);

  const topMarginItems: AggregatedItemStat[] = useMemo(() => {
    const map = new Map<string, AggregatedItemStat>();

    filteredBills.forEach((b) => {
      b.items.forEach((item) => {
        const matched =
          (item.productId ? productById.get(item.productId) : undefined) ||
          productByName.get(item.name);
        const isLoose = (item.type || matched?.type) === 'loose';
        const qty =
          typeof item.qty === 'number' && item.qty > 0
            ? item.qty
            : item.rate > 0
              ? item.total / item.rate
              : 1;
        const unitCost =
          typeof item.costPrice === 'number'
            ? item.costPrice
            : matched
              ? matched.costPrice
              : Math.round(item.rate * 0.88);
        const itemCost = unitCost * qty;
        const itemProfit =
          typeof item.profit === 'number'
            ? item.profit
            : Math.round(item.total - itemCost);

        const key = item.productId || item.name;
        const existing = map.get(key);
        if (existing) {
          existing.qtySold += qty;
          existing.revenue += item.total;
          existing.cost += itemCost;
          existing.profit += itemProfit;
          existing.billCount += 1;
        } else {
          map.set(key, {
            key,
            name: item.name,
            unitLabel: isLoose ? 'Per KG' : 'Per Item',
            qtySold: qty,
            isLoose,
            revenue: item.total,
            cost: itemCost,
            profit: itemProfit,
            marginPct: 0,
            billCount: 1,
          });
        }
      });
    });

    return Array.from(map.values())
      .map((entry) => ({
        ...entry,
        revenue: Math.round(entry.revenue),
        cost: Math.round(entry.cost),
        profit: Math.round(entry.profit),
        marginPct: entry.revenue > 0 ? (entry.profit / entry.revenue) * 100 : 0,
      }))
      .sort((a, b) => b.marginPct - a.marginPct || b.profit - a.profit);
  }, [filteredBills, productById, productByName]);

  const periodLabel =
    periodFilter === 'daily'
      ? 'Today (PKT)'
      : periodFilter === 'weekly'
        ? 'Last 7 Days'
        : periodFilter === 'monthly'
          ? 'Last 30 Days'
          : scopeMode === 'current'
            ? activePeriod?.name || 'Current Period'
            : 'All Time';

  const handleConfirmNewPeriod = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onStartNewProfitPeriod) return;
    setPeriodFormError('');
    const res = onStartNewProfitPeriod(newPeriodDate, newPeriodName.trim() || undefined);
    if (res && res.ok === false) {
      setPeriodFormError(res.error || 'Unable to start new profit period.');
      return;
    }
    setStartModalOpen(false);
    setNewPeriodName('');
    setPeriodFilter('all');
    setScopeMode('current');
    onNotify?.('New Profit Period started — previous period archived');
  };

  const selectedHistorySummary = useMemo(() => {
    if (!selectedHistoryPeriod) return null;
    const hpBills = filterBillsForProfitPeriod(bills, selectedHistoryPeriod);
    return (
      selectedHistoryPeriod.closedSummary ||
      computeProfitSummaryFromBills(hpBills, products)
    );
  }, [selectedHistoryPeriod, bills, products]);

  return (
    <div className={compact ? 'space-y-3.5' : 'space-y-5'}>
      {/* Profit Cycle Control Bar */}
      <div className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
              {scopeMode === 'current'
                ? 'Active Profit Period'
                : 'Overall Multi-Period View'}
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 mt-0.5">
              {scopeMode === 'current'
                ? activePeriod?.name || 'Profit Period 1'
                : 'All-Time Overall Profit'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {scopeMode === 'current' && activePeriod
                ? `Started ${formatPakistanShortDate(activePeriod.startAt)} · Ongoing`
                : `Combines ${profitPeriods.length} profit ${profitPeriods.length === 1 ? 'period' : 'periods'} from store start`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedHistoryPeriod(historicalPeriods[0] || null);
                setHistoryModalOpen(true);
              }}
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d] text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
            >
              <History className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>Previous Periods ({historicalPeriods.length})</span>
            </button>
            {onStartNewProfitPeriod && (
              <button
                type="button"
                onClick={() => {
                  setPeriodFormError('');
                  setNewPeriodDate(getPakistanDateParts().dateKey);
                  setStartModalOpen(true);
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                <span>Start New Profit Period</span>
              </button>
            )}
          </div>
        </div>

        {/* Scope Toggle + Current vs Historical vs Overall breakdown */}
        <div className="pt-3 border-t border-slate-100 dark:border-[#1e2936] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex p-1 bg-slate-100 dark:bg-[#192330] rounded-xl w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setScopeMode('current')}
              className={`flex-1 sm:flex-initial min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                scopeMode === 'current'
                  ? 'bg-white dark:bg-[#243242] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Current Period
            </button>
            <button
              type="button"
              onClick={() => setScopeMode('overall')}
              className={`flex-1 sm:flex-initial min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                scopeMode === 'overall'
                  ? 'bg-white dark:bg-[#243242] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              All-Time Overall
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums">
            <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35">
              <span className="block text-emerald-700 dark:text-emerald-400 font-medium">Current Period</span>
              <span className="font-bold text-emerald-900 dark:text-emerald-200">
                Rs. {cycleBreakdown.currentOverall.profit.toLocaleString()}
              </span>
            </div>
            <div className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545]">
              <span className="block text-slate-500 dark:text-slate-400 font-medium">Previous Closed</span>
              <span className="font-bold text-slate-800 dark:text-slate-200">
                Rs. {cycleBreakdown.historicalProfit.toLocaleString()}
              </span>
            </div>
            <div className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545]">
              <span className="block text-slate-500 dark:text-slate-400 font-medium">All-Time Total</span>
              <span className="font-bold text-slate-900 dark:text-slate-100">
                Rs. {cycleBreakdown.overallAllTime.profit.toLocaleString()}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Segmented Time Filter (Asia/Karachi rolling windows) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-[#192330] dark:border dark:border-[#273545] rounded-xl w-full sm:w-auto sm:inline-flex overflow-x-auto">
          {(
            [
              { id: 'daily', label: 'Daily' },
              { id: 'weekly', label: 'Weekly' },
              { id: 'monthly', label: 'Monthly' },
              { id: 'all', label: scopeMode === 'current' ? 'Full Period' : 'All Time' },
            ] as { id: ProfitTimeFilter; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPeriodFilter(tab.id)}
              className={`flex-1 sm:flex-initial min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
                periodFilter === tab.id
                  ? 'bg-white dark:bg-[#243242] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {periodFilter === 'monthly' && (
          <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
            Rolling 30-day window (Pakistan Time)
          </span>
        )}
      </div>

      {/* Profit Summary Card */}
      <div className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3.5' : 'p-5'}`}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Net Profit ({periodLabel})
          </span>
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
            {summaryStats.billCount} completed {summaryStats.billCount === 1 ? 'bill' : 'bills'}
          </span>
        </div>

        <div
          className={`text-3xl font-extrabold tabular-nums mt-2 ${
            summaryStats.profit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          Rs. {summaryStats.profit.toLocaleString()}
        </div>

        <div className="mt-4 pt-4 border-t border-slate-100 dark:border-[#1e2936] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <span className="block text-slate-400 dark:text-slate-500">Total Sales</span>
            <span className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              Rs. {summaryStats.revenue.toLocaleString()}
            </span>
          </div>
          <div>
            <span className="block text-slate-400 dark:text-slate-500">Total Product Cost</span>
            <span className="text-sm font-bold text-slate-700 dark:text-slate-300 tabular-nums">
              Rs. {summaryStats.cost.toLocaleString()}
            </span>
          </div>
          <div>
            <span className="block text-slate-400 dark:text-slate-500">Profit Margin</span>
            <span className="text-sm font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {summaryStats.marginPct.toFixed(1)}%
            </span>
          </div>
          <div>
            <span className="block text-slate-400 dark:text-slate-500">Completed Bills</span>
            <span className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              {summaryStats.billCount}
            </span>
          </div>
        </div>
      </div>

      {/* Top-Selling Items by Profit Margin */}
      <div className={`bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl ${compact ? 'p-3.5' : 'p-4 sm:p-5'}`}>
        <div className={compact ? 'mb-2.5' : 'mb-4'}>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            Top-Selling Items by Profit Margin
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Ranked by profit margin percentage for {periodLabel.toLowerCase()} (using sale-time FIFO cost snapshots)
          </p>
        </div>

        {topMarginItems.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No sales recorded in this period yet. Profit analysis updates automatically after your bills.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-[#1e2936]">
            {topMarginItems.map((item, idx) => {
              const isTop = idx < 3;
              return (
                <div
                  key={item.key}
                  className={`${compact ? 'py-2' : 'py-3.5'} flex flex-col sm:flex-row sm:items-center justify-between gap-2`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-extrabold tabular-nums shrink-0 ${
                        isTop ? 'bg-emerald-600 text-white' : 'bg-slate-100 dark:bg-[#192330] text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 dark:text-slate-100 truncate">
                        {item.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                        {item.unitLabel} <span aria-hidden="true">·</span> Qty Sold:{' '}
                        {item.isLoose
                          ? formatWeight(item.qtySold)
                          : `${Number(item.qtySold.toFixed(1))} pcs`}{' '}
                        <span aria-hidden="true">·</span> Sales: Rs. {item.revenue.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-5 pl-10 sm:pl-0 shrink-0 tabular-nums">
                    <div className="text-left sm:text-right">
                      <span className="block text-[11px] text-slate-400 dark:text-slate-500">Profit Earned</span>
                      <span className="text-sm font-extrabold text-emerald-700 dark:text-emerald-400">
                        Rs. {item.profit.toLocaleString()}
                      </span>
                    </div>
                    <div className="text-right min-w-[68px]">
                      <span className="block text-[11px] text-slate-400 dark:text-slate-500">Margin</span>
                      <span
                        className={`text-sm font-extrabold ${
                          isTop ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {item.marginPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Start New Profit Period Modal */}
      {startModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 dark:bg-slate-950/75 backdrop-blur-xs"
          onClick={() => setStartModalOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full sm:max-w-md bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 flex items-center justify-center">
                  <Calendar className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Start New Profit Period</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Closes &amp; archives "{activePeriod?.name || 'Current Period'}"
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStartModalOpen(false)}
                aria-label="Close"
                className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#192330]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Your previous profit period summary and all past sales/costs stay safely archived. Inventory, remaining FIFO batches, and customer Khata ledgers remain untouched.
            </div>

            {periodFormError && (
              <div className="p-3 bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 rounded-xl text-xs font-semibold text-rose-700 dark:text-rose-300">
                {periodFormError}
              </div>
            )}

            <form onSubmit={handleConfirmNewPeriod} className="space-y-3">
              <div>
                <label
                  htmlFor="new-period-date"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Start Date (Pakistan Time)
                </label>
                <input
                  id="new-period-date"
                  type="date"
                  required
                  value={newPeriodDate}
                  onChange={(e) => setNewPeriodDate(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label
                  htmlFor="new-period-name"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Period Label (Optional)
                </label>
                <input
                  id="new-period-name"
                  type="text"
                  value={newPeriodName}
                  onChange={(e) => setNewPeriodName(e.target.value)}
                  placeholder={`e.g. Profit Period ${profitPeriods.length + 1}`}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setStartModalOpen(false)}
                  className="min-h-[44px] px-4 py-2 bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
                >
                  Start Period
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Previous Profit Periods / History Modal */}
      {historyModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 dark:bg-slate-950/75 backdrop-blur-xs"
          onClick={() => setHistoryModalOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full sm:max-w-lg bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl max-h-[90dvh] overflow-y-auto space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Previous Profit Periods
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Archived profit cycles and overall business comparison
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryModalOpen(false)}
                aria-label="Close"
                className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#192330]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {historicalPeriods.length === 0 ? (
              <div className="p-6 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-2xl text-center text-xs text-slate-500 dark:text-slate-400">
                No previous profit periods archived yet. Use "Start New Profit Period" whenever you want to close this cycle and start a fresh one.
              </div>
            ) : (
              <div className="space-y-2.5">
                {historicalPeriods.map((hp) => {
                  const s =
                    hp.closedSummary ||
                    computeProfitSummaryFromBills(
                      filterBillsForProfitPeriod(bills, hp),
                      products
                    );
                  const selected = selectedHistoryPeriod?.id === hp.id;
                  return (
                    <button
                      key={hp.id}
                      type="button"
                      onClick={() => setSelectedHistoryPeriod(hp)}
                      className={`w-full text-left p-3.5 rounded-2xl border transition-all ${
                        selected
                          ? 'bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-400 dark:border-emerald-500/60'
                          : 'bg-white dark:bg-[#192330] border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-sm text-slate-900 dark:text-slate-100">{hp.name}</span>
                        <span
                          className={`text-sm font-extrabold tabular-nums ${
                            s.profit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          Rs. {s.profit.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                        <span>
                          {formatPakistanShortDate(hp.startAt)} &rarr;{' '}
                          {hp.endAt ? formatPakistanShortDate(hp.endAt) : 'Closed'}
                        </span>
                        <span>
                          {s.billCount} bills · Sales Rs. {s.revenue.toLocaleString()} · Margin{' '}
                          {s.marginPct.toFixed(1)}%
                        </span>
                      </div>
                    </button>
                  );
                })}

                {selectedHistoryPeriod && selectedHistorySummary && (
                  <div className="p-3.5 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-2xl space-y-2 text-xs">
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      Snapshot: {selectedHistoryPeriod.name}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                      <div>
                        <span className="block text-slate-400 dark:text-slate-500">Sales</span>
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          Rs. {selectedHistorySummary.revenue.toLocaleString()}
                        </span>
                      </div>
                      <div>
                        <span className="block text-slate-400 dark:text-slate-500">Product Cost</span>
                        <span className="font-bold text-slate-700 dark:text-slate-300">
                          Rs. {selectedHistorySummary.cost.toLocaleString()}
                        </span>
                      </div>
                      <div>
                        <span className="block text-slate-400 dark:text-slate-500">Net Profit</span>
                        <span className="font-bold text-emerald-700 dark:text-emerald-400">
                          Rs. {selectedHistorySummary.profit.toLocaleString()}
                        </span>
                      </div>
                      <div>
                        <span className="block text-slate-400 dark:text-slate-500">Margin</span>
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          {selectedHistorySummary.marginPct.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setHistoryModalOpen(false)}
              className="w-full min-h-[42px] bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white text-xs font-bold rounded-xl"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
