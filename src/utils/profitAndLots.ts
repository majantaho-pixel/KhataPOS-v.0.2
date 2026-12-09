import type {
  Bill,
  BillItemLotAllocation,
  Product,
  ProfitPeriodRecord,
  ProfitPeriodSummarySnapshot,
  StockLot,
} from '../types.ts';
import { roundCurrency, roundWeightKg } from './ledgerAccounting.ts';
import {
  getPakistanDateParts,
  getPakistanDateRangeBounds,
  getPakistanDayStartMs,
  isTimestampInRange,
  parsePakistanDateInputToStartMs,
} from './pakistanTime.ts';
import { isCompletedBill } from './recordsMetrics.ts';

export type ProfitTimeFilter = 'daily' | 'weekly' | 'monthly' | 'all';

function roundQtyForType(qty: number, type: Product['type']): number {
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  return type === 'loose' ? roundWeightKg(qty) : Math.round(qty * 1000) / 1000;
}

/**
 * Ensures backward compatibility for stores created before stockLots existed.
 * Never overwrites existing lots; only creates opening/reconciliation lots if
 * an active product has positive stock lacking lot coverage.
 */
export function reconcileOpeningStockLots(
  products: Product[],
  existingLots?: StockLot[],
  fallbackDateIso: string = new Date().toISOString()
): StockLot[] {
  const activeIds = new Set(products.map((p) => p.id));
  const cleanLots: StockLot[] = [];
  const seenIds = new Set<string>();

  for (const lot of Array.isArray(existingLots) ? existingLots : []) {
    if (!lot || typeof lot !== 'object') continue;
    if (!lot.id || !lot.productId || !activeIds.has(lot.productId)) continue;
    if (seenIds.has(lot.id)) continue;
    seenIds.add(lot.id);

    const initialQty = Number.isFinite(Number(lot.initialQty))
      ? Math.max(0, Number(lot.initialQty))
      : 0;
    const remainingQty = Number.isFinite(Number(lot.remainingQty))
      ? Math.max(0, Number(lot.remainingQty))
      : 0;
    const costPrice = Number.isFinite(Number(lot.costPrice))
      ? Math.max(0, roundCurrency(Number(lot.costPrice)))
      : 0;

    cleanLots.push({
      ...lot,
      receivedAt: typeof lot.receivedAt === 'string' && lot.receivedAt ? lot.receivedAt : fallbackDateIso,
      initialQty,
      remainingQty,
      costPrice,
    });
  }

  for (const product of products) {
    const productLots = cleanLots.filter((l) => l.productId === product.id);
    const totalLotRemaining = productLots.reduce((sum, l) => sum + l.remainingQty, 0);
    const productStock = roundQtyForType(product.stock, product.type);

    if (productLots.length === 0 && productStock > 0) {
      cleanLots.push({
        id: `lot_open_${product.id}`,
        productId: product.id,
        receivedAt: fallbackDateIso,
        initialQty: productStock,
        remainingQty: productStock,
        costPrice: Math.max(0, roundCurrency(product.costPrice)),
        note: 'Opening stock',
      });
    } else if (productStock > totalLotRemaining + 0.0005) {
      const missingDelta = roundQtyForType(productStock - totalLotRemaining, product.type);
      if (missingDelta > 0) {
        cleanLots.push({
          id: `lot_adj_${product.id}_${cleanLots.length + 1}`,
          productId: product.id,
          receivedAt: fallbackDateIso,
          initialQty: missingDelta,
          remainingQty: missingDelta,
          costPrice: Math.max(0, roundCurrency(product.costPrice)),
          note: 'Synced stock batch',
        });
      }
    }
  }

  return cleanLots.sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
}

/**
 * Applies product create/edit/shipment updates to stockLots while strictly
 * preserving remaining costs on older unsold batches.
 */
export function applyProductSaveToLots(params: {
  savedProduct: Product;
  previousProduct?: Product | null;
  existingLots: StockLot[];
  newShipment?: { qty: number; costPrice: number; receivedAt?: string; note?: string } | null;
  activeProfitPeriodId?: string;
  nowIso?: string;
}): StockLot[] {
  const {
    savedProduct,
    previousProduct,
    existingLots,
    newShipment,
    activeProfitPeriodId,
    nowIso = new Date().toISOString(),
  } = params;

  const workingLots = existingLots.map((l) => ({ ...l }));

  if (!previousProduct) {
    const qty = roundQtyForType(savedProduct.stock, savedProduct.type);
    if (qty > 0) {
      workingLots.push({
        id: `lot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        productId: savedProduct.id,
        receivedAt: nowIso,
        initialQty: qty,
        remainingQty: qty,
        costPrice: roundCurrency(savedProduct.costPrice),
        note: 'Initial stock batch',
        profitPeriodId: activeProfitPeriodId,
      });
    }
    return workingLots;
  }

  // If explicit new stock shipment provided, append new batch without touching existing lots
  if (newShipment && newShipment.qty > 0) {
    const qty = roundQtyForType(newShipment.qty, savedProduct.type);
    if (qty > 0) {
      workingLots.push({
        id: `lot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        productId: savedProduct.id,
        receivedAt: newShipment.receivedAt || nowIso,
        initialQty: qty,
        remainingQty: qty,
        costPrice: Math.max(0, roundCurrency(newShipment.costPrice)),
        note: newShipment.note || 'New stock shipment',
        profitPeriodId: activeProfitPeriodId,
      });
    }
    return workingLots;
  }

  // Reconcile manual stock field adjustments in Product Edit modal cleanly
  const currentLotTotal = workingLots
    .filter((l) => l.productId === savedProduct.id && l.remainingQty > 0)
    .reduce((sum, l) => sum + l.remainingQty, 0);
  const targetStock = roundQtyForType(savedProduct.stock, savedProduct.type);

  if (targetStock > currentLotTotal + 0.0005) {
    const added = roundQtyForType(targetStock - currentLotTotal, savedProduct.type);
    if (added > 0) {
      workingLots.push({
        id: `lot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        productId: savedProduct.id,
        receivedAt: nowIso,
        initialQty: added,
        remainingQty: added,
        costPrice: Math.max(0, roundCurrency(savedProduct.costPrice)),
        note: 'Added stock batch',
        profitPeriodId: activeProfitPeriodId,
      });
    }
  } else if (targetStock + 0.0005 < currentLotTotal) {
    let toTrim = roundQtyForType(currentLotTotal - targetStock, savedProduct.type);
    // Deduct excess from newest/active batches first or FIFO to align stock count cleanly
    const productLots = workingLots
      .filter((l) => l.productId === savedProduct.id && l.remainingQty > 0)
      .sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
    for (const lot of productLots) {
      if (toTrim <= 0.0001) break;
      const deduct = Math.min(lot.remainingQty, toTrim);
      lot.remainingQty = roundQtyForType(lot.remainingQty - deduct, savedProduct.type);
      toTrim = roundQtyForType(toTrim - deduct, savedProduct.type);
    }
  }

  return workingLots;
}

/**
 * Allocates FIFO stock lots for a single sale line and updates remaining lot quantities.
 * Never mutates historical bills; returns weighted cost snapshot & profit for the new BillItem.
 */
export function allocateFifoCostForLine(params: {
  workingLots: StockLot[];
  product: Product;
  qty: number;
  lineTotal: number;
}): {
  weightedUnitCost: number;
  totalCost: number;
  profit: number;
  allocations: BillItemLotAllocation[];
} {
  const { workingLots, product, qty, lineTotal } = params;
  const targetQty = roundQtyForType(qty, product.type);
  if (targetQty <= 0) {
    return {
      weightedUnitCost: roundCurrency(product.costPrice),
      totalCost: 0,
      profit: roundCurrency(lineTotal),
      allocations: [],
    };
  }

  const productLots = workingLots
    .filter((l) => l.productId === product.id && l.remainingQty > 0)
    .sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));

  let remainingNeeded = targetQty;
  let totalCost = 0;
  const allocations: BillItemLotAllocation[] = [];

  for (const lot of productLots) {
    if (remainingNeeded <= 0.0001) break;
    const take =
      product.type === 'loose'
        ? roundWeightKg(Math.min(lot.remainingQty, remainingNeeded))
        : Math.min(lot.remainingQty, remainingNeeded);
    if (take <= 0) continue;

    lot.remainingQty = roundQtyForType(lot.remainingQty - take, product.type);
    remainingNeeded = roundQtyForType(remainingNeeded - take, product.type);
    totalCost += take * lot.costPrice;
    allocations.push({
      lotId: lot.id,
      qty: take,
      costPrice: lot.costPrice,
    });
  }

  // Fallback if legacy stock wasn't backed by lots
  if (remainingNeeded > 0.0001) {
    totalCost += remainingNeeded * Math.max(0, roundCurrency(product.costPrice));
  }

  const weightedUnitCost = Math.round((totalCost / targetQty) * 100) / 100;
  const profit = Math.round(lineTotal - totalCost);

  return {
    weightedUnitCost,
    totalCost,
    profit,
    allocations,
  };
}

/**
 * Computes Revenue, Product Cost, Profit, Margin %, and Bill Count from completed bills.
 * Always honors immutable BillItem.costPrice & BillItem.profit snapshots stored at sale time.
 */
export function computeProfitSummaryFromBills(
  bills: Bill[],
  products: Product[]
): ProfitPeriodSummarySnapshot {
  const productById = new Map(products.map((p) => [p.id, p]));
  const productByName = new Map(products.map((p) => [p.name, p]));

  let revenue = 0;
  let cost = 0;
  let profit = 0;
  let billCount = 0;

  for (const b of bills) {
    if (!isCompletedBill(b)) continue;
    billCount += 1;
    for (const item of Array.isArray(b.items) ? b.items : []) {
      const matched =
        (item.productId ? productById.get(item.productId) : undefined) ||
        productByName.get(item.name);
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

      revenue += item.total;
      cost += itemCost;
      profit += itemProfit;
    }
  }

  const marginPct = revenue > 0 ? (profit / revenue) * 100 : 0;
  return {
    billCount,
    revenue: Math.round(revenue),
    cost: Math.round(cost),
    profit: Math.round(profit),
    marginPct,
  };
}

/**
 * Ensures at least one active Profit Period exists without mutating historical periods.
 */
export function ensureProfitPeriods(
  rawPeriods?: ProfitPeriodRecord[],
  bills: Bill[] = [],
  activeProfitPeriodId?: string,
  nowMs: number = Date.now()
): { profitPeriods: ProfitPeriodRecord[]; activeProfitPeriodId: string } {
  const seen = new Set<string>();
  const cleaned: ProfitPeriodRecord[] = [];

  for (const p of Array.isArray(rawPeriods) ? rawPeriods : []) {
    if (!p || typeof p !== 'object' || !p.id || seen.has(p.id)) continue;
    const startTs = Date.parse(p.startAt);
    if (!Number.isFinite(startTs)) continue;
    seen.add(p.id);
    cleaned.push({
      id: p.id,
      name: String(p.name || 'Profit Period').trim() || 'Profit Period',
      startAt: new Date(startTs).toISOString(),
      endAt: p.endAt && Number.isFinite(Date.parse(p.endAt)) ? new Date(Date.parse(p.endAt)).toISOString() : null,
      closedAt: p.closedAt || null,
      ...(p.closedSummary ? { closedSummary: p.closedSummary } : {}),
    });
  }

  cleaned.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));

  if (cleaned.length === 0) {
    let earliestTs = getPakistanDayStartMs(nowMs);
    for (const b of bills) {
      if (!isCompletedBill(b)) continue;
      const ts = Date.parse(b.date);
      if (Number.isFinite(ts) && ts < earliestTs) {
        earliestTs = getPakistanDayStartMs(ts);
      }
    }
    const initial: ProfitPeriodRecord = {
      id: 'period_1',
      name: 'Profit Period 1',
      startAt: new Date(earliestTs).toISOString(),
      endAt: null,
    };
    return {
      profitPeriods: [initial],
      activeProfitPeriodId: initial.id,
    };
  }

  // Ensure non-overlapping invariant: if multiple open periods exist, pick last as active
  const openPeriods = cleaned.filter((p) => p.endAt === null);
  let active =
    (activeProfitPeriodId && cleaned.find((p) => p.id === activeProfitPeriodId && p.endAt === null)) ||
    openPeriods[openPeriods.length - 1];

  if (!active) {
    const last = cleaned[cleaned.length - 1];
    const startMs = last.endAt ? Date.parse(last.endAt) : nowMs;
    active = {
      id: `period_${cleaned.length + 1}`,
      name: `Profit Period ${cleaned.length + 1}`,
      startAt: new Date(startMs).toISOString(),
      endAt: null,
    };
    cleaned.push(active);
  }

  // Force earlier open periods closed right at the next period's startAt to prevent overlaps
  for (let i = 0; i < cleaned.length - 1; i += 1) {
    if (cleaned[i].id !== active.id && cleaned[i].endAt === null) {
      cleaned[i] = {
        ...cleaned[i],
        endAt: cleaned[i + 1].startAt,
        closedAt: cleaned[i].closedAt || cleaned[i + 1].startAt,
      };
    }
  }

  return {
    profitPeriods: cleaned,
    activeProfitPeriodId: active.id,
  };
}

/**
 * Closes the active profit period cleanly and starts a new non-overlapping profit period
 * starting on `startDateStr` (YYYY-MM-DD in Pakistan time).
 */
export function startNewProfitPeriod(params: {
  periods: ProfitPeriodRecord[];
  activeProfitPeriodId?: string;
  bills: Bill[];
  products: Product[];
  startDateStr: string;
  periodName?: string;
  nowMs?: number;
}):
  | { ok: true; profitPeriods: ProfitPeriodRecord[]; activeProfitPeriodId: string }
  | { ok: false; error: string } {
  const nowMs = params.nowMs ?? Date.now();
  const ensured = ensureProfitPeriods(
    params.periods,
    params.bills,
    params.activeProfitPeriodId,
    nowMs
  );
  const periods = ensured.profitPeriods.map((p) => ({ ...p }));
  const activeIdx = periods.findIndex((p) => p.id === ensured.activeProfitPeriodId);
  const active = periods[activeIdx];

  const parsedStartMs = parsePakistanDateInputToStartMs(params.startDateStr);
  if (parsedStartMs === null) {
    return { ok: false, error: 'Please select a valid start date.' };
  }

  const todayKey = getPakistanDateParts(nowMs).dateKey;
  const activeStartMs = Date.parse(active.startAt);
  const activeStartKey = getPakistanDateParts(activeStartMs).dateKey;

  // If user selects today's Pakistan date and current active period started earlier or already has bills today,
  // use the exact current timestamp so earlier bills today remain in the closing period without overlap.
  let cutoverMs =
    params.startDateStr === todayKey ? Math.max(parsedStartMs, nowMs) : parsedStartMs;

  if (cutoverMs <= activeStartMs) {
    if (params.startDateStr === activeStartKey && nowMs > activeStartMs) {
      cutoverMs = nowMs;
    } else {
      return {
        ok: false,
        error: 'New profit period start date must be after the active period start date.',
      };
    }
  }

  // Guard against duplicate period on identical timestamp/day if no bills exist since activeStartMs
  const latestClosedEndMs = periods
    .filter((_, idx) => idx !== activeIdx && periods[idx].endAt !== null)
    .reduce((max, p) => Math.max(max, Date.parse(p.endAt!)), 0);
  if (cutoverMs <= latestClosedEndMs) {
    return {
      ok: false,
      error: 'Start date overlaps an already closed profit period.',
    };
  }

  const cutoverIso = new Date(cutoverMs).toISOString();
  const closingBills = filterBillsForProfitPeriod(params.bills, {
    ...active,
    endAt: cutoverIso,
  });
  const closedSummary = computeProfitSummaryFromBills(closingBills, params.products);

  periods[activeIdx] = {
    ...active,
    endAt: cutoverIso,
    closedAt: new Date(nowMs).toISOString(),
    closedSummary,
  };

  const nextNum = periods.length + 1;
  const cleanName = String(params.periodName || '').trim() || `Profit Period ${nextNum}`;
  const newPeriod: ProfitPeriodRecord = {
    id: `period_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    startAt: cutoverIso,
    endAt: null,
  };
  periods.push(newPeriod);

  return {
    ok: true,
    profitPeriods: periods,
    activeProfitPeriodId: newPeriod.id,
  };
}

/**
 * Strictly partitions bills by half-open interval [startAt, endAt) so a bill
 * can never belong to two periods simultaneously.
 */
export function filterBillsForProfitPeriod(
  bills: Bill[],
  period: Pick<ProfitPeriodRecord, 'startAt' | 'endAt'>
): Bill[] {
  const startMs = Date.parse(period.startAt);
  const endMs = period.endAt ? Date.parse(period.endAt) : null;

  return (Array.isArray(bills) ? bills : []).filter((b) => {
    if (!isCompletedBill(b)) return false;
    const ts = Date.parse(b.date);
    if (!Number.isFinite(ts)) return false;
    if (Number.isFinite(startMs) && ts < startMs) return false;
    if (endMs !== null && Number.isFinite(endMs) && ts >= endMs) return false;
    return true;
  });
}

export function filterBillsByProfitTimeFilter(
  bills: Bill[],
  filter: ProfitTimeFilter,
  nowMs: number = Date.now()
): Bill[] {
  const preset =
    filter === 'daily'
      ? 'today'
      : filter === 'weekly'
        ? '7d'
        : filter === 'monthly'
          ? 'monthly'
          : 'all';
  const bounds = getPakistanDateRangeBounds(preset, nowMs);

  return (Array.isArray(bills) ? bills : []).filter((b) => {
    if (!isCompletedBill(b)) return false;
    if (filter === 'all') return true;
    return isTimestampInRange(b.date, bounds);
  });
}
