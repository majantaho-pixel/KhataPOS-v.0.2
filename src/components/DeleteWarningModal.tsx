import React, { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface DeleteWarningModalProps {
  title: string;
  warningMessage: string;
  confirmLabel: string;
  requireAck?: boolean;
  ackText?: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export const DeleteWarningModal: React.FC<DeleteWarningModalProps> = ({
  title,
  warningMessage,
  confirmLabel,
  requireAck = true,
  ackText = 'I understand this action is permanent and cannot be undone.',
  onCancel,
  onConfirm,
}) => {
  const [acknowledged, setAcknowledged] = useState(false);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4"
      onClick={onCancel}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="delete-warning-title"
    >
      <div
        className="w-full sm:max-w-md khata-card bg-white dark:bg-[#131b24] border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-500/20 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[11px] font-bold text-rose-600 dark:text-rose-400 uppercase tracking-wide">
                Deletion Warning
              </span>
              <h3 id="delete-warning-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
                {title}
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel deletion"
            className="min-h-[40px] min-w-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3.5 bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 rounded-xl text-xs sm:text-sm text-rose-900 dark:text-rose-200 leading-relaxed mb-4">
          {warningMessage}
        </div>

        {requireAck && (
          <label className="flex items-start gap-2.5 p-3 khata-surface-muted bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl mb-4 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-rose-600 rounded shrink-0"
            />
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200 leading-snug">
              {ackText}
            </span>
          </label>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] px-4 py-2 khata-surface-muted border bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-100 text-sm font-semibold rounded-xl transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={requireAck && !acknowledged}
            onClick={onConfirm}
            className="min-h-[44px] px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-bold rounded-xl transition-colors"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
