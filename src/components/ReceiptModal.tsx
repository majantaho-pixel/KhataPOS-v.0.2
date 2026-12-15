import React, { useMemo, useState } from 'react';
import { X, Printer, Share2, FileText, MessageCircle, Check } from 'lucide-react';
import { Bill, Customer } from '../types';
import { formatDate, formatWaPhone } from '../data/defaultData';
import {
  computeCustomerAccounting,
  formatShareBalanceText,
} from '../utils/ledgerAccounting';
import {
  createReceiptPdfBlob,
  generateReceiptCanvasData,
  printReceiptArtifact,
  shareImageOrPdfArtifact,
} from '../utils/receiptGenerator';

interface ReceiptModalProps {
  shopName: string;
  bill: Bill;
  customer: Customer | null;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  shopName,
  bill,
  customer,
  onClose,
  onNotify,
}) => {
  const [busyAction, setBusyAction] = useState<'share' | 'pdf' | 'print' | null>(null);
  const [renderNonce, setRenderNonce] = useState(0);
  const displayShop = shopName.trim() || 'KhataPOS';
  const customerAcc = customer ? computeCustomerAccounting(customer) : null;

  const { artifact, renderError } = useMemo(() => {
    try {
      const data = generateReceiptCanvasData({
        shopName,
        bill,
        customer,
      });
      return { artifact: data, renderError: null as string | null };
    } catch (err) {
      return {
        artifact: null,
        renderError: err instanceof Error ? err.message : 'Unable to generate receipt image',
      };
    }
  }, [shopName, bill, customer, renderNonce]);

  const isPaymentReceipt = bill.receiptKind === 'payment';

  const waLines = [
    `*${displayShop}*`,
    isPaymentReceipt
      ? `Payment Receipt #${bill.id}`
      : `Bill #${bill.id} (${bill.paymentMode})`,
    `Date: ${formatDate(bill.date) || bill.date.slice(0, 16)}`,
    `Customer: ${bill.customerName}`,
    `----------------`,
    ...bill.items.map((i) => `${i.name} (${i.qtyLabel}) - Rs. ${i.total}`),
    bill.note &&
    !(bill.items.length === 1 && bill.items[0].name.trim().toLowerCase() === bill.note.trim().toLowerCase())
      ? `Note: ${bill.note}`
      : '',
    `----------------`,
    isPaymentReceipt
      ? `*Amount Paid: Rs. ${bill.total}*`
      : `*Total Bill: Rs. ${bill.total}*`,
    !isPaymentReceipt &&
    typeof bill.paidAmount === 'number' &&
    bill.paymentMode === 'Udhar' &&
    bill.paidAmount > 0
      ? `Cash Paid: Rs. ${bill.paidAmount} · Remaining Udhar: Rs. ${Math.max(0, bill.total - bill.paidAmount)}`
      : '',
    customerAcc ? `Current Khata Balance: ${formatShareBalanceText(customerAcc.netBalance)}` : '',
    `Thank you for shopping!`,
  ]
    .filter(Boolean)
    .join('\n');

  const waPhone = customer ? formatWaPhone(customer.phone) : '';
  const waUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(waLines)}`;

  const handleShareImage = async () => {
    if (!artifact) {
      onNotify?.('Receipt image not ready — tap Retry Render first');
      return;
    }
    setBusyAction('share');
    try {
      const result = await shareImageOrPdfArtifact({
        dataUrl: artifact.dataUrl,
        fileName: `KhataPOS_Receipt_${bill.id}.jpg`,
        mimeType: artifact.mimeType,
        title: `${displayShop} · Bill #${bill.id}`,
        text: `${displayShop} · Bill #${bill.id} · Rs. ${bill.total.toLocaleString()}`,
      });
      if (result === 'download') {
        onNotify?.('Receipt image saved — share it on WhatsApp');
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        onNotify?.(err instanceof Error ? err.message : 'Unable to share receipt image');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveOrSharePdf = async () => {
    if (!artifact) {
      onNotify?.('Receipt image not ready — tap Retry Render first');
      return;
    }
    setBusyAction('pdf');
    try {
      const pdfBlob = createReceiptPdfBlob(artifact);
      const result = await shareImageOrPdfArtifact({
        blob: pdfBlob,
        fileName: `KhataPOS_Receipt_${bill.id}.pdf`,
        mimeType: 'application/pdf',
        title: `${displayShop} · Bill #${bill.id} (PDF)`,
      });
      if (result === 'download') {
        onNotify?.(`Receipt PDF downloaded (Bill #${bill.id})`);
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        onNotify?.(err instanceof Error ? err.message : 'Unable to generate receipt PDF');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrint = async () => {
    if (!artifact) {
      window.print();
      return;
    }
    setBusyAction('print');
    try {
      await printReceiptArtifact({
        dataUrl: artifact.dataUrl,
        jobName: `${displayShop} - Bill ${bill.id}`,
      });
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Unable to print receipt');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 dark:bg-slate-950/75 backdrop-blur-xs print-modal-root"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div
        className="w-full sm:max-w-md bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-4 sm:p-6 shadow-2xl max-h-[92dvh] overflow-y-auto print-only-receipt"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto mb-3 sm:hidden no-print" />

        <div className="flex items-center justify-between mb-3 no-print">
          <div>
            <h3 id="receipt-modal-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {isPaymentReceipt ? 'Payment Receipt' : 'Digital Receipt'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isPaymentReceipt
                ? `Receipt #${bill.id} · ${formatDate(bill.date) || bill.date.slice(0, 16)}`
                : `Bill #${bill.id} · ${bill.paymentMode}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d] hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Unified Digital Receipt Image (identical visual drives Preview, WhatsApp Share, PDF & Print) */}
        <div className="mb-4 rounded-xl overflow-hidden border border-slate-200 dark:border-[#273545] bg-slate-50 dark:bg-[#0e151d] print-only-receipt">
          {artifact ? (
            <img
              src={artifact.dataUrl}
              alt={`Digital receipt for bill ${bill.id}`}
              className="w-full h-auto block print-receipt-image"
            />
          ) : (
            <div className="p-6 text-center space-y-3">
              <p className="text-xs font-semibold text-rose-700 dark:text-rose-400">
                {renderError || 'Receipt rendering encountered an error.'}
              </p>
              <button
                type="button"
                onClick={() => setRenderNonce((n) => n + 1)}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-semibold"
              >
                Retry Render
              </button>
            </div>
          )}
        </div>

        <div className="space-y-2.5 no-print">
          <button
            type="button"
            disabled={busyAction !== null || !artifact}
            onClick={() => void handleShareImage()}
            className="w-full min-h-[48px] bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-60 text-white font-bold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors shadow-xs"
          >
            <Share2 className="w-4 h-4" />
            <span>
              {busyAction === 'share' ? 'Preparing Image...' : 'Share Receipt Image (WhatsApp)'}
            </span>
          </button>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSaveOrSharePdf()}
              className="min-h-[44px] px-3 py-2.5 bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] disabled:opacity-60 text-slate-800 dark:text-slate-100 font-semibold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors"
            >
              <FileText className="w-4 h-4" />
              <span>{busyAction === 'pdf' ? 'Saving...' : 'PDF Receipt'}</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handlePrint()}
              className="min-h-[44px] px-3 py-2.5 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d] disabled:opacity-60 text-slate-800 dark:text-slate-100 font-semibold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors"
            >
              <Printer className="w-4 h-4" />
              <span>{busyAction === 'print' ? 'Printing...' : 'Print Receipt'}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[42px] px-3 py-2 bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 border border-emerald-200 dark:border-emerald-500/35 text-emerald-800 dark:text-emerald-300 font-semibold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-colors"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp Text</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white font-semibold text-sm rounded-xl flex items-center justify-center gap-2 transition-colors"
            >
              <Check className="w-4 h-4" />
              <span>Done</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
