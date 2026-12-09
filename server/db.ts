export { createLocalDatabaseProvider } from './db/index.ts';
export { SqliteDatabaseProvider } from './db/sqliteProvider.ts';
export {
  AuthFlowError,
  type AttachmentRecord,
  type AuthCompleteResult,
  type DatabaseBackupRecord,
  type DatabaseProvider,
  type FullStoreRestorePayload,
  type OtpChallengeCreateResult,
  type OtpPurpose,
  type PublicLedgerRecord,
  type ShareTokenResult,
  type StoreMigrationDump,
  type SyncStorePayload,
  type SyncStoreResult,
} from './db/types.ts';
export {
  hashScryptValue,
  hashSecret,
  normalizePhoneE164,
  verifyScryptValue,
} from './db/shared.ts';
