import type { ServerConfig } from '../config.ts';
import { PostgresDatabaseProvider } from './postgresProvider.ts';
import { SqliteDatabaseProvider } from './sqliteProvider.ts';
import type { DatabaseProvider } from './types.ts';

export async function createLocalDatabaseProvider(
  dataDir: string
): Promise<DatabaseProvider> {
  const sqlite = new SqliteDatabaseProvider(dataDir);
  await sqlite.initAndMigrate();
  return sqlite;
}

export async function createDatabaseProvider(
  config: ServerConfig
): Promise<DatabaseProvider> {
  if (config.effectiveDbKind === 'postgresql' && config.databaseUrl) {
    const pgProvider = new PostgresDatabaseProvider({
      connectionString: config.databaseUrl,
      poolMax: config.pgPoolMax,
      sslMode: config.pgSslMode,
    });
    try {
      await pgProvider.initAndMigrate();
      return pgProvider;
    } catch (err) {
      await pgProvider.close().catch(() => undefined);
      if (config.strictCloud) {
        throw err;
      }
      console.warn(
        `PostgreSQL unavailable (${err instanceof Error ? err.message : 'connection failed'}); falling back to local SQLite.`
      );
    }
  }
  return createLocalDatabaseProvider(config.dataDir);
}
