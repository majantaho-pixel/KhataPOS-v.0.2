import { jsPDF } from 'jspdf';
import type { Bill, Customer } from '../types.ts';
import { formatDate } from '../data/defaultData.ts';
import {
  computeCustomerAccounting,
  formatPlainRupees,
} from './ledgerAccounting.ts';

export interface GeneratedReceiptArtifact {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

interface ReceiptBridgeNative {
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
}

function getReceiptBridgePlugin(): ReceiptBridgeNative | null {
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

function resolvePaymentSummary(bill: Bill): {
  modeBadge: string;
  paidAmount: number;
  remainingUdhar: number;
} {
  const total = Math.max(0, Math.round(bill.total || 0));
  if (bill.paymentMode === 'Cash') {
    const paid = typeof bill.paidAmount === 'number' ? Math.min(total, Math.max(0, Math.round(bill.paidAmount))) : total;
    return { modeBadge: 'CASH · PAID', paidAmount: paid, remainingUdhar: Math.max(0, total - paid) };
  }
  if (bill.paymentMode === 'Online') {
    const paid = typeof bill.paidAmount === 'number' ? Math.min(total, Math.max(0, Math.round(bill.paidAmount))) : total;
    return { modeBadge: 'ONLINE · PAID', paidAmount: paid, remainingUdhar: Math.max(0, total - paid) };
  }
  const paid = typeof bill.paidAmount === 'number' ? Math.min(total, Math.max(0, Math.round(bill.paidAmount))) : 0;
  const remaining = Math.max(0, total - paid);
  if (paid > 0 && remaining > 0) {
    return { modeBadge: 'PARTIAL UDHAR', paidAmount: paid, remainingUdhar: remaining };
  }
  if (paid >= total && total > 0) {
    return { modeBadge: 'UDHAR · SETTLED', paidAmount: paid, remainingUdhar: 0 };
  }
  return { modeBadge: 'UDHAR (KHATA)', paidAmount: paid, remainingUdhar: remaining };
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

  // Measure layout using a scratch canvas before sizing final canvas dynamically
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = 100;
  const mctx = scratch.getContext('2d');
  if (!mctx) {
    throw new Error('Canvas 2D context unavailable for receipt generation');
  }

  mctx.font = '600 22px "Plus Jakarta Sans", Arial, sans-serif';
  const shopLines = wrapTextLines(mctx, displayShop.toUpperCase(), contentW - 40);

  mctx.font = '600 20px "Plus Jakarta Sans", Arial, sans-serif';
  const itemLayouts = bill.items.map((item) => {
    const nameLines = wrapTextLines(mctx, item.name, 295);
    const rowHeight = Math.max(46, nameLines.length * 26 + 18);
    return { item, nameLines, rowHeight };
  });

  const itemsTotalHeight = itemLayouts.reduce((sum, row) => sum + row.rowHeight, 0);
  const headerHeight = 112 + shopLines.length * 34;
  const metaHeight = customer?.phone ? 156 : 126;
  const tableHeaderHeight = 46;
  const summaryLinesCount =
    1 +
    (payment.paidAmount > 0 ? 1 : 0) +
    (payment.remainingUdhar > 0 ? 1 : 0) +
    (acc ? 1 : 0);
  const summaryHeight = 44 + summaryLinesCount * 38;
  const footerHeight = 96;
  const totalHeight = Math.max(
    520,
    headerHeight + metaHeight + tableHeaderHeight + itemsTotalHeight + summaryHeight + footerHeight
  );

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = totalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to allocate receipt canvas');
  }

  // Crisp paper background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, totalHeight);

  // Emerald brand accent bar at top edge
  ctx.fillStyle = '#047857';
  ctx.fillRect(0, 0, width, 16);

  // Outer subtle border
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, totalHeight - 2);

  let y = 52;

  // Store Header
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 30px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.textAlign = 'center';
  for (const line of shopLines) {
    ctx.fillText(line, width / 2, y);
    y += 34;
  }

  ctx.fillStyle = '#64748b';
  ctx.font = '600 17px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('DIGITAL BILL RECEIPT · KHATAPOS', width / 2, y + 2);
  y += 28;

  drawDashedDivider(ctx, padX, width - padX, y);
  y += 28;

  // Invoice Metadata Card
  ctx.fillStyle = '#f8fafc';
  const metaBoxH = customer?.phone ? 116 : 90;
  ctx.fillRect(padX, y, contentW, metaBoxH);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(padX, y, contentW, metaBoxH);

  // Bill # & Payment badge
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 20px "JetBrains Mono", monospace';
  ctx.fillText(`BILL #${bill.id}`, padX + 18, y + 34);

  ctx.textAlign = 'right';
  ctx.fillStyle =
    payment.remainingUdhar > 0
      ? '#be123c'
      : '#047857';
  ctx.font = '700 17px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText(payment.modeBadge, width - padX - 18, y + 33);

  // Customer & Date
  ctx.textAlign = 'left';
  ctx.fillStyle = '#334155';
  ctx.font = '600 19px "Plus Jakarta Sans", Arial, sans-serif';
  const safeCust = (bill.customerName || 'Walk-in Customer').slice(0, 28);
  ctx.fillText(`Customer: ${safeCust}`, padX + 18, y + 68);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748b';
  ctx.font = '500 17px "JetBrains Mono", monospace';
  ctx.fillText(formatDate(bill.date) || bill.date.slice(0, 16), width - padX - 18, y + 68);

  if (customer?.phone) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748b';
    ctx.font = '500 16px "JetBrains Mono", monospace';
    ctx.fillText(`Phone: ${customer.phone}`, padX + 18, y + 98);
  }

  y += metaBoxH + 26;

  // Item Table Header
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(padX, y, contentW, 40);
  ctx.fillStyle = '#475569';
  ctx.font = '700 16px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('PRODUCT', padX + 12, y + 26);
  ctx.textAlign = 'right';
  ctx.fillText('QTY', padX + 435, y + 26);
  ctx.fillText('RATE', padX + 545, y + 26);
  ctx.fillText('TOTAL', width - padX - 12, y + 26);
  y += 46;

  // Item Rows
  for (let idx = 0; idx < itemLayouts.length; idx += 1) {
    const { item, nameLines, rowHeight } = itemLayouts[idx];
    if (idx % 2 === 1) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(padX, y - 4, contentW, rowHeight);
    }

    ctx.textAlign = 'left';
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 19px "Plus Jakarta Sans", Arial, sans-serif';
    let textY = y + 24;
    for (const line of nameLines) {
      ctx.fillText(line, padX + 12, textY);
      textY += 25;
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = '#475569';
    ctx.font = '500 18px "JetBrains Mono", monospace';
    ctx.fillText(String(item.qtyLabel || '-'), padX + 435, y + 25);
    ctx.fillText(`${Math.round(item.rate || 0)}`, padX + 545, y + 25);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 19px "JetBrains Mono", monospace';
    ctx.fillText(`Rs.${Math.round(item.total).toLocaleString()}`, width - padX - 12, y + 25);

    y += rowHeight;
  }

  y += 10;
  drawDashedDivider(ctx, padX, width - padX, y, '#94a3b8');
  y += 28;

  // Totals Summary Box
  ctx.fillStyle = '#f8fafc';
  const sumBoxH = summaryLinesCount * 38 + 24;
  ctx.fillRect(padX, y, contentW, sumBoxH);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(padX, y, contentW, sumBoxH);

  let sy = y + 36;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 24px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('GRAND TOTAL', padX + 18, sy);
  ctx.textAlign = 'right';
  ctx.font = '800 26px "JetBrains Mono", monospace';
  ctx.fillText(`Rs. ${Math.round(bill.total).toLocaleString()}`, width - padX - 18, sy);
  sy += 38;

  if (payment.paidAmount > 0) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#047857';
    ctx.font = '700 19px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText('Amount Paid', padX + 18, sy);
    ctx.textAlign = 'right';
    ctx.font = '700 20px "JetBrains Mono", monospace';
    ctx.fillText(`Rs. ${payment.paidAmount.toLocaleString()}`, width - padX - 18, sy);
    sy += 38;
  }

  if (payment.remainingUdhar > 0) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#be123c';
    ctx.font = '700 19px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText('Remaining Udhar (Added to Khata)', padX + 18, sy);
    ctx.textAlign = 'right';
    ctx.font = '700 20px "JetBrains Mono", monospace';
    ctx.fillText(`Rs. ${payment.remainingUdhar.toLocaleString()}`, width - padX - 18, sy);
    sy += 38;
  }

  if (acc) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#334155';
    ctx.font = '700 18px "Plus Jakarta Sans", Arial, sans-serif';
    const statusLabel =
      acc.status === 'DEBIT'
        ? 'Updated Khata Balance (Udhar)'
        : acc.status === 'CREDIT'
          ? 'Updated Khata Balance (Advance)'
          : 'Updated Khata Balance (Settled)';
    ctx.fillText(statusLabel, padX + 18, sy);
    ctx.textAlign = 'right';
    ctx.fillStyle =
      acc.status === 'DEBIT'
        ? '#be123c'
        : acc.status === 'CREDIT'
          ? '#047857'
          : '#475569';
    ctx.font = '800 20px "JetBrains Mono", monospace';
    ctx.fillText(formatPlainRupees(acc.netBalance), width - padX - 18, sy);
  }

  y += sumBoxH + 34;

  // Footer
  ctx.textAlign = 'center';
  ctx.fillStyle = '#64748b';
  ctx.font = '600 17px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('Thank you for your business!', width / 2, y);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 14px "Plus Jakarta Sans", Arial, sans-serif';
  ctx.fillText('Verified Digital Invoice · KhataPOS', width / 2, y + 24);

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
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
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
