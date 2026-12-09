import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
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

export class LocalFilesystemStorageProvider implements AttachmentObjectStorageProvider {
  readonly kind = 'local_fs' as const;
  private readonly baseDir: string;
  private state: StorageStatusState = 'ACTIVE';
  private detail: string;

  constructor(dataDir: string) {
    this.baseDir = path.resolve(dataDir, 'attachments');
    this.detail = `Local filesystem attachment storage active at ${this.baseDir}.`;
  }

  getState(): StorageStatusState {
    return this.state;
  }

  getReadiness(): StorageReadiness {
    return {
      provider: 'local_fs',
      state: this.state,
      detail: this.detail,
    };
  }

  async validate(): Promise<StorageReadiness> {
    try {
      await fs.mkdir(this.baseDir, { recursive: true });
      this.state = 'ACTIVE';
      return this.getReadiness();
    } catch (err) {
      this.state = 'ERROR';
      this.detail = err instanceof Error ? err.message : 'Local attachment directory unavailable.';
      return this.getReadiness();
    }
  }

  private resolveSafePath(objectKey: string): string {
    const cleanRel = objectKey
      .split('/')
      .filter((seg) => seg && seg !== '.' && seg !== '..')
      .map(sanitizeSegment)
      .join(path.sep);
    const full = path.resolve(this.baseDir, cleanRel);
    const canonicalBase = path.resolve(this.baseDir) + path.sep;
    if (!full.startsWith(canonicalBase)) {
      throw new Error('Invalid attachment object key path');
    }
    return full;
  }

  async putObject(params: PutObjectParams): Promise<StoredObjectMeta> {
    if (!params.buffer || params.buffer.length === 0 || params.buffer.length > 12 * 1024 * 1024) {
      throw new Error('Attachment size must be between 1 byte and 12 MB');
    }
    await fs.mkdir(this.baseDir, { recursive: true });
    const ext = mimeToExtension(params.mimeType);
    const objectKey = `${sanitizeSegment(params.storeId)}/${sanitizeSegment(params.customerId)}/${sanitizeSegment(params.attachmentId)}.${ext}`;
    const targetPath = this.resolveSafePath(objectKey);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });

    const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');
    await fs.writeFile(targetPath, params.buffer);

    return {
      storageBackend: 'local_fs',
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
      const targetPath = this.resolveSafePath(params.objectKey);
      const buffer = await fs.readFile(targetPath);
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
      const targetPath = this.resolveSafePath(params.objectKey);
      await fs.unlink(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  async deleteCustomerPrefix(storeId: string, customerId: string): Promise<void> {
    try {
      const dirPath = this.resolveSafePath(
        `${sanitizeSegment(storeId)}/${sanitizeSegment(customerId)}/_dir`
      );
      await fs.rm(path.dirname(dirPath), { recursive: true, force: true });
    } catch {
      // ignore non-existent folder
    }
  }

  async deleteStorePrefix(storeId: string): Promise<void> {
    try {
      const dirPath = this.resolveSafePath(`${sanitizeSegment(storeId)}/_dir`);
      await fs.rm(path.dirname(dirPath), { recursive: true, force: true });
    } catch {
      // ignore non-existent folder
    }
  }
}
