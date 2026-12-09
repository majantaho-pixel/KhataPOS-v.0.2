import React, { useState } from 'react';
import { X } from 'lucide-react';
import { isValidPhone } from '../data/defaultData';

interface AddCustomerModalProps {
  onClose: () => void;
  onSave: (name: string, phone: string) => void;
  onNotify: (msg: string) => void;
}

export const AddCustomerModal: React.FC<AddCustomerModalProps> = ({
  onClose,
  onSave,
  onNotify,
}) => {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();
    if (!trimmedName) {
      onNotify('Enter customer name');
      return;
    }
    if (trimmedPhone && !isValidPhone(trimmedPhone)) {
      onNotify('Enter a valid phone number (7-15 digits) or leave blank');
      return;
    }
    onSave(trimmedName, trimmedPhone);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-customer-title"
    >
      <div
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mb-3 sm:hidden" />
        <div className="flex items-center justify-between mb-4">
          <h3 id="add-customer-title" className="text-lg font-bold text-slate-900">
            Add New Customer
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="new-cust-name" className="block text-xs font-semibold text-slate-600 mb-1.5">
              Customer Name
            </label>
            <input
              id="new-cust-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Imran Khan"
              className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>
          <div>
            <label htmlFor="new-cust-phone" className="block text-xs font-semibold text-slate-600 mb-1.5">
              Mobile Number <span className="font-normal text-slate-400">(Optional)</span>
            </label>
            <input
              id="new-cust-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="03001234567 (Optional)"
              className="w-full min-h-[44px] px-3.5 py-2.5 text-sm tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              You can save with just a name and add a phone number later for WhatsApp or SMS sharing.
            </p>
          </div>

          <button
            type="submit"
            className="w-full min-h-[48px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition-colors"
          >
            Save Customer
          </button>
        </form>
      </div>
    </div>
  );
};
