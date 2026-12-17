import React, { useRef, useState } from 'react';
import { Camera, ImagePlus, Trash2, RefreshCw, X, Check } from 'lucide-react';
import {
  compressUploadedImageFile,
  type CompressedUploadResult,
} from '../utils/attachmentStorage';

interface ManualUdharModalProps {
  customerName: string;
  onClose: () => void;
  onSave: (amount: number, image: CompressedUploadResult) => Promise<void>;
  onNotify: (msg: string) => void;
}

export const ManualUdharModal: React.FC<ManualUdharModalProps> = ({
  customerName,
  onClose,
  onSave,
  onNotify,
}) => {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [amountInput, setAmountInput] = useState('');
  const [imageResult, setImageResult] = useState<CompressedUploadResult | null>(null);
  const [processingImg, setProcessingImg] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setProcessingImg(true);
    try {
      const compressed = await compressUploadedImageFile(file);
      setImageResult(compressed);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to process selected photo');
    } finally {
      setProcessingImg(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || processingImg) return;

    if (!imageResult) {
      onNotify('Please attach a handwritten Udhar bill photo first');
      return;
    }

    const parsed = Number(amountInput);
    const cleanAmt = Number.isFinite(parsed) ? Math.round(parsed) : 0;
    if (!Number.isFinite(parsed) || cleanAmt <= 0) {
      onNotify('Enter a valid positive Udhar amount (Rs.)');
      return;
    }

    setSaving(true);
    try {
      await onSave(cleanAmt, imageResult);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-end sm:items-center justify-center bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-udhar-title"
    >
      <div
        className="w-full sm:max-w-md khata-card dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl max-h-[92dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto mb-3 sm:hidden" />

        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h3 id="manual-udhar-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Add Manual Udhar Bill
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              Debit entry with handwritten bill photo for <strong>{customerName}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close manual Udhar modal"
            className="min-h-[40px] min-w-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#212e3d]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFileChange}
          className="hidden"
          aria-label="Capture handwritten bill photo"
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="hidden"
          aria-label="Upload handwritten bill image from gallery"
        />

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              1. Handwritten Bill Image *
            </span>

            {!imageResult ? (
              <div className="border-2 border-dashed border-slate-300 dark:border-[#324357] rounded-2xl p-4 khata-surface-muted text-center space-y-3">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {processingImg
                    ? 'Optimizing handwritten bill image...'
                    : 'Take a photo or choose an image of the handwritten bill.'}
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={processingImg}
                    onClick={() => cameraInputRef.current?.click()}
                    className="min-h-[44px] px-3 py-2 khata-btn-primary disabled:opacity-60 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Take Photo</span>
                  </button>
                  <button
                    type="button"
                    disabled={processingImg}
                    onClick={() => galleryInputRef.current?.click()}
                    className="min-h-[44px] px-3 py-2 khata-surface-muted bg-white dark:bg-[#212e3d] border border-slate-300 dark:border-[#2f3f52] hover:bg-slate-100 dark:hover:bg-[#29394b] disabled:opacity-60 text-slate-800 dark:text-slate-100 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <ImagePlus className="w-4 h-4" />
                    <span>Gallery</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-[#273545] rounded-2xl p-3 khata-surface-muted space-y-2.5">
                <div className="max-h-60 overflow-hidden rounded-xl bg-white dark:bg-[#0e151d] border border-slate-200 dark:border-[#273545] flex items-center justify-center">
                  <img
                    src={imageResult.dataUrl}
                    alt="Uploaded handwritten Udhar bill preview"
                    className="max-h-60 w-auto object-contain"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={processingImg || saving}
                    onClick={() => galleryInputRef.current?.click()}
                    className="min-h-[40px] px-3 py-1.5 khata-surface-muted bg-white dark:bg-[#212e3d] border border-slate-200 dark:border-[#2f3f52] hover:bg-slate-100 dark:hover:bg-[#29394b] text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Replace</span>
                  </button>
                  <button
                    type="button"
                    disabled={processingImg || saving}
                    onClick={() => setImageResult(null)}
                    className="min-h-[40px] px-3 py-1.5 bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 hover:bg-rose-100 dark:hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="manual-udhar-amount"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              2. Udhar Amount (Rs.) *
            </label>
            <input
              id="manual-udhar-amount"
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder="Enter bill amount (e.g. 500)"
              className="w-full min-h-[48px] px-3.5 py-2.5 text-lg font-bold tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              Adds a manual Debit entry to {customerName}&apos;s Khata without modifying stock inventory.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="min-h-[46px] px-4 py-2.5 khata-surface-muted bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] hover:bg-slate-50 dark:hover:bg-[#212e3d] text-slate-700 dark:text-slate-200 font-semibold text-sm rounded-xl"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || processingImg}
              className="min-h-[46px] px-4 py-2.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white font-bold text-sm rounded-xl flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{saving ? 'Saving...' : 'Save Manual Udhar Bill'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
