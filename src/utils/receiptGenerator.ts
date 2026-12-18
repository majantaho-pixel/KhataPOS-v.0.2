import { jsPDF } from 'jspdf';
import type { AppColorTheme, Bill, Customer } from '../types.ts';
import { formatDate } from '../data/defaultData.ts';
import {
  computeCustomerAccounting,
  formatPlainRupees,
} from './ledgerAccounting.ts';
import { getColorThemePreset } from './themeManager.ts';

export const LEGACY_RECEIPT_ACCENT_COLOR = '#047857';

export function resolveThemeReceiptAccentColor(colorTheme?: AppColorTheme): string {
  return getColorThemePreset(colorTheme ?? 'default').accentHex;
}

export function resolveReceiptTopAccentColor(bill: Pick<Bill, 'themeAccentColor'>): string {
  const saved = typeof bill.themeAccentColor === 'string' ? bill.themeAccentColor.trim() : '';
  if (/^#[0-9a-fA-F]{3,8}$/.test(saved)) {
    return saved;
  }
  return LEGACY_RECEIPT_ACCENT_COLOR;
}

export interface GeneratedReceiptArtifact {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

export interface NativeBackupFileEntry {
  documentId?: string;
  documentUri: string;
  fileName: string;
  sizeBytes: number;
  lastModified: number;
}

export interface ReceiptBridgeNative {
  shareFile(opts: {
    base64Data: string;
    fileName: string;
    mimeType: string;
    title: string;
    text?: string;
  }): Promise<{ shared?: boolean }>;
  printReceipt(opts: {
    base64Data: string;
    jobName: string;
  }): Promise<{ started?: boolean }>;
  printPdf?: (opts: {
    base64Data: string;
    jobName: string;
    pageCount?: number;
  }) => Promise<{ started?: boolean }>;
  savePdfFile?: (opts: {
    base64Data: string;
    fileName: string;
  }) => Promise<{
    saved?: boolean;
    cancelled?: boolean;
    location?: 'downloads' | 'document_picker';
    fileName?: string;
    uri?: string;
    sizeBytes?: number;
  }>;
  saveBackupFile?: (opts: {
    fileName: string;
    jsonContent: string;
  }) => Promise<{ saved?: boolean; cancelled?: boolean; uri?: string }>;
  getBackupFolderStatus?: () => Promise<{
    configured?: boolean;
    accessible?: boolean;
    folderUri?: string;
    folderLabel?: string;
    error?: string;
  }>;
  selectBackupFolder?: () => Promise<{
    selected?: boolean;
    cancelled?: boolean;
    folderUri?: string;
    folderLabel?: string;
  }>;
  saveBackupToFolder?: (opts: {
    fileName: string;
    jsonContent: string;
  }) => Promise<{
    saved?: boolean;
    cancelled?: boolean;
    fileName?: string;
    documentUri?: string;
    sizeBytes?: number;
    lastModified?: number;
    folderUri?: string;
    folderLabel?: string;
  }>;
  listBackupsInFolder?: () => Promise<{
    configured?: boolean;
    accessible?: boolean;
    folderUri?: string;
    folderLabel?: string;
    error?: string;
    files?: NativeBackupFileEntry[];
  }>;
  readBackupFromFolder?: (opts: {
    documentUri: string;
  }) => Promise<{
    fileName?: string;
    documentUri?: string;
    jsonContent?: string;
    sizeBytes?: number;
    lastModified?: number;
  }>;
  saveAutoBackup?: (opts: {
    fileName: string;
    jsonContent: string;
  }) => Promise<{
    saved?: boolean;
    location?: 'android_saf' | 'app_storage';
    fileName?: string;
    documentUri?: string;
    sizeBytes?: number;
    lastModified?: number;
    folderUri?: string;
    folderLabel?: string;
    error?: string;
  }>;
}

export function getReceiptBridgePlugin(): ReceiptBridgeNative | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: { ReceiptBridge?: ReceiptBridgeNative };
    };
  }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.ReceiptBridge || null;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        // Hard-break unusually long tokens without spaces
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [clean];
}

function drawDashedDivider(
  ctx: CanvasRenderingContext2D,
  x1: number,
  x2: number,
  y: number,
  color = '#cbd5e1'
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

function formatReceiptDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '').slice(0, 16);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  if (sameYear) {
    return formatDate(iso) || String(iso || '').slice(0, 16);
  }
  const datePart = d.toLocaleDateString([], {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${datePart}, ${timePart}`;
}

function resolvePaymentSummary(bill: Bill): {
  modeBadge: string;
  paidAmount: number;
  remainingUdhar: number;
} {
  const total = Math.max(0, Math.round(bill.total || 0));
  if (bill.receiptKind === 'payment') {
    return { modeBadge: 'PAYMENT RECEIVED', paidAmount: total, remainingUdhar: 0 };
  }
  if (bill.paymentMode === 'Cash') {
    const paid = typeof bill.paidAmount === 'number' ? Math.min(total, Math.max(0, Math.round(bill.paidAmount))) : total;
    return { modeBadge: 'CASH BY HAND · PAID', paidAmount: paid, remainingUdhar: Math.max(0, total - paid) };
  }
  if (bill.paymentMode === 'Online') {
    const paid = typeof bill.paidAmount === 'number' ? Math.min(total, Math.max(0, Math.round(bill.paidAmount))) : total;
    return { modeBadge: 'IN ACCOUNT · PAID', paidAmount: paid, remainingUdhar: Math.max(0, total - paid) };
  }
  const paid = typeof bill.paidAmount === 'number' ? Math.min(total, Math.max(0, Math.round(bill.paidAmount))) : 0;
  const remaining = Math.max(0, total - paid);
  if (paid > 0 && remaining > 0) {
    return { modeBadge: 'PARTIAL UDHAR', paidAmount: paid, remainingUdhar: remaining };
  }
  if (paid >= total && total > 0) {
    return { modeBadge: 'UDHAR · SETTLED', paidAmount: paid, remainingUdhar: 0 };
  }
  return {
    modeBadge: bill.receiptKind === 'manual_udhar' ? 'MANUAL UDHAR' : 'UDHAR (KHATA)',
    paidAmount: paid,
    remainingUdhar: remaining,
  };
}

export function resolveReceiptBalanceContext(
  customer: Customer | null,
  bill: Bill
): {
  previousBalance: number | null;
  balanceAfterTransaction: number | null;
  isLatestEntry: boolean;
} {
  if (!customer || !bill?.id) {
    return { previousBalance: null, balanceAfterTransaction: null, isLatestEntry: true };
  }
  const acc = computeCustomerAccounting(customer);
  if (acc.computedLedger.length === 0) {
    return { previousBalance: null, balanceAfterTransaction: null, isLatestEntry: true };
  }

  // Match computeLedgerAccounting chronological sort: oldest first (ts asc, array index desc)
  const chrono = acc.computedLedger
    .map((entry, idx) => {
      const parsed = Date.parse(entry.date);
      return {
        entry,
        idx,
        ts: Number.isNaN(parsed) ? 0 : parsed,
      };
    })
    .sort((a, b) => {
      if (a.ts !== b.ts) return a.ts - b.ts;
      return b.idx - a.idx;
    });

  let entryIdx = -1;
  if (bill.receiptTransactionId) {
    entryIdx = chrono.findIndex((item) => item.entry.id === bill.receiptTransactionId);
  }
  if (entryIdx === -1) {
    entryIdx = chrono.findIndex((item) => item.entry.id === bill.id);
  }
  if (entryIdx === -1) {
    entryIdx = chrono.findIndex(
      (item) => item.entry.billId === bill.id && item.entry.type === 'bill'
    );
  }
  if (entryIdx === -1) {
    entryIdx = chrono.findIndex((item) => item.entry.billId === bill.id);
  }

  if (entryIdx === -1) {
    return { previousBalance: null, balanceAfterTransaction: null, isLatestEntry: true };
  }

  return {
    previousBalance: entryIdx === 0 ? 0 : chrono[entryIdx - 1].entry.runningNetBalance,
    balanceAfterTransaction: chrono[entryIdx].entry.runningNetBalance,
    isLatestEntry: entryIdx === chrono.length - 1,
  };
}

export function resolveReceiptPreviousKhataBalance(
  customer: Customer | null,
  bill: Bill
): number | null {
  return resolveReceiptBalanceContext(customer, bill).previousBalance;
}

export function generateReceiptCanvasData(params: {
  shopName: string;
  bill: Bill;
  customer: Customer | null;
}): GeneratedReceiptArtifact {
  const { shopName, bill, customer } = params;
  const displayShop = shopName.trim() || 'KHATAPOS STORE';
  const width = 760;
  const padX = 44;
  const contentW = width - padX * 2;
  const acc = customer ? computeCustomerAccounting(customer) : null;
  const payment = resolvePaymentSummary(bill);
  const isPaymentReceipt = bill.receiptKind === 'payment';
  const isUdharReceipt = bill.paymentMode === 'Udhar' || payment.remainingUdhar > 0;
  const balanceCtx =
    isUdharReceipt || isPaymentReceipt
      ? resolveReceiptBalanceContext(customer, bill)
      : { previousBalance: null, balanceAfterTransaction: null, isLatestEntry: true };
  const previousKhataBalance = balanceCtx.previousBalance;

  const effectiveItems =
    Array.isArray(bill.items) && bill.items.length > 0
      ? bill.items
      : [
          {
            name:
              String(bill.note || '').trim() ||
              (isPaymentReceipt
                ? 'Khata Payment Received'
                : bill.paymentMode === 'Cash'
                  ? 'Cash Sale'
                  : bill.paymentMode === 'Online'
                    ? 'Account Sale'
                    : 'Ration Items (Udhar)'),
            qtyLabel: '-',
            rate: Math.max(0, Math.round(bill.total || 0)),
            total: Math.max(0, Math.round(bill.total || 0)),
          },
        ];

  const cleanNote = String(bill.note || '').trim();
  const noteAlreadyShownInRow =
    Boolean(cleanNote) &&
    effectiveItems.length === 1 &&
    effectiveItems[0].name.trim().toLowerCase() === cleanNote.toLowerCase();
  const displayNoteText = cleanNote && !noteAlreadyShownInRow ? `Note: ${cleanNote}` : '';

  // Measure layout using a scratch canvas with exact draw fonts before sizing canvas
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = 100;
  const mctx = scratch.getContext('2d');
  if (!mctx) {
    throw new Error('Canvas 2D context unavailable for receipt generation');
  }

  mctx.font = '800 30px "Plus Jakarta Sans", Arial, sans-serif';
  const shopLines = wrapTextLines(mctx, displayShop.toUpperCase(), contentW - 32);

  mctx.font = '600 20px "Plus Jakarta Sans", Arial, sans-serif';
  const itemLayouts = effectiveItems.map((item) => {
    const nameLines = wrapTextLines(mctx, item.name, 295);
    const rowHeight = Math.max(44, nameLines.length * 26 + 14);
    return { item, nameLines, rowHeight };
  });

  mctx.font = '500 16px "Plus Jakarta Sans", Arial, sans-serif';
  const noteLines = displayNoteText ? wrapTextLines(mctx, displayNoteText, contentW - 20) : [];

  // Compute exact Y positions deterministically so long receipts never clip or overflow
  const headerStartY = 52;
  const shopLineStep = 36;
  const subtitleY = headerStartY + shopLines.length * shopLineStep + 2;
  const topDividerY = subtitleY + 24;
  const metaY = topDividerY + 26;
  const metaBoxH = customer?.phone ? 116 : 90;
  const tableHeaderY = metaY + metaBoxH + 24;
  const tableHeaderH = 40;
  const itemsStartY = tableHeaderY + tableHeaderH + 4;
  const itemsTotalHeight = itemLayouts.reduce((sum, row) => sum + row.rowHeight, 0);
  const postItemsY = itemsStartY + itemsTotalHeight;
  const noteBlockTopY = postItemsY + 12;
  const noteHeight = noteLines.length > 0 ? noteLines.length * 22 + 8 : 0;
  const summaryDividerY = postItemsY + 14 + noteHeight;
  const grandTotalY = summaryDividerY + 38;

  interface SummaryRow {
    label: string;
    value: string;
    labelColor: string;
    valueColor: string;
    labelFont: string;
    valueFont: string;
  }

  const summaryRows: SummaryRow[] = [];
  if (payment.paidAmount > 0 && !isPaymentReceipt) {
    summaryRows.push({
      label: 'Amount Paid',
      value: `Rs. ${payment.paidAmount.toLocaleString()}`,
      labelColor: '#047857',
      valueColor: '#047857',
      labelFont: '700 18px "Plus Jakarta Sans", Arial, sans-serif',
      valueFont: '700 19px "JetBrains Mono", monospace',
    });
  }
  if (payment.remainingUdhar > 0) {
    summaryRows.push({
      label: 'Remaining Udhar (Added to Khata)',
      value: `Rs. ${payment.remainingUdhar.toLocaleString()}`,
      labelColor: '#be123c',
      valueColor: '#be123c',
      labelFont: '700 18px "Plus Jakarta Sans", Arial, sans-serif',
      valueFont: '700 19px "JetBrains Mono", monospace',
    });
  }
  if (previousKhataBalance !== null) {
    const prevLabel =
      previousKhataBalance < 0
        ? 'Previous Khata Balance (Advance)'
        : 'Previous Khata Balance';
    const prevColor =
      previousKhataBalance > 0
        ? '#be123c'
        : previousKhataBalance < 0
          ? '#047857'
          : '#475569';
    summaryRows.push({
      label: prevLabel,
      value: formatPlainRupees(previousKhataBalance),
      labelColor: '#475569',
      valueColor: prevColor,
      labelFont: '600 18px "Plus Jakarta Sans", Arial, sans-serif',
      valueFont: '700 19px "JetBrains Mono", monospace',
    });
  }
  if (
    !balanceCtx.isLatestEntry &&
    balanceCtx.balanceAfterTransaction !== null
  ) {
    const afterBal = balanceCtx.balanceAfterTransaction;
    const afterLabel =
      afterBal > 0
        ? 'Balance After Transaction (Udhar)'
        : afterBal < 0
          ? 'Balance After Transaction (Advance)'
          : 'Balance After Transaction (Settled)';
    const afterColor =
      afterBal > 0 ? '#be123c' : afterBal < 0 ? '#047857' : '#475569';
    summaryRows.push({
      label: afterLabel,
      value: formatPlainRupees(afterBal),
      labelColor: '#334155',
      valueColor: afterColor,
      labelFont: '700 18px "Plus Jakarta Sans", Arial, sans-serif',
      valueFont: '700 19px "JetBrains Mono", monospace',
    });
  }
  if (acc) {
    const prefix =
      (isUdharReceipt || isPaymentReceipt) && balanceCtx.isLatestEntry
        ? 'Updated Khata Balance'
        : 'Current Khata Balance';
    const statusLabel =
      acc.status === 'DEBIT'
        ? `${prefix} (Udhar)`
        : acc.status === 'CREDIT'
          ? `${prefix} (Advance)`
          : `${prefix} (Settled)`;
    const statusColor =
      acc.status === 'DEBIT'
        ? '#be123c'
        : acc.status === 'CREDIT'
          ? '#047857'
          : '#475569';
    summaryRows.push({
      label: statusLabel,
      value: formatPlainRupees(acc.netBalance),
      labelColor: '#1e293b',
      valueColor: statusColor,
      labelFont: '700 18px "Plus Jakarta Sans", Arial, sans-serif',
      valueFont: '800 20px "JetBrains Mono", monospace',
    });
  }

  const summaryRuleY = summaryRows.length > 0 ? grandTotalY + 18 : grandTotalY;
  const firstSummaryRowY = summaryRows.length > 0 ? summaryRuleY + 32 : grandTotalY;
  const summaryRowStep = 34;
  const bottomDividerY =
    summaryRows.length > 0
      ? firstSummaryRowY + (summaryRows.length - 1) * summaryRowStep + 22
      : grandTotalY + 26;
  const footerY = bottomDividerY + 36;
  const totalHeight = Math.max(520, footerY + 54);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = totalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to allocate receipt canvas');
  }

  ctx.direction = 'ltr';

  // Crisp traditional paper background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, totalHeight);

  // Captured theme accent bar at top edge (immutable snapshot per receipt)
  ctx.fillStyle = resolveReceiptTopAccentColor(bill);
  ctx.fillRect(0, 0, width, 16);

  // Subtle paper border
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, totalHeight - 2);

  // Store Header
  let y = headerStartY;
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 30px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.textAlign = 'center';
  for (const line of shopLines) {
    ctx.fillText(line, width / 2, y);
    y += shopLineStep;
  }

  ctx.fillStyle = '#64748b';
  ctx.font = '600 16px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText(
    isPaymentReceipt ? 'PAYMENT RECEIPT · KHATAPOS' : 'DIGITAL BILL RECEIPT · KHATAPOS',
    width / 2,
    subtitleY
  );

  drawDashedDivider(ctx, padX, width - padX, topDividerY);

  // Customer Information Box
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(padX, metaY, contentW, metaBoxH);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(padX, metaY, contentW, metaBoxH);

  // Bill / Receipt # & Payment badge
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 20px "JetBrains Mono", monospace';
  ctx.fillText(
    isPaymentReceipt ? `RECEIPT #${bill.id}` : `BILL #${bill.id}`,
    padX + 18,
    metaY + 34
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = payment.remainingUdhar > 0 ? '#be123c' : '#047857';
  ctx.font = '700 17px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText(payment.modeBadge, width - padX - 18, metaY + 33);

  // Customer & Date
  ctx.textAlign = 'left';
  ctx.fillStyle = '#334155';
  ctx.font = '600 19px "Plus Jakarta Sans", Arial, sans-serif';
  const safeCust = (bill.customerName || 'Walk-in Customer').slice(0, 28);
  ctx.fillText(`Customer: ${safeCust}`, padX + 18, metaY + 68);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748b';
  ctx.font = '500 17px "JetBrains Mono", monospace';
  ctx.fillText(formatReceiptDate(bill.date), width - padX - 18, metaY + 68);

  if (customer?.phone) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748b';
    ctx.font = '500 16px "JetBrains Mono", monospace';
    ctx.fillText(`Phone: ${customer.phone}`, padX + 18, metaY + 98);
  }

  // Paper-receipt Product Table Header
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(padX, tableHeaderY, contentW, tableHeaderH);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, tableHeaderY);
  ctx.lineTo(width - padX, tableHeaderY);
  ctx.moveTo(padX, tableHeaderY + tableHeaderH);
  ctx.lineTo(width - padX, tableHeaderY + tableHeaderH);
  ctx.stroke();

  ctx.fillStyle = '#334155';
  ctx.font = '700 16px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(isPaymentReceipt ? 'DESCRIPTION' : 'PRODUCT', padX + 10, tableHeaderY + 26);
  ctx.textAlign = 'right';
  ctx.fillText('QTY', padX + 435, tableHeaderY + 26);
  ctx.fillText('RATE', padX + 545, tableHeaderY + 26);
  ctx.fillText('TOTAL', width - padX - 10, tableHeaderY + 26);

  // Compact Paper-Style Product Rows
  let rowY = itemsStartY;
  for (let idx = 0; idx < itemLayouts.length; idx += 1) {
    const { item, nameLines, rowHeight } = itemLayouts[idx];
    if (idx % 2 === 1) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(padX, rowY, contentW, rowHeight);
    }

    ctx.textAlign = 'left';
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 20px "Plus Jakarta Sans", Arial, sans-serif';
    let textY = rowY + 27;
    for (const line of nameLines) {
      ctx.fillText(line, padX + 10, textY);
      textY += 26;
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = '#475569';
    ctx.font = '500 18px "JetBrains Mono", monospace';
    ctx.fillText(String(item.qtyLabel || '-'), padX + 435, rowY + 27);
    ctx.fillText(`${Math.round(item.rate || 0)}`, padX + 545, rowY + 27);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 20px "JetBrains Mono", monospace';
    ctx.fillText(`Rs.${Math.round(item.total).toLocaleString()}`, width - padX - 10, rowY + 27);

    // Subtle row separator hairline for clear visual alignment across long receipts
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, rowY + rowHeight);
    ctx.lineTo(width - padX, rowY + rowHeight);
    ctx.stroke();

    rowY += rowHeight;
  }

  if (noteLines.length > 0) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#475569';
    ctx.font = '500 16px "Plus Jakarta Sans", Arial, sans-serif';
    let ny = noteBlockTopY + 14;
    for (const nLine of noteLines) {
      ctx.fillText(nLine, padX + 10, ny);
      ny += 22;
    }
  }

  // Open Paper Financial Summary
  drawDashedDivider(ctx, padX, width - padX, summaryDividerY, '#94a3b8');

  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 24px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText(isPaymentReceipt ? 'TOTAL PAID' : 'GRAND TOTAL', padX + 10, grandTotalY);
  ctx.textAlign = 'right';
  ctx.font = '800 26px "JetBrains Mono", monospace';
  ctx.fillText(`Rs. ${Math.round(bill.total).toLocaleString()}`, width - padX - 10, grandTotalY);

  if (summaryRows.length > 0) {
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX + 10, summaryRuleY);
    ctx.lineTo(width - padX - 10, summaryRuleY);
    ctx.stroke();

    let sy = firstSummaryRowY;
    for (const row of summaryRows) {
      ctx.textAlign = 'left';
      ctx.fillStyle = row.labelColor;
      ctx.font = row.labelFont;
      ctx.fillText(row.label, padX + 10, sy);

      ctx.textAlign = 'right';
      ctx.fillStyle = row.valueColor;
      ctx.font = row.valueFont;
      ctx.fillText(row.value, width - padX - 10, sy);
      sy += summaryRowStep;
    }
  }

  drawDashedDivider(ctx, padX, width - padX, bottomDividerY, '#cbd5e1');

  // Footer
  ctx.textAlign = 'center';
  ctx.fillStyle = '#475569';
  ctx.font = '600 17px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('Thank you for your business!', width / 2, footerY);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 14px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('Verified Digital Invoice · KhataPOS', width / 2, footerY + 24);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.91);
  return {
    dataUrl,
    mimeType: 'image/jpeg',
    width,
    height: totalHeight,
  };
}

export function createReceiptPdfBlob(artifact: GeneratedReceiptArtifact): Blob {
  const pageWidthMm = 140;
  const marginMm = 8;
  const drawWidthMm = pageWidthMm - marginMm * 2;
  const drawHeightMm = Math.max(40, (artifact.height / Math.max(1, artifact.width)) * drawWidthMm);
  const pageHeightMm = Math.max(110, Math.ceil(drawHeightMm + marginMm * 2));

  const doc = new jsPDF({
    orientation: pageHeightMm >= pageWidthMm ? 'portrait' : 'landscape',
    unit: 'mm',
    format: [pageWidthMm, pageHeightMm],
    compress: true,
  });

  const format = artifact.mimeType.includes('png') ? 'PNG' : 'JPEG';
  doc.addImage(artifact.dataUrl, format, marginMm, marginMm, drawWidthMm, drawHeightMm, undefined, 'FAST');
  return doc.output('blob');
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

export async function blobToBase64DataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to encode file for sharing'));
    reader.readAsDataURL(blob);
  });
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  if (!blob || blob.size <= 0) {
    throw new Error('Generated file is empty');
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
  }, 500);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 30000);
}

export interface SavePdfResult {
  status: 'native' | 'picker' | 'download' | 'cancelled';
  location?: 'downloads' | 'document_picker' | 'browser';
  fileName: string;
}

export async function savePdfArtifact(params: {
  blob: Blob;
  fileName: string;
}): Promise<SavePdfResult> {
  if (!params.blob || params.blob.size <= 0) {
    throw new Error('Generated PDF is empty');
  }

  const headerBytes = new Uint8Array(await params.blob.slice(0, 5).arrayBuffer());
  const header = String.fromCharCode(...headerBytes);
  if (header !== '%PDF-') {
    throw new Error('Generated file is not a valid PDF document');
  }

  const pdfBlob =
    params.blob.type === 'application/pdf'
      ? params.blob
      : new Blob([params.blob], { type: 'application/pdf' });

  const bridge = getReceiptBridgePlugin();
  if (bridge && typeof bridge.savePdfFile === 'function') {
    const base64Data = await blobToBase64DataUrl(pdfBlob);
    const res = await bridge.savePdfFile({
      base64Data,
      fileName: params.fileName,
    });
    if (res?.cancelled) {
      return { status: 'cancelled', fileName: params.fileName };
    }
    if (res?.saved) {
      return {
        status: 'native',
        location: res.location === 'downloads' ? 'downloads' : 'document_picker',
        fileName: res.fileName || params.fileName,
      };
    }
  }

  triggerBlobDownload(pdfBlob, params.fileName);
  return {
    status: 'download',
    location: 'browser',
    fileName: params.fileName,
  };
}

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob | string) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

export async function saveBackupJsonFile(params: {
  jsonContent: string;
  fileName: string;
}): Promise<'native' | 'picker' | 'download' | 'cancelled'> {
  const bridge = getReceiptBridgePlugin();
  if (bridge && typeof bridge.saveBackupFile === 'function') {
    const res = await bridge.saveBackupFile({
      fileName: params.fileName,
      jsonContent: params.jsonContent,
    });
    if (res?.cancelled) return 'cancelled';
    if (res?.saved) return 'native';
  }

  const blob = new Blob([params.jsonContent], { type: 'application/json' });

  if (typeof window !== 'undefined') {
    const pickerWin = window as SaveFilePickerWindow;
    if (typeof pickerWin.showSaveFilePicker === 'function') {
      try {
        const handle = await pickerWin.showSaveFilePicker({
          suggestedName: params.fileName,
          types: [
            {
              description: 'KhataPOS JSON Backup',
              accept: { 'application/json': ['.json'] },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return 'picker';
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return 'cancelled';
        }
        // Cross-origin iframes (e.g. preview frames) block showSaveFilePicker with SecurityError;
        // fall through cleanly to standard browser file download.
      }
    }
  }

  triggerBlobDownload(blob, params.fileName);
  return 'download';
}

export async function shareImageOrPdfArtifact(params: {
  dataUrl?: string;
  blob?: Blob;
  fileName: string;
  mimeType: string;
  title: string;
  text?: string;
}): Promise<'native' | 'webshare' | 'download'> {
  const bridge = getReceiptBridgePlugin();
  if (bridge) {
    const base64Data =
      params.dataUrl || (params.blob ? await blobToBase64DataUrl(params.blob) : '');
    if (!base64Data) throw new Error('No shareable file content found');
    await bridge.shareFile({
      base64Data,
      fileName: params.fileName,
      mimeType: params.mimeType,
      title: params.title,
      text: params.text,
    });
    return 'native';
  }

  const blob =
    params.blob || (params.dataUrl ? await dataUrlToBlob(params.dataUrl) : null);
  if (!blob) throw new Error('No file data available');

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([blob], params.fileName, { type: params.mimeType });
      const navWithCanShare = navigator as Navigator & {
        canShare?: (data?: ShareData) => boolean;
      };
      if (!navWithCanShare.canShare || navWithCanShare.canShare({ files: [file] })) {
        await navigator.share({
          title: params.title,
          text: params.text,
          files: [file],
        });
        return 'webshare';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      // Fall through cleanly to file download when Web Share file sharing is unsupported
    }
  }

  triggerBlobDownload(blob, params.fileName);
  return 'download';
}

export async function printReceiptArtifact(params: {
  dataUrl: string;
  jobName: string;
}): Promise<'native' | 'web'> {
  const bridge = getReceiptBridgePlugin();
  if (bridge) {
    await bridge.printReceipt({
      base64Data: params.dataUrl,
      jobName: params.jobName,
    });
    return 'native';
  }

  window.print();
  return 'web';
}

export async function printPdfArtifact(params: {
  blob: Blob;
  fallbackPageDataUrl?: string;
  pageCount?: number;
  jobName: string;
}): Promise<'native' | 'web'> {
  const bridge = getReceiptBridgePlugin();
  if (bridge) {
    if (typeof bridge.printPdf === 'function') {
      const base64Data = await blobToBase64DataUrl(params.blob);
      await bridge.printPdf({
        base64Data,
        jobName: params.jobName,
        pageCount: params.pageCount,
      });
      return 'native';
    }
    if (params.fallbackPageDataUrl) {
      await bridge.printReceipt({
        base64Data: params.fallbackPageDataUrl,
        jobName: params.jobName,
      });
      return 'native';
    }
  }

  window.print();
  return 'web';
}
