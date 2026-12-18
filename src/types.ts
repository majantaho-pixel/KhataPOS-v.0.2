export type ProductType = 'loose' | 'packed';

export type SharingPreference = 'whatsapp' | 'sms';

export type BalanceStatus = 'CREDIT' | 'DEBIT' | 'ZERO';

export type AppLanguage = 'en' | 'ur';
export type AppDensity = 'comfortable' | 'compact';
export type AppTheme = 'light' | 'dark' | 'system';
export type AppColorTheme =
  | 'default'
  | 'violet'
  | 'blue'
  | 'gold'
  | 'turquoise'
  | 'midnight'
  | 'cream';

export interface SecuritySettings {
  pinHash?: string | null;
  biometricEnabled?: boolean;
  webCredentialId?: string | null;
  appLockEnabled?: boolean;
  recoveryCodeHash?: string | null;
  failedAttempts?: number;
  lockoutUntil?: number;
}

export interface Product {
  id: string;
  name: string;
  type: ProductType;
  price: number;
  costPrice: number;
  stock: number;
  lowLimit: number;
}

export type AttachmentType = 'AUTO_RECEIPT' | 'MANUAL_UDHAR_BILL';

export type AttachmentSyncStatus = 'pending' | 'synced' | 'failed';

export interface LedgerAttachment {
  id: string;
  customerId: string;
  transactionId: string;
  billId?: string;
  type: AttachmentType;
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
  createdAt: string;
  syncStatus: AttachmentSyncStatus;
}

export interface LedgerItem {
  name: string;
  qtyLabel: string;
  total: number;
}

export interface InvoiceEditAuditItemSnapshot {
  name: string;
  qtyLabel: string;
  rate: number;
  total: number;
}

export interface InvoiceEditAuditEntry {
  editedAt: string;
  previousTotal: number;
  newTotal: number;
  difference: number;
  originalTotal?: number;
  originalItems?: InvoiceEditAuditItemSnapshot[];
  note?: string;
}

export interface LedgerEntry {
  id: string;
  type: 'bill' | 'payment';
  date: string;
  amount: number;
  items?: LedgerItem[];
  note?: string;
  billId?: string;
  paymentMode?: PaymentMode;
  entrySource?: 'pos_bill' | 'manual_udhar' | 'payment' | 'cash_sale' | 'account_sale';
  attachmentId?: string;
  attachmentType?: AttachmentType;
  themeAccentColor?: string;
  editHistory?: InvoiceEditAuditEntry[];
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  /** Net balance = Total Goods Supplied - Total Payments Received. Positive = DEBIT (owed by customer), Negative = CREDIT (advance), 0 = ZERO. */
  balance: number;
  portalCode: string;
  ledger: LedgerEntry[];
  shareToken?: string | null;
  shareUrl?: string | null;
}

export type PaymentMode = 'Cash' | 'Online' | 'Udhar';

export type PosSortMode = 'best_selling' | 'alphabetical' | 'custom';

export interface CustomProductOrder {
  loose: string[];
  packed: string[];
}

export interface BillItemLotAllocation {
  lotId: string;
  qty: number;
  costPrice: number;
}

export interface BillItem {
  productId?: string;
  name: string;
  type?: ProductType;
  qty?: number;
  qtyLabel: string;
  rate: number;
  costPrice?: number;
  total: number;
  profit?: number;
  lotAllocations?: BillItemLotAllocation[];
}

export interface Bill {
  id: string;
  date: string;
  paymentMode: PaymentMode;
  customerName: string;
  customerId?: string | null;
  total: number;
  paidAmount?: number;
  totalProfit?: number;
  status?: 'completed' | 'cancelled';
  items: BillItem[];
  editHistory?: InvoiceEditAuditEntry[];
  receiptKind?: 'bill' | 'payment' | 'manual_udhar';
  receiptTransactionId?: string;
  themeAccentColor?: string;
  note?: string;
}

export interface StockLot {
  id: string;
  productId: string;
  receivedAt: string;
  initialQty: number;
  remainingQty: number;
  costPrice: number;
  note?: string;
  profitPeriodId?: string;
}

export interface ProfitPeriodSummarySnapshot {
  billCount: number;
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number;
}

export interface ProfitPeriodRecord {
  id: string;
  name: string;
  startAt: string;
  endAt: string | null;
  closedAt?: string | null;
  closedSummary?: ProfitPeriodSummarySnapshot;
}

export interface CartItem {
  cartId: string;
  productId: string;
  name: string;
  type: ProductType;
  rate: number;
  costPrice: number;
  qty: number;
  qtyLabel: string;
  total: number;
}

export interface OwnerDeviceInfo {
  deviceId: string;
  deviceName: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt?: string | null;
  current?: boolean;
}

export interface OwnerAccountProfile {
  accountId: string;
  phone: string;
  ownerName?: string;
  deviceId: string;
  deviceName?: string;
  linkedAt: string;
}

export interface KiranaAppState {
  storeId?: string;
  syncSecret?: string;
  account?: OwnerAccountProfile | null;
  shopName?: string;
  sharingPreference?: SharingPreference;
  customShareTemplate?: string;
  cloudServerUrl?: string;
  language?: AppLanguage;
  appearanceDensity?: AppDensity;
  theme?: AppTheme;
  colorTheme?: AppColorTheme;
  showPopupCalculator?: boolean;
  posSortMode?: PosSortMode;
  customProductOrder?: CustomProductOrder;
  security?: SecuritySettings;
  products: Product[];
  deletedProductIds?: string[];
  stockLots?: StockLot[];
  profitPeriods?: ProfitPeriodRecord[];
  activeProfitPeriodId?: string;
  customers: Customer[];
  bills: Bill[];
  pendingSync: number;
  pendingSyncKey?: string;
  lastSync: string;
}

export type TabId = 'pos' | 'khata' | 'stock' | 'dashboard' | 'settings';

export type SettingsSubScreen =
  | 'menu'
  | 'profit'
  | 'history'
  | 'backup'
  | 'sharing'
  | 'security'
  | 'preferences';
