import type {
  Bill,
  Customer,
  CustomProductOrder,
  KiranaAppState,
  LedgerAttachment,
  OwnerAccountProfile,
  OwnerDeviceInfo,
  PosSortMode,
  Product,
  ProfitPeriodRecord,
  SharingPreference,
  StockLot,
} from '../types.ts';

export function isNativeCapacitorApp(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.()
  );
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1';
}

export function isValidCloudServerUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function resolveApiBaseUrl(customServerUrl?: string): string {
  const trimmed = (customServerUrl || '').trim().replace(/\/+$/, '');
  if (trimmed && isValidCloudServerUrl(trimmed)) {
    try {
      return new URL(trimmed).origin;
    } catch {
      // ignore invalid URL and fall back
    }
  }

  if (typeof window !== 'undefined' && !isNativeCapacitorApp()) {
    const origin = window.location.origin;
    if (
      origin.startsWith('https://') ||
      origin.startsWith('http://localhost') ||
      origin.startsWith('http://127.0.0.1')
    ) {
      return '';
    }
  }

  const envUrl =
    typeof import.meta !== 'undefined'
      ? String((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_PUBLIC_APP_URL || '').trim()
      : '';
  if (envUrl && isValidCloudServerUrl(envUrl)) {
    try {
      return new URL(envUrl).origin;
    } catch {
      // ignore
    }
  }

  return '';
}

export function buildApiUrl(path: string, customServerUrl?: string): string {
  const base = resolveApiBaseUrl(customServerUrl);
  return `${base}${path}`;
}

export function isLocalServerReachable(customServerUrl?: string): boolean {
  if (!isNativeCapacitorApp()) return true;
  return Boolean(resolveApiBaseUrl(customServerUrl));
}

export function isCloudReachableFromRuntime(customServerUrl?: string): boolean {
  return isLocalServerReachable(customServerUrl);
}

export interface LocalSyncResponse {
  storeId: string;
  syncSecret?: string;
  lastSync: string;
  activeTokens: Record<string, string>;
  shareUrls: Record<string, string>;
  publicAppUrl: string;
  portalExternallyReachable?: boolean;
  deduplicated?: boolean;
}

export type CloudSyncResponse = LocalSyncResponse;

export interface LocalServerConfigResponse {
  publicAppUrl: string;
  mode: 'local' | 'cloud';
  smsConfigured?: boolean;
  cloudConfigured?: boolean;
  portalExternallyReachable: boolean;
}

export interface StoreRestorePayload {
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
  account?: Omit<OwnerAccountProfile, 'deviceId' | 'deviceName'> | null;
}

export type CloudRestorePayload = StoreRestorePayload;

export interface AuthSessionResponse {
  storeId: string;
  syncSecret: string;
  deviceId: string;
  deviceName: string;
  account: OwnerAccountProfile;
  recoveryKey?: string;
  restore: StoreRestorePayload;
}

export function generateSyncIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sync_${crypto.randomUUID()}`;
  }
  return `sync_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function fetchLocalServerConfig(
  customServerUrl?: string
): Promise<LocalServerConfigResponse> {
  const url = buildApiUrl('/api/config', customServerUrl);
  const res = await fetch(url, { method: 'GET', cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Unable to read server configuration (${res.status})`);
  }
  const body = await res.json();
  return {
    publicAppUrl: String(body.publicAppUrl || ''),
    mode: body.mode === 'cloud' ? 'cloud' : 'local',
    smsConfigured: Boolean(body.smsConfigured),
    cloudConfigured: Boolean(body.cloudConfigured),
    portalExternallyReachable: Boolean(body.portalExternallyReachable),
  };
}

export async function fetchCloudConfig(
  customServerUrl?: string
): Promise<{
  publicAppUrl: string;
  mode: 'local' | 'cloud';
  smsConfigured: boolean;
  cloudConfigured: boolean;
  portalExternallyReachable: boolean;
}> {
  const cfg = await fetchLocalServerConfig(customServerUrl);
  return {
    publicAppUrl: cfg.publicAppUrl,
    mode: cfg.mode,
    smsConfigured: Boolean(cfg.smsConfigured),
    cloudConfigured: Boolean(cfg.cloudConfigured),
    portalExternallyReachable: cfg.portalExternallyReachable,
  };
}

export async function syncStoreToLocalServer(state: KiranaAppState): Promise<LocalSyncResponse> {
  const url = buildApiUrl('/api/sync', state.cloudServerUrl);
  const idempotencyKey = state.pendingSyncKey || generateSyncIdempotencyKey();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Idempotency-Key': idempotencyKey,
  };
  if (state.storeId && state.syncSecret) {
    headers['X-Store-Id'] = state.storeId;
    headers['Authorization'] = `Bearer ${state.syncSecret}`;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      shopName: state.shopName || '',
      sharingPreference: state.sharingPreference || 'whatsapp',
      customShareTemplate: state.customShareTemplate || '',
      posSortMode: state.posSortMode || 'best_selling',
      customProductOrder: state.customProductOrder || { loose: [], packed: [] },
      products: state.products,
      deletedProductIds: state.deletedProductIds || [],
      stockLots: state.stockLots || [],
      profitPeriods: state.profitPeriods || [],
      activeProfitPeriodId: state.activeProfitPeriodId,
      bills: state.bills,
      customers: state.customers,
      idempotencyKey,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Sync failed (${res.status})`);
  }

  return res.json();
}

export async function syncStoreToCloud(state: KiranaAppState): Promise<CloudSyncResponse> {
  return syncStoreToLocalServer(state);
}

export async function requestPhoneOtp(
  customServerUrl: string | undefined,
  phone: string,
  purpose: 'register' | 'login' | 'recover'
): Promise<{ challengeId: string; phoneE164: string; expiresAt: string; delivery: string }> {
  const url = buildApiUrl('/api/auth/request-otp', customServerUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, purpose }),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `OTP request failed (${res.status})`);
  }
  return res.json();
}

export async function verifyPhoneOtpAndAuth(
  customServerUrl: string | undefined,
  payload: {
    phone: string;
    challengeId: string;
    otp: string;
    purpose: 'register' | 'login' | 'recover';
    deviceName?: string;
    ownerName?: string;
    existingStoreId?: string;
    existingSyncSecret?: string;
  }
): Promise<AuthSessionResponse> {
  const url = buildApiUrl('/api/auth/verify-otp', customServerUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `OTP verification failed (${res.status})`);
  }
  return res.json();
}

export async function recoverAccountWithKeyRemote(
  customServerUrl: string | undefined,
  payload: { phone: string; recoveryKey: string; deviceName?: string }
): Promise<AuthSessionResponse> {
  const url = buildApiUrl('/api/auth/recover', customServerUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Account recovery failed (${res.status})`);
  }
  return res.json();
}

export async function fetchFullStoreRestore(
  state: KiranaAppState
): Promise<CloudRestorePayload> {
  if (!state.storeId || !state.syncSecret) {
    throw new Error('Store credentials are missing');
  }
  const url = buildApiUrl('/api/store/restore', state.cloudServerUrl);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Store restore failed (${res.status})`);
  }
  const body = (await res.json()) as { restore: CloudRestorePayload };
  return body.restore;
}

export async function listStoreDevicesRemote(
  state: KiranaAppState
): Promise<OwnerDeviceInfo[]> {
  if (!state.storeId || !state.syncSecret) return [];
  const url = buildApiUrl('/api/auth/devices', state.cloudServerUrl);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to list devices (${res.status})`);
  }
  const body = (await res.json()) as { devices: OwnerDeviceInfo[] };
  return body.devices || [];
}

export async function revokeStoreDeviceRemote(
  state: KiranaAppState,
  deviceId: string
): Promise<void> {
  if (!state.storeId || !state.syncSecret) return;
  const url = buildApiUrl(
    `/api/auth/devices/${encodeURIComponent(deviceId)}/revoke`,
    state.cloudServerUrl
  );
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to revoke device (${res.status})`);
  }
}

export async function logoutCurrentDeviceRemote(state: KiranaAppState): Promise<void> {
  if (!state.account?.deviceId) return;
  await revokeStoreDeviceRemote(state, state.account.deviceId).catch(() => undefined);
}

export async function rotateRecoveryKeyRemote(state: KiranaAppState): Promise<string> {
  if (!state.storeId || !state.syncSecret) {
    throw new Error('Link your store first before rotating recovery key');
  }
  const url = buildApiUrl('/api/auth/recovery-key/rotate', state.cloudServerUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to rotate recovery key (${res.status})`);
  }
  const body = (await res.json()) as { recoveryKey: string };
  return body.recoveryKey;
}

export async function deleteAccountRemote(state: KiranaAppState): Promise<void> {
  if (!state.storeId || !state.syncSecret) return;
  const url = buildApiUrl('/api/account', state.cloudServerUrl);
  const res = await fetch(url, {
    method: 'DELETE',
    headers: {
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok && res.status !== 404) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Failed to delete cloud account (${res.status})`);
  }
}

export async function createCloudSnapshotRemote(
  state: KiranaAppState
): Promise<{ fileName: string; sizeBytes: number; createdAt: string }> {
  if (!state.storeId || !state.syncSecret) {
    throw new Error('Save store first before creating a snapshot');
  }
  const url = buildApiUrl('/api/backup/snapshot', state.cloudServerUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to create snapshot (${res.status})`);
  }
  const body = (await res.json()) as {
    snapshot: { fileName: string; sizeBytes: number; createdAt: string };
  };
  return body.snapshot;
}

export async function deleteProductRemote(
  state: KiranaAppState,
  productId: string
): Promise<void> {
  if (!state.storeId || !state.syncSecret) return;
  const url = buildApiUrl(
    `/api/products/${encodeURIComponent(productId)}/delete`,
    state.cloudServerUrl
  );
  await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  }).catch(() => undefined);
}

export async function requestCustomerShareLink(
  state: KiranaAppState,
  customerId: string,
  regenerate = false
): Promise<{ token: string; shareUrl: string; createdAt: string; permanent?: boolean }> {
  if (!state.storeId || !state.syncSecret) {
    throw new Error('Save store to database first before generating a customer link');
  }
  const url = buildApiUrl(
    `/api/customers/${encodeURIComponent(customerId)}/share-link`,
    state.cloudServerUrl
  );
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
    body: JSON.stringify({ regenerate }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to generate link (${res.status})`);
  }

  return res.json();
}

export async function revokeCustomerShareLink(
  state: KiranaAppState,
  customerId: string
): Promise<void> {
  if (!state.storeId || !state.syncSecret) return;
  const url = buildApiUrl(
    `/api/customers/${encodeURIComponent(customerId)}/share-link/revoke`,
    state.cloudServerUrl
  );
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to revoke link (${res.status})`);
  }
}

export async function clearCustomerKhataRemote(
  state: KiranaAppState,
  customerId: string
): Promise<void> {
  if (!state.storeId || !state.syncSecret) return;
  const url = buildApiUrl(
    `/api/customers/${encodeURIComponent(customerId)}/clear-khata`,
    state.cloudServerUrl
  );
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok && res.status !== 404) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to clear server Khata (${res.status})`);
  }
}

export async function deleteCustomerRemote(
  state: KiranaAppState,
  customerId: string
): Promise<void> {
  if (!state.storeId || !state.syncSecret) return;
  const url = buildApiUrl(
    `/api/customers/${encodeURIComponent(customerId)}`,
    state.cloudServerUrl
  );
  const res = await fetch(url, {
    method: 'DELETE',
    headers: {
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (!res.ok && res.status !== 404) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to delete customer from server (${res.status})`);
  }
}

export async function syncAttachmentsToCloud(
  state: KiranaAppState,
  attachments: LedgerAttachment[]
): Promise<{ syncedIds: string[]; skippedIds: string[] }> {
  if (!state.storeId || !state.syncSecret || attachments.length === 0) {
    return { syncedIds: [], skippedIds: [] };
  }
  const url = buildApiUrl('/api/attachments/sync', state.cloudServerUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
    body: JSON.stringify({ attachments }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Attachment sync failed (${res.status})`);
  }

  return res.json();
}

export async function fetchAttachmentFromCloud(
  state: KiranaAppState,
  attachmentId: string
): Promise<LedgerAttachment | null> {
  if (!state.storeId || !state.syncSecret || !attachmentId) return null;
  const url = buildApiUrl(
    `/api/attachments/${encodeURIComponent(attachmentId)}`,
    state.cloudServerUrl
  );
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'X-Store-Id': state.storeId,
      Authorization: `Bearer ${state.syncSecret}`,
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Unable to load attachment (${res.status})`);
  }
  const body = (await res.json()) as { attachment?: LedgerAttachment };
  return body.attachment || null;
}
