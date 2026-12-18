import type { ProductType } from '../types.ts';

export interface SimpleRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface DraggableCardRect {
  id: string;
  type: ProductType;
  rect: SimpleRect;
}

export interface GridSlotRect {
  index: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  centerX: number;
  centerY: number;
}

export interface GridSlotHitOptions {
  /** Minimum fraction of a slot's width/height inside its edge before swapping into it (0..0.4). */
  insetRatio?: number;
  /** Minimum extra distance advantage (px) required over current slot center when switching. */
  centerBiasPx?: number;
}

/**
 * Calculates smooth graduated edge-triggered auto-scroll delta (px per frame).
 * Negative = scroll upward, positive = scroll downward, 0 = outside edge zones.
 */
export function computeEdgeAutoScrollDelta(
  pointerY: number,
  containerTop: number,
  containerBottom: number,
  thresholdPx = 88,
  maxSpeedPx = 18
): number {
  const height = containerBottom - containerTop;
  if (!Number.isFinite(pointerY) || !Number.isFinite(height) || height <= 0) {
    return 0;
  }
  const safeThreshold = Math.min(thresholdPx, Math.max(24, height * 0.25));
  const safeMax = Math.max(1, maxSpeedPx);

  if (pointerY < containerTop + safeThreshold) {
    const distance = containerTop + safeThreshold - pointerY;
    const ratio = Math.min(1, Math.max(0, distance / safeThreshold));
    const speed = safeMax * (0.2 + 0.8 * ratio * ratio);
    return -Math.max(1, Math.round(speed));
  }

  if (pointerY > containerBottom - safeThreshold) {
    const distance = pointerY - (containerBottom - safeThreshold);
    const ratio = Math.min(1, Math.max(0, distance / safeThreshold));
    const speed = safeMax * (0.2 + 0.8 * ratio * ratio);
    return Math.max(1, Math.round(speed));
  }

  return 0;
}

/**
 * Sorts untransformed grid slots strictly in 2D visual reading order (top row to bottom row, left to right).
 */
export function buildOrderedGridSlots(rects: SimpleRect[]): GridSlotRect[] {
  const rowTolerancePx = 16;
  const sorted = [...rects].sort((a, b) => {
    if (Math.abs(a.top - b.top) > rowTolerancePx) {
      return a.top - b.top;
    }
    return a.left - b.left;
  });

  return sorted.map((r, index) => ({
    index,
    left: r.left,
    right: r.right,
    top: r.top,
    bottom: r.bottom,
    centerX: (r.left + r.right) / 2,
    centerY: (r.top + r.bottom) / 2,
  }));
}

/**
 * Stable 2D grid target-index calculation with positional hysteresis.
 *
 * Uses untransformed, scroll-consistent grid-local slot snapshots (`slots`) so
 * sibling animation transforms NEVER feed back into hit-testing and cause
 * shuffling or oscillation.
 *
 * Returns `currentIndex` when the finger pauses, sits inside the current slot,
 * or only jitters slightly across a boundary seam.
 */
export function resolveStableGridTargetIndex(
  localX: number,
  localY: number,
  currentIndex: number,
  slots: GridSlotRect[],
  options: GridSlotHitOptions = {}
): number {
  const count = slots.length;
  if (count <= 1) return currentIndex;
  const safeCurrent = Math.max(0, Math.min(count - 1, currentIndex));
  const currentSlot = slots[safeCurrent];
  if (!currentSlot) return safeCurrent;

  const insetRatio = Math.max(0, Math.min(0.4, options.insetRatio ?? 0.16));
  const centerBiasPx = Math.max(0, options.centerBiasPx ?? 14);

  // Stay completely rock-solid while the pointer remains within the current slot
  // (plus a small seam margin so slight hand jitter on a border never flickers).
  const keepPadX = Math.max(6, (currentSlot.right - currentSlot.left) * insetRatio * 0.6);
  const keepPadY = Math.max(6, (currentSlot.bottom - currentSlot.top) * insetRatio * 0.6);
  if (
    localX >= currentSlot.left - keepPadX &&
    localX <= currentSlot.right + keepPadX &&
    localY >= currentSlot.top - keepPadY &&
    localY <= currentSlot.bottom + keepPadY
  ) {
    return safeCurrent;
  }

  // First check direct entry into another slot's inner activation zone (hysteresis inset).
  // If the pointer is only skimming a slot's outer border/margin without crossing into
  // its inner activation zone, hold steady at safeCurrent instead of falling through to
  // the gap distance fallback (which would prematurely trigger oscillation at seams).
  for (const slot of slots) {
    if (slot.index === safeCurrent) continue;
    if (
      localX >= slot.left &&
      localX <= slot.right &&
      localY >= slot.top &&
      localY <= slot.bottom
    ) {
      const width = slot.right - slot.left;
      const height = slot.bottom - slot.top;
      const insetX = Math.min(24, width * insetRatio);
      const insetY = Math.min(20, height * insetRatio);
      if (
        localX >= slot.left + insetX &&
        localX <= slot.right - insetX &&
        localY >= slot.top + insetY &&
        localY <= slot.bottom - insetY
      ) {
        return slot.index;
      }
      return safeCurrent;
    }
  }

  // Handle dragging outside the category's outer vertical edges (clamp cleanly to start/end).
  const firstSlot = slots[0];
  const lastSlot = slots[count - 1];
  const topRowBottom = slots
    .filter((s) => Math.abs(s.top - firstSlot.top) <= 16)
    .reduce((m, s) => Math.max(m, s.bottom), firstSlot.bottom);
  const bottomRowTop = slots
    .filter((s) => Math.abs(s.top - lastSlot.top) <= 16)
    .reduce((m, s) => Math.min(m, s.top), lastSlot.top);

  if (localY < firstSlot.top - 12) {
    return 0;
  }
  if (localY > lastSlot.bottom + 12) {
    return count - 1;
  }

  // 2D grid row matching for gaps between columns or partial last rows:
  const rowCandidates = slots.filter((s) => localY >= s.top - 12 && localY <= s.bottom + 12);
  const candidates = rowCandidates.length > 0 ? rowCandidates : slots;

  // Pick the nearest candidate center on the matching row (preferring right-most on trailing partial row)
  let bestSlot = currentSlot;
  let bestDist = Math.hypot(localX - currentSlot.centerX, localY - currentSlot.centerY);

  for (const slot of candidates) {
    const dist = Math.hypot(localX - slot.centerX, localY - slot.centerY);
    if (dist < bestDist) {
      bestDist = dist;
      bestSlot = slot;
    }
  }

  // If on the same vertical band past the right-most card of the last row, allow dropping at end
  if (
    rowCandidates.length > 0 &&
    localY >= bottomRowTop &&
    localX > lastSlot.right &&
    Math.abs(localY - lastSlot.centerY) <= (lastSlot.bottom - lastSlot.top) * 0.75
  ) {
    return count - 1;
  }

  // If on the top row far left of the first card, allow dropping at start
  if (
    rowCandidates.length > 0 &&
    localY <= topRowBottom &&
    localX < firstSlot.left
  ) {
    return 0;
  }

  if (bestSlot.index === safeCurrent) return safeCurrent;

  const currentDist = Math.hypot(localX - currentSlot.centerX, localY - currentSlot.centerY);
  // Require a genuine distance advantage over the current slot to avoid boundary oscillation.
  if (currentDist - bestDist >= centerBiasPx) {
    return bestSlot.index;
  }

  return safeCurrent;
}

/**
 * Legacy helper retained for backward compatibility in tests/callers.
 * Resolves which same-category card the finger is currently over.
 */
export function resolveLiveDropTargetId(
  pointerX: number,
  pointerY: number,
  draggedId: string,
  draggedType: ProductType,
  cards: DraggableCardRect[]
): string | null {
  const sameCategory = cards.filter((c) => c.type === draggedType);
  if (sameCategory.length <= 1) return null;

  for (const card of sameCategory) {
    if (card.id === draggedId) continue;
    const { left, right, top, bottom } = card.rect;
    if (pointerX >= left && pointerX <= right && pointerY >= top && pointerY <= bottom) {
      return card.id;
    }
  }

  let closestId: string | null = null;
  let closestDistSq = Infinity;
  const maxGapPx = 28;
  const maxGapSq = maxGapPx * maxGapPx;

  for (const card of sameCategory) {
    if (card.id === draggedId) continue;
    const { left, right, top, bottom } = card.rect;
    const clampedX = Math.max(left, Math.min(pointerX, right));
    const clampedY = Math.max(top, Math.min(pointerY, bottom));
    const dx = pointerX - clampedX;
    const dy = pointerY - clampedY;
    const distSq = dx * dx + dy * dy;
    if (distSq <= maxGapSq && distSq < closestDistSq) {
      closestDistSq = distSq;
      closestId = card.id;
    }
  }

  return closestId;
}

/**
 * Walks ancestors from an element to find the nearest actually scrollable container,
 * falling back to window when scrolling happens at document level.
 */
export function findNearestScrollContainer(element: HTMLElement | null): HTMLElement | Window {
  if (typeof window === 'undefined') {
    throw new Error('findNearestScrollContainer requires a browser environment');
  }
  let cur: HTMLElement | null = element ? element.parentElement : null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    const canScrollStyle =
      overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
    if (canScrollStyle && cur.scrollHeight > cur.clientHeight + 1) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return window;
}

/**
 * Returns the clamped visible Y-range for edge auto-scrolling.
 */
export function getScrollContainerViewportBounds(
  container: HTMLElement | Window,
  isModalContainer: boolean
): { top: number; bottom: number } {
  if (container === window) {
    // Account for sticky top header and bottom mobile nav bar when scrolling document window
    return {
      top: 64,
      bottom: Math.max(180, window.innerHeight - 76),
    };
  }
  const rect = (container as HTMLElement).getBoundingClientRect();
  return {
    top: isModalContainer ? rect.top : Math.max(0, rect.top),
    bottom: isModalContainer ? rect.bottom : Math.min(window.innerHeight, rect.bottom),
  };
}
