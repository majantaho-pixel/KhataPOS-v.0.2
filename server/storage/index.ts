import type { ServerConfig } from '../config.ts';
import { GcsStorageProvider } from './gcsProvider.ts';
import { LocalFilesystemStorageProvider } from './localProvider.ts';
import type { AttachmentObjectStorageProvider } from './types.ts';

export async function createLocalStorageProvider(
  dataDir: string
): Promise<AttachmentObjectStorageProvider> {
  const localProvider = new LocalFilesystemStorageProvider(dataDir);
  await localProvider.validate();
  return localProvider;
}

export async function createStorageProvider(
  config: ServerConfig
): Promise<AttachmentObjectStorageProvider> {
  if (config.effectiveStorageKind === 'gcs' && config.gcsBucket) {
    const gcs = new GcsStorageProvider(config.gcsBucket, config.gcsPrefix);
    const readiness = await gcs.validate();
    if (readiness.state === 'ERROR' && config.strictCloud) {
      throw new Error(`Google Cloud Storage unavailable: ${readiness.detail}`);
    }
    if (readiness.state === 'ACTIVE' || config.strictCloud) {
      return gcs;
    }
  }
  return createLocalStorageProvider(config.dataDir);
}
