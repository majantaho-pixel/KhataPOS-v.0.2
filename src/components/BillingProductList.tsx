import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { ArrowRight, ArrowUpDown, GripVertical, Package, Search, X } from 'lucide-react';
import type { Bill, CustomProductOrder, PosSortMode, Product, ProductType } from '../types';
import { formatWeight } from '../data/defaultData';
import {
  moveProductIdInOrder,
  normalizeCustomProductOrder,
  sortPosProducts,
} from '../utils/recordsMetrics';
import {
  buildOrderedGridSlots,
  computeEdgeAutoScrollDelta,
  findNearestScrollContainer,
  getScrollContainerViewportBounds,
  resolveStableGridTargetIndex,
  type GridSlotRect,
} from '../utils/dragSortHelpers';

interface BillingProductListProps {
  products: Product[];
  bills: Bill[];
  sortMode: PosSortMode;
  customProductOrder?: CustomProductOrder;
  onChangeSortMode: (mode: PosSortMode) => void;
  onReorderCustomOrder: (nextOrder: CustomProductOrder) => void;
  onSelectProduct: (product: Product) => void;
  /** Map of productId -> count currently added to the active bill/invoice */
  addedCounts: Record<string, number>;
  search: string;
  onSearchChange: (value: string) => void;
  filter: 'all' | 'loose' | 'packed';
  onFilterChange: (value: 'all' | 'loose' | 'packed') => void;
  compact?: boolean;
  headerExtraAction?: React.ReactNode;
  onOpenStock?: () => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}

interface FloatingDragState {
  product: Product;
  width: number;
  height: number;
  startX: number;
  startY: number;
  phase: 'lifting' | 'dragging' | 'dropping';
  dropTargetX?: number;
  dropTargetY?: number;
}

const LONG_PRESS_DELAY_MS = 380;
const LONG_PRESS_MOVE_CANCEL_PX = 8;
const DROP_ANIMATION_MS = 200;
const AUTO_SCROLL_THRESHOLD_PX = 88;
const AUTO_SCROLL_MAX_SPEED_PX = 18;

const SIBLING_LAYOUT_SPRING = {
  type: 'spring' as const,
  stiffness: 460,
  damping: 36,
  mass: 0.65,
};

export const BillingProductList: React.FC<BillingProductListProps> = ({
  products,
  bills,
  sortMode,
  customProductOrder,
  onChangeSortMode,
  onReorderCustomOrder,
  onSelectProduct,
  addedCounts,
  search,
  onSearchChange,
  filter,
  onFilterChange,
  compact = false,
  headerExtraAction,
  onOpenStock,
  searchInputRef,
}) => {
  const internalSearchRef = useRef<HTMLInputElement | null>(null);
  const resolvedSearchRef = searchInputRef ?? internalSearchRef;
  const gridRef = useRef<HTMLDivElement | null>(null);
  const floatingRef = useRef<HTMLDivElement | null>(null);

  const cleanCustomOrder = useMemo(
    () => normalizeCustomProductOrder(customProductOrder),
    [customProductOrder]
  );

  // Local live order while dragging/settling so siblings smoothly slide out of the way in real time
  const [liveCustomOrder, setLiveCustomOrder] = useState<CustomProductOrder | null>(null);
  const effectiveCustomOrder = liveCustomOrder ?? cleanCustomOrder;

  const sortedProducts = useMemo(
    () => sortPosProducts(products, bills, sortMode, effectiveCustomOrder),
    [products, bills, sortMode, effectiveCustomOrder]
  );

  const filteredProducts = useMemo(() => {
    const q = search.toLowerCase();
    return sortedProducts.filter((p) => {
      const matchFilter = filter === 'all' || p.type === filter;
      const matchSearch = p.name.toLowerCase().includes(q);
      return matchFilter && matchSearch;
    });
  }, [sortedProducts, filter, search]);

  // Separate full ordered IDs per category so reordering never loses filtered/hidden items
  const currentGroupIds = useMemo(
    () => ({
      loose: sortedProducts.filter((p) => p.type === 'loose').map((p) => p.id),
      packed: sortedProducts.filter((p) => p.type === 'packed').map((p) => p.id),
    }),
    [sortedProducts]
  );

  // Drag-and-drop state (active ONLY when sortMode === 'custom')
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [draggingType, setDraggingType] = useState<ProductType | null>(null);
  const [floatingDrag, setFloatingDrag] = useState<FloatingDragState | null>(null);

  const longPressTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);

  const pendingDragRef = useRef<{
    product: Product;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    cardEl: HTMLElement;
  } | null>(null);

  const activeDragRef = useRef<{
    id: string;
    type: ProductType;
    pointerId: number;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
    lastClientX: number;
    lastClientY: number;
    scrollContainer: HTMLElement | Window;
    isModalContainer: boolean;
    /** Frozen untransformed CSS Grid slots for the dragged category (reading order). */
    slots: GridSlotRect[];
    /** Current visible ordered IDs for the dragged category, aligned 1:1 with `slots`. */
    visibleIds: string[];
    didReorder: boolean;
    prevUserSelect: string;
    prevWebkitUserSelect: string;
  } | null>(null);

  const suppressClickRef = useRef(false);
  const currentGroupIdsRef = useRef(currentGroupIds);
  const filteredProductsRef = useRef(filteredProducts);
  const cleanCustomOrderRef = useRef(cleanCustomOrder);
  const liveCustomOrderRef = useRef<CustomProductOrder | null>(null);
  const onReorderCustomOrderRef = useRef(onReorderCustomOrder);

  currentGroupIdsRef.current = currentGroupIds;
  filteredProductsRef.current = filteredProducts;
  cleanCustomOrderRef.current = cleanCustomOrder;
  onReorderCustomOrderRef.current = onReorderCustomOrder;

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const clearSettleTimer = () => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const stopAutoScrollLoop = () => {
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  };

  const restoreBodySelection = (prevUserSelect?: string, prevWebkitUserSelect?: string) => {
    if (typeof document === 'undefined') return;
    document.body.style.userSelect = prevUserSelect ?? '';
    (document.body.style as unknown as { webkitUserSelect?: string }).webkitUserSelect =
      prevWebkitUserSelect ?? '';
  };

  const updateFloatingPosition = (clientX: number, clientY: number) => {
    const active = activeDragRef.current;
    const el = floatingRef.current;
    if (!active || !el) return;
    const x = clientX - active.offsetX;
    const y = clientY - active.offsetY;
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  };

  const resetAllDragState = () => {
    clearLongPressTimer();
    clearSettleTimer();
    stopAutoScrollLoop();
    if (activeDragRef.current) {
      restoreBodySelection(
        activeDragRef.current.prevUserSelect,
        activeDragRef.current.prevWebkitUserSelect
      );
    }
    pendingDragRef.current = null;
    activeDragRef.current = null;
    liveCustomOrderRef.current = null;
    setDraggingId(null);
    setDraggingType(null);
    setFloatingDrag(null);
    setLiveCustomOrder(null);
  };

  const performLiveReorderAtPointer = (clientX: number, clientY: number) => {
    const active = activeDragRef.current;
    const gridEl = gridRef.current;
    if (!active || !gridEl || active.slots.length <= 1) return;

    const currentVisibleIndex = active.visibleIds.indexOf(active.id);
    if (currentVisibleIndex === -1) return;

    // `gridEl` itself has no transform, so `gridRect` always gives exact scroll-adjusted coordinates.
    const gridRect = gridEl.getBoundingClientRect();
    const localX = clientX - gridRect.left;
    const localY = clientY - gridRect.top;

    const targetVisibleIndex = resolveStableGridTargetIndex(
      localX,
      localY,
      currentVisibleIndex,
      active.slots
    );

    if (targetVisibleIndex === currentVisibleIndex) return;

    const targetProductId = active.visibleIds[targetVisibleIndex];
    if (!targetProductId || targetProductId === active.id) return;

    // Reorder the full category ID list so filtered/hidden items stay intact
    const activeOrder = liveCustomOrderRef.current ?? {
      loose: [...currentGroupIdsRef.current.loose],
      packed: [...currentGroupIdsRef.current.packed],
    };
    const groupIds = activeOrder[active.type];
    const reorderedGroup = moveProductIdInOrder(groupIds, active.id, targetProductId);
    if (reorderedGroup === groupIds) return;

    // Update visibleIds in lockstep with liveCustomOrder so slot[i] stays 1:1 with visibleIds[i]
    active.visibleIds = moveProductIdInOrder(active.visibleIds, active.id, targetProductId);

    const nextOrder: CustomProductOrder = {
      loose: active.type === 'loose' ? reorderedGroup : activeOrder.loose,
      packed: active.type === 'packed' ? reorderedGroup : activeOrder.packed,
    };

    active.didReorder = true;
    liveCustomOrderRef.current = nextOrder;
    setLiveCustomOrder(nextOrder);
  };

  const startAutoScrollLoop = () => {
    stopAutoScrollLoop();
    const step = () => {
      const active = activeDragRef.current;
      if (!active) {
        autoScrollRafRef.current = null;
        return;
      }

      const bounds = getScrollContainerViewportBounds(
        active.scrollContainer,
        active.isModalContainer
      );
      const delta = computeEdgeAutoScrollDelta(
        active.lastClientY,
        bounds.top,
        bounds.bottom,
        AUTO_SCROLL_THRESHOLD_PX,
        AUTO_SCROLL_MAX_SPEED_PX
      );

      if (delta !== 0) {
        if (active.scrollContainer === window) {
          const beforeY = window.scrollY;
          const maxScroll = Math.max(
            0,
            document.documentElement.scrollHeight - window.innerHeight
          );
          const nextY = Math.max(0, Math.min(maxScroll, beforeY + delta));
          if (nextY !== beforeY) {
            window.scrollTo(0, nextY);
            performLiveReorderAtPointer(active.lastClientX, active.lastClientY);
          }
        } else {
          const container = active.scrollContainer as HTMLElement;
          const beforeTop = container.scrollTop;
          const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
          const nextTop = Math.max(0, Math.min(maxScroll, beforeTop + delta));
          if (nextTop !== beforeTop) {
            container.scrollTop = nextTop;
            performLiveReorderAtPointer(active.lastClientX, active.lastClientY);
          }
        }
      }

      autoScrollRafRef.current = window.requestAnimationFrame(step);
    };

    autoScrollRafRef.current = window.requestAnimationFrame(step);
  };

  useEffect(() => {
    if (sortMode !== 'custom') {
      resetAllDragState();
    }
  }, [sortMode]);

  // Also ensure floating card immediately starts at exact finger position when mounted
  useEffect(() => {
    if (floatingDrag?.phase === 'lifting') {
      const active = activeDragRef.current;
      if (active && floatingRef.current) {
        floatingRef.current.style.transform = `translate3d(${active.lastClientX - active.offsetX}px, ${active.lastClientY - active.offsetY}px, 0)`;
      }
      const rafId = window.requestAnimationFrame(() => {
        setFloatingDrag((prev) =>
          prev && prev.phase === 'lifting' ? { ...prev, phase: 'dragging' } : prev
        );
      });
      return () => window.cancelAnimationFrame(rafId);
    }
    return undefined;
  }, [floatingDrag?.phase]);

  useEffect(() => {
    const handleWindowPointerMove = (e: PointerEvent) => {
      const pending = pendingDragRef.current;
      if (pending && !activeDragRef.current && e.pointerId === pending.pointerId) {
        const dx = Math.abs(e.clientX - pending.startClientX);
        const dy = Math.abs(e.clientY - pending.startClientY);
        if (dx > LONG_PRESS_MOVE_CANCEL_PX || dy > LONG_PRESS_MOVE_CANCEL_PX) {
          clearLongPressTimer();
          pendingDragRef.current = null;
        }
        return;
      }

      const active = activeDragRef.current;
      if (!active || e.pointerId !== active.pointerId) return;

      active.lastClientX = e.clientX;
      active.lastClientY = e.clientY;
      updateFloatingPosition(e.clientX, e.clientY);
      performLiveReorderAtPointer(e.clientX, e.clientY);
    };

    const handleWindowTouchMove = (e: TouchEvent) => {
      if (activeDragRef.current) {
        e.preventDefault();
      }
    };

    const finishDrag = (pointerId: number, shouldCommit: boolean) => {
      const pending = pendingDragRef.current;
      if (pending && pending.pointerId === pointerId) {
        clearLongPressTimer();
        pendingDragRef.current = null;
      }

      const active = activeDragRef.current;
      if (!active || active.pointerId !== pointerId) return;

      stopAutoScrollLoop();
      restoreBodySelection(active.prevUserSelect, active.prevWebkitUserSelect);

      const finalOrder = liveCustomOrderRef.current;
      const didReorder = active.didReorder && Boolean(finalOrder);

      // Compute exact untransformed landing slot coordinates BEFORE clearing activeDragRef so card glides into place
      const gridEl = gridRef.current;
      const gridRect = gridEl?.getBoundingClientRect();
      const finalVisibleIndex = active.visibleIds.indexOf(active.id);
      const snapshotSlot =
        finalVisibleIndex >= 0 ? active.slots[finalVisibleIndex] : undefined;
      const slotEl = gridEl?.querySelector<HTMLElement>(
        `[data-product-slot-id="${active.id}"]`
      );
      const landingRect =
        gridRect && slotEl
          ? {
              left: gridRect.left + slotEl.offsetLeft,
              top: gridRect.top + slotEl.offsetTop,
            }
          : gridRect && snapshotSlot
            ? {
                left: gridRect.left + snapshotSlot.left,
                top: gridRect.top + snapshotSlot.top,
              }
            : slotEl?.getBoundingClientRect();

      if (shouldCommit && didReorder && finalOrder) {
        onReorderCustomOrderRef.current({
          loose: active.type === 'loose' ? finalOrder.loose : cleanCustomOrderRef.current.loose,
          packed: active.type === 'packed' ? finalOrder.packed : cleanCustomOrderRef.current.packed,
        });
      }

      activeDragRef.current = null;
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 180);

      if (shouldCommit && landingRect) {
        setFloatingDrag((prev) =>
          prev
            ? {
                ...prev,
                phase: 'dropping',
                dropTargetX: landingRect.left,
                dropTargetY: landingRect.top,
              }
            : null
        );
        clearSettleTimer();
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          setDraggingId(null);
          setDraggingType(null);
          setFloatingDrag(null);
          liveCustomOrderRef.current = null;
          setLiveCustomOrder(null);
        }, DROP_ANIMATION_MS + 16);
      } else {
        setDraggingId(null);
        setDraggingType(null);
        setFloatingDrag(null);
        liveCustomOrderRef.current = null;
        setLiveCustomOrder(null);
      }
    };

    const handleWindowPointerUp = (e: PointerEvent) => finishDrag(e.pointerId, true);
    const handleWindowPointerCancel = (e: PointerEvent) => finishDrag(e.pointerId, false);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeDragRef.current) {
        finishDrag(activeDragRef.current.pointerId, false);
      }
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    window.addEventListener('touchmove', handleWindowTouchMove, { passive: false });
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      clearLongPressTimer();
      clearSettleTimer();
      stopAutoScrollLoop();
      if (activeDragRef.current) {
        restoreBodySelection(
          activeDragRef.current.prevUserSelect,
          activeDragRef.current.prevWebkitUserSelect
        );
      }
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerCancel);
      window.removeEventListener('touchmove', handleWindowTouchMove);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleCardPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    product: Product
  ) => {
    if (sortMode !== 'custom') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (activeDragRef.current) return;

    // Cancel any previous drop settle immediately if user starts another drag quickly
    clearSettleTimer();
    clearLongPressTimer();

    const cardEl = e.currentTarget;
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const pointerId = e.pointerId;

    pendingDragRef.current = {
      product,
      pointerId,
      startClientX,
      startClientY,
      cardEl,
    };

    longPressTimerRef.current = window.setTimeout(() => {
      const pending = pendingDragRef.current;
      if (!pending || pending.product.id !== product.id) return;
      pendingDragRef.current = null;

      const rect = pending.cardEl.getBoundingClientRect();
      const scrollContainer = findNearestScrollContainer(gridRef.current);
      const isModalContainer = Boolean(
        scrollContainer !== window &&
          (scrollContainer as HTMLElement).closest('[role="dialog"]')
      );

      // Snapshot untransformed CSS Grid slot positions for the dragged category ONCE on lift.
      // Using offsetLeft/offsetTop relative to the `relative` grid eliminates animation feedback loops.
      const gridEl = gridRef.current;
      const visibleCategoryIds = filteredProductsRef.current
        .filter((item) => item.type === product.type)
        .map((item) => item.id);
      const rawSlotRects: Array<{ left: number; right: number; top: number; bottom: number }> = [];
      if (gridEl) {
        const slotNodes = gridEl.querySelectorAll<HTMLElement>(
          `[data-product-slot-type="${product.type}"]`
        );
        slotNodes.forEach((node) => {
          rawSlotRects.push({
            left: node.offsetLeft,
            right: node.offsetLeft + node.offsetWidth,
            top: node.offsetTop,
            bottom: node.offsetTop + node.offsetHeight,
          });
        });
      }
      const frozenSlots = buildOrderedGridSlots(rawSlotRects);

      // Seed live order with full ordered IDs so unlisted/new products drag cleanly
      const seededOrder: CustomProductOrder = {
        loose: [...currentGroupIdsRef.current.loose],
        packed: [...currentGroupIdsRef.current.packed],
      };
      liveCustomOrderRef.current = seededOrder;
      setLiveCustomOrder(seededOrder);

      const prevUserSelect = document.body.style.userSelect;
      const prevWebkitUserSelect =
        (document.body.style as unknown as { webkitUserSelect?: string }).webkitUserSelect || '';
      document.body.style.userSelect = 'none';
      (document.body.style as unknown as { webkitUserSelect?: string }).webkitUserSelect = 'none';

      activeDragRef.current = {
        id: product.id,
        type: product.type,
        pointerId,
        offsetX: startClientX - rect.left,
        offsetY: startClientY - rect.top,
        width: rect.width,
        height: rect.height,
        lastClientX: startClientX,
        lastClientY: startClientY,
        scrollContainer,
        isModalContainer,
        slots: frozenSlots,
        visibleIds: visibleCategoryIds,
        didReorder: false,
        prevUserSelect,
        prevWebkitUserSelect,
      };

      suppressClickRef.current = true;
      setDraggingId(product.id);
      setDraggingType(product.type);
      setFloatingDrag({
        product,
        width: rect.width,
        height: rect.height,
        startX: rect.left,
        startY: rect.top,
        phase: 'lifting',
      });

      startAutoScrollLoop();

      try {
        navigator.vibrate?.(18);
      } catch {
        // Haptic feedback optional
      }
    }, LONG_PRESS_DELAY_MS);
  };

  const handleCardClick = (product: Product) => {
    if (suppressClickRef.current || activeDragRef.current) {
      return;
    }
    onSelectProduct(product);
  };

  const renderCardInner = (p: Product) => {
    const isLoose = p.type === 'loose';
    const isLow = p.stock <= p.lowLimit;
    const inCartCount = addedCounts[p.id] || 0;

    return (
      <>
        <div>
          <div className="flex items-center justify-between gap-2 text-[11px] font-semibold mb-1">
            <span
              className={`px-2 py-0.5 rounded-md ${
                isLoose
                  ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
              }`}
            >
              {isLoose ? 'Loose / KG' : 'Packed'}
            </span>
            <span className="flex items-center gap-1 shrink-0">
              {inCartCount > 0 && (
                <span className="text-red-600 dark:text-red-400 font-bold tabular-nums">
                  {isLoose ? `${inCartCount}× in bill` : `${inCartCount} in bill`}
                </span>
              )}
              {sortMode === 'custom' && (
                <GripVertical
                  className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500"
                  aria-hidden="true"
                />
              )}
            </span>
          </div>
          <div className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-snug">
            {p.name}
          </div>
        </div>

        <div>
          <div className="text-base font-extrabold khata-text-accent tabular-nums">
            Rs. {p.price}
            {isLoose ? '/kg' : ''}
          </div>
          <div
            className={`text-[11px] mt-0.5 tabular-nums ${
              isLow ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            Stock: {isLoose ? formatWeight(p.stock) : `${p.stock} pcs`}
            {isLow ? ' · Low' : ''}
          </div>
        </div>
      </>
    );
  };

  return (
    <div className={compact ? 'space-y-2.5' : 'space-y-4'}>
      {/* 1. Search bar */}
      <div className="relative w-full">
        <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={resolvedSearchRef}
          type="text"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search items (Chini, Atta, Oil...)"
          className={`w-full pl-10 pr-10 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 khata-focus shadow-2xs ${
            compact ? 'min-h-[40px] py-2' : 'min-h-[44px] py-2.5'
          }`}
        />
        {search.length > 0 && (
          <button
            type="button"
            aria-label="Clear search"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onSearchChange('');
              resolvedSearchRef.current?.focus();
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#243242] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* 2. Sorting bar */}
      {products.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-xl">
            <span className="px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <ArrowUpDown className="w-3 h-3" />
              <span>Sort:</span>
            </span>
            <button
              type="button"
              onClick={() => onChangeSortMode('best_selling')}
              aria-pressed={sortMode === 'best_selling'}
              className={`min-h-[30px] px-2.5 py-1 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
                sortMode === 'best_selling'
                  ? 'khata-tab-active'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#192330]'
              }`}
            >
              Best Selling
            </button>
            <button
              type="button"
              onClick={() => onChangeSortMode('alphabetical')}
              aria-pressed={sortMode === 'alphabetical'}
              className={`min-h-[30px] px-2.5 py-1 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
                sortMode === 'alphabetical'
                  ? 'khata-tab-active'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#192330]'
              }`}
            >
              A–Z
            </button>
            <button
              type="button"
              onClick={() => onChangeSortMode('custom')}
              aria-pressed={sortMode === 'custom'}
              className={`min-h-[30px] px-2.5 py-1 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
                sortMode === 'custom'
                  ? 'khata-tab-active'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#192330]'
              }`}
            >
              Custom
            </button>
          </div>
        </div>
      )}

      {/* 3. Product category bar */}
      <div className="flex flex-wrap items-center gap-1 p-1 khata-surface-muted border rounded-xl w-fit max-w-full">
        {(
          [
            { id: 'all', label: `All (${products.length})` },
            { id: 'loose', label: 'Loose / Khula' },
            { id: 'packed', label: 'Packed' },
          ] as { id: 'all' | 'loose' | 'packed'; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onFilterChange(tab.id)}
            className={`min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
              filter === tab.id
                ? 'khata-tab-active'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 4. Existing Rate List PDF button */}
      {products.length > 0 && headerExtraAction && (
        <div className="flex items-center justify-start">
          {headerExtraAction}
        </div>
      )}

      {products.length === 0 ? (
        <div className="khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 sm:p-10 text-center">
          <div className="w-12 h-12 rounded-2xl khata-badge-accent border flex items-center justify-center mx-auto mb-3">
            <Package className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Your Store is Ready</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-xs mx-auto">
            Add your own products in Stock (Per KG or Per Item) to start billing customers immediately.
          </p>
          {onOpenStock && (
            <button
              type="button"
              onClick={onOpenStock}
              className="mt-4 min-h-[44px] px-5 py-2.5 khata-btn-primary text-white text-sm font-semibold rounded-xl inline-flex items-center gap-2 transition-all"
            >
              <span>Add Products in Stock</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="khata-card dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          No items found matching "{search}".
        </div>
      ) : (
        <div
          ref={gridRef}
          className={`relative grid grid-cols-2 sm:grid-cols-3 ${compact ? 'gap-2' : 'gap-3'} ${
            draggingId ? 'touch-none' : ''
          }`}
        >
          {filteredProducts.map((p) => {
            const isDragging = draggingId === p.id;
            const isDimmedOtherCategory =
              draggingId !== null && draggingType !== null && draggingType !== p.type;

            const cardClassName = `w-full h-full text-left khata-card-interactive dark:bg-[#131b24] border rounded-2xl flex flex-col justify-between select-none ${
              isDragging
                ? 'border-dashed border-[var(--khata-accent)] opacity-25 shadow-none'
                : 'border-slate-200 dark:border-[#273545] active:scale-[0.98]'
            } ${isDimmedOtherCategory ? 'opacity-50' : ''} ${
              compact ? 'px-3 py-2.5 gap-1.5' : 'p-3.5 sm:p-4 gap-3'
            } ${sortMode === 'custom' ? (draggingId ? 'touch-none cursor-grabbing' : 'touch-pan-y') : ''}`;

            if (sortMode === 'custom') {
              return (
                <motion.div
                  key={p.id}
                  data-product-slot-id={p.id}
                  data-product-slot-type={p.type}
                  layout="position"
                  transition={SIBLING_LAYOUT_SPRING}
                  className="min-w-0"
                >
                  <button
                    type="button"
                    data-product-card-id={p.id}
                    data-product-type={p.type}
                    onPointerDown={(e) => handleCardPointerDown(e, p)}
                    onContextMenu={(e) => e.preventDefault()}
                    onClick={() => handleCardClick(p)}
                    aria-grabbed={isDragging}
                    className={cardClassName}
                  >
                    {renderCardInner(p)}
                  </button>
                </motion.div>
              );
            }

            return (
              <button
                key={p.id}
                type="button"
                data-product-card-id={p.id}
                data-product-type={p.type}
                onClick={() => handleCardClick(p)}
                className={cardClassName}
              >
                {renderCardInner(p)}
              </button>
            );
          })}
        </div>
      )}

      {floatingDrag &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={floatingRef}
            aria-hidden="true"
            className="fixed left-0 top-0 pointer-events-none z-[9999]"
            style={{
              width: floatingDrag.width,
              height: floatingDrag.height,
              transform:
                floatingDrag.phase === 'dropping' &&
                floatingDrag.dropTargetX !== undefined &&
                floatingDrag.dropTargetY !== undefined
                  ? `translate3d(${floatingDrag.dropTargetX}px, ${floatingDrag.dropTargetY}px, 0)`
                  : activeDragRef.current
                    ? `translate3d(${activeDragRef.current.lastClientX - activeDragRef.current.offsetX}px, ${activeDragRef.current.lastClientY - activeDragRef.current.offsetY}px, 0)`
                    : `translate3d(${floatingDrag.startX}px, ${floatingDrag.startY}px, 0)`,
              transition:
                floatingDrag.phase === 'dropping'
                  ? `transform ${DROP_ANIMATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
                  : undefined,
              willChange: 'transform',
            }}
          >
            <div
              className={`w-full h-full text-left khata-card dark:bg-[#131b24] border rounded-2xl flex flex-col justify-between select-none ${
                compact ? 'px-3 py-2.5 gap-1.5' : 'p-3.5 sm:p-4 gap-3'
              }`}
              style={{
                borderColor: 'var(--khata-accent, #059669)',
                transform: floatingDrag.phase === 'dragging' ? 'scale(1.045)' : 'scale(1)',
                boxShadow:
                  floatingDrag.phase === 'dragging'
                    ? '0 20px 38px rgba(15, 23, 42, 0.24), 0 6px 14px rgba(15, 23, 42, 0.14)'
                    : '0 4px 12px rgba(15, 23, 42, 0.10)',
                transition:
                  floatingDrag.phase === 'dropping'
                    ? `transform ${DROP_ANIMATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow ${DROP_ANIMATION_MS}ms ease-out`
                    : 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 160ms ease-out',
              }}
            >
              {renderCardInner(floatingDrag.product)}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
