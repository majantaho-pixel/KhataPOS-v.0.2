import crypto from 'node:crypto';
import { Storage } from '@google-cloud/storage';
import {
  mimeToExtension,
  sanitizeSegment,
  type AttachmentObjectStorageProvider,
  type PutObjectParams,
  type RetrievedObjectData,
  type StorageReadiness,
  type StorageStatusState,
  type StoredObjectMeta,
} from './types.ts';

export class GcsStorageProvider implements AttachmentObjectStorageProvider {
  readonly kind = 'gcs' as const;
  private readonly bucketName: string;
  private readonly prefix: string;
  private readonly storage: Storage;
  private state: StorageStatusState = 'CONFIGURED';
  private detail: string;

  constructor(bucketName: string, prefix = 'khatapos-attachments') {
    this.bucketName = bucketName.trim();
    this.prefix = prefix.trim().replace(/^\/+|\/+$/g, '') || 'khatapos-attachments';
    this.storage = new Storage();
    this.detail = `Google Cloud Storage configured for bucket "${this.bucketName}".`;
  }

  getState(): StorageStatusState {
    return this.state;
  }

  getReadiness(): StorageReadiness {
    return {
      provider: 'gcs',
      state: this.state,
      detail: this.detail,
    };
  }

  async validate(): Promise<StorageReadiness> {
    try {
      const bucket = this.storage.bucket(this.bucketName);
      const [exists] = await bucket.exists();
      if (!exists) {
        this.state = 'ERROR';
        this.detail = `GCS bucket "${this.bucketName}" does not exist or is unreachable.`;
        return this.getReadiness();
      }
      this.state = 'ACTIVE';
      this.detail = `Google Cloud Storage active on bucket "${this.bucketName}".`;
      return this.getReadiness();
    } catch (err) {
      this.state = 'ERROR';
      this.detail = err instanceof Error ? err.message : 'Unable to reach Google Cloud Storage.';
      return this.getReadiness();
    }
  }

  private buildObjectKey(params: {
    storeId: string;
    customerId: string;
    attachmentId: string;
    mimeType: string;
  }): string {
    const ext = mimeToExtension(params.mimeType);
    return `${this.prefix}/${sanitizeSegment(params.storeId)}/${sanitizeSegment(params.customerId)}/${sanitizeSegment(params.attachmentId)}.${ext}`;
  }

  private normalizeObjectKey(objectKey: string): string {
    const clean = String(objectKey || '')
      .split('/')
      .filter((seg) => seg && seg !== '.' && seg !== '..')
      .map(sanitizeSegment)
      .join('/');
    if (!clean || !clean.startsWith(`${this.prefix}/`)) {
      throw new Error('Invalid GCS object key prefix');
    }
    return clean;
  }

  async putObject(params: PutObjectParams): Promise<StoredObjectMeta> {
    if (!params.buffer || params.buffer.length === 0 || params.buffer.length > 12 * 1024 * 1024) {
      throw new Error('Attachment size must be between 1 byte and 12 MB');
    }
    const objectKey = this.buildObjectKey(params);
    const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');
    const file = this.storage.bucket(this.bucketName).file(objectKey);
    await file.save(params.buffer, {
      resumable: false,
      contentType: params.mimeType,
      metadata: {
        cacheControl: 'private, max-age=31536000',
        metadata: {
          storeId: sanitizeSegment(params.storeId),
          customerId: sanitizeSegment(params.customerId),
          attachmentId: sanitizeSegment(params.attachmentId),
          sha256,
        },
      },
    });

    return {
      storageBackend: 'gcs',
      objectKey,
      sizeBytes: params.buffer.length,
      sha256,
      mimeType: params.mimeType,
    };
  }

  async getObject(params: {
    storeId: string;
    customerId: string;
    attachmentId: string;
    objectKey: string;
    mimeType?: string;
  }): Promise<RetrievedObjectData | null> {
    try {
      const safeKey = this.normalizeObjectKey(params.objectKey);
      const file = this.storage.bucket(this.bucketName).file(safeKey);
      const [exists] = await file.exists();
      if (!exists) return null;
      const [buffer] = await file.download();
      return {
        buffer,
        mimeType: params.mimeType || 'image/jpeg',
      };
    } catch {
      return null;
    }
  }

  async deleteObject(params: {
    storeId: string;
    customerId: string;
    attachmentId: string;
    objectKey: string;
  }): Promise<boolean> {
    try {
      const safeKey = this.normalizeObjectKey(params.objectKey);
      await this.storage.bucket(this.bucketName).file(safeKey).delete({ ignoreNotFound: true });
      return true;
    } catch {
      return false;
    }
  }

  async deleteCustomerPrefix(storeId: string, customerId: string): Promise<void> {
    const prefix = `${this.prefix}/${sanitizeSegment(storeId)}/${sanitizeSegment(customerId)}/`;
    await this.storage.bucket(this.bucketName).deleteFiles({ prefix }).catch(() => undefined);
  }

  async deleteStorePrefix(storeId: string): Promise<void> {
    const prefix = `${this.prefix}/${sanitizeSegment(storeId)}/`;
    await this.storage.bucket(this.bucketName).deleteFiles({ prefix }).catch(() => undefined);
  }
}
