import { LocalFilesystemStorageProvider } from './localProvider.ts';
import type { AttachmentObjectStorageProvider } from './types.ts';

export async function createLocalStorageProvider(
  dataDir: string
): Promise<AttachmentObjectStorageProvider> {
  const localProvider = new LocalFilesystemStorageProvider(dataDir);
  await localProvider.validate();
  return localProvider;
}
