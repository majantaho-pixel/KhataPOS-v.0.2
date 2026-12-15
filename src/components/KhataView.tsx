import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  UserPlus,
  X,
  ArrowLeft,
  MessageCircle,
  MessageSquare,
  Eye,
  Plus,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Trash2,
  RotateCcw,
  Users,
  Settings,
  Copy,
  RefreshCw,
  ShieldOff,
  ExternalLink,
  Check,
  Send,
  ShieldCheck,
  FilePlus2,
  FileText,
  Image as ImageIcon,
  Pencil,
} from 'lucide-react';
import { Bill, Customer, LedgerAttachment, LedgerEntry, Product, SharingPreference } from '../types';
import { formatDate, formatWaPhone, isValidPhone } from '../data/defaultData';
import {
  buildCustomerShareMessage,
  computeCustomerAccounting,
  formatPlainRupees,
  getCustomerLatestTransactionInfo,
  getTotalCustomerAdvanceCredit,
  getTotalMarketUdhar,
  sortCustomersByLatestTransaction,
  type ComputedLedgerEntry,
  type LedgerEntryUpdateInput,
} from '../utils/ledgerAccounting';
import type { EditableInvoiceLine } from '../utils/invoiceEditor';
import type { CompressedUploadResult } from '../utils/attachmentStorage';
import { DeleteWarningModal } from './DeleteWarningModal';
import { EditInvoiceModal } from './EditInvoiceModal';
import { ManualUdharModal } from './ManualUdharModal';

interface KhataViewProps {
  shopName: string;
  customers: Customer[];
  products: Product[];
  bills: Bill[];
  sharingPreference: SharingPreference;
  customShareTemplate: string;
  offline: boolean;
  pendingSync: number;
  portalExternallyReachable?: boolean | null;
  compact?: boolean;
  securityConfigured: boolean;
  attachmentMap: Record<string, LedgerAttachment>;
  onOpenNewCustomer: () => void;
  onReceivePayment: (customerId: string, amount: number, note: string) => void;
  onSaveManualUdhar: (
    customerId: string,
    amount: number,
    image: CompressedUploadResult
  ) => Promise<void>;
  onUpdateTransaction: (
    customerId: string,
    entryId: string,
    updates: LedgerEntryUpdateInput
  ) => void;
  onUpdateUdharInvoice: (params: {
    customerId: string;
    entryId: string;
    editedLines: EditableInvoiceLine[];
    nextDateIso?: string;
    nextNote?: string;
  }) => Promise<boolean>;
  onOpenBillReceipt: (customerId: string, entry: LedgerEntry) => void;
  onDeleteTransaction: (customerId: string, entryId: string) => void;
  onOpenAttachmentPreview: (params: {
    attachmentId: string;
    title: string;
    subtitle?: string;
    amountLabel?: string;
  }) => Promise<void>;
  onUpdateCustomer: (customerId: string, name: string, phone: string) => void;
  onRequestDeleteCustomer: (customer: Customer) => void;
  onRequestClearKhata: (customer: Customer) => void;
  onRequestTransactionAuth: (params: {
    action: 'edit-tx' | 'delete-tx';
    customer: Customer;
    entry: LedgerEntry;
    onVerified: () => void;
  }) => void;
  onClearTransactionAuth?: () => void;
  onEnsureShareLink: (customerId: string, regenerate?: boolean) => Promise<string | null>;
  onRevokeShareLink: (customerId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

type DetailSubview = 'ledger' | 'payment' | 'portal' | 'settings';

type PendingWarningAction =
  | { type: 'revoke-link'; customer: Customer }
  | { type: 'regenerate-link'; customer: Customer }
  | { type: 'delete-tx'; customer: Customer; entry: ComputedLedgerEntry }
  | null;

function formatIsoToDatetimeLocal(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const KhataView: React.FC<KhataViewProps> = ({
  shopName,
  customers,
  products,
  bills,
  sharingPreference,
  customShareTemplate,
  offline,
  pendingSync,
  portalExternallyReachable = null,
  compact = false,
  securityConfigured,
  attachmentMap,
  onOpenNewCustomer,
  onReceivePayment,
  onSaveManualUdhar,
  onUpdateTransaction,
  onUpdateUdharInvoice,
  onOpenBillReceipt,
  onDeleteTransaction,
  onOpenAttachmentPreview,
  onUpdateCustomer,
  onRequestDeleteCustomer,
  onRequestClearKhata,
  onRequestTransactionAuth,
  onClearTransactionAuth,
  onEnsureShareLink,
  onRevokeShareLink,
  onNotify,
}) => {
  const displayShop = shopName.trim() || 'KhataPOS';
  const [search, setSearch] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [activeCustomerId, setActiveCustomerId] = useState<string | null>(null);
  const [subview, setSubview] = useState<DetailSubview>('ledger');

  const [payAmt, setPayAmt] = useState('');
  const [payNote, setPayNote] = useState('Cash received');

  // Customer Settings form state
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');

  // Optional customizable share message per customer view
  const [showCustomMsg, setShowCustomMsg] = useState(false);
  const [customMsgDraft, setCustomMsgDraft] = useState('');
  const [customMsgTouched, setCustomMsgTouched] = useState(false);

  const [shareBusy, setShareBusy] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [pendingWarning, setPendingWarning] = useState<PendingWarningAction>(null);
  const [manualUdharOpen, setManualUdharOpen] = useState(false);
  const [openingAttachmentId, setOpeningAttachmentId] = useState<string | null>(null);
  const [editingEntry, setEditingEntry] = useState<ComputedLedgerEntry | null>(null);
  const [editingInvoiceEntry, setEditingInvoiceEntry] = useState<ComputedLedgerEntry | null>(null);
  const [txTypeDraft, setTxTypeDraft] = useState<'bill' | 'payment'>('payment');
  const [txAmtDraft, setTxAmtDraft] = useState('');
  const [txDateDraft, setTxDateDraft] = useState('');
  const [txNoteDraft, setTxNoteDraft] = useState('');

  const totalUdhar = getTotalMarketUdhar(customers);
  const totalAdvanceCredit = getTotalCustomerAdvanceCredit(customers);

  const filtered = sortCustomersByLatestTransaction(
    customers.filter(
      (c) =>
        c.name.toLowerCase().includes(search.toLowerCase()) ||
        c.phone.includes(search)
    )
  );

  const activeCustomer = customers.find((c) => c.id === activeCustomerId) || null;
  const activeAccounting = activeCustomer ? computeCustomerAccounting(activeCustomer) : null;

  // Keep draft message synchronized unless owner manually edited it
  useEffect(() => {
    if (!activeCustomer || customMsgTouched) return;
    setCustomMsgDraft(
      buildCustomerShareMessage({
        businessName: displayShop,
        customer: activeCustomer,
        ledgerUrl: activeCustomer.shareUrl || '',
        template: customShareTemplate,
      })
    );
  }, [activeCustomer, displayShop, customShareTemplate, customMsgTouched]);

  const openDetail = (c: Customer) => {
    const acc = computeCustomerAccounting(c);
    if (search) setSearch('');
    setActiveCustomerId(c.id);
    setSubview('ledger');
    setEditingEntry(null);
    setEditingInvoiceEntry(null);
    setPayAmt(acc.status === 'DEBIT' ? String(acc.absAmount) : '');
    setPayNote('Cash received');
    setEditName(c.name);
    setEditPhone(c.phone);
    setShowCustomMsg(false);
    setCustomMsgTouched(false);
    setCustomMsgDraft(
      buildCustomerShareMessage({
        businessName: displayShop,
        customer: c,
        ledgerUrl: c.shareUrl || '',
        template: customShareTemplate,
      })
    );
  };

  const openEditTransaction = (entry: ComputedLedgerEntry) => {
    // Ration Taken (Udhar) invoices open in the full editable invoice modal;
    // Payment Received and Manual Handwritten Udhar bills stay in the simple transaction editor.
    if (entry.type === 'bill' && entry.entrySource !== 'manual_udhar') {
      setEditingEntry(null);
      setEditingInvoiceEntry(entry);
      return;
    }
    setEditingInvoiceEntry(null);
    setEditingEntry(entry);
    setTxTypeDraft(entry.type);
    setTxAmtDraft(String(entry.amount));
    setTxDateDraft(formatIsoToDatetimeLocal(entry.date));
    setTxNoteDraft(entry.note || '');
  };

  const handleSaveEditedTransaction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCustomer || !editingEntry) return;
    const raw = Number(txAmtDraft);
    const amt = Number.isFinite(raw) ? Math.round(raw) : 0;
    if (!Number.isFinite(raw) || raw <= 0 || amt <= 0) {
      onNotify('Enter a valid positive transaction amount');
      return;
    }

    let nextDateIso = editingEntry.date;
    if (txDateDraft.trim()) {
      const parsed = new Date(txDateDraft);
      if (Number.isNaN(parsed.getTime())) {
        onNotify('Enter a valid transaction date and time');
        return;
      }
      nextDateIso = parsed.toISOString();
    }

    onUpdateTransaction(activeCustomer.id, editingEntry.id, {
      amount: amt,
      date: nextDateIso,
      note: txNoteDraft.trim(),
      type: editingEntry.billId ? editingEntry.type : txTypeDraft,
    });
    setEditingEntry(null);
  };

  const openCustomerSettings = (c: Customer) => {
    setEditName(c.name);
    setEditPhone(c.phone);
    setSubview('settings');
  };

  const handleSavePayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCustomer) return;
    const raw = Number(payAmt);
    const amt = Number.isFinite(raw) ? Math.round(raw) : 0;
    if (!Number.isFinite(raw) || raw <= 0 || amt <= 0) {
      onNotify('Enter a valid positive payment amount');
      return;
    }
    onReceivePayment(activeCustomer.id, amt, payNote.trim() || 'Payment received');
    setSubview('ledger');
  };

  const handleSaveCustomerProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCustomer) return;
    const trimmedName = editName.trim();
    const trimmedPhone = editPhone.trim();
    if (!trimmedName) {
      onNotify('Enter customer name');
      return;
    }
    if (trimmedPhone && !isValidPhone(trimmedPhone)) {
      onNotify('Enter a valid phone number (7-15 digits) or leave blank');
      return;
    }
    onUpdateCustomer(activeCustomer.id, trimmedName, trimmedPhone);
    setSubview('ledger');
  };

  const triggerExternalUri = (uri: string, openBlank: boolean) => {
    const a = document.createElement('a');
    a.href = uri;
    if (openBlank) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleShareCustomerLedger = async (customer: Customer) => {
    setShareBusy(true);
    try {
      let liveUrl = customer.shareUrl || null;
      if (!offline) {
        const ensured = await onEnsureShareLink(customer.id, false);
        if (ensured) liveUrl = ensured;
      } else if (liveUrl && pendingSync > 0) {
        onNotify('Offline: sharing last saved link along with balance summary');
      }

      const resolvedUrl = liveUrl || '';
      let finalMessage: string;
      if (customMsgTouched && customMsgDraft.trim()) {
        finalMessage = customMsgDraft.replace(
          /\[Live link generated on Share\]/g,
          resolvedUrl
        );
        if (resolvedUrl && !finalMessage.includes(resolvedUrl)) {
          finalMessage = `${finalMessage.trim()}\n\n${resolvedUrl}`;
        }
      } else {
        finalMessage = buildCustomerShareMessage({
          businessName: displayShop,
          customer,
          ledgerUrl: resolvedUrl,
          template: customShareTemplate,
        });
      }

      if (sharingPreference === 'sms') {
        const cleanDigits = formatWaPhone(customer.phone) || customer.phone.replace(/[^\d+]/g, '');
        const smsUri = `sms:${cleanDigits}?body=${encodeURIComponent(finalMessage)}`;
        triggerExternalUri(smsUri, false);
      } else {
        const waUri = `https://wa.me/${formatWaPhone(customer.phone)}?text=${encodeURIComponent(finalMessage)}`;
        triggerExternalUri(waUri, true);
      }
    } finally {
      setShareBusy(false);
    }
  };

  const handleCopyShareUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      onNotify('Personal ledger link copied');
      window.setTimeout(() => setLinkCopied(false), 1800);
    } catch {
      onNotify('Copy failed — select and copy link manually');
    }
  };

  const balanceToneClass = (status: 'CREDIT' | 'DEBIT' | 'ZERO') => {
    if (status === 'CREDIT') return 'text-emerald-700 dark:text-emerald-400';
    if (status === 'DEBIT') return 'text-rose-600 dark:text-rose-400';
    return 'text-slate-600 dark:text-slate-300';
  };

  const khataListBalanceToneClass = (status: 'CREDIT' | 'DEBIT' | 'ZERO') => {
    if (status === 'CREDIT') return 'text-[#43B879]';
    if (status === 'DEBIT') return 'text-[#D94350]';
    return 'text-slate-600 dark:text-slate-300';
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      <div className={`bg-[#FEF1F2] dark:bg-[#D94350]/15 rounded-2xl flex items-center justify-between gap-3 sm:gap-4 shadow-xs ${compact ? 'p-3.5' : 'p-5'}`}>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-[#D94350]">Total Market Udhar (Debit Receivables)</p>
          <p className="text-3xl sm:text-4xl leading-tight font-extrabold tabular-nums mt-1 text-[#D94350]">
            Rs. {totalUdhar.toLocaleString()}
          </p>
          {totalAdvanceCredit > 0 && (
            <p className="text-[11px] font-semibold text-[#43B879] mt-1 tabular-nums">
              Customer Advance Credit Held: Rs. {totalAdvanceCredit.toLocaleString()}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onOpenNewCustomer}
          className="min-h-[44px] px-3.5 sm:px-4 py-2 bg-[#D94350] hover:bg-[#c53844] text-white text-sm font-semibold rounded-xl flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          <UserPlus className="w-4 h-4" />
          <span>Add Customer</span>
        </button>
      </div>

      {customers.length === 0 ? (
        <div className="bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#FEF1F2] dark:bg-[#D94350]/15 text-[#D94350] flex items-center justify-center mx-auto mb-3">
            <Users className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">No Customers Added Yet</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-xs mx-auto">
            Add your regular customers to track Udhar bills, advance credit, cash payments, and live shared ledgers.
          </p>
          <button
            type="button"
            onClick={onOpenNewCustomer}
            className="mt-4 min-h-[44px] px-5 py-2.5 bg-[#43B879] hover:bg-[#3aa56b] text-white text-sm font-semibold rounded-xl inline-flex items-center gap-2 transition-colors"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add First Customer</span>
          </button>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer name or phone..."
              className={`w-full pl-10 pr-10 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#43B879] ${
                compact ? 'min-h-[40px] py-2' : 'min-h-[44px] py-2.5'
              }`}
            />
            {search.length > 0 && (
              <button
                type="button"
                aria-label="Clear search"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setSearch('');
                  searchInputRef.current?.focus();
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#243242] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {filtered.length === 0 ? (
            <div className="bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-2xl p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No customers matched "{search}".
            </div>
          ) : (
            <div className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 ${compact ? 'gap-2' : 'gap-3'}`}>
              {filtered.map((c) => {
                const acc = computeCustomerAccounting(c);
                const { latestDateIso } = getCustomerLatestTransactionInfo(c);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => openDetail(c)}
                    className={`w-full text-left bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] hover:border-slate-300 dark:hover:border-emerald-500/60 rounded-2xl flex items-center justify-between gap-3 transition-all active:scale-[0.99] ${
                      compact ? 'px-3 py-2.5' : 'p-4'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-slate-100 truncate">{c.name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
                        {c.phone ? c.phone : 'No phone added'} <span aria-hidden="true">·</span> {c.ledger.length} entries
                      </div>
                      <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 tabular-nums truncate">
                        {latestDateIso
                          ? `Last tx: ${formatDate(latestDateIso) || latestDateIso.slice(0, 16)}`
                          : 'No transactions yet'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <div className={`text-lg font-extrabold tabular-nums ${khataListBalanceToneClass(acc.status)}`}>
                          {formatPlainRupees(acc.netBalance)}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {activeCustomer && activeAccounting && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 dark:bg-slate-950/75 backdrop-blur-xs"
          onClick={() => setActiveCustomerId(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className={`w-full sm:max-w-lg bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl shadow-2xl max-h-[92dvh] overflow-y-auto ${
              compact ? 'p-4 sm:p-5' : 'p-5 sm:p-6'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto mb-3 sm:hidden" />

            {subview === 'ledger' && (
              <>
                {/* Header with Customer Settings Gear Icon in upper-right corner */}
                <div className={`flex items-start justify-between gap-3 ${compact ? 'mb-3' : 'mb-4'}`}>
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100 truncate">{activeCustomer.name}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      {activeCustomer.phone ? `${activeCustomer.phone}` : 'No phone added'}{' '}
                      <span aria-hidden="true">·</span> ID {activeCustomer.portalCode}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 -mr-2 -mt-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openCustomerSettings(activeCustomer)}
                      aria-label="Customer Settings"
                      title="Customer Settings"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#192330] hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                    >
                      <Settings className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveCustomerId(null)}
                      aria-label="Close customer details"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#192330]"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                </div>

                {/* Simplified Net Balance Card (Green positive / Red negative / Neutral zero, no CREDIT/DEBIT text) */}
                <div
                  className={`border rounded-2xl text-center ${compact ? 'p-3 mb-3' : 'p-4 mb-4'} ${
                    activeAccounting.status === 'CREDIT'
                      ? 'bg-emerald-50/70 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/35'
                      : activeAccounting.status === 'DEBIT'
                        ? 'bg-rose-50/60 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/35'
                        : 'bg-slate-50 dark:bg-[#192330] border-slate-200 dark:border-[#273545]'
                  }`}
                >
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Current Balance
                  </span>
                  <div
                    className={`text-3xl sm:text-4xl font-extrabold tabular-nums mt-1 ${balanceToneClass(
                      activeAccounting.status
                    )}`}
                  >
                    {formatPlainRupees(activeAccounting.netBalance)}
                  </div>

                  <div className="grid grid-cols-2 gap-2 mt-4">
                    <button
                      type="button"
                      onClick={() => {
                        setPayAmt(
                          activeAccounting.status === 'DEBIT'
                            ? String(activeAccounting.absAmount)
                            : ''
                        );
                        setSubview('payment');
                      }}
                      className="min-h-[44px] px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Receive Cash</span>
                    </button>

                    <button
                      type="button"
                      disabled={shareBusy}
                      onClick={() => handleShareCustomerLedger(activeCustomer)}
                      className={`min-h-[44px] px-3 py-2 text-white text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 ${
                        sharingPreference === 'sms'
                          ? 'bg-blue-600 hover:bg-blue-700'
                          : 'bg-[#25D366] hover:bg-[#1ebe5d]'
                      }`}
                    >
                      {sharingPreference === 'sms' ? (
                        <>
                          <MessageSquare className="w-4 h-4" />
                          <span>{shareBusy ? 'Preparing...' : 'SMS Ledger'}</span>
                        </>
                      ) : (
                        <>
                          <MessageCircle className="w-4 h-4" />
                          <span>{shareBusy ? 'Preparing...' : 'WhatsApp'}</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Optional Custom Message Composer right alongside Share */}
                  <div className="mt-2.5 text-left">
                    <button
                      type="button"
                      onClick={() => setShowCustomMsg((prev) => !prev)}
                      className="w-full min-h-[36px] px-3 py-1.5 bg-white/80 dark:bg-[#192330] hover:bg-white dark:hover:bg-[#212e3d] border border-slate-200/80 dark:border-[#273545] rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center justify-between transition-colors"
                    >
                      <span>Optional Customer Message ({sharingPreference === 'sms' ? 'SMS' : 'WhatsApp'})</span>
                      {showCustomMsg ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {showCustomMsg && (
                      <div className="mt-2 p-3 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl space-y-2">
                        <textarea
                          rows={4}
                          value={customMsgDraft}
                          onChange={(e) => {
                            setCustomMsgDraft(e.target.value);
                            setCustomMsgTouched(true);
                          }}
                          className="w-full p-2.5 text-xs bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600 leading-relaxed"
                          aria-label="Custom customer message"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setCustomMsgTouched(false);
                              setCustomMsgDraft(
                                buildCustomerShareMessage({
                                  businessName: displayShop,
                                  customer: activeCustomer,
                                  ledgerUrl: activeCustomer.shareUrl || '[Live link generated on Share]',
                                  template: customShareTemplate,
                                })
                              );
                            }}
                            className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 underline underline-offset-2"
                          >
                            Reset Default Template
                          </button>
                          <button
                            type="button"
                            disabled={shareBusy}
                            onClick={() => handleShareCustomerLedger(activeCustomer)}
                            className="min-h-[34px] px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>Send via {sharingPreference === 'sms' ? 'SMS' : 'WhatsApp'}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setManualUdharOpen(true)}
                    className="w-full min-h-[42px] mt-2 px-3 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs sm:text-sm font-bold rounded-xl flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                  >
                    <FilePlus2 className="w-4 h-4" />
                    <span>+ Add Manual Udhar Bill</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubview('portal')}
                    className="w-full min-h-[42px] mt-2 px-3 py-2 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] hover:bg-slate-100 dark:hover:bg-[#212e3d] text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Eye className="w-4 h-4" />
                    <span>Preview Customer View</span>
                  </button>
                </div>

                <h4 className={`text-xs font-semibold text-slate-500 dark:text-slate-400 ${compact ? 'mb-1.5' : 'mb-2.5'}`}>
                  Itemized Ration &amp; Payment History ({activeAccounting.computedLedger.length})
                </h4>

                {activeAccounting.computedLedger.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400 py-4 text-center">No transactions yet.</p>
                ) : (
                  <div className={compact ? 'space-y-1.5' : 'space-y-2.5'}>
                    {activeAccounting.computedLedger.map((entry, idx) => {
                      const att = entry.attachmentId
                        ? attachmentMap[entry.attachmentId]
                        : undefined;
                      const isManualUdhar = entry.entrySource === 'manual_udhar';
                      const entryTitle =
                        entry.type === 'payment'
                          ? 'Payment Received'
                          : isManualUdhar
                            ? 'Ration Taken (Manual Udhar)'
                            : 'Ration Taken (Udhar)';

                      return (
                        <div
                          key={`${entry.id}-${idx}`}
                          className={`border border-slate-200 dark:border-[#273545] rounded-xl bg-white dark:bg-[#192330] ${
                            compact ? 'p-2.5' : 'p-3.5'
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`text-xs font-bold inline-flex items-center gap-1.5 ${
                                    entry.type === 'bill' ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-400'
                                  }`}
                                >
                                  <span>{entryTitle}</span>
                                  {entry.editHistory && entry.editHistory.length > 0 && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-500/35">
                                      Edited
                                    </span>
                                  )}
                                </span>
                                <span
                                  className={`text-sm font-extrabold tabular-nums ${
                                    entry.type === 'bill' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'
                                  }`}
                                >
                                  {entry.type === 'bill' ? '+' : '-'} Rs.{' '}
                                  {entry.amount.toLocaleString()}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                                <span>{formatDate(entry.date)}</span>
                                <span
                                  className={`font-bold px-2 py-0.5 rounded-full ${
                                    entry.runningStatus === 'CREDIT'
                                      ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                      : entry.runningStatus === 'DEBIT'
                                        ? 'bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                        : 'bg-slate-100 dark:bg-[#131b24] text-slate-600 dark:text-slate-300'
                                  }`}
                                >
                                  Bal: {formatPlainRupees(entry.runningNetBalance)}
                                </span>
                              </div>
                            </div>

                            {entry.attachmentId && (
                              <button
                                type="button"
                                disabled={openingAttachmentId === entry.attachmentId}
                                onClick={async () => {
                                  const attId = entry.attachmentId;
                                  if (!attId) return;
                                  setOpeningAttachmentId(attId);
                                  try {
                                    await onOpenAttachmentPreview({
                                      attachmentId: attId,
                                      title: isManualUdhar
                                        ? `${activeCustomer.name} · Handwritten Udhar Bill`
                                        : `${activeCustomer.name} · Receipt ${
                                            entry.billId ? `#${entry.billId}` : ''
                                          }`.trim(),
                                      subtitle: formatDate(entry.date),
                                      amountLabel: `Rs. ${entry.amount.toLocaleString()}`,
                                    });
                                  } finally {
                                    setOpeningAttachmentId(null);
                                  }
                                }}
                                aria-label={
                                  isManualUdhar
                                    ? 'View handwritten Udhar bill photo'
                                    : 'View attached digital receipt'
                                }
                                title="Tap to preview full bill / receipt"
                                className="w-12 h-14 shrink-0 rounded-lg border border-slate-200 dark:border-[#273545] bg-slate-50 dark:bg-[#131b24] hover:border-emerald-500 overflow-hidden flex flex-col items-center justify-center transition-colors relative"
                              >
                                {att?.dataUrl ? (
                                  <img
                                    src={att.dataUrl}
                                    alt={isManualUdhar ? 'Manual bill thumbnail' : 'Receipt thumbnail'}
                                    className="w-full h-full object-cover object-top"
                                  />
                                ) : isManualUdhar ? (
                                  <ImageIcon className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                                ) : (
                                  <FileText className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                                )}
                              </button>
                            )}
                          </div>

                          {entry.items && entry.items.length > 0 ? (
                            <div className={`${compact ? 'mt-1.5 pt-1.5 space-y-0.5' : 'mt-2 pt-2 space-y-1'} border-t border-dashed border-slate-200 dark:border-[#2c3b4e] text-xs text-slate-700 dark:text-slate-300`}>
                              {entry.items.map((item, itemIdx) => (
                                <div key={itemIdx} className="flex justify-between gap-2 tabular-nums">
                                  <span>
                                    {item.name} ({item.qtyLabel})
                                  </span>
                                  <span className="font-semibold">Rs. {item.total}</span>
                                </div>
                              ))}
                              {entry.note && (
                                <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">{entry.note}</p>
                              )}
                            </div>
                          ) : (
                            entry.note && (
                              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5">{entry.note}</p>
                            )
                          )}

                          <div className={`${compact ? 'mt-1.5 pt-1.5' : 'mt-2.5 pt-2'} border-t border-slate-100 dark:border-[#273545] flex items-center justify-end gap-2`}>
                            <button
                              type="button"
                              onClick={() => onOpenBillReceipt(activeCustomer.id, entry)}
                              aria-label={`Open receipt and PDF for ${entryTitle}`}
                              className="min-h-[32px] px-2.5 py-1 bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 border border-emerald-200 dark:border-emerald-500/35 text-emerald-800 dark:text-emerald-300 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1 transition-colors"
                            >
                              <FileText className="w-3 h-3" />
                              <span>Receipt / PDF</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onRequestTransactionAuth({
                                  action: 'edit-tx',
                                  customer: activeCustomer,
                                  entry,
                                  onVerified: () => openEditTransaction(entry),
                                })
                              }
                              aria-label={`Edit ${entryTitle} transaction`}
                              className="min-h-[32px] px-2.5 py-1 bg-slate-50 dark:bg-[#131b24] hover:bg-slate-100 dark:hover:bg-[#212e3d] border border-slate-200 dark:border-[#273545] text-slate-700 dark:text-slate-200 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1 transition-colors"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onRequestTransactionAuth({
                                  action: 'delete-tx',
                                  customer: activeCustomer,
                                  entry,
                                  onVerified: () =>
                                    setPendingWarning({
                                      type: 'delete-tx',
                                      customer: activeCustomer,
                                      entry,
                                    }),
                                })
                              }
                              aria-label={`Delete ${entryTitle} transaction`}
                              className="min-h-[32px] px-2.5 py-1 bg-rose-50/70 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1 transition-colors"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {subview === 'payment' && (
              <form onSubmit={handleSavePayment} className="space-y-4">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setSubview('ledger')}
                    className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back</span>
                  </button>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Receive Payment</h3>
                  <div className="w-12" />
                </div>

                <div className="p-3 bg-slate-50 dark:bg-[#192330] dark:border dark:border-[#273545] rounded-xl text-sm text-slate-700 dark:text-slate-300 flex items-center justify-between gap-2">
                  <span>
                    Customer: <strong className="dark:text-slate-100">{activeCustomer.name}</strong>
                  </span>
                  <span className={`text-sm font-extrabold tabular-nums ${balanceToneClass(activeAccounting.status)}`}>
                    {formatPlainRupees(activeAccounting.netBalance)}
                  </span>
                </div>

                <div>
                  <label htmlFor="receive-pay-amt" className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                    Amount Received (Rs.)
                  </label>
                  <input
                    id="receive-pay-amt"
                    type="number"
                    inputMode="numeric"
                    value={payAmt}
                    onChange={(e) => setPayAmt(e.target.value)}
                    placeholder="Enter amount"
                    className="w-full min-h-[48px] px-3.5 py-2.5 text-lg font-bold tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>

                <div>
                  <label htmlFor="receive-pay-note" className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                    Note (Optional)
                  </label>
                  <input
                    id="receive-pay-note"
                    type="text"
                    value={payNote}
                    onChange={(e) => setPayNote(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>

                <button
                  type="submit"
                  className="w-full min-h-[48px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition-colors"
                >
                  Save Payment
                </button>
              </form>
            )}

            {subview === 'portal' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Customer Read-Only Portal Preview</span>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">{displayShop} · Khata</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSubview('ledger')}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-slate-100 dark:bg-[#192330] text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-[#212e3d]"
                    aria-label="Back to shopkeeper view"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                </div>

                <div
                  className={`border rounded-2xl p-4 text-center ${
                    activeAccounting.status === 'CREDIT'
                      ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/35'
                      : activeAccounting.status === 'DEBIT'
                        ? 'bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/35'
                        : 'bg-slate-50 dark:bg-[#192330] border-slate-200 dark:border-[#273545]'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {activeCustomer.name} <span aria-hidden="true">·</span> ID {activeCustomer.portalCode}
                  </div>
                  <div
                    className={`text-3xl font-extrabold tabular-nums mt-1 ${balanceToneClass(
                      activeAccounting.status
                    )}`}
                  >
                    {formatPlainRupees(activeAccounting.netBalance)}
                  </div>
                </div>

                {activeCustomer.shareUrl && (
                  <div className="space-y-1.5">
                    <div className="p-3 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-600 dark:text-slate-300 truncate font-mono">
                        {activeCustomer.shareUrl}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopyShareUrl(activeCustomer.shareUrl!)}
                          className="min-h-[34px] px-2.5 bg-white dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
                        >
                          {linkCopied ? <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{linkCopied ? 'Copied' : 'Copy'}</span>
                        </button>
                        <a
                          href={activeCustomer.shareUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[34px] px-2.5 bg-emerald-600 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Open</span>
                        </a>
                      </div>
                    </div>
                    {(portalExternallyReachable === false ||
                      activeCustomer.shareUrl.startsWith('http://localhost') ||
                      activeCustomer.shareUrl.startsWith('http://127.0.0.1')) && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        Local preview link — accessible on this host only.
                      </p>
                    )}
                  </div>
                )}

                <div className={compact ? 'space-y-1.5' : 'space-y-2.5'}>
                  {activeAccounting.computedLedger.length === 0 ? (
                    <p className="text-sm text-slate-500 dark:text-slate-400 text-center py-4">No entries recorded.</p>
                  ) : (
                    activeAccounting.computedLedger.map((entry, idx) => (
                      <div key={`${entry.id}-${idx}`} className={`border border-slate-200 dark:border-[#273545] bg-white dark:bg-[#192330] rounded-xl ${compact ? 'p-2.5' : 'p-3.5'}`}>
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                            {entry.type === 'bill' ? 'Ration Taken (Udhar)' : 'Payment Received'}
                          </span>
                          <span
                            className={`text-sm font-extrabold tabular-nums ${
                              entry.type === 'bill' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {entry.type === 'bill' ? '+' : '-'} Rs. {entry.amount.toLocaleString()}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                          <span>{formatDate(entry.date)}</span>
                          <span className={`font-bold ${balanceToneClass(entry.runningStatus)}`}>
                            Bal: {formatPlainRupees(entry.runningNetBalance)}
                          </span>
                        </div>
                        {entry.items && entry.items.length > 0 ? (
                          <ul className="mt-2 space-y-0.5 text-xs text-slate-700 dark:text-slate-300">
                            {entry.items.map((item, idx) => (
                              <li key={idx}>
                                • {item.name} ({item.qtyLabel}) — Rs. {item.total}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          entry.note && <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">{entry.note}</p>
                        )}
                      </div>
                    ))
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setSubview('ledger')}
                  className="w-full min-h-[44px] bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white font-semibold text-sm rounded-xl transition-colors"
                >
                  Back to Shopkeeper View
                </button>
              </div>
            )}

            {subview === 'settings' && (
              <div className="space-y-5">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setSubview('ledger')}
                    className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back</span>
                  </button>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Customer Settings</h3>
                  <div className="w-12" />
                </div>

                {/* Editable Customer Information */}
                <form
                  onSubmit={handleSaveCustomerProfile}
                  className="p-4 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-2xl space-y-3"
                >
                  <h4 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                    Customer Details
                  </h4>

                  <div>
                    <label htmlFor="cust-edit-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Customer Name
                    </label>
                    <input
                      id="cust-edit-name"
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>

                  <div>
                    <label htmlFor="cust-edit-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Phone Number <span className="text-slate-400 dark:text-slate-500 font-normal">(Optional)</span>
                    </label>
                    <input
                      id="cust-edit-phone"
                      type="tel"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      placeholder="Optional (for direct WhatsApp / SMS)"
                      className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums bg-white dark:bg-[#131b24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>

                  <div>
                    <label htmlFor="cust-readonly-id" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Customer ID (Read-Only)
                    </label>
                    <input
                      id="cust-readonly-id"
                      type="text"
                      readOnly
                      disabled
                      value={`${activeCustomer.portalCode} (${activeCustomer.id})`}
                      className="w-full min-h-[42px] px-3.5 py-2 text-xs font-mono bg-slate-100 dark:bg-[#16202b] text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-[#273545] rounded-xl cursor-not-allowed"
                    />
                  </div>

                  <button
                    type="submit"
                    className="w-full min-h-[44px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition-colors"
                  >
                    Save Changes
                  </button>
                </form>

                {/* Personal Ledger Link Security & Revocation */}
                <div className="p-4 bg-white dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-2xl space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                      Personal Ledger Link
                    </h4>
                    <span
                      className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                        activeCustomer.shareUrl
                          ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-100 dark:bg-[#131b24] text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {activeCustomer.shareUrl ? 'Active' : 'Not Generated'}
                    </span>
                  </div>

                  {activeCustomer.shareUrl ? (
                    <div className="space-y-2.5">
                      <div className="p-2.5 bg-slate-50 dark:bg-[#131b24] border border-slate-200 dark:border-[#273545] rounded-xl text-[11px] font-mono text-slate-600 dark:text-slate-300 break-all">
                        {activeCustomer.shareUrl}
                      </div>
                      {(portalExternallyReachable === false ||
                        activeCustomer.shareUrl.startsWith('http://localhost') ||
                        activeCustomer.shareUrl.startsWith('http://127.0.0.1')) && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                          Local preview link — accessible on this host only.
                        </p>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopyShareUrl(activeCustomer.shareUrl!)}
                          className="min-h-[40px] px-3 py-1.5 bg-slate-100 dark:bg-[#131b24] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Link</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPendingWarning({
                              type: 'regenerate-link',
                              customer: activeCustomer,
                            })
                          }
                          className="min-h-[40px] px-3 py-1.5 bg-blue-50 dark:bg-blue-500/15 hover:bg-blue-100 dark:hover:bg-blue-500/25 text-blue-800 dark:text-blue-300 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>New Link</span>
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingWarning({
                            type: 'revoke-link',
                            customer: activeCustomer,
                          })
                        }
                        className="w-full min-h-[40px] px-3 py-1.5 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5"
                      >
                        <ShieldOff className="w-3.5 h-3.5" />
                        <span>Revoke Shared Link</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={offline}
                      onClick={async () => {
                        const url = await onEnsureShareLink(activeCustomer.id, false);
                        if (url) onNotify('Personal ledger link generated');
                      }}
                      className="w-full min-h-[42px] px-3 py-2 bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 disabled:opacity-50 border border-emerald-200 dark:border-emerald-500/35 text-emerald-800 dark:text-emerald-300 text-xs font-semibold rounded-xl"
                    >
                      {offline ? 'Go Online to Generate Live Link' : 'Generate Personal Ledger Link'}
                    </button>
                  )}
                </div>

                {/* ACCOUNT MANAGEMENT Section (Protected by Owner Security Auth Gate) */}
                <div className="p-4 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-2xl space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wide">
                      ACCOUNT MANAGEMENT
                    </h4>
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        securityConfigured
                          ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      <ShieldCheck className="w-3 h-3" />
                      <span>{securityConfigured ? 'PIN / Biometric Protected' : 'Setup Required'}</span>
                    </span>
                  </div>

                  <div className="space-y-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onRequestClearKhata(activeCustomer)}
                      className="w-full min-h-[44px] px-3 py-2 bg-amber-50 dark:bg-amber-500/15 hover:bg-amber-100 dark:hover:bg-amber-500/25 border border-amber-200 dark:border-amber-500/35 text-amber-900 dark:text-amber-200 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>Clear Customer Khata</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onRequestDeleteCustomer(activeCustomer)}
                      className="w-full min-h-[44px] px-3 py-2 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Delete Customer</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {editingEntry && activeCustomer && (
        <div
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => {
            onClearTransactionAuth?.();
            setEditingEntry(null);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-tx-title"
        >
          <form
            onSubmit={handleSaveEditedTransaction}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white dark:bg-[#131b24] dark:border dark:border-[#273545] rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl space-y-4 max-h-[90dvh] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-slate-200 dark:bg-[#2c3b4e] rounded-full mx-auto -mt-1 mb-1 sm:hidden" />

            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="edit-tx-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Edit Transaction
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {activeCustomer.name}
                  {editingEntry.billId ? ` · Bill #${editingEntry.billId}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClearTransactionAuth?.();
                  setEditingEntry(null);
                }}
                aria-label="Close edit transaction modal"
                className="min-h-[40px] min-w-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#192330]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!editingEntry.billId ? (
              <div>
                <span className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                  Transaction Type
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setTxTypeDraft('payment')}
                    className={`min-h-[40px] px-3 py-2 text-xs font-bold rounded-xl border transition-colors ${
                      txTypeDraft === 'payment'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-slate-50 dark:bg-[#192330] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-[#273545] hover:bg-slate-100 dark:hover:bg-[#212e3d]'
                    }`}
                  >
                    Payment Received (-)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTxTypeDraft('bill')}
                    className={`min-h-[40px] px-3 py-2 text-xs font-bold rounded-xl border transition-colors ${
                      txTypeDraft === 'bill'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-slate-50 dark:bg-[#192330] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-[#273545] hover:bg-slate-100 dark:hover:bg-[#212e3d]'
                    }`}
                  >
                    Udhar Bill (+)
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-2.5 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200">
                {editingEntry.type === 'bill'
                  ? `POS Udhar Bill (#${editingEntry.billId})`
                  : `POS Payment Entry (#${editingEntry.billId})`}
              </div>
            )}

            <div>
              <label htmlFor="edit-tx-amt" className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                Amount (Rs.)
              </label>
              <input
                id="edit-tx-amt"
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                value={txAmtDraft}
                onChange={(e) => setTxAmtDraft(e.target.value)}
                className="w-full min-h-[48px] px-3.5 py-2.5 text-lg font-bold tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div>
              <label htmlFor="edit-tx-date" className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                Date &amp; Time
              </label>
              <input
                id="edit-tx-date"
                type="datetime-local"
                value={txDateDraft}
                onChange={(e) => setTxDateDraft(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div>
              <label htmlFor="edit-tx-note" className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                Note / Details (Optional)
              </label>
              <input
                id="edit-tx-note"
                type="text"
                value={txNoteDraft}
                onChange={(e) => setTxNoteDraft(e.target.value)}
                placeholder="e.g. Cash received, parchee details, or correction note"
                className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-white dark:bg-[#192330] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-[#273545] rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            {editingEntry.items && editingEntry.items.length > 0 && (
              <div className="p-3 bg-slate-50 dark:bg-[#192330] border border-slate-200 dark:border-[#273545] rounded-xl space-y-1 text-xs text-slate-600 dark:text-slate-300">
                <div className="font-semibold text-slate-700 dark:text-slate-200">Recorded Bill Items:</div>
                {editingEntry.items.map((item, idx) => (
                  <div key={idx} className="flex justify-between gap-2 tabular-nums">
                    <span>
                      {item.name} ({item.qtyLabel})
                    </span>
                    <span>Rs. {item.total}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  onClearTransactionAuth?.();
                  setEditingEntry(null);
                }}
                className="min-h-[44px] px-4 py-2 bg-slate-100 dark:bg-[#192330] hover:bg-slate-200 dark:hover:bg-[#212e3d] text-slate-800 dark:text-slate-200 text-sm font-semibold rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl transition-colors"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {pendingWarning?.type === 'delete-tx' && (
        <DeleteWarningModal
          title={`Delete ${
            pendingWarning.entry.type === 'bill' ? 'Udhar Bill' : 'Payment'
          } (Rs. ${pendingWarning.entry.amount.toLocaleString()})?`}
          warningMessage={`This will permanently remove the ${
            pendingWarning.entry.type === 'bill' ? 'Udhar debit' : 'payment credit'
          } entry from ${pendingWarning.customer.name}'s Khata (${formatDate(
            pendingWarning.entry.date
          )}${
            pendingWarning.entry.note ? ` · "${pendingWarning.entry.note}"` : ''
          }) and automatically recalculate their balance.`}
          confirmLabel="Delete Transaction"
          requireAck={false}
          onCancel={() => {
            onClearTransactionAuth?.();
            setPendingWarning(null);
          }}
          onConfirm={() => {
            const custId = pendingWarning.customer.id;
            const txId = pendingWarning.entry.id;
            setPendingWarning(null);
            onDeleteTransaction(custId, txId);
          }}
        />
      )}

      {pendingWarning?.type === 'revoke-link' && (
        <DeleteWarningModal
          title={`Revoke Shared Link for "${pendingWarning.customer.name}"?`}
          warningMessage="Anyone holding the existing personal ledger link will immediately lose access. You can generate a new link later whenever needed."
          confirmLabel="Revoke Link"
          onCancel={() => setPendingWarning(null)}
          onConfirm={async () => {
            const targetId = pendingWarning.customer.id;
            setPendingWarning(null);
            await onRevokeShareLink(targetId);
          }}
        />
      )}

      {pendingWarning?.type === 'regenerate-link' && (
        <DeleteWarningModal
          title={`Generate Replacement Link for "${pendingWarning.customer.name}"?`}
          warningMessage="Generating a new link will immediately revoke the old link and issue a fresh private token URL."
          confirmLabel="Generate New Link"
          onCancel={() => setPendingWarning(null)}
          onConfirm={async () => {
            const targetId = pendingWarning.customer.id;
            setPendingWarning(null);
            await onEnsureShareLink(targetId, true);
            onNotify('New personal ledger link generated');
          }}
        />
      )}

      {manualUdharOpen && activeCustomer && (
        <ManualUdharModal
          customerName={activeCustomer.name}
          onClose={() => setManualUdharOpen(false)}
          onNotify={onNotify}
          onSave={async (amount, image) => {
            await onSaveManualUdhar(activeCustomer.id, amount, image);
            setManualUdharOpen(false);
          }}
        />
      )}

      {editingInvoiceEntry && activeCustomer && (
        <EditInvoiceModal
          customer={activeCustomer}
          entry={editingInvoiceEntry}
          bill={
            editingInvoiceEntry.billId
              ? bills.find((b) => b.id === editingInvoiceEntry.billId) || null
              : null
          }
          products={products}
          onClose={() => {
            onClearTransactionAuth?.();
            setEditingInvoiceEntry(null);
          }}
          onSave={onUpdateUdharInvoice}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};
