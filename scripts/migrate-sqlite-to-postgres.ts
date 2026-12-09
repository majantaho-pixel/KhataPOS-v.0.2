import 'dotenv/config';
import { readServerConfig } from '../server/config.ts';
import { PostgresDatabaseProvider } from '../server/db/postgresProvider.ts';
import { SqliteDatabaseProvider } from '../server/db/sqliteProvider.ts';
import { GcsStorageProvider } from '../server/storage/gcsProvider.ts';
import { LocalFilesystemStorageProvider } from '../server/storage/localProvider.ts';
import { parseDataUrlToBuffer } from '../server/storage/types.ts';

async function main(): Promise<void> {
  const config = readServerConfig();
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL must be configured to migrate SQLite stores to PostgreSQL.');
  }

  const sqlite = new SqliteDatabaseProvider(config.dataDir);
  await sqlite.initAndMigrate();

  const pg = new PostgresDatabaseProvider({
    connectionString: config.databaseUrl,
    poolMax: config.pgPoolMax,
    sslMode: config.pgSslMode,
  });
  await pg.initAndMigrate();

  const localFs = new LocalFilesystemStorageProvider(config.dataDir);
  await localFs.validate();
  const gcs = config.gcsBucket
    ? new GcsStorageProvider(config.gcsBucket, config.gcsPrefix)
    : null;
  if (gcs) {
    const check = await gcs.validate();
    if (check.state !== 'ACTIVE') {
      throw new Error(`GCS bucket unreachable: ${check.detail}`);
    }
  }

  const storeIds = sqlite.listAllStoreIds();
  console.log(`Found ${storeIds.length} SQLite store(s) in ${config.dataDir}`);

  let migratedStores = 0;
  let migratedAttachments = 0;

  for (const storeId of storeIds) {
    const dump = sqlite.exportStoreDump(storeId);
    if (!dump) continue;

    if (gcs) {
      for (const att of dump.attachments) {
        let buffer: Buffer | null = null;
        if (att.objectKey) {
          const loaded = await localFs.getObject({
            storeId,
            customerId: att.customerId,
            attachmentId: att.id,
            objectKey: att.objectKey,
            mimeType: att.mimeType,
          });
          if (loaded) buffer = loaded.buffer;
        }
        if (!buffer && att.dataUrl) {
          const parsed = parseDataUrlToBuffer(att.dataUrl, att.mimeType);
          if (parsed) buffer = parsed.buffer;
        }
        if (buffer) {
          const meta = await gcs.putObject({
            storeId,
            customerId: att.customerId,
            attachmentId: att.id,
            transactionId: att.transactionId,
            mimeType: att.mimeType,
            buffer,
          });
          att.storageBackend = meta.storageBackend;
          att.objectKey = meta.objectKey;
          att.sha256 = meta.sha256;
          att.sizeBytes = meta.sizeBytes;
          att.dataUrl = '';
          migratedAttachments += 1;
        }
      }
    }

    await pg.importStoreDump(dump);
    migratedStores += 1;
    console.log(`Migrated store ${storeId}`);
  }

  await pg.close();
  await sqlite.close();
  console.log(
    `Migration complete: ${migratedStores} store(s), ${migratedAttachments} attachment(s).`
  );
}

main().catch((err) => {
  console.error('SQLite-to-PostgreSQL migration failed:', err);
  process.exit(1);
});
