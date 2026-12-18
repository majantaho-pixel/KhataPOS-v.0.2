import type {
  Bill,
  Customer,
  CustomProductOrder,
  LedgerAttachment,
  OwnerAccountProfile,
  OwnerDeviceInfo,
  PosSortMode,
  Product,
  ProfitPeriodRecord,
  SharingPreference,
  StockLot,
} from '../../src/types.ts';

export type OtpPurpose = 'register' | 'login' | 'recover';

export interface PublicLedgerRecord {
  storeId: string;
  customerId: string;
  businessName: string;
  customerName: string;
  customerPhone: string;
  portalCode: string;
  ledger: Customer['ledger'];
  lastSynced: string;
  availableAttachmentIds: string[];
}

export interface SyncStorePayload {
  shopName?: string;
  sharingPreference?: SharingPreference;
  customShareTemplate?: string;
  posSortMode?: PosSortMode;
  customProductOrder?: CustomProductOrder;
  products?: Product[];
  deletedProductIds?: string[];
  stockLots?: StockLot[];
  profitPeriods?: ProfitPeriodRecord[];
  activeProfitPeriodId?: string;
  bills?: Bill[];
  customers: Customer[];
  idempotencyKey?: string;
}

export interface SyncStoreResult {
  storeId: string;
  syncSecret?: string;
  lastSync: string;
  activeTokens: Record<string, string>;
  deduplicated?: boolean;
}

export interface FullStoreRestorePayload {
  storeId: string;
  shopName: string;
  sharingPreference: SharingPreference;
  customShareTemplate: string;
  posSortMode?: PosSortMode;
  customProductOrder?: CustomProductOrder;
  lastSync: string;
  products: Product[];
  deletedProductIds: string[];
  stockLots?: StockLot[];
  profitPeriods?: ProfitPeriodRecord[];
  activeProfitPeriodId?: string;
  bills: Bill[];
  customers: Customer[];
  activeTokens: Record<string, string>;
  attachments: LedgerAttachment[];
  account: Omit<OwnerAccountProfile, 'deviceId' | 'deviceName'> | null;
}

export interface OtpChallengeCreateResult {
  challengeId: string;
  phoneE164: string;
  otp: string;
  expiresAt: string;
}

export interface AuthCompleteResult {
  storeId: string;
  syncSecret: string;
  deviceId: string;
  deviceName: string;
  account: OwnerAccountProfile;
  recoveryKey?: string;
  restore: FullStoreRestorePayload;
}

export interface AttachmentRecord extends LedgerAttachment {
  storageBackend?: string;
  objectKey?: string | null;
  sha256?: string | null;
  sizeBytes?: number;
}

export interface ShareTokenResult {
  token: string;
  createdAt: string;
  expiresAt: string | null;
  permanent: boolean;
}

export interface DatabaseBackupRecord {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
}

export interface StoreMigrationDump {
  store: {
    storeId: string;
    syncSecretHash: string;
    shopName: string;
    sharingPreference: SharingPreference;
    customShareTemplate: string;
    stateJson: {
      products: Product[];
      bills: Bill[];
      stockLots?: StockLot[];
      profitPeriods?: ProfitPeriodRecord[];
      activeProfitPeriodId?: string;
      posSortMode?: PosSortMode;
      customProductOrder?: CustomProductOrder;
    };
    updatedAt: string;
  };
  account: {
    accountId: string;
    phoneE164: string;
    ownerName: string;
    recoveryKeyHash: string;
    createdAt: string;
    updatedAt: string;
  } | null;
  devices: Array<{
    deviceId: string;
    accountId: string;
    deviceName: string;
    secretHash: string;
    createdAt: string;
    lastSeenAt: string;
    revokedAt: string | null;
  }>;
  deletedProducts: Array<{ productId: string; deletedAt: string }>;
  customers: Array<{
    customerId: string;
    name: string;
    phone: string;
    portalCode: string;
    ledgerJson: Customer['ledger'];
    balance: number;
    updatedAt: string;
  }>;
  deletedCustomers: Array<{ customerId: string; deletedAt: string }>;
  shareTokens: Array<{
    token: string;
    customerId: string;
    createdAt: string;
    expiresAt: string | null;
    revokedAt: string | null;
  }>;
  attachments: AttachmentRecord[];
}

export interface DatabaseProvider {
  readonly kind: 'sqlite' | 'postgresql';
  initAndMigrate(): Promise<void>;
  checkHealth(): Promise<{ ok: boolean; kind: 'sqlite' | 'postgresql'; detail?: string }>;
  close(): Promise<void>;

  verifyDeviceAuth(
    storeId: string,
    syncSecret: string
  ): Promise<{ ok: boolean; deviceId?: string; accountId?: string }>;
  verifyStoreSecret(storeId: string, syncSecret: string): Promise<boolean>;

  createNewStoreAndSync(payload: SyncStorePayload): Promise<SyncStoreResult>;
  syncExistingStore(storeId: string, payload: SyncStorePayload): Promise<SyncStoreResult>;
  deleteProductTx(storeId: string, productId: string): Promise<boolean>;

  getOrCreateCustomerShareToken(
    storeId: string,
    customerId: string,
    regenerate?: boolean
  ): Promise<ShareTokenResult | null>;
  revokeCustomerShareTokens(storeId: string, customerId: string): Promise<number>;
  clearCustomerKhataTx(storeId: string, customerId: string): Promise<boolean>;
  deleteCustomerTx(storeId: string, customerId: string): Promise<boolean>;

  upsertAttachmentsForStoreTx(
    storeId: string,
    attachments: AttachmentRecord[]
  ): Promise<{ syncedIds: string[]; skippedIds: string[] }>;
  getStoreAttachmentById(storeId: string, attachmentId: string): Promise<AttachmentRecord | null>;
  listStoreAttachmentsForCustomer(storeId: string, customerId: string): Promise<AttachmentRecord[]>;
  listAllStoreAttachments(storeId: string): Promise<AttachmentRecord[]>;

  getFullStoreRestore(storeId: string, baseUrl?: string): Promise<FullStoreRestorePayload | null>;
  getPublicLedgerByToken(token: string): Promise<PublicLedgerRecord | null>;
  getPublicAttachmentByToken(token: string, attachmentId: string): Promise<AttachmentRecord | null>;

  createOtpChallenge(phoneRaw: string, purpose: OtpPurpose): Promise<OtpChallengeCreateResult>;
  verifyOtpChallengeAndAuthenticate(params: {
    phoneRaw: string;
    challengeId: string;
    otp: string;
    purpose: OtpPurpose;
    deviceName?: string;
    ownerName?: string;
    existingStoreId?: string;
    existingSyncSecret?: string;
    baseUrl?: string;
  }): Promise<AuthCompleteResult>;
  recoverAccountWithRecoveryKey(params: {
    phoneRaw: string;
    recoveryKey: string;
    deviceName?: string;
    baseUrl?: string;
  }): Promise<AuthCompleteResult>;

  listStoreDevices(storeId: string, currentDeviceId?: string): Promise<OwnerDeviceInfo[]>;
  revokeStoreDevice(storeId: string, deviceId: string): Promise<boolean>;
  rotateAccountRecoveryKey(storeId: string): Promise<string | null>;
  deleteOwnerAccountAndStoreTx(storeId: string): Promise<boolean>;

  recordAuditLog(params: {
    storeId?: string | null;
    actorType: string;
    action: string;
    detail?: string;
  }): Promise<void>;

  createDatabaseSnapshot(reason?: 'auto' | 'manual'): Promise<DatabaseBackupRecord>;
  listDatabaseSnapshots(): Promise<DatabaseBackupRecord[]>;
}

export class AuthFlowError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
