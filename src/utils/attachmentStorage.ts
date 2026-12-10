import type { LedgerAttachment } from '../types.ts';

const DB_NAME = 'khatapos_attachments_v1';
const DB_VERSION = 1;
const STORE_NAME = 'attachments';

// In-memory fallback used when IndexedDB is unavailable (e.g. headless test environments)
const memoryFallbackStore = new Map<string, LedgerAttachment>();

function hasIndexedDb(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openAttachmentsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('customerId', 'customerId', { unique: false });
        store.createIndex('transactionId', 'transactionId', { unique: false });
        store.createIndex('syncStatus', 'syncStatus', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Unable to open attachments database'));
  });
}

export async function getAllAttachments(): Promise<LedgerAttachment[]> {
  if (!hasIndexedDb()) {
    return Array.from(memoryFallbackStore.values());
  }
  const db = await openAttachmentsDb();
  try {
    return await new Promise<LedgerAttachment[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as LedgerAttachment[]) || []);
      req.onerror = () => reject(req.error || new Error('Failed to read attachments'));
    });
  } finally {
    db.close();
  }
}

export async function getAttachmentById(id: string): Promise<LedgerAttachment | null> {
  if (!id) return null;
  if (!hasIndexedDb()) {
    return memoryFallbackStore.get(id) || null;
  }
  const db = await openAttachmentsDb();
  try {
    return await new Promise<LedgerAttachment | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as LedgerAttachment) || null);
      req.onerror = () => reject(req.error || new Error('Failed to load attachment'));
    });
  } finally {
    db.close();
  }
}

export async function saveAttachmentNonOverwriting(
  attachment: LedgerAttachment
): Promise<{ saved: boolean; attachment: LedgerAttachment }> {
  if (!attachment || !attachment.id || !attachment.customerId || !attachment.transactionId) {
    throw new Error('Attachment requires id, customerId, and transactionId');
  }

  if (!hasIndexedDb()) {
    const existingById = memoryFallbackStore.get(attachment.id);
    if (existingById) return { saved: false, attachment: existingById };
    for (const existing of memoryFallbackStore.values()) {
      if (
        existing.customerId === attachment.customerId &&
        existing.transactionId === attachment.transactionId
      ) {
        return { saved: false, attachment: existing };
      }
    }
    memoryFallbackStore.set(attachment.id, attachment);
    return { saved: true, attachment };
  }

  const db = await openAttachmentsDb();
  try {
    return await new Promise<{ saved: boolean; attachment: LedgerAttachment }>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getByIdReq = store.get(attachment.id);

      getByIdReq.onsuccess = () => {
        const existingById = getByIdReq.result as LedgerAttachment | undefined;
        if (existingById) {
          resolve({ saved: false, attachment: existingById });
          return;
        }

        const txIndex = store.index('transactionId');
        const byTxReq = txIndex.getAll(attachment.transactionId);
        byTxReq.onsuccess = () => {
          const matches = (byTxReq.result as LedgerAttachment[]) || [];
          const existingForTx = matches.find((m) => m.customerId === attachment.customerId);
          if (existingForTx) {
            resolve({ saved: false, attachment: existingForTx });
            return;
          }
          const putReq = store.add(attachment);
          putReq.onsuccess = () => resolve({ saved: true, attachment });
          putReq.onerror = () => reject(putReq.error || new Error('Unable to save attachment'));
        };
        byTxReq.onerror = () => reject(byTxReq.error || new Error('Failed to inspect transaction attachment'));
      };
      getByIdReq.onerror = () => reject(getByIdReq.error || new Error('Failed to check attachment'));
    });
  } finally {
    db.close();
  }
}

export async function upsertAutoReceiptAttachment(
  attachment: LedgerAttachment
): Promise<LedgerAttachment> {
  if (!attachment || !attachment.id || !attachment.customerId || !attachment.transactionId) {
    throw new Error('Attachment requires id, customerId, and transactionId');
  }
  if (attachment.type !== 'AUTO_RECEIPT') {
    throw new Error('Only AUTO_RECEIPT attachments can be regenerated in-place');
  }

  if (!hasIndexedDb()) {
    const existing = memoryFallbackStore.get(attachment.id);
    if (existing && existing.type === 'MANUAL_UDHAR_BILL') {
      return existing;
    }
    memoryFallbackStore.set(attachment.id, attachment);
    return attachment;
  }

  const db = await openAttachmentsDb();
  try {
    return await new Promise<LedgerAttachment>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getByIdReq = store.get(attachment.id);
      getByIdReq.onsuccess = () => {
        const existing = getByIdReq.result as LedgerAttachment | undefined;
        if (existing && existing.type === 'MANUAL_UDHAR_BILL') {
          resolve(existing);
          return;
        }
        const putReq = store.put(attachment);
        putReq.onsuccess = () => resolve(attachment);
        putReq.onerror = () => reject(putReq.error || new Error('Unable to update receipt attachment'));
      };
      getByIdReq.onerror = () => reject(getByIdReq.error || new Error('Failed to inspect receipt attachment'));
    });
  } finally {
    db.close();
  }
}

export async function markAttachmentsSyncStatus(
  ids: string[],
  syncStatus: 'pending' | 'synced' | 'failed'
): Promise<void> {
  if (ids.length === 0) return;
  if (!hasIndexedDb()) {
    for (const id of ids) {
      const cur = memoryFallbackStore.get(id);
      if (cur) memoryFallbackStore.set(id, { ...cur, syncStatus });
    }
    return;
  }

  const db = await openAttachmentsDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        const req = store.get(id);
        req.onsuccess = () => {
          const record = req.result as LedgerAttachment | undefined;
          if (record) {
            store.put({ ...record, syncStatus });
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to update attachment sync status'));
    });
  } finally {
    db.close();
  }
}

export async function deleteAttachmentById(id: string): Promise<void> {
  if (!id) return;
  if (!hasIndexedDb()) {
    memoryFallbackStore.delete(id);
    return;
  }

  const db = await openAttachmentsDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to remove attachment'));
    });
  } finally {
    db.close();
  }
}

export async function deleteAttachmentsForCustomer(customerId: string): Promise<void> {
  if (!customerId) return;
  if (!hasIndexedDb()) {
    for (const [key, value] of memoryFallbackStore.entries()) {
      if (value.customerId === customerId) memoryFallbackStore.delete(key);
    }
    return;
  }

  const db = await openAttachmentsDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('customerId');
      const req = index.getAllKeys(customerId);
      req.onsuccess = () => {
        const keys = (req.result as IDBValidKey[]) || [];
        for (const key of keys) {
          store.delete(key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to remove customer attachments'));
    });
  } finally {
    db.close();
  }
}

export async function clearAllAttachmentsStorage(): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.clear();
    return;
  }
  const db = await openAttachmentsDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear attachments'));
    });
  } finally {
    db.close();
  }
}

export interface CompressedUploadResult {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

export async function compressUploadedImageFile(file: File): Promise<CompressedUploadResult> {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file (JPG, PNG, or WebP)');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Selected file could not be decoded as an image'));
    image.src = rawDataUrl;
  });

  let maxEdge = 1400;
  const origW = Math.max(1, img.naturalWidth || img.width);
  const origH = Math.max(1, img.naturalHeight || img.height);

  const renderAtScale = (edge: number, quality: number) => {
    const scale = Math.min(1, edge / Math.max(origW, origH));
    const targetW = Math.max(1, Math.round(origW * scale));
    const targetH = Math.max(1, Math.round(origH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas image processing is unavailable');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    // Explicitly release bitmap backing memory on Android WebView
    canvas.width = 0;
    canvas.height = 0;
    return { dataUrl, targetW, targetH };
  };

  let attempt = renderAtScale(maxEdge, 0.84);
  const qualities = [0.72, 0.6];
  for (const q of qualities) {
    if (attempt.dataUrl.length <= 2_800_000) break;
    attempt = renderAtScale(1080, q);
  }

  return {
    dataUrl: attempt.dataUrl,
    mimeType: 'image/jpeg',
    width: attempt.targetW,
    height: attempt.targetH,
  };
}

export async function saveRestoredAttachmentsBatch(
  attachments: LedgerAttachment[]
): Promise<Record<string, LedgerAttachment>> {
  const resultMap: Record<string, LedgerAttachment> = {};
  if (!Array.isArray(attachments) || attachments.length === 0) return resultMap;

  for (const att of attachments) {
    if (!att || !att.id || !att.customerId || !att.transactionId) continue;
    const res = await saveAttachmentNonOverwriting({
      ...att,
      syncStatus: 'synced',
    });
    resultMap[res.attachment.id] = res.attachment;
  }
  return resultMap;
}

