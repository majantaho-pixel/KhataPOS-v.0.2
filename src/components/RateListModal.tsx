import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Download, Printer, Share2, X } from 'lucide-react';
import type { Product } from '../types';
import {
  buildRateListLayoutPlan,
  createRateListPdfBlob,
  renderRateListPreviewImages,
} from '../utils/rateListPdf';
import {
  printPdfArtifact,
  savePdfArtifact,
  shareImageOrPdfArtifact,
} from '../utils/receiptGenerator';

interface RateListModalProps {
  shopName: string;
  products: Product[];
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export const RateListModal: React.FC<RateListModalProps> = ({
  shopName,
  products,
  onClose,
  onNotify,
}) => {
  const [busyAction, setBusyAction] = useState<'download' | 'share' | 'print' | null>(null);
  const displayShop = shopName.trim() || 'KhataPOS';

  const plan = useMemo(
    () => buildRateListLayoutPlan({ products, shopName: displayShop }),
    [products, displayShop]
  );

  const previewUrls = useMemo(() => {
    try {
      return renderRateListPreviewImages(plan);
    } catch {
      return [];
    }
  }, [plan]);

  const safeSlug = displayShop
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'KhataPOS';
  const fileName = `${safeSlug}_Rate_List.pdf`;

  const handleDownloadPdf = async () => {
    if (plan.totalProducts === 0) {
      onNotify('Add products in Stock before generating a Rate List');
      return;
    }
    setBusyAction('download');
    try {
      const { blob } = createRateListPdfBlob(plan);
      const saved = await savePdfArtifact({ blob, fileName });
      if (saved.status === 'cancelled') {
        onNotify('PDF download cancelled');
      } else if (saved.location === 'downloads') {
        onNotify(`Saved ${saved.fileName} to Downloads (${plan.totalProducts} items)`);
      } else {
        onNotify(`Rate List PDF downloaded (${plan.totalProducts} items)`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save Rate List PDF');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSharePdf = async () => {
    if (plan.totalProducts === 0) {
      onNotify('Add products in Stock before sharing a Rate List');
      return;
    }
    setBusyAction('share');
    try {
      const { blob } = createRateListPdfBlob(plan);
      const res = await shareImageOrPdfArtifact({
        blob,
        fileName,
        mimeType: 'application/pdf',
        title: `${displayShop} · Rate List PDF`,
        text: `${displayShop} Rate List (${plan.totalProducts} active items)`,
      });
      if (res === 'download') {
        onNotify('Rate List PDF saved — share it directly with customers');
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        onNotify(err instanceof Error ? err.message : 'Unable to share Rate List PDF');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrint = async () => {
    if (plan.totalProducts === 0) {
      onNotify('Add products in Stock before printing a Rate List');
      return;
    }
    setBusyAction('print');
    try {
      const { blob } = createRateListPdfBlob(plan);
      await printPdfArtifact({
        blob,
        fallbackPageDataUrl: previewUrls[0],
        pageCount: plan.pages.length,
        jobName: `${displayShop} - Rate List`,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to print Rate List');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 dark:bg-slate-950/80 backdrop-blur-xs print-modal-root"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="rate-list-modal-title"
    >
      <div
        className="w-full sm:max-w-2xl khata-card dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-4 sm:p-6 shadow-2xl max-h-[92dvh] overflow-y-auto print-only-receipt"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto mb-3 sm:hidden no-print" />

        <div className="flex items-center justify-between gap-3 mb-3 no-print">
          <div>
            <h3 id="rate-list-modal-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Customer Rate List (A4 PDF)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {plan.totalProducts} active items · Two side-by-side price groups · Customer selling rates only
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close rate list"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d] hover:text-slate-900 dark:hover:text-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {plan.exceedsSinglePage && (
          <div className="mb-3 p-3 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/35 rounded-xl flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200 no-print">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <strong>Large Catalog ({plan.totalProducts} items):</strong> To keep print legible
              (single A4 page max ~{plan.singlePageMaxItems} items), all{' '}
              {plan.totalProducts} products are cleanly arranged across{' '}
              <strong>{plan.pages.length} A4 pages</strong> so nothing is cut off or omitted.
            </div>
          </div>
        )}

        {plan.totalProducts === 0 ? (
          <div className="py-10 text-center khata-surface-muted border border-slate-200 dark:border-[#273545] rounded-2xl text-sm text-slate-500 dark:text-slate-400 mb-4">
            No active products with prices yet. Add products in Stock first to generate a Rate List.
          </div>
        ) : (
          <div className="space-y-3 mb-4 max-h-[52dvh] overflow-y-auto rounded-xl border border-slate-200 dark:border-[#273545] bg-slate-100 dark:bg-[#0e151d] p-2 sm:p-3 print-only-receipt print-a4-scroll">
            {previewUrls.map((src, idx) => (
              <div
                key={`ratelist-page-${idx}`}
                className="bg-white rounded-lg overflow-hidden shadow-xs border border-slate-200 dark:border-[#273545]"
              >
                <img
                  src={src}
                  alt={`${displayShop} Rate List Page ${idx + 1}`}
                  className="w-full h-auto block print-a4-sheet"
                />
              </div>
            ))}
          </div>
        )}

        <div className="space-y-2.5 no-print">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              disabled={busyAction !== null || plan.totalProducts === 0}
              onClick={() => void handleDownloadPdf()}
              className="min-h-[46px] px-4 py-2.5 khata-btn-primary disabled:opacity-50 text-white font-bold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>{busyAction === 'download' ? 'Saving...' : 'Download PDF'}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null || plan.totalProducts === 0}
              onClick={() => void handleSharePdf()}
              className="min-h-[46px] px-4 py-2.5 bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-50 text-white font-bold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors"
            >
              <Share2 className="w-4 h-4" />
              <span>{busyAction === 'share' ? 'Sharing...' : 'Share PDF'}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null || plan.totalProducts === 0}
              onClick={() => void handlePrint()}
              className="min-h-[46px] px-4 py-2.5 khata-card-interactive border border-slate-200 dark:border-[#273545] disabled:opacity-50 text-slate-800 dark:text-slate-100 font-semibold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors"
            >
              <Printer className="w-4 h-4" />
              <span>{busyAction === 'print' ? 'Printing...' : 'Print'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[42px] khata-surface-muted hover:opacity-90 border border-slate-200 dark:border-[#273545] text-slate-800 dark:text-slate-100 font-semibold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors"
          >
            <Check className="w-4 h-4" />
            <span>Done</span>
          </button>
        </div>
      </div>
    </div>
  );
};
