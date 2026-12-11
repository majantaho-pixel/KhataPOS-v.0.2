import { jsPDF } from 'jspdf';
import type { Product } from '../types.ts';
import { formatPakistanShortDate, getPakistanDateParts } from './pakistanTime.ts';

export interface RateListEntry {
  index: number;
  id: string;
  name: string;
  rateLabel: string;
  price: number;
  unit: 'KG' | 'Item';
}

export interface RateListPageLayout {
  pageNumber: number;
  totalPages: number;
  leftColumn: RateListEntry[];
  rightColumn: RateListEntry[];
  rowHeightMm: number;
  fontSizePt: number;
}

export interface RateListLayoutPlan {
  shopName: string;
  effectiveDateLabel: string;
  totalProducts: number;
  exceedsSinglePage: boolean;
  singlePageMaxItems: number;
  pages: RateListPageLayout[];
}

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const MARGIN_X_MM = 10;
const HEADER_BOTTOM_MM = 31;
const TABLE_HEADER_H_MM = 7.4;
const FOOTER_TOP_MM = 286;
const BODY_AVAILABLE_H_MM = FOOTER_TOP_MM - (HEADER_BOTTOM_MM + TABLE_HEADER_H_MM + 2);
const GROUP_GAP_MM = 5.5;
const GROUP_WIDTH_MM = (A4_WIDTH_MM - MARGIN_X_MM * 2 - GROUP_GAP_MM) / 2;

const LEGIBLE_MIN_ROW_MM = 4.6;
const LEGIBLE_MAX_ROWS_PER_COL = Math.floor(BODY_AVAILABLE_H_MM / LEGIBLE_MIN_ROW_MM); // ~53 rows/col
export const SINGLE_PAGE_LEGIBLE_CAPACITY = LEGIBLE_MAX_ROWS_PER_COL * 2; // ~106 items on 1 A4 page

const RTL_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const NON_LATIN1_RE = /[^\u0000-\u00FF]/;

function containsRtlText(text: string): boolean {
  return RTL_SCRIPT_RE.test(String(text || ''));
}

function hasNonLatin1Characters(plan: RateListLayoutPlan): boolean {
  if (NON_LATIN1_RE.test(plan.shopName)) return true;
  for (const page of plan.pages) {
    for (const entry of [...page.leftColumn, ...page.rightColumn]) {
      if (NON_LATIN1_RE.test(entry.name) || NON_LATIN1_RE.test(entry.rateLabel)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Extracts customer-facing selling prices ONLY. Never exposes purchase costs, profit margins,
 * or stock quantities. Preserves original product names, scripts, and prices in clean alphabetical order.
 */
export function buildCustomerRateListEntries(products: Product[]): RateListEntry[] {
  const active = (Array.isArray(products) ? products : [])
    .filter(
      (p) =>
        p &&
        typeof p === 'object' &&
        String(p.name || '').trim().length > 0 &&
        Number(p.price) > 0
    )
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
        a.id.localeCompare(b.id)
    );

  return active.map((p, idx) => {
    const unit: 'KG' | 'Item' = p.type === 'loose' ? 'KG' : 'Item';
    const price = Math.round(Number(p.price));
    return {
      index: idx + 1,
      id: p.id,
      name: String(p.name).trim(),
      price,
      unit,
      rateLabel: `Rs. ${price.toLocaleString('en-US')} / ${unit}`,
    };
  });
}

function chooseRowDensity(rowsPerCol: number): { rowHeightMm: number; fontSizePt: number } {
  if (rowsPerCol <= 24) {
    return { rowHeightMm: 8.4, fontSizePt: 10.6 };
  }
  if (rowsPerCol <= 34) {
    return { rowHeightMm: 6.6, fontSizePt: 9.6 };
  }
  if (rowsPerCol <= 44) {
    return { rowHeightMm: 5.4, fontSizePt: 8.8 };
  }
  return { rowHeightMm: LEGIBLE_MIN_ROW_MM, fontSizePt: 7.9 };
}

/**
 * Builds an A4 single-page layout (2 side-by-side groups) when products fit legibly,
 * or gracefully paginates across multi-page A4 sheets without ever omitting any product.
 */
export function buildRateListLayoutPlan(params: {
  products: Product[];
  shopName?: string;
  nowMs?: number;
}): RateListLayoutPlan {
  const entries = buildCustomerRateListEntries(params.products);
  const displayShop = String(params.shopName || '').trim() || 'KHATAPOS STORE';
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const effectiveDateLabel =
    formatPakistanShortDate(nowIso) || getPakistanDateParts(params.nowMs ?? Date.now()).dateKey;

  if (entries.length === 0) {
    return {
      shopName: displayShop,
      effectiveDateLabel,
      totalProducts: 0,
      exceedsSinglePage: false,
      singlePageMaxItems: SINGLE_PAGE_LEGIBLE_CAPACITY,
      pages: [
        {
          pageNumber: 1,
          totalPages: 1,
          leftColumn: [],
          rightColumn: [],
          rowHeightMm: 8.0,
          fontSizePt: 10.2,
        },
      ],
    };
  }

  const exceedsSinglePage = entries.length > SINGLE_PAGE_LEGIBLE_CAPACITY;
  const pageSlices: RateListEntry[][] = [];
  for (let i = 0; i < entries.length; i += SINGLE_PAGE_LEGIBLE_CAPACITY) {
    pageSlices.push(entries.slice(i, i + SINGLE_PAGE_LEGIBLE_CAPACITY));
  }

  const totalPages = pageSlices.length;
  const pages: RateListPageLayout[] = pageSlices.map((slice, pageIdx) => {
    const mid = Math.ceil(slice.length / 2);
    const leftColumn = slice.slice(0, mid);
    const rightColumn = slice.slice(mid);
    const maxRows = Math.max(leftColumn.length, rightColumn.length, 1);
    const { rowHeightMm, fontSizePt } = chooseRowDensity(maxRows);

    return {
      pageNumber: pageIdx + 1,
      totalPages,
      leftColumn,
      rightColumn,
      rowHeightMm,
      fontSizePt,
    };
  });

  return {
    shopName: displayShop,
    effectiveDateLabel,
    totalProducts: entries.length,
    exceedsSinglePage,
    singlePageMaxItems: SINGLE_PAGE_LEGIBLE_CAPACITY,
    pages,
  };
}

function fitSingleLineText(
  doc: jsPDF,
  text: string,
  maxWidthMm: number
): string {
  const clean = String(text || '').trim();
  if (!clean) return '';
  if (doc.getTextWidth(clean) <= maxWidthMm) return clean;
  let cut = clean;
  while (cut.length > 3 && doc.getTextWidth(`${cut}...`) > maxWidthMm) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}

function fitCanvasSingleLineText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidthPx: number
): string {
  const clean = String(text || '').trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidthPx) return clean;
  let cut = clean;
  while (cut.length > 3 && ctx.measureText(`${cut}...`).width > maxWidthPx) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}

function renderRateListCanvases(
  plan: RateListLayoutPlan,
  pxPerMm: number
): HTMLCanvasElement[] {
  const w = Math.round(A4_WIDTH_MM * pxPerMm);
  const h = Math.round(A4_HEIGHT_MM * pxPerMm);

  return plan.pages.map((page) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;

    ctx.direction = 'ltr';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    // Emerald brand top bar
    ctx.fillStyle = '#047857';
    ctx.fillRect(0, 0, w, 4.0 * pxPerMm);

    // Header text (Shop Name + RATE LIST + Effective Date)
    ctx.fillStyle = '#0f172a';
    ctx.font = `800 ${Math.round(5.6 * pxPerMm)}px "Plus Jakarta Sans", "Noto Nastaliq Urdu", "Noto Sans Arabic", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(plan.shopName.toUpperCase(), MARGIN_X_MM * pxPerMm, 13.5 * pxPerMm);

    ctx.fillStyle = '#047857';
    ctx.font = `800 ${Math.round(4.1 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText('RATE LIST', (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, 13.5 * pxPerMm);

    ctx.fillStyle = '#475569';
    ctx.font = `500 ${Math.round(2.9 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Customer Price List (PKR) · ${plan.totalProducts} Active Items`,
      MARGIN_X_MM * pxPerMm,
      19.5 * pxPerMm
    );
    ctx.textAlign = 'right';
    ctx.fillText(
      `Effective: ${plan.effectiveDateLabel}`,
      (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm,
      19.5 * pxPerMm
    );

    ctx.strokeStyle = '#047857';
    ctx.lineWidth = Math.max(1.5, 0.45 * pxPerMm);
    ctx.beginPath();
    ctx.moveTo(MARGIN_X_MM * pxPerMm, 23 * pxPerMm);
    ctx.lineTo((A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, 23 * pxPerMm);
    ctx.stroke();

    const groups = [
      { xMm: MARGIN_X_MM, rows: page.leftColumn },
      { xMm: MARGIN_X_MM + GROUP_WIDTH_MM + GROUP_GAP_MM, rows: page.rightColumn },
    ].filter((g) => g.rows.length > 0 || page.leftColumn.length === 0);

    const tableTopPx = HEADER_BOTTOM_MM * pxPerMm;
    const headerHPx = TABLE_HEADER_H_MM * pxPerMm;
    const grpWPx = GROUP_WIDTH_MM * pxPerMm;
    const rateColWPx = Math.round(grpWPx * 0.36);
    const dividerXPxOffset = grpWPx - rateColWPx;
    const rowHPx = page.rowHeightMm * pxPerMm;
    const fontPx = Math.max(14, Math.round(page.fontSizePt * 0.3528 * pxPerMm * 1.02));
    const unitFontPx = Math.max(11, Math.round(fontPx * 0.82));

    for (const grp of groups) {
      if (grp.rows.length === 0 && groups.length > 1) continue;
      const gx = grp.xMm * pxPerMm;
      const totalTableH = headerHPx + grp.rows.length * rowHPx;

      // Table Header Band (clean emerald-tinted header)
      ctx.fillStyle = '#ecfdf5';
      ctx.fillRect(gx, tableTopPx, grpWPx, headerHPx);

      ctx.fillStyle = '#065f46';
      ctx.font = `800 ${Math.round(2.75 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText('PRODUCT', gx + 2.4 * pxPerMm, tableTopPx + headerHPx * 0.68);
      ctx.textAlign = 'right';
      ctx.fillText('RATE / UNIT', gx + grpWPx - 2.2 * pxPerMm, tableTopPx + headerHPx * 0.68);

      let ry = tableTopPx + headerHPx;
      for (let idx = 0; idx < grp.rows.length; idx += 1) {
        const entry = grp.rows[idx];
        if (idx % 2 === 1) {
          ctx.fillStyle = '#f8fafc';
          ctx.fillRect(gx, ry, grpWPx, rowHPx);
        }

        // Row bottom border
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = Math.max(1, 0.22 * pxPerMm);
        ctx.beginPath();
        ctx.moveTo(gx, ry + rowHPx);
        ctx.lineTo(gx + grpWPx, ry + rowHPx);
        ctx.stroke();

        const baseline = ry + rowHPx * 0.67;
        const isRtl = containsRtlText(entry.name);
        const nameCellPadPx = 2.4 * pxPerMm;
        const maxNamePx = dividerXPxOffset - nameCellPadPx * 2.2;

        ctx.save();
        ctx.font = `600 ${fontPx}px "Plus Jakarta Sans", "Noto Nastaliq Urdu", "Noto Sans Arabic", Tahoma, Arial, sans-serif`;
        if (isRtl) {
          ctx.direction = 'rtl';
          ctx.textAlign = 'right';
          const rightEdge = gx + dividerXPxOffset - nameCellPadPx;
          // Draw crisp bullet on the right side for Urdu RTL alignment
          ctx.fillStyle = '#047857';
          const bullet = '• ';
          const bulletW = ctx.measureText(bullet).width;
          ctx.fillText(bullet, rightEdge, baseline);
          ctx.fillStyle = '#0f172a';
          const fitted = fitCanvasSingleLineText(ctx, entry.name, maxNamePx - bulletW);
          ctx.fillText(fitted, rightEdge - bulletW, baseline);
        } else {
          ctx.direction = 'ltr';
          ctx.textAlign = 'left';
          const leftEdge = gx + nameCellPadPx;
          ctx.fillStyle = '#047857';
          const bullet = '•  ';
          const bulletW = ctx.measureText(bullet).width;
          ctx.fillText(bullet, leftEdge, baseline);
          ctx.fillStyle = '#0f172a';
          const fitted = fitCanvasSingleLineText(ctx, entry.name, maxNamePx - bulletW);
          ctx.fillText(fitted, leftEdge + bulletW, baseline);
        }
        ctx.restore();

        // Separate Rate & Unit inside right bordered column
        const rightEdgePx = gx + grpWPx - 2.2 * pxPerMm;
        const unitText = ` / ${entry.unit}`;
        ctx.font = `600 ${unitFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
        const unitW = ctx.measureText(unitText).width;

        ctx.fillStyle = '#475569';
        ctx.textAlign = 'right';
        ctx.fillText(unitText, rightEdgePx, baseline);

        ctx.fillStyle = '#047857';
        ctx.font = `800 ${fontPx}px "JetBrains Mono", "Plus Jakarta Sans", monospace`;
        ctx.fillText(
          `Rs. ${entry.price.toLocaleString('en-US')}`,
          rightEdgePx - unitW,
          baseline
        );

        ry += rowHPx;
      }

      // Consistent visible table border, header bottom border & column divider
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = Math.max(1.2, 0.32 * pxPerMm);
      ctx.strokeRect(gx, tableTopPx, grpWPx, totalTableH);

      ctx.beginPath();
      // Header separator
      ctx.moveTo(gx, tableTopPx + headerHPx);
      ctx.lineTo(gx + grpWPx, tableTopPx + headerHPx);
      // Vertical divider between Product and Rate columns
      ctx.moveTo(gx + dividerXPxOffset, tableTopPx);
      ctx.lineTo(gx + dividerXPxOffset, tableTopPx + totalTableH);
      ctx.stroke();
    }

    // Footer
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = Math.max(1, 0.25 * pxPerMm);
    ctx.beginPath();
    ctx.moveTo(MARGIN_X_MM * pxPerMm, FOOTER_TOP_MM * pxPerMm);
    ctx.lineTo((A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, FOOTER_TOP_MM * pxPerMm);
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.font = `500 ${Math.round(2.5 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(
      'Rates subject to daily market changes · Thank you!',
      MARGIN_X_MM * pxPerMm,
      291.5 * pxPerMm
    );
    ctx.textAlign = 'right';
    ctx.fillText(
      `Page ${page.pageNumber} of ${page.totalPages}`,
      (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm,
      291.5 * pxPerMm
    );

    return canvas;
  });
}

export function createRateListPdfBlob(plan: RateListLayoutPlan): {
  blob: Blob;
  doc: jsPDF;
} {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  // When running in Browser / Android WebView and catalog contains Urdu / non-Latin1 script,
  // render ultra-crisp 254 DPI HarfBuzz-shaped A4 pages so RTL Urdu & bullets never garble in Type1 Helvetica.
  if (typeof document !== 'undefined' && hasNonLatin1Characters(plan)) {
    const canvases = renderRateListCanvases(plan, 10);
    canvases.forEach((canvas, pageIdx) => {
      if (pageIdx > 0) doc.addPage('a4', 'portrait');
      const imgData = canvas.toDataURL('image/png');
      doc.addImage(imgData, 'PNG', 0, 0, A4_WIDTH_MM, A4_HEIGHT_MM, undefined, 'FAST');
      canvas.width = 0;
      canvas.height = 0;
    });
    return {
      blob: doc.output('blob'),
      doc,
    };
  }

  plan.pages.forEach((page, pageIdx) => {
    if (pageIdx > 0) doc.addPage('a4', 'portrait');

    // Emerald brand top strip
    doc.setFillColor(4, 120, 87);
    doc.rect(0, 0, A4_WIDTH_MM, 4.0, 'F');

    // Header band
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(plan.shopName.toUpperCase(), MARGIN_X_MM, 13.5);

    doc.setFontSize(11.5);
    doc.setTextColor(4, 120, 87);
    doc.text('RATE LIST', A4_WIDTH_MM - MARGIN_X_MM, 13.5, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Customer Price List (PKR) · ${plan.totalProducts} Active Items`,
      MARGIN_X_MM,
      19.5
    );
    doc.text(
      `Effective: ${plan.effectiveDateLabel}`,
      A4_WIDTH_MM - MARGIN_X_MM,
      19.5,
      { align: 'right' }
    );

    doc.setDrawColor(4, 120, 87);
    doc.setLineWidth(0.45);
    doc.line(MARGIN_X_MM, 23, A4_WIDTH_MM - MARGIN_X_MM, 23);

    const groups = [
      { x: MARGIN_X_MM, rows: page.leftColumn },
      { x: MARGIN_X_MM + GROUP_WIDTH_MM + GROUP_GAP_MM, rows: page.rightColumn },
    ].filter((g) => g.rows.length > 0 || page.leftColumn.length === 0);

    const tableTopY = HEADER_BOTTOM_MM;
    const rateColW = GROUP_WIDTH_MM * 0.36;
    const dividerOffset = GROUP_WIDTH_MM - rateColW;
    const rateColXOffset = GROUP_WIDTH_MM - 2.2;
    const nameMaxWidth = dividerOffset - 7.5;

    for (const grp of groups) {
      if (grp.rows.length === 0 && groups.length > 1) continue;
      const totalTableH = TABLE_HEADER_H_MM + grp.rows.length * page.rowHeightMm;

      // Group table header
      doc.setFillColor(236, 253, 245);
      doc.rect(grp.x, tableTopY, GROUP_WIDTH_MM, TABLE_HEADER_H_MM, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.9);
      doc.setTextColor(6, 95, 70);
      doc.text('PRODUCT', grp.x + 2.4, tableTopY + 5.0);
      doc.text('RATE / UNIT', grp.x + rateColXOffset, tableTopY + 5.0, { align: 'right' });

      let rowY = tableTopY + TABLE_HEADER_H_MM;
      for (let idx = 0; idx < grp.rows.length; idx += 1) {
        const entry = grp.rows[idx];
        if (idx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(grp.x, rowY, GROUP_WIDTH_MM, page.rowHeightMm, 'F');
        }
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.22);
        doc.line(grp.x, rowY + page.rowHeightMm, grp.x + GROUP_WIDTH_MM, rowY + page.rowHeightMm);

        const textBaseline = rowY + page.rowHeightMm * 0.67;

        // Bullet point beside product name
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(page.fontSizePt);
        doc.setTextColor(4, 120, 87);
        doc.text('\u2022', grp.x + 2.3, textBaseline);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(page.fontSizePt);
        doc.setTextColor(15, 23, 42);
        const safeName = fitSingleLineText(doc, entry.name, nameMaxWidth);
        doc.text(safeName, grp.x + 5.4, textBaseline);

        // Rate & unit in bordered right column
        const unitLabel = ` / ${entry.unit}`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(Math.max(6.8, page.fontSizePt * 0.84));
        const unitW = doc.getTextWidth(unitLabel);
        doc.setTextColor(71, 85, 105);
        doc.text(unitLabel, grp.x + rateColXOffset, textBaseline, { align: 'right' });

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(page.fontSizePt);
        doc.setTextColor(4, 120, 87);
        doc.text(
          `Rs. ${entry.price.toLocaleString('en-US')}`,
          grp.x + rateColXOffset - unitW,
          textBaseline,
          { align: 'right' }
        );

        rowY += page.rowHeightMm;
      }

      // Consistent outer border, header bottom border & vertical column divider
      doc.setDrawColor(148, 163, 184);
      doc.setLineWidth(0.32);
      doc.rect(grp.x, tableTopY, GROUP_WIDTH_MM, totalTableH, 'S');
      doc.line(grp.x, tableTopY + TABLE_HEADER_H_MM, grp.x + GROUP_WIDTH_MM, tableTopY + TABLE_HEADER_H_MM);
      doc.line(grp.x + dividerOffset, tableTopY, grp.x + dividerOffset, tableTopY + totalTableH);
    }

    // Footer
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.line(MARGIN_X_MM, FOOTER_TOP_MM, A4_WIDTH_MM - MARGIN_X_MM, FOOTER_TOP_MM);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Rates subject to daily market changes · Thank you!', MARGIN_X_MM, 291.5);
    doc.text(
      `Page ${page.pageNumber} of ${page.totalPages}`,
      A4_WIDTH_MM - MARGIN_X_MM,
      291.5,
      { align: 'right' }
    );
  });

  return {
    blob: doc.output('blob'),
    doc,
  };
}

/**
 * Renders crisp high-DPI A4 canvas preview images (one per page) matching the exact PDF layout
 * so previews and browser printing work uniformly on mobile WebView and desktop browsers.
 */
export function renderRateListPreviewImages(plan: RateListLayoutPlan): string[] {
  return renderRateListCanvases(plan, 6).map((canvas) => {
    const url = canvas.toDataURL('image/png');
    canvas.width = 0;
    canvas.height = 0;
    return url;
  });
}
