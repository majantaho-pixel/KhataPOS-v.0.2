import type { KiranaAppState, LedgerAttachment } from '../types.ts';
import { validateBackupData } from '../data/defaultData.ts';
import { getReceiptBridgePlugin, saveBackupJsonFile } from './receiptGenerator.ts';

export type BackupKind = 'manual' | 'auto_launch' | 'pre_restore_safety' | 'pre_update_safety';

export interface BackupFolderStatus {
  mode: 'android_saf' | 'web_fs_directory' | 'file_fallback';
  configured: boolean;
  accessible: boolean;
  canPickFolder: boolean;
  folderUri?: string;
  folderLabel?: string;
  error?: string;
}

export interface BackupFileItem {
  id: string;
  fileName: string;
  documentUri: string;
  sizeBytes: number;
  lastModified: number;
  createdAtIso: string;
  kind: 'manual' | 'auto' | 'safety' | 'legacy';
}

export interface KhataBackupEnvelope {
  format: 'khatapos-backup';
  schemaVersion: 2;
  backupKind: BackupKind;
  createdAt: string;
  localTimestamp: string;
  appVersion: string;
  excludedFields: string[];
  integrity: {
    algorithm: 'sha256';
    payloadSha256: string;
    productCount: number;
    customerCount: number;
    billCount: number;
    attachmentCount: number;
  };
  data: Omit<KiranaAppState, 'security' | 'syncSecret'>;
  attachments: LedgerAttachment[];
}

export interface ValidatedBackupResult {
  ok: true;
  schemaVersion: 1 | 2;
  backupKind: BackupKind | 'legacy';
  createdAt: string | null;
  appVersion: string | null;
  state: KiranaAppState;
  attachments: LedgerAttachment[];
  summary: {
    products: number;
    customers: number;
    bills: number;
    attachments: number;
  };
}

export interface InvalidBackupResult {
  ok: false;
  error: string;
}

const WEB_HANDLE_DB_NAME = 'khatapos_backup_handles_v1';
const WEB_HANDLE_STORE = 'handles';
const WEB_FOLDER_KEY = 'default_backup_dir';

// Pure JS SHA-256 fallback for environments without WebCrypto subtle digest
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256FallbackHex(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const rotr = (v: number, n: number) => (v >>> n) | (v << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

export async function computeSha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fallback safely below
    }
  }
  return sha256FallbackHex(bytes);
}

export function formatLocalTimestampLabel(date = new Date()): string {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

export function formatBackupTimestampFilename(
  date = new Date(),
  kind: BackupKind = 'manual',
  existingNames?: Set<string>
): string {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');

  const prefix =
    kind === 'pre_restore_safety'
      ? 'KhataPOS_PreRestore_Safety'
      : kind === 'pre_update_safety'
        ? 'KhataPOS_PreUpdate_Safety'
        : kind === 'auto_launch'
          ? 'KhataPOS_AutoBackup'
          : 'KhataPOS_Backup';

  const stem = `${prefix}_${y}-${m}-${d}_${hh}-${mm}-${ss}`;
  const baseName = `${stem}.json`;

  if (!existingNames || existingNames.size === 0) {
    return baseName;
  }

  const lowerSet = new Set<string>();
  for (const name of existingNames) {
    lowerSet.add(name.toLowerCase());
  }

  if (!lowerSet.has(baseName.toLowerCase())) {
    return baseName;
  }

  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${stem}_${String(i).padStart(2, '0')}.json`;
    if (!lowerSet.has(candidate.toLowerCase())) {
      return candidate;
    }
  }

  return `${stem}_${Date.now()}.json`;
}

export function formatBackupFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function classifyBackupFilename(fileName: string): 'manual' | 'auto' | 'safety' | 'legacy' {
  const lower = String(fileName || '').toLowerCase();
  if (lower.includes('safety')) return 'safety';
  if (lower.startsWith('khatapos_autobackup_')) return 'auto';
  if (lower.startsWith('khatapos_backup_')) return 'manual';
  return 'legacy';
}

export function parseTimestampFromBackupFilename(fileName: string): number {
  const match = /(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/.exec(fileName);
  if (!match) return 0;
  const [, y, m, d, hh, mm, ss] = match;
  const parsed = new Date(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss)
  ).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export function sortBackupFilesNewestFirst(files: BackupFileItem[]): BackupFileItem[] {
  return [...files].sort((a, b) => {
    const timeA = a.lastModified || parseTimestampFromBackupFilename(a.fileName);
    const timeB = b.lastModified || parseTimestampFromBackupFilename(b.fileName);
    if (timeB !== timeA) return timeB - timeA;
    return b.fileName.localeCompare(a.fileName);
  });
}

function sanitizeAttachmentsForBackup(rawList: LedgerAttachment[]): LedgerAttachment[] {
  const seenIds = new Set<string>();
  const cleaned: LedgerAttachment[] = [];
  for (const att of rawList) {
    if (!att || typeof att !== 'object') continue;
    if (
      typeof att.id !== 'string' ||
      !att.id.trim() ||
      typeof att.customerId !== 'string' ||
      !att.customerId.trim() ||
      typeof att.transactionId !== 'string' ||
      !att.transactionId.trim() ||
      typeof att.dataUrl !== 'string' ||
      !att.dataUrl.trim()
    ) {
      continue;
    }
    if (seenIds.has(att.id)) continue;
    seenIds.add(att.id);
    cleaned.push({
      id: att.id,
      customerId: att.customerId,
      transactionId: att.transactionId,
      type: att.type === 'MANUAL_UDHAR_BILL' ? 'MANUAL_UDHAR_BILL' : 'AUTO_RECEIPT',
      mimeType: typeof att.mimeType === 'string' && att.mimeType ? att.mimeType : 'image/jpeg',
      dataUrl: att.dataUrl,
      width: typeof att.width === 'number' ? att.width : 0,
      height: typeof att.height === 'number' ? att.height : 0,
      createdAt: typeof att.createdAt === 'string' ? att.createdAt : new Date().toISOString(),
      syncStatus: att.syncStatus === 'synced' ? 'synced' : 'pending',
    });
  }
  return cleaned;
}

export async function buildCompleteBackupEnvelope(params: {
  state: KiranaAppState;
  attachments: LedgerAttachment[];
  appVersion: string;
  kind?: BackupKind;
  now?: Date;
}): Promise<{ envelope: KhataBackupEnvelope; jsonContent: string }> {
  const nowDate = params.now || new Date();
  const kind = params.kind || 'manual';

  // Explicitly exclude device/auth secrets so backups never expose PIN hashes, recovery hashes, or sync secrets
  const { security: _omitSec, syncSecret: _omitSyncSecret, ...safeData } = params.state;
  const cleanAttachments = sanitizeAttachmentsForBackup(params.attachments || []);
  const canonicalPayload = JSON.stringify({
    data: safeData,
    attachments: cleanAttachments,
  });
  const payloadSha256 = await computeSha256Hex(canonicalPayload);

  const envelope: KhataBackupEnvelope = {
    format: 'khatapos-backup',
    schemaVersion: 2,
    backupKind: kind,
    createdAt: nowDate.toISOString(),
    localTimestamp: formatLocalTimestampLabel(nowDate),
    appVersion: params.appVersion || '1.0.0',
    excludedFields: [
      'syncSecret',
      'security.pinHash',
      'security.recoveryCodeHash',
      'security.webCredentialId',
    ],
    integrity: {
      algorithm: 'sha256',
      payloadSha256,
      productCount: Array.isArray(safeData.products) ? safeData.products.length : 0,
      customerCount: Array.isArray(safeData.customers) ? safeData.customers.length : 0,
      billCount: Array.isArray(safeData.bills) ? safeData.bills.length : 0,
      attachmentCount: cleanAttachments.length,
    },
    data: safeData,
    attachments: cleanAttachments,
  };

  return {
    envelope,
    jsonContent: JSON.stringify(envelope, null, 2),
  };
}

function validateAttachmentArray(raw: unknown): { ok: true; attachments: LedgerAttachment[] } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, attachments: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Corrupted backup: attachments field must be an array.' };
  }
  const validated: LedgerAttachment[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const att = raw[i] as Record<string, unknown> | null;
    if (
      !att ||
      typeof att !== 'object' ||
      typeof att.id !== 'string' ||
      !att.id.trim() ||
      typeof att.customerId !== 'string' ||
      !att.customerId.trim() ||
      typeof att.transactionId !== 'string' ||
      !att.transactionId.trim() ||
      typeof att.dataUrl !== 'string' ||
      !att.dataUrl.startsWith('data:')
    ) {
      return {
        ok: false,
        error: `Corrupted backup: invalid attachment entry at index ${i}. Restore cancelled.`,
      };
    }
    validated.push({
      id: att.id,
      customerId: att.customerId,
      transactionId: att.transactionId,
      type: att.type === 'MANUAL_UDHAR_BILL' ? 'MANUAL_UDHAR_BILL' : 'AUTO_RECEIPT',
      mimeType: typeof att.mimeType === 'string' && att.mimeType ? att.mimeType : 'image/jpeg',
      dataUrl: att.dataUrl,
      width: typeof att.width === 'number' ? att.width : 0,
      height: typeof att.height === 'number' ? att.height : 0,
      createdAt: typeof att.createdAt === 'string' ? att.createdAt : new Date().toISOString(),
      syncStatus: att.syncStatus === 'synced' ? 'synced' : 'pending',
    });
  }
  return { ok: true, attachments: validated };
}

export async function parseAndVerifyBackupPayload(
  rawText: string
): Promise<ValidatedBackupResult | InvalidBackupResult> {
  if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: 'Backup file is empty.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Backup file is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Backup file must contain a valid KhataPOS JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;

  // Version 2 Complete Envelope Format
  if (obj.format === 'khatapos-backup') {
    const schemaVer = Number(obj.schemaVersion || 0);
    if (!Number.isFinite(schemaVer) || schemaVer < 2) {
      return { ok: false, error: 'Unsupported KhataPOS backup schema version.' };
    }
    if (!obj.data || typeof obj.data !== 'object' || Array.isArray(obj.data)) {
      return { ok: false, error: 'Incomplete backup envelope: missing store data.' };
    }

    const attCheck = validateAttachmentArray(obj.attachments);
    if (!attCheck.ok) {
      return attCheck;
    }

    const integrity = obj.integrity as Record<string, unknown> | undefined;
    if (!integrity || typeof integrity.payloadSha256 !== 'string' || !integrity.payloadSha256) {
      return { ok: false, error: 'Backup envelope is missing integrity checksum.' };
    }

    const recomputedHash = await computeSha256Hex(
      JSON.stringify({
        data: obj.data,
        attachments: Array.isArray(obj.attachments) ? obj.attachments : [],
      })
    );
    if (recomputedHash !== integrity.payloadSha256) {
      return {
        ok: false,
        error: 'Backup integrity check failed: the file appears corrupted or modified.',
      };
    }

    const stateCheck = validateBackupData(obj.data);
    if (!stateCheck.ok) {
      return stateCheck;
    }

    const rawKind = obj.backupKind;
    const backupKind: BackupKind =
      rawKind === 'pre_restore_safety' ||
      rawKind === 'pre_update_safety' ||
      rawKind === 'auto_launch'
        ? rawKind
        : 'manual';

    return {
      ok: true,
      schemaVersion: 2,
      backupKind,
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : null,
      appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : null,
      state: stateCheck.state,
      attachments: attCheck.attachments,
      summary: {
        products: stateCheck.state.products.length,
        customers: stateCheck.state.customers.length,
        bills: stateCheck.state.bills.length,
        attachments: attCheck.attachments.length,
      },
    };
  }

  // Legacy v1 raw KiranaAppState JSON backup support
  const legacyCheck = validateBackupData(parsed);
  if (!legacyCheck.ok) {
    return legacyCheck;
  }

  return {
    ok: true,
    schemaVersion: 1,
    backupKind: 'legacy',
    createdAt: legacyCheck.state.lastSync || null,
    appVersion: null,
    state: legacyCheck.state,
    attachments: [],
    summary: {
      products: legacyCheck.state.products.length,
      customers: legacyCheck.state.customers.length,
      bills: legacyCheck.state.bills.length,
      attachments: 0,
    },
  };
}

// --- Web File System Access Directory Handle Persistence (for non-Android Chromium browsers) ---

interface WebDirectoryFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<{
    write: (data: Blob | string) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

interface WebDirectoryHandle {
  kind: 'directory';
  name: string;
  queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<WebDirectoryFileHandle>;
  values: () => AsyncIterable<WebDirectoryFileHandle | { kind: 'directory'; name: string }>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<WebDirectoryHandle>;
}

function canUseWebDirectoryPicker(): boolean {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') return false;
  const win = window as DirectoryPickerWindow;
  if (typeof win.showDirectoryPicker !== 'function') return false;
  try {
    // Embedded cross-origin iframes throw SecurityError on showDirectoryPicker
    return window.self === window.top;
  } catch {
    return false;
  }
}

async function openWebHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(WEB_HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WEB_HANDLE_STORE)) {
        db.createObjectStore(WEB_HANDLE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Unable to access folder storage database'));
  });
}

async function loadSavedWebDirectoryHandle(): Promise<WebDirectoryHandle | null> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') return null;
  try {
    const db = await openWebHandleDb();
    try {
      return await new Promise<WebDirectoryHandle | null>((resolve, reject) => {
        const tx = db.transaction(WEB_HANDLE_STORE, 'readonly');
        const req = tx.objectStore(WEB_HANDLE_STORE).get(WEB_FOLDER_KEY);
        req.onsuccess = () => resolve((req.result as WebDirectoryHandle) || null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function persistWebDirectoryHandle(handle: WebDirectoryHandle): Promise<void> {
  const db = await openWebHandleDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(WEB_HANDLE_STORE, 'readwrite');
      tx.objectStore(WEB_HANDLE_STORE).put(handle, WEB_FOLDER_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to remember backup folder'));
    });
  } finally {
    db.close();
  }
}

function isNativeSafSupported(): boolean {
  const bridge = getReceiptBridgePlugin();
  return Boolean(
    bridge &&
      typeof bridge.getBackupFolderStatus === 'function' &&
      typeof bridge.selectBackupFolder === 'function' &&
      typeof bridge.saveBackupToFolder === 'function' &&
      typeof bridge.listBackupsInFolder === 'function' &&
      typeof bridge.readBackupFromFolder === 'function'
  );
}

export async function getBackupFolderStatus(): Promise<BackupFolderStatus> {
  const bridge = getReceiptBridgePlugin();
  if (bridge && isNativeSafSupported()) {
    const res = await bridge.getBackupFolderStatus!();
    return {
      mode: 'android_saf',
      configured: Boolean(res?.configured),
      accessible: Boolean(res?.accessible),
      canPickFolder: true,
      folderUri: res?.folderUri || undefined,
      folderLabel: res?.folderLabel || undefined,
      error: res?.error || undefined,
    };
  }

  if (canUseWebDirectoryPicker()) {
    const handle = await loadSavedWebDirectoryHandle();
    if (!handle) {
      return {
        mode: 'web_fs_directory',
        configured: false,
        accessible: false,
        canPickFolder: true,
      };
    }
    try {
      const perm = handle.queryPermission ? await handle.queryPermission({ mode: 'readwrite' }) : 'granted';
      return {
        mode: 'web_fs_directory',
        configured: true,
        accessible: perm === 'granted',
        canPickFolder: true,
        folderLabel: handle.name,
        error:
          perm === 'granted'
            ? undefined
            : 'Browser folder permission needs re-confirmation. Select or re-authorize the folder.',
      };
    } catch {
      return {
        mode: 'web_fs_directory',
        configured: true,
        accessible: false,
        canPickFolder: true,
        folderLabel: handle.name,
        error: 'Previously selected browser folder could not be accessed.',
      };
    }
  }

  return {
    mode: 'file_fallback',
    configured: false,
    accessible: false,
    canPickFolder: false,
  };
}

export async function selectPersistentBackupFolder(): Promise<{
  selected: boolean;
  cancelled: boolean;
  folderLabel?: string;
  folderUri?: string;
}> {
  const bridge = getReceiptBridgePlugin();
  if (bridge && isNativeSafSupported()) {
    const res = await bridge.selectBackupFolder!();
    return {
      selected: Boolean(res?.selected),
      cancelled: Boolean(res?.cancelled),
      folderLabel: res?.folderLabel,
      folderUri: res?.folderUri,
    };
  }

  if (canUseWebDirectoryPicker()) {
    const win = window as DirectoryPickerWindow;
    try {
      const handle = await win.showDirectoryPicker!({
        mode: 'readwrite',
        id: 'khatapos-backups',
      });
      if (handle.requestPermission) {
        const perm = await handle.requestPermission({ mode: 'readwrite' });
        if (perm !== 'granted') {
          throw new Error('Read/write folder permission was not granted.');
        }
      }
      await persistWebDirectoryHandle(handle);
      return {
        selected: true,
        cancelled: false,
        folderLabel: handle.name,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { selected: false, cancelled: true };
      }
      throw err;
    }
  }

  throw new Error('Direct folder access is available in the Android app or supported desktop browsers.');
}

export async function listFolderBackups(): Promise<{
  status: BackupFolderStatus;
  files: BackupFileItem[];
}> {
  const bridge = getReceiptBridgePlugin();
  if (bridge && isNativeSafSupported()) {
    const res = await bridge.listBackupsInFolder!();
    const files: BackupFileItem[] = (Array.isArray(res?.files) ? res.files : []).map((f) => {
      const ts = f.lastModified || parseTimestampFromBackupFilename(f.fileName);
      return {
        id: f.documentUri || f.fileName,
        fileName: f.fileName,
        documentUri: f.documentUri,
        sizeBytes: Number(f.sizeBytes || 0),
        lastModified: ts,
        createdAtIso: ts > 0 ? new Date(ts).toISOString() : '',
        kind: classifyBackupFilename(f.fileName),
      };
    });
    return {
      status: {
        mode: 'android_saf',
        configured: Boolean(res?.configured),
        accessible: Boolean(res?.accessible),
        canPickFolder: true,
        folderUri: res?.folderUri || undefined,
        folderLabel: res?.folderLabel || undefined,
        error: res?.error || undefined,
      },
      files: sortBackupFilesNewestFirst(files),
    };
  }

  const status = await getBackupFolderStatus();
  if (status.mode === 'web_fs_directory' && status.configured && status.accessible) {
    const handle = await loadSavedWebDirectoryHandle();
    if (handle) {
      const items: BackupFileItem[] = [];
      for await (const entry of handle.values()) {
        if (entry.kind === 'file' && entry.name.toLowerCase().endsWith('.json') && !entry.name.startsWith('.')) {
          const file = await entry.getFile();
          const ts = file.lastModified || parseTimestampFromBackupFilename(entry.name);
          items.push({
            id: entry.name,
            fileName: entry.name,
            documentUri: entry.name,
            sizeBytes: file.size,
            lastModified: ts,
            createdAtIso: ts > 0 ? new Date(ts).toISOString() : '',
            kind: classifyBackupFilename(entry.name),
          });
        }
      }
      return {
        status,
        files: sortBackupFilesNewestFirst(items),
      };
    }
  }

  return { status, files: [] };
}

export async function saveBackupToConfiguredFolder(params: {
  fileName: string;
  jsonContent: string;
  allowFallbackSaveDialog?: boolean;
}): Promise<{
  saved: boolean;
  cancelled?: boolean;
  method: 'android_saf' | 'web_fs_directory' | 'picker' | 'download';
  fileName: string;
  folderLabel?: string;
  documentUri?: string;
  sizeBytes: number;
}> {
  const bridge = getReceiptBridgePlugin();
  if (bridge && isNativeSafSupported()) {
    const res = await bridge.saveBackupToFolder!({
      fileName: params.fileName,
      jsonContent: params.jsonContent,
    });
    return {
      saved: Boolean(res?.saved),
      cancelled: Boolean(res?.cancelled),
      method: 'android_saf',
      fileName: res?.fileName || params.fileName,
      folderLabel: res?.folderLabel,
      documentUri: res?.documentUri,
      sizeBytes: Number(res?.sizeBytes || new TextEncoder().encode(params.jsonContent).length),
    };
  }

  const status = await getBackupFolderStatus();
  if (status.mode === 'web_fs_directory' && status.configured) {
    const handle = await loadSavedWebDirectoryHandle();
    if (!handle) {
      throw new Error('No backup folder selected. Please select a backup folder first.');
    }
    if (handle.requestPermission) {
      const perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        throw new Error('Permission to write into the selected backup folder was denied.');
      }
    }

    const existingNames = new Set<string>();
    for await (const entry of handle.values()) {
      if (entry.kind === 'file') existingNames.add(entry.name);
    }

    const desiredStem = params.fileName.replace(/\.json$/i, '');
    let finalName = `${desiredStem}.json`;
    const lowerExisting = new Set(Array.from(existingNames).map((n) => n.toLowerCase()));
    if (lowerExisting.has(finalName.toLowerCase())) {
      for (let i = 2; i < 1000; i += 1) {
        const candidate = `${desiredStem}_${String(i).padStart(2, '0')}.json`;
        if (!lowerExisting.has(candidate.toLowerCase())) {
          finalName = candidate;
          break;
        }
      }
    }

    const fileHandle = await handle.getFileHandle(finalName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(params.jsonContent);
    await writable.close();

    // Read-back verification
    const writtenFile = await fileHandle.getFile();
    if (!writtenFile || writtenFile.size <= 0) {
      throw new Error('Backup write verification failed: created file is empty.');
    }

    return {
      saved: true,
      method: 'web_fs_directory',
      fileName: writtenFile.name,
      folderLabel: handle.name,
      documentUri: writtenFile.name,
      sizeBytes: writtenFile.size,
    };
  }

  if (params.allowFallbackSaveDialog) {
    const fallbackResult = await saveBackupJsonFile({
      fileName: params.fileName,
      jsonContent: params.jsonContent,
    });
    if (fallbackResult === 'cancelled') {
      return {
        saved: false,
        cancelled: true,
        method: 'picker',
        fileName: params.fileName,
        sizeBytes: 0,
      };
    }
    return {
      saved: true,
      method: fallbackResult === 'picker' ? 'picker' : 'download',
      fileName: params.fileName,
      sizeBytes: new TextEncoder().encode(params.jsonContent).length,
    };
  }

  throw new Error('No persistent backup folder selected.');
}

export async function readBackupFromConfiguredFolder(
  documentUri: string
): Promise<{ fileName: string; jsonContent: string; sizeBytes: number; lastModified: number }> {
  const bridge = getReceiptBridgePlugin();
  if (bridge && isNativeSafSupported()) {
    const res = await bridge.readBackupFromFolder!({ documentUri });
    if (!res?.jsonContent) {
      throw new Error('Selected backup file could not be read.');
    }
    return {
      fileName: res.fileName || 'KhataPOS_Backup.json',
      jsonContent: res.jsonContent,
      sizeBytes: Number(res.sizeBytes || res.jsonContent.length),
      lastModified: Number(res.lastModified || 0),
    };
  }

  const handle = await loadSavedWebDirectoryHandle();
  if (!handle) {
    throw new Error('No backup folder selected.');
  }
  const fileHandle = await handle.getFileHandle(documentUri, { create: false });
  const file = await fileHandle.getFile();
  const jsonContent = await file.text();
  return {
    fileName: file.name,
    jsonContent,
    sizeBytes: file.size,
    lastModified: file.lastModified,
  };
}

// --- Automatic Launch Backup Storage & Strict Once-Per-Launch Guard ---

const AUTO_BACKUP_IDB_NAME = 'khatapos_auto_backups_v1';
const AUTO_BACKUP_IDB_STORE = 'backups';

export interface AutoLaunchBackupSaveResult {
  saved: boolean;
  location?: 'android_saf' | 'app_storage' | 'web_fs_directory' | 'indexeddb';
  fileName?: string;
  folderLabel?: string;
  documentUri?: string;
  sizeBytes?: number;
  error?: string;
}

interface StoredAutoBackupRecord {
  fileName: string;
  jsonContent: string;
  sizeBytes: number;
  createdAt: string;
}

function resolveNonOverwritingJsonName(desiredName: string, existingNames: Set<string>): string {
  const clean = (desiredName || 'KhataPOS_AutoBackup.json').trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  const withExt = clean.toLowerCase().endsWith('.json') ? clean : `${clean}.json`;
  const stem = withExt.slice(0, -5);
  const lowerExisting = new Set(Array.from(existingNames).map((n) => n.toLowerCase()));

  if (!lowerExisting.has(withExt.toLowerCase())) {
    return withExt;
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${stem}_${String(i).padStart(2, '0')}.json`;
    if (!lowerExisting.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${stem}_${Date.now()}.json`;
}

async function openAutoBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(AUTO_BACKUP_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AUTO_BACKUP_IDB_STORE)) {
        db.createObjectStore(AUTO_BACKUP_IDB_STORE, { keyPath: 'fileName' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Unable to open auto-backup storage'));
  });
}

async function saveAutoBackupToIndexedDb(
  fileName: string,
  jsonContent: string
): Promise<AutoLaunchBackupSaveResult> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return { saved: false, error: 'Persistent browser storage unavailable.' };
  }
  const db = await openAutoBackupDb();
  try {
    const existingKeys = await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(AUTO_BACKUP_IDB_STORE, 'readonly');
      const req = tx.objectStore(AUTO_BACKUP_IDB_STORE).getAllKeys();
      req.onsuccess = () => resolve((req.result || []).map((k) => String(k)));
      req.onerror = () => reject(req.error);
    });

    const uniqueName = resolveNonOverwritingJsonName(fileName, new Set(existingKeys));
    const sizeBytes = new TextEncoder().encode(jsonContent).length;
    const record: StoredAutoBackupRecord = {
      fileName: uniqueName,
      jsonContent,
      sizeBytes,
      createdAt: new Date().toISOString(),
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUTO_BACKUP_IDB_STORE, 'readwrite');
      tx.objectStore(AUTO_BACKUP_IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to write auto-backup'));
    });

    // Read-back verification
    const verified = await new Promise<StoredAutoBackupRecord | null>((resolve, reject) => {
      const tx = db.transaction(AUTO_BACKUP_IDB_STORE, 'readonly');
      const req = tx.objectStore(AUTO_BACKUP_IDB_STORE).get(uniqueName);
      req.onsuccess = () => resolve((req.result as StoredAutoBackupRecord) || null);
      req.onerror = () => reject(req.error);
    });

    if (!verified || verified.sizeBytes !== sizeBytes || !verified.jsonContent.trim().startsWith('{')) {
      return { saved: false, error: 'Auto-backup verification failed.' };
    }

    return {
      saved: true,
      location: 'indexeddb',
      fileName: uniqueName,
      folderLabel: 'Device Auto-Backup Storage',
      documentUri: uniqueName,
      sizeBytes,
    };
  } finally {
    db.close();
  }
}

export async function listLocalAutoBackups(): Promise<BackupFileItem[]> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return [];
  }
  try {
    const db = await openAutoBackupDb();
    try {
      const records = await new Promise<StoredAutoBackupRecord[]>((resolve, reject) => {
        const tx = db.transaction(AUTO_BACKUP_IDB_STORE, 'readonly');
        const req = tx.objectStore(AUTO_BACKUP_IDB_STORE).getAll();
        req.onsuccess = () => resolve((req.result as StoredAutoBackupRecord[]) || []);
        req.onerror = () => reject(req.error);
      });
      const items: BackupFileItem[] = records.map((rec) => {
        const ts = Date.parse(rec.createdAt) || parseTimestampFromBackupFilename(rec.fileName);
        return {
          id: rec.fileName,
          fileName: rec.fileName,
          documentUri: rec.fileName,
          sizeBytes: rec.sizeBytes,
          lastModified: ts,
          createdAtIso: rec.createdAt || (ts > 0 ? new Date(ts).toISOString() : ''),
          kind: classifyBackupFilename(rec.fileName),
        };
      });
      return sortBackupFilesNewestFirst(items);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function readLocalAutoBackup(fileName: string): Promise<string | null> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return null;
  }
  try {
    const db = await openAutoBackupDb();
    try {
      const record = await new Promise<StoredAutoBackupRecord | null>((resolve, reject) => {
        const tx = db.transaction(AUTO_BACKUP_IDB_STORE, 'readonly');
        const req = tx.objectStore(AUTO_BACKUP_IDB_STORE).get(fileName);
        req.onsuccess = () => resolve((req.result as StoredAutoBackupRecord) || null);
        req.onerror = () => reject(req.error);
      });
      return record?.jsonContent ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function saveAutoLaunchBackup(params: {
  fileName: string;
  jsonContent: string;
}): Promise<AutoLaunchBackupSaveResult> {
  if (!params.jsonContent || !params.jsonContent.trim().startsWith('{')) {
    return { saved: false, error: 'Backup payload is empty or invalid.' };
  }

  // 1. Native Android: writes atomically to SAF folder if configured, otherwise app-private storage
  const bridge = getReceiptBridgePlugin();
  if (bridge && typeof bridge.saveAutoBackup === 'function') {
    try {
      const res = await bridge.saveAutoBackup({
        fileName: params.fileName,
        jsonContent: params.jsonContent,
      });
      if (res?.saved) {
        return {
          saved: true,
          location: res.location === 'android_saf' ? 'android_saf' : 'app_storage',
          fileName: res.fileName || params.fileName,
          folderLabel: res.folderLabel,
          documentUri: res.documentUri,
          sizeBytes: Number(res.sizeBytes || new TextEncoder().encode(params.jsonContent).length),
        };
      }
      return { saved: false, error: res?.error || 'Native auto-backup failed.' };
    } catch (err) {
      return {
        saved: false,
        error: err instanceof Error ? err.message : 'Native auto-backup failed.',
      };
    }
  }

  // 2. Web File System Access folder ONLY if permission is already granted (never prompt on launch)
  if (canUseWebDirectoryPicker()) {
    try {
      const handle = await loadSavedWebDirectoryHandle();
      if (handle) {
        const perm = handle.queryPermission
          ? await handle.queryPermission({ mode: 'readwrite' })
          : 'granted';
        if (perm === 'granted') {
          const existingNames = new Set<string>();
          for await (const entry of handle.values()) {
            if (entry.kind === 'file') existingNames.add(entry.name);
          }
          const finalName = resolveNonOverwritingJsonName(params.fileName, existingNames);
          const fileHandle = await handle.getFileHandle(finalName, { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(params.jsonContent);
          await writable.close();

          const writtenFile = await fileHandle.getFile();
          if (writtenFile && writtenFile.size > 0) {
            return {
              saved: true,
              location: 'web_fs_directory',
              fileName: writtenFile.name,
              folderLabel: handle.name,
              documentUri: writtenFile.name,
              sizeBytes: writtenFile.size,
            };
          }
        }
      }
    } catch {
      // Fall through safely to silent IndexedDB storage
    }
  }

  // 3. Silent verified IndexedDB storage on web (never opens download dialogs on launch)
  try {
    return await saveAutoBackupToIndexedDb(params.fileName, params.jsonContent);
  } catch (err) {
    return {
      saved: false,
      error: err instanceof Error ? err.message : 'Auto-backup storage unavailable.',
    };
  }
}

let autoLaunchBackupStarted = false;
let autoLaunchBackupPromise: Promise<AutoLaunchBackupSaveResult | null> | null = null;

export function runOncePerLaunchAutoBackup(
  task: () => Promise<AutoLaunchBackupSaveResult>
): Promise<AutoLaunchBackupSaveResult | null> {
  if (autoLaunchBackupStarted) {
    return autoLaunchBackupPromise || Promise.resolve(null);
  }
  autoLaunchBackupStarted = true;
  autoLaunchBackupPromise = Promise.resolve()
    .then(() => task())
    .catch((err) => ({
      saved: false,
      error: err instanceof Error ? err.message : 'Auto-backup failed.',
    }));
  return autoLaunchBackupPromise;
}

export function resetAutoBackupLaunchGuardForTests(): void {
  autoLaunchBackupStarted = false;
  autoLaunchBackupPromise = null;
}
