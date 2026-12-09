export type StorageStatusState = 'ACTIVE' | 'CONFIGURED' | 'INACTIVE' | 'ERROR';

export interface StorageReadiness {
  provider: 'local_fs' | 'gcs';
  state: StorageStatusState;
  detail: string;
}

export interface StoredObjectMeta {
  storageBackend: 'local_fs' | 'gcs';
  objectKey: string;
  sizeBytes: number;
  sha256: string;
  mimeType: string;
}

export interface RetrievedObjectData {
  buffer: Buffer;
  mimeType: string;
}

export interface PutObjectParams {
  storeId: string;
  customerId: string;
  attachmentId: string;
  transactionId: string;
  mimeType: string;
  buffer: Buffer;
}

export interface AttachmentObjectStorageProvider {
  readonly kind: 'local_fs' | 'gcs';
  getState(): StorageStatusState;
  getReadiness(): StorageReadiness;
  validate(): Promise<StorageReadiness>;
  putObject(params: PutObjectParams): Promise<StoredObjectMeta>;
  getObject(params: {
    storeId: string;
    customerId: string;
    attachmentId: string;
    objectKey: string;
    mimeType?: string;
  }): Promise<RetrievedObjectData | null>;
  deleteObject(params: {
    storeId: string;
    customerId: string;
    attachmentId: string;
    objectKey: string;
  }): Promise<boolean>;
  deleteCustomerPrefix(storeId: string, customerId: string): Promise<void>;
  deleteStorePrefix(storeId: string): Promise<void>;
}

export function sanitizeSegment(raw: string): string {
  return String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function mimeToExtension(mimeType: string): string {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  return 'jpg';
}

export function parseDataUrlToBuffer(
  dataUrl: string,
  fallbackMime = 'image/jpeg'
): { buffer: Buffer; mimeType: string } | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(
    String(dataUrl || '').trim()
  );
  if (!match) return null;
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) return null;
  return { buffer, mimeType: mimeType || fallbackMime };
}
