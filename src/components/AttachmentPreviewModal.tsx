import React, { useState } from 'react';
import { X, Share2, FileText, Printer, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import type { LedgerAttachment } from '../types';
import {
  createReceiptPdfBlob,
  printReceiptArtifact,
  shareImageOrPdfArtifact,
} from '../utils/receiptGenerator';

interface AttachmentPreviewModalProps {
  attachment: LedgerAttachment;
  title: string;
  subtitle?: string;
  amountLabel?: string;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

export const AttachmentPreviewModal: React.FC<AttachmentPreviewModalProps> = ({
  attachment,
  title,
  subtitle,
  amountLabel,
  onClose,
  onNotify,
}) => {
  const [zoom, setZoom] = useState<number>(1);
  const [busyAction, setBusyAction] = useState<'share' | 'pdf' | 'print' | null>(null);

  const safeBaseName =
    attachment.type === 'MANUAL_UDHAR_BILL'
      ? `KhataPOS_Manual_Bill_${attachment.transactionId}`
      : `KhataPOS_Receipt_${attachment.billId || attachment.transactionId}`;

  const handleShareImage = async () => {
    setBusyAction('share');
    try {
      const ext = attachment.mimeType.includes('png') ? 'png' : 'jpg';
      const result = await shareImageOrPdfArtifact({
        dataUrl: attachment.dataUrl,
        fileName: `${safeBaseName}.${ext}`,
        mimeType: attachment.mimeType,
        title,
        text: amountLabel ? `${title} · ${amountLabel}` : title,
      });
      if (result === 'download') {
        onNotify?.('Bill image downloaded for sharing');
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        onNotify?.(err instanceof Error ? err.message : 'Unable to share bill image');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSharePdf = async () => {
    setBusyAction('pdf');
    try {
      const pdfBlob = createReceiptPdfBlob({
        dataUrl: attachment.dataUrl,
        mimeType: attachment.mimeType,
        width: attachment.width || 760,
        height: attachment.height || 1000,
      });
      const result = await shareImageOrPdfArtifact({
        blob: pdfBlob,
        fileName: `${safeBaseName}.pdf`,
        mimeType: 'application/pdf',
        title: `${title} PDF`,
      });
      if (result === 'download') {
        onNotify?.('PDF downloaded');
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        onNotify?.(err instanceof Error ? err.message : 'Unable to generate PDF');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrint = async () => {
    setBusyAction('print');
    try {
      await printReceiptArtifact({
        dataUrl: attachment.dataUrl,
        jobName: title,
      });
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Unable to start printing');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-950/70 dark:bg-slate-950/85 backdrop-blur-xs print-modal-root"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="attachment-preview-title"
    >
      <div
        className="w-full sm:max-w-xl bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 shadow-2xl max-h-[94dvh] flex flex-col print-only-receipt"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 dark:border-[#273545] no-print">
          <div className="min-w-0">
            <h3 id="attachment-preview-title" className="text-base font-bold text-slate-900 dark:text-slate-100 truncate">
              {title}
            </h3>
            {(subtitle || amountLabel) && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
                {subtitle}
                {subtitle && amountLabel ? ' · ' : ''}
                {amountLabel && <span className="font-bold text-slate-800 dark:text-slate-200">{amountLabel}</span>}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close attachment preview"
            className="min-h-[40px] min-w-[40px] -mr-1 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d] hover:text-slate-900 dark:hover:text-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Zoom Toolbar */}
        <div className="flex items-center justify-between gap-2 py-2.5 no-print">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
            {attachment.type === 'MANUAL_UDHAR_BILL' ? 'Handwritten Udhar Photo' : 'Digital Receipt'}
          </span>
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#192330] p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
              disabled={zoom <= 1}
              aria-label="Zoom out"
              className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#233041] disabled:opacity-40"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="px-2 text-xs font-bold tabular-nums text-slate-700 dark:text-slate-200">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.5).toFixed(1))))}
              disabled={zoom >= 2.5}
              aria-label="Zoom in"
              className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#233041] disabled:opacity-40"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            {zoom !== 1 && (
              <button
                type="button"
                onClick={() => setZoom(1)}
                aria-label="Reset zoom"
                className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#233041]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Aspect-Ratio Preserved Preview */}
        <div className="flex-1 min-h-0 overflow-auto bg-slate-100 dark:bg-[#0e151d] rounded-xl border border-slate-200 dark:border-[#273545] p-2 sm:p-3 mb-3 flex items-start justify-center print-only-receipt">
          <img
            src={attachment.dataUrl}
            alt={title}
            style={{ width: `${Math.round(zoom * 100)}%` }}
            className="h-auto max-w-none rounded-lg shadow-xs bg-white object-contain transition-[width] duration-150 print-receipt-image"
          />
        </div>

        {/* Action Buttons */}
        <div className="grid grid-cols-3 gap-2 no-print">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleShareImage()}
            className="min-h-[44px] px-2.5 py-2 bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-60 text-white font-bold text-xs sm:text-sm rounded-xl flex items-center justify-center gap-1.5"
          >
            <Share2 className="w-4 h-4 shrink-0" />
            <span>{busyAction === 'share' ? 'Sharing...' : 'Share'}</span>
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleSharePdf()}
            className="min-h-[44px] px-2.5 py-2 bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] disabled:opacity-60 text-slate-800 dark:text-slate-100 font-semibold text-xs sm:text-sm rounded-xl flex items-center justify-center gap-1.5"
          >
            <FileText className="w-4 h-4 shrink-0" />
            <span>{busyAction === 'pdf' ? 'Saving...' : 'PDF'}</span>
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handlePrint()}
            className="min-h-[44px] px-2.5 py-2 bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 disabled:opacity-60 text-white font-semibold text-xs sm:text-sm rounded-xl flex items-center justify-center gap-1.5"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span>{busyAction === 'print' ? 'Printing...' : 'Print'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
