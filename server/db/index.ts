import { SqliteDatabaseProvider } from './sqliteProvider.ts';
import type { DatabaseProvider } from './types.ts';

export async function createLocalDatabaseProvider(
  dataDir: string
): Promise<DatabaseProvider> {
  const sqlite = new SqliteDatabaseProvider(dataDir);
  await sqlite.initAndMigrate();
  return sqlite;
}
