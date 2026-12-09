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
const TABLE_HEADER_H_MM = 6.5;
const FOOTER_TOP_MM = 287;
const BODY_AVAILABLE_H_MM = FOOTER_TOP_MM - (HEADER_BOTTOM_MM + TABLE_HEADER_H_MM + 2);
const GROUP_GAP_MM = 6;
const GROUP_WIDTH_MM = (A4_WIDTH_MM - MARGIN_X_MM * 2 - GROUP_GAP_MM) / 2;

const LEGIBLE_MIN_ROW_MM = 4.2;
const LEGIBLE_MAX_ROWS_PER_COL = Math.floor(BODY_AVAILABLE_H_MM / LEGIBLE_MIN_ROW_MM); // ~58 rows/col
export const SINGLE_PAGE_LEGIBLE_CAPACITY = LEGIBLE_MAX_ROWS_PER_COL * 2; // ~116 items on 1 A4 page

/**
 * Extracts customer-facing selling prices ONLY. Never exposes purchase costs, profit margins,
 * or stock quantities. Sorted alphabetically for quick customer lookup.
 */
export function buildCustomerRateListEntries(products: Product[]): RateListEntry[] {
  const active = (Array.isArray(products) ? products : [])
    .filter((p) => p && typeof p === 'object' && String(p.name || '').trim().length > 0 && Number(p.price) > 0)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));

  return active.map((p, idx) => {
    const unit: 'KG' | 'Item' = p.type === 'loose' ? 'KG' : 'Item';
    const price = Math.round(Number(p.price));
    return {
      index: idx + 1,
      id: p.id,
      name: String(p.name).trim(),
      price,
      unit,
      rateLabel: `Rs. ${price.toLocaleString('en-US')}/${unit === 'KG' ? 'KG' : 'item'}`,
    };
  });
}

function chooseRowDensity(rowsPerCol: number): { rowHeightMm: number; fontSizePt: number } {
  if (rowsPerCol <= 28) {
    return { rowHeightMm: 7.2, fontSizePt: 9.8 };
  }
  if (rowsPerCol <= 38) {
    return { rowHeightMm: 5.8, fontSizePt: 9.0 };
  }
  if (rowsPerCol <= 48) {
    return { rowHeightMm: 4.8, fontSizePt: 8.2 };
  }
  return { rowHeightMm: LEGIBLE_MIN_ROW_MM, fontSizePt: 7.4 };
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
          rowHeightMm: 7.0,
          fontSizePt: 9.5,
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

  plan.pages.forEach((page, pageIdx) => {
    if (pageIdx > 0) doc.addPage('a4', 'portrait');

    // Emerald brand top strip
    doc.setFillColor(4, 120, 87);
    doc.rect(0, 0, A4_WIDTH_MM, 3.2, 'F');

    // Header band
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(plan.shopName.toUpperCase(), MARGIN_X_MM, 12.5);

    doc.setFontSize(11);
    doc.setTextColor(4, 120, 87);
    doc.text('RATE LIST', A4_WIDTH_MM - MARGIN_X_MM, 12.5, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Customer Price List (PKR) · ${plan.totalProducts} Active Items`,
      MARGIN_X_MM,
      18.5
    );
    doc.text(
      `Effective: ${plan.effectiveDateLabel}`,
      A4_WIDTH_MM - MARGIN_X_MM,
      18.5,
      { align: 'right' }
    );

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.line(MARGIN_X_MM, 22, A4_WIDTH_MM - MARGIN_X_MM, 22);

    const groups = [
      { x: MARGIN_X_MM, rows: page.leftColumn },
      { x: MARGIN_X_MM + GROUP_WIDTH_MM + GROUP_GAP_MM, rows: page.rightColumn },
    ];

    const tableTopY = HEADER_BOTTOM_MM;
    const rateColXOffset = GROUP_WIDTH_MM - 2;
    const nameMaxWidth = GROUP_WIDTH_MM - 31;

    for (const grp of groups) {
      // Group table header
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.rect(grp.x, tableTopY, GROUP_WIDTH_MM, TABLE_HEADER_H_MM, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.8);
      doc.setTextColor(51, 65, 85);
      doc.text('PRODUCT NAME', grp.x + 2.5, tableTopY + 4.5);
      doc.text('RATE', grp.x + rateColXOffset, tableTopY + 4.5, { align: 'right' });

      let rowY = tableTopY + TABLE_HEADER_H_MM;
      for (let idx = 0; idx < grp.rows.length; idx += 1) {
        const entry = grp.rows[idx];
        if (idx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(grp.x, rowY, GROUP_WIDTH_MM, page.rowHeightMm, 'F');
        }
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.18);
        doc.line(grp.x, rowY + page.rowHeightMm, grp.x + GROUP_WIDTH_MM, rowY + page.rowHeightMm);

        const textBaseline = rowY + page.rowHeightMm * 0.68;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(page.fontSizePt);
        doc.setTextColor(15, 23, 42);
        const safeName = fitSingleLineText(doc, `${entry.index}. ${entry.name}`, nameMaxWidth);
        doc.text(safeName, grp.x + 2.2, textBaseline);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(page.fontSizePt);
        doc.setTextColor(4, 120, 87);
        doc.text(entry.rateLabel, grp.x + rateColXOffset, textBaseline, { align: 'right' });

        rowY += page.rowHeightMm;
      }

      if (grp.rows.length > 0) {
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.25);
        doc.rect(
          grp.x,
          tableTopY,
          GROUP_WIDTH_MM,
          TABLE_HEADER_H_MM + grp.rows.length * page.rowHeightMm,
          'S'
        );
      }
    }

    // Footer
    doc.setDrawColor(226, 232, 240);
    doc.line(MARGIN_X_MM, FOOTER_TOP_MM, A4_WIDTH_MM - MARGIN_X_MM, FOOTER_TOP_MM);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Rates subject to daily market changes · Thank you!', MARGIN_X_MM, 292);
    doc.text(
      `Page ${page.pageNumber} of ${page.totalPages}`,
      A4_WIDTH_MM - MARGIN_X_MM,
      292,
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
  const pxPerMm = 6; // 1260 x 1782 crisp A4 preview (~152 DPI)
  const w = Math.round(A4_WIDTH_MM * pxPerMm);
  const h = Math.round(A4_HEIGHT_MM * pxPerMm);

  return plan.pages.map((page) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    // Emerald top bar
    ctx.fillStyle = '#047857';
    ctx.fillRect(0, 0, w, 3.2 * pxPerMm);

    // Header text
    ctx.fillStyle = '#0f172a';
    ctx.font = `800 ${Math.round(5.4 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(plan.shopName.toUpperCase(), MARGIN_X_MM * pxPerMm, 12.5 * pxPerMm);

    ctx.fillStyle = '#047857';
    ctx.font = `800 ${Math.round(3.8 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText('RATE LIST', (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, 12.5 * pxPerMm);

    ctx.fillStyle = '#475569';
    ctx.font = `500 ${Math.round(2.9 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Customer Price List (PKR) · ${plan.totalProducts} Active Items`,
      MARGIN_X_MM * pxPerMm,
      18.5 * pxPerMm
    );
    ctx.textAlign = 'right';
    ctx.fillText(
      `Effective: ${plan.effectiveDateLabel}`,
      (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm,
      18.5 * pxPerMm
    );

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X_MM * pxPerMm, 22 * pxPerMm);
    ctx.lineTo((A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, 22 * pxPerMm);
    ctx.stroke();

    const groups = [
      { xMm: MARGIN_X_MM, rows: page.leftColumn },
      { xMm: MARGIN_X_MM + GROUP_WIDTH_MM + GROUP_GAP_MM, rows: page.rightColumn },
    ];

    const tableTopPx = HEADER_BOTTOM_MM * pxPerMm;
    const headerHPx = TABLE_HEADER_H_MM * pxPerMm;
    const grpWPx = GROUP_WIDTH_MM * pxPerMm;
    const rowHPx = page.rowHeightMm * pxPerMm;
    const fontPx = Math.max(15, Math.round(page.fontSizePt * 2.12));

    for (const grp of groups) {
      const gx = grp.xMm * pxPerMm;
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(gx, tableTopPx, grpWPx, headerHPx);

      ctx.fillStyle = '#334155';
      ctx.font = `700 ${Math.round(2.6 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText('PRODUCT NAME', gx + 2.2 * pxPerMm, tableTopPx + 4.4 * pxPerMm);
      ctx.textAlign = 'right';
      ctx.fillText('RATE', gx + grpWPx - 2.2 * pxPerMm, tableTopPx + 4.4 * pxPerMm);

      let ry = tableTopPx + headerHPx;
      for (let idx = 0; idx < grp.rows.length; idx += 1) {
        const entry = grp.rows[idx];
        if (idx % 2 === 1) {
          ctx.fillStyle = '#f8fafc';
          ctx.fillRect(gx, ry, grpWPx, rowHPx);
        }
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx, ry + rowHPx);
        ctx.lineTo(gx + grpWPx, ry + rowHPx);
        ctx.stroke();

        const baseline = ry + rowHPx * 0.68;

        ctx.fillStyle = '#0f172a';
        ctx.font = `600 ${fontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
        ctx.textAlign = 'left';
        const maxNamePx = grpWPx - 32 * pxPerMm;
        let label = `${entry.index}. ${entry.name}`;
        if (ctx.measureText(label).width > maxNamePx) {
          while (label.length > 4 && ctx.measureText(`${label}...`).width > maxNamePx) {
            label = label.slice(0, -1);
          }
          label = `${label}...`;
        }
        ctx.fillText(label, gx + 2.2 * pxPerMm, baseline);

        ctx.fillStyle = '#047857';
        ctx.font = `700 ${fontPx}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'right';
        ctx.fillText(entry.rateLabel, gx + grpWPx - 2.2 * pxPerMm, baseline);

        ry += rowHPx;
      }

      if (grp.rows.length > 0) {
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(gx, tableTopPx, grpWPx, headerHPx + grp.rows.length * rowHPx);
      }
    }

    // Footer
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X_MM * pxPerMm, FOOTER_TOP_MM * pxPerMm);
    ctx.lineTo((A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, FOOTER_TOP_MM * pxPerMm);
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.font = `500 ${Math.round(2.5 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText('Rates subject to daily market changes · Thank you!', MARGIN_X_MM * pxPerMm, 292 * pxPerMm);
    ctx.textAlign = 'right';
    ctx.fillText(
      `Page ${page.pageNumber} of ${page.totalPages}`,
      (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm,
      292 * pxPerMm
    );

    return canvas.toDataURL('image/png');
  });
}
