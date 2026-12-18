import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Bill,
  Customer,
  CustomProductOrder,
  LedgerEntry,
  OwnerDeviceInfo,
  PosSortMode,
  Product,
  ProfitPeriodRecord,
  StockLot,
} from '../../src/types.ts';
import { computeLedgerAccounting } from '../../src/utils/ledgerAccounting.ts';
import { normalizeCustomProductOrder, normalizePosSortMode } from '../../src/utils/recordsMetrics.ts';
import {
  MAX_SNAPSHOT_RETENTION,
  OTP_MAX_ATTEMPTS,
  OTP_RATE_MAX_PER_WINDOW,
  OTP_RATE_WINDOW_MS,
  OTP_TTL_MS,
  buildMergedCustomerRecord,
  constantTimeEquals,
  generateRecoveryKeyPlain,
  hashScryptValue,
  hashSecret,
  mergeBills,
  mergeLedgerEntries,
  mergeProducts,
  mergeProfitPeriods,
  mergeStockLots,
  normalizePhoneE164,
  normalizeRecoveryKeyInput,
  verifyScryptValue,
} from './shared.ts';
import {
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
} from './types.ts';

function readSqliteMigrationSql(): string {
  const migrationPath = path.resolve(
    process.cwd(),
    'migrations',
    'sqlite',
    '001_initial_schema.sql'
  );
  return fs.readFileSync(migrationPath, 'utf8');
}

export class SqliteDatabaseProvider implements DatabaseProvider {
  readonly kind = 'sqlite' as const;
  private readonly dataDir: string;
  private readonly dbPath: string;
  private readonly backupDir: string;
  private db: DatabaseSync | null = null;
  private hasShareStatusCol = false;
  private hasCustomerNetBalanceCol = false;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.dbPath = path.join(this.dataDir, 'khatapos.db');
    this.backupDir = path.join(this.dataDir, 'backups');
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('SqliteDatabaseProvider is not initialized');
    }
    return this.db;
  }

  getDataDir(): string {
    return this.dataDir;
  }

  async initAndMigrate(): Promise<void> {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });

    const conn = new DatabaseSync(this.dbPath);
    conn.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    conn.exec(readSqliteMigrationSql());

    // Inspect pre-existing table schemas so legacy databases upgrade without data loss
    const custCols = (
      conn.prepare('PRAGMA table_info(customers)').all() as Array<{ name: string }>
    ).map((c) => c.name);
    this.hasCustomerNetBalanceCol = custCols.includes('net_balance');
    if (!custCols.includes('balance')) {
      conn.exec('ALTER TABLE customers ADD COLUMN balance INTEGER NOT NULL DEFAULT 0');
      if (this.hasCustomerNetBalanceCol) {
        conn.exec('UPDATE customers SET balance = net_balance');
      }
    }

    const tokenCols = (
      conn.prepare('PRAGMA table_info(customer_share_tokens)').all() as Array<{ name: string }>
    ).map((c) => c.name);
    this.hasShareStatusCol = tokenCols.includes('status');
    if (!tokenCols.includes('expires_at')) {
      conn.exec('ALTER TABLE customer_share_tokens ADD COLUMN expires_at TEXT');
    }
    if (!tokenCols.includes('revoked_at')) {
      conn.exec('ALTER TABLE customer_share_tokens ADD COLUMN revoked_at TEXT');
    }
    if (this.hasShareStatusCol) {
      conn.exec(
        "UPDATE customer_share_tokens SET revoked_at = COALESCE(revoked_at, created_at) WHERE status = 'revoked' AND revoked_at IS NULL"
      );
      conn.exec(
        "UPDATE customer_share_tokens SET expires_at = NULL WHERE status = 'active' AND expires_at IS NOT NULL"
      );
    } else {
      conn.exec(
        'UPDATE customer_share_tokens SET expires_at = NULL WHERE revoked_at IS NULL AND expires_at IS NOT NULL'
      );
    }

    const attCols = (
      conn.prepare('PRAGMA table_info(ledger_attachments)').all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!attCols.includes('storage_backend')) {
      conn.exec(
        "ALTER TABLE ledger_attachments ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'sqlite_inline'"
      );
    }
    if (!attCols.includes('object_key')) {
      conn.exec('ALTER TABLE ledger_attachments ADD COLUMN object_key TEXT');
    }
    if (!attCols.includes('sha256')) {
      conn.exec('ALTER TABLE ledger_attachments ADD COLUMN sha256 TEXT');
    }
    if (!attCols.includes('size_bytes')) {
      conn.exec('ALTER TABLE ledger_attachments ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0');
    }

    conn
      .prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)`
      )
      .run('001_initial_schema', new Date().toISOString());

    this.db = conn;
  }

  async checkHealth(): Promise<{ ok: boolean; kind: 'sqlite' | 'postgresql'; detail?: string }> {
    try {
      const row = this.getDb().prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
      return { ok: row?.ok === 1, kind: 'sqlite' };
    } catch (err) {
      return {
        ok: false,
        kind: 'sqlite',
        detail: err instanceof Error ? err.message : 'SQLite check failed',
      };
    }
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private getActiveTokensMapSync(storeId: string): Record<string, string> {
    const conn = this.getDb();
    const sql = this.hasShareStatusCol
      ? `SELECT customer_id, token FROM customer_share_tokens
         WHERE store_id = ? AND revoked_at IS NULL AND (status IS NULL OR status = 'active')
         ORDER BY created_at DESC`
      : `SELECT customer_id, token FROM customer_share_tokens
         WHERE store_id = ? AND revoked_at IS NULL
         ORDER BY created_at DESC`;
    const rows = conn.prepare(sql).all(storeId) as Array<{ customer_id: string; token: string }>;
    const map: Record<string, string> = {};
    for (const row of rows) {
      if (!map[row.customer_id]) {
        map[row.customer_id] = row.token;
      }
    }
    return map;
  }

  private verifyDeviceAuthSync(
    storeId: string,
    syncSecret: string
  ): { ok: boolean; deviceId?: string; accountId?: string } {
    if (!storeId || !syncSecret) return { ok: false };
    const conn = this.getDb();
    const providedHash = hashSecret(syncSecret);

    const devices = conn
      .prepare(
        `SELECT device_id, account_id, secret_hash FROM owner_devices
         WHERE store_id = ? AND revoked_at IS NULL`
      )
      .all(storeId) as Array<{ device_id: string; account_id: string; secret_hash: string }>;

    for (const dev of devices) {
      if (constantTimeEquals(dev.secret_hash, providedHash)) {
        conn
          .prepare('UPDATE owner_devices SET last_seen_at = ? WHERE device_id = ?')
          .run(new Date().toISOString(), dev.device_id);
        return { ok: true, deviceId: dev.device_id, accountId: dev.account_id };
      }
    }

    const store = conn
      .prepare('SELECT sync_secret_hash FROM stores WHERE store_id = ? LIMIT 1')
      .get(storeId) as { sync_secret_hash: string } | undefined;
    if (!store) return { ok: false };
    if (constantTimeEquals(store.sync_secret_hash, providedHash)) {
      const acc = conn
        .prepare('SELECT account_id FROM owner_accounts WHERE store_id = ? LIMIT 1')
        .get(storeId) as { account_id: string } | undefined;
      return { ok: true, accountId: acc?.account_id };
    }
    return { ok: false };
  }

  async verifyDeviceAuth(
    storeId: string,
    syncSecret: string
  ): Promise<{ ok: boolean; deviceId?: string; accountId?: string }> {
    return this.verifyDeviceAuthSync(storeId, syncSecret);
  }

  async verifyStoreSecret(storeId: string, syncSecret: string): Promise<boolean> {
    return this.verifyDeviceAuthSync(storeId, syncSecret).ok;
  }

  private upsertCustomersSync(
    storeId: string,
    customers: Customer[],
    now: string,
    mergeExisting: boolean
  ): void {
    const conn = this.getDb();
    const deletedRows = conn
      .prepare('SELECT customer_id FROM deleted_customers WHERE store_id = ?')
      .all(storeId) as Array<{ customer_id: string }>;
    const deletedSet = new Set(deletedRows.map((r) => r.customer_id));

    const existingMap = new Map<
      string,
      { name: string; phone: string; portalCode: string; ledger: LedgerEntry[] }
    >();
    if (mergeExisting) {
      const rows = conn
        .prepare('SELECT customer_id, name, phone, portal_code, ledger_json FROM customers WHERE store_id = ?')
        .all(storeId) as Array<{
        customer_id: string;
        name: string;
        phone: string;
        portal_code: string;
        ledger_json: string;
      }>;
      for (const r of rows) {
        let parsedLedger: LedgerEntry[] = [];
        try {
          const parsed = JSON.parse(r.ledger_json);
          if (Array.isArray(parsed)) parsedLedger = parsed;
        } catch {
          parsedLedger = [];
        }
        existingMap.set(r.customer_id, {
          name: r.name,
          phone: r.phone,
          portalCode: r.portal_code,
          ledger: parsedLedger,
        });
      }
    }

    const upsertStmt = this.hasCustomerNetBalanceCol
      ? conn.prepare(
          `INSERT INTO customers (store_id, customer_id, name, phone, portal_code, ledger_json, balance, net_balance, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(store_id, customer_id) DO UPDATE SET
             name = excluded.name,
             phone = excluded.phone,
             portal_code = excluded.portal_code,
             ledger_json = excluded.ledger_json,
             balance = excluded.balance,
             net_balance = excluded.net_balance,
             updated_at = excluded.updated_at`
        )
      : conn.prepare(
          `INSERT INTO customers (store_id, customer_id, name, phone, portal_code, ledger_json, balance, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(store_id, customer_id) DO UPDATE SET
             name = excluded.name,
             phone = excluded.phone,
             portal_code = excluded.portal_code,
             ledger_json = excluded.ledger_json,
             balance = excluded.balance,
             updated_at = excluded.updated_at`
        );

    for (const c of customers) {
      if (!c || typeof c.id !== 'string' || !c.id.trim()) continue;
      if (deletedSet.has(c.id)) continue;

      const merged = buildMergedCustomerRecord({
        existing: existingMap.get(c.id),
        incoming: c,
      });

      if (this.hasCustomerNetBalanceCol) {
        upsertStmt.run(
          storeId,
          c.id,
          merged.name,
          merged.phone,
          merged.portalCode,
          JSON.stringify(merged.ledger),
          merged.balance,
          merged.balance,
          now
        );
      } else {
        upsertStmt.run(
          storeId,
          c.id,
          merged.name,
          merged.phone,
          merged.portalCode,
          JSON.stringify(merged.ledger),
          merged.balance,
          now
        );
      }
    }
  }

  async createNewStoreAndSync(payload: SyncStorePayload): Promise<SyncStoreResult> {
    const conn = this.getDb();
    const storeId = `st_${crypto.randomBytes(12).toString('hex')}`;
    const syncSecret = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const safeProducts = Array.isArray(payload.products) ? payload.products : [];
    const safeBills = mergeBills([], Array.isArray(payload.bills) ? payload.bills : []);
    const safeLots = mergeStockLots([], Array.isArray(payload.stockLots) ? payload.stockLots : [], new Set());
    const safePeriods = mergeProfitPeriods([], Array.isArray(payload.profitPeriods) ? payload.profitPeriods : []);
    const safePosSort: PosSortMode = normalizePosSortMode(payload.posSortMode);
    const safeCustomOrder: CustomProductOrder = normalizeCustomProductOrder(payload.customProductOrder);

    conn.exec('BEGIN IMMEDIATE');
    try {
      conn
        .prepare(
          `INSERT INTO stores (store_id, sync_secret_hash, shop_name, sharing_preference, custom_share_template, state_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          storeId,
          hashSecret(syncSecret),
          String(payload.shopName || ''),
          payload.sharingPreference === 'sms' ? 'sms' : 'whatsapp',
          String(payload.customShareTemplate || ''),
          JSON.stringify({
            products: safeProducts,
            bills: safeBills,
            stockLots: safeLots,
            profitPeriods: safePeriods,
            activeProfitPeriodId: payload.activeProfitPeriodId,
            posSortMode: safePosSort,
            customProductOrder: safeCustomOrder,
          }),
          now
        );

      this.upsertCustomersSync(storeId, payload.customers || [], now, false);

      const result: SyncStoreResult = {
        storeId,
        syncSecret,
        lastSync: now,
        activeTokens: this.getActiveTokensMapSync(storeId),
      };

      if (payload.idempotencyKey) {
        conn
          .prepare(
            `INSERT OR IGNORE INTO sync_operations (store_id, idempotency_key, response_json, created_at)
             VALUES (?, ?, ?, ?)`
          )
          .run(storeId, payload.idempotencyKey, JSON.stringify({ storeId, lastSync: now }), now);
      }

      conn.exec('COMMIT');
      return result;
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async syncExistingStore(storeId: string, payload: SyncStorePayload): Promise<SyncStoreResult> {
    const conn = this.getDb();
    const now = new Date().toISOString();
    const idemKey = String(payload.idempotencyKey || '').trim();

    if (idemKey) {
      const prior = conn
        .prepare(
          `SELECT response_json, created_at FROM sync_operations
           WHERE store_id = ? AND idempotency_key = ? LIMIT 1`
        )
        .get(storeId, idemKey) as { response_json: string; created_at: string } | undefined;
      if (prior) {
        return {
          storeId,
          lastSync: prior.created_at,
          activeTokens: this.getActiveTokensMapSync(storeId),
          deduplicated: true,
        };
      }
    }

    conn.exec('BEGIN IMMEDIATE');
    try {
      const existingStore = conn
        .prepare(
          'SELECT shop_name, sharing_preference, custom_share_template, state_json FROM stores WHERE store_id = ?'
        )
        .get(storeId) as
        | {
            shop_name: string;
            sharing_preference: string;
            custom_share_template: string;
            state_json: string;
          }
        | undefined;

      let serverProducts: Product[] = [];
      let serverBills: Bill[] = [];
      let serverLots: StockLot[] = [];
      let serverPeriods: ProfitPeriodRecord[] = [];
      let serverActivePeriodId: string | undefined;
      let serverPosSort: PosSortMode = 'best_selling';
      let serverCustomOrder: CustomProductOrder = { loose: [], packed: [] };
      if (existingStore?.state_json) {
        try {
          const parsedState = JSON.parse(existingStore.state_json);
          if (Array.isArray(parsedState?.products)) serverProducts = parsedState.products;
          if (Array.isArray(parsedState?.bills)) serverBills = parsedState.bills;
          if (Array.isArray(parsedState?.stockLots)) serverLots = parsedState.stockLots;
          if (Array.isArray(parsedState?.profitPeriods)) serverPeriods = parsedState.profitPeriods;
          if (typeof parsedState?.activeProfitPeriodId === 'string') {
            serverActivePeriodId = parsedState.activeProfitPeriodId;
          }
          serverPosSort = normalizePosSortMode(parsedState?.posSortMode);
          serverCustomOrder = normalizeCustomProductOrder(parsedState?.customProductOrder);
        } catch {
          serverProducts = [];
          serverBills = [];
          serverLots = [];
          serverPeriods = [];
        }
      }

      const incomingDeletedIds = Array.isArray(payload.deletedProductIds)
        ? payload.deletedProductIds
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim().slice(0, 128))
        : [];
      if (incomingDeletedIds.length > 0) {
        const stmt = conn.prepare(
          `INSERT OR IGNORE INTO deleted_products (store_id, product_id, deleted_at)
           VALUES (?, ?, ?)`
        );
        for (const pid of incomingDeletedIds) {
          stmt.run(storeId, pid, now);
        }
      }

      const deletedProdRows = conn
        .prepare('SELECT product_id FROM deleted_products WHERE store_id = ?')
        .all(storeId) as Array<{ product_id: string }>;
      const deletedProdSet = new Set(deletedProdRows.map((r) => r.product_id));

      const mergedProducts = mergeProducts(
        serverProducts,
        Array.isArray(payload.products) ? payload.products : [],
        deletedProdSet
      );
      const mergedBills = mergeBills(
        serverBills,
        Array.isArray(payload.bills) ? payload.bills : []
      );
      const mergedLots = mergeStockLots(
        serverLots,
        Array.isArray(payload.stockLots) ? payload.stockLots : [],
        deletedProdSet
      );
      const mergedPeriods = mergeProfitPeriods(
        serverPeriods,
        Array.isArray(payload.profitPeriods) ? payload.profitPeriods : []
      );
      const nextActivePeriodId = payload.activeProfitPeriodId || serverActivePeriodId;
      const nextPosSort: PosSortMode =
        payload.posSortMode !== undefined
          ? normalizePosSortMode(payload.posSortMode)
          : serverPosSort;
      const nextCustomOrder: CustomProductOrder =
        payload.customProductOrder !== undefined
          ? normalizeCustomProductOrder(payload.customProductOrder)
          : serverCustomOrder;

      const nextShopName =
        typeof payload.shopName === 'string' && payload.shopName.trim().length > 0
          ? payload.shopName
          : existingStore?.shop_name || '';

      const nextTemplate =
        typeof payload.customShareTemplate === 'string' && payload.customShareTemplate.length > 0
          ? payload.customShareTemplate
          : existingStore?.custom_share_template || '';

      const nextSharingPref =
        payload.sharingPreference === 'sms'
          ? 'sms'
          : payload.sharingPreference === 'whatsapp'
            ? 'whatsapp'
            : existingStore?.sharing_preference === 'sms'
              ? 'sms'
              : 'whatsapp';

      conn
        .prepare(
          `UPDATE stores
           SET shop_name = ?, sharing_preference = ?, custom_share_template = ?, state_json = ?, updated_at = ?
           WHERE store_id = ?`
        )
        .run(
          nextShopName,
          nextSharingPref,
          nextTemplate,
          JSON.stringify({
            products: mergedProducts,
            bills: mergedBills,
            stockLots: mergedLots,
            profitPeriods: mergedPeriods,
            activeProfitPeriodId: nextActivePeriodId,
            posSortMode: nextPosSort,
            customProductOrder: nextCustomOrder,
          }),
          now,
          storeId
        );

      this.upsertCustomersSync(storeId, payload.customers || [], now, true);

      if (idemKey) {
        conn
          .prepare(
            `INSERT OR REPLACE INTO sync_operations (store_id, idempotency_key, response_json, created_at)
             VALUES (?, ?, ?, ?)`
          )
          .run(storeId, idemKey, JSON.stringify({ storeId, lastSync: now }), now);
      }

      conn.exec('COMMIT');
      return {
        storeId,
        lastSync: now,
        activeTokens: this.getActiveTokensMapSync(storeId),
      };
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async deleteProductTx(storeId: string, productId: string): Promise<boolean> {
    const conn = this.getDb();
    const now = new Date().toISOString();
    conn.exec('BEGIN IMMEDIATE');
    try {
      conn
        .prepare(
          `INSERT OR REPLACE INTO deleted_products (store_id, product_id, deleted_at)
           VALUES (?, ?, ?)`
        )
        .run(storeId, productId, now);

      const existing = conn
        .prepare('SELECT state_json FROM stores WHERE store_id = ?')
        .get(storeId) as { state_json: string } | undefined;
      if (existing?.state_json) {
        try {
          const parsed = JSON.parse(existing.state_json);
          if (Array.isArray(parsed?.products)) {
            const nextProducts = parsed.products.filter(
              (p: { id?: string }) => p && p.id !== productId
            );
            conn
              .prepare('UPDATE stores SET state_json = ?, updated_at = ? WHERE store_id = ?')
              .run(JSON.stringify({ ...parsed, products: nextProducts }), now, storeId);
          }
        } catch {
          // ignore invalid state_json
        }
      }
      conn.exec('COMMIT');
      return true;
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async getOrCreateCustomerShareToken(
    storeId: string,
    customerId: string,
    regenerate = false
  ): Promise<ShareTokenResult | null> {
    const conn = this.getDb();
    const customer = conn
      .prepare('SELECT customer_id FROM customers WHERE store_id = ? AND customer_id = ?')
      .get(storeId, customerId) as { customer_id: string } | undefined;
    if (!customer) return null;

    const now = new Date().toISOString();
    conn.exec('BEGIN IMMEDIATE');
    try {
      if (!regenerate) {
        const existingSql = this.hasShareStatusCol
          ? `SELECT token, created_at FROM customer_share_tokens
             WHERE store_id = ? AND customer_id = ? AND revoked_at IS NULL AND (status IS NULL OR status = 'active')
             ORDER BY created_at DESC LIMIT 1`
          : `SELECT token, created_at FROM customer_share_tokens
             WHERE store_id = ? AND customer_id = ? AND revoked_at IS NULL
             ORDER BY created_at DESC LIMIT 1`;
        const existing = conn.prepare(existingSql).get(storeId, customerId) as
          | { token: string; created_at: string }
          | undefined;
        if (existing) {
          conn
            .prepare('UPDATE customer_share_tokens SET expires_at = NULL WHERE token = ?')
            .run(existing.token);
          conn.exec('COMMIT');
          return {
            token: existing.token,
            createdAt: existing.created_at,
            expiresAt: null,
            permanent: true,
          };
        }
      }

      if (this.hasShareStatusCol) {
        conn
          .prepare(
            `UPDATE customer_share_tokens
             SET status = 'revoked', revoked_at = ?
             WHERE store_id = ? AND customer_id = ? AND revoked_at IS NULL`
          )
          .run(now, storeId, customerId);
      } else {
        conn
          .prepare(
            `UPDATE customer_share_tokens
             SET revoked_at = ?
             WHERE store_id = ? AND customer_id = ? AND revoked_at IS NULL`
          )
          .run(now, storeId, customerId);
      }

      const token = crypto.randomBytes(24).toString('base64url');
      if (this.hasShareStatusCol) {
        conn
          .prepare(
            `INSERT INTO customer_share_tokens (token, store_id, customer_id, status, created_at, expires_at, revoked_at)
             VALUES (?, ?, ?, 'active', ?, NULL, NULL)`
          )
          .run(token, storeId, customerId, now);
      } else {
        conn
          .prepare(
            `INSERT INTO customer_share_tokens (token, store_id, customer_id, created_at, expires_at, revoked_at)
             VALUES (?, ?, ?, ?, NULL, NULL)`
          )
          .run(token, storeId, customerId, now);
      }

      conn.exec('COMMIT');
      return { token, createdAt: now, expiresAt: null, permanent: true };
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async revokeCustomerShareTokens(storeId: string, customerId: string): Promise<number> {
    const conn = this.getDb();
    const now = new Date().toISOString();
    const res = this.hasShareStatusCol
      ? conn
          .prepare(
            `UPDATE customer_share_tokens
             SET status = 'revoked', revoked_at = ?
             WHERE store_id = ? AND customer_id = ? AND revoked_at IS NULL`
          )
          .run(now, storeId, customerId)
      : conn
          .prepare(
            `UPDATE customer_share_tokens
             SET revoked_at = ?
             WHERE store_id = ? AND customer_id = ? AND revoked_at IS NULL`
          )
          .run(now, storeId, customerId);
    return Number(res.changes || 0);
  }

  async clearCustomerKhataTx(storeId: string, customerId: string): Promise<boolean> {
    const conn = this.getDb();
    const now = new Date().toISOString();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const res = this.hasCustomerNetBalanceCol
        ? conn
            .prepare(
              `UPDATE customers
               SET ledger_json = '[]', balance = 0, net_balance = 0, updated_at = ?
               WHERE store_id = ? AND customer_id = ?`
            )
            .run(now, storeId, customerId)
        : conn
            .prepare(
              `UPDATE customers
               SET ledger_json = '[]', balance = 0, updated_at = ?
               WHERE store_id = ? AND customer_id = ?`
            )
            .run(now, storeId, customerId);
      conn.exec('COMMIT');
      return Number(res.changes || 0) > 0;
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async deleteCustomerTx(storeId: string, customerId: string): Promise<boolean> {
    const conn = this.getDb();
    const now = new Date().toISOString();
    conn.exec('BEGIN IMMEDIATE');
    try {
      conn
        .prepare('DELETE FROM ledger_attachments WHERE store_id = ? AND customer_id = ?')
        .run(storeId, customerId);
      const res = conn
        .prepare('DELETE FROM customers WHERE store_id = ? AND customer_id = ?')
        .run(storeId, customerId);
      if (Number(res.changes || 0) > 0) {
        conn
          .prepare(
            `INSERT OR REPLACE INTO deleted_customers (store_id, customer_id, deleted_at)
             VALUES (?, ?, ?)`
          )
          .run(storeId, customerId, now);
      }
      conn.exec('COMMIT');
      return Number(res.changes || 0) > 0;
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async upsertAttachmentsForStoreTx(
    storeId: string,
    attachments: AttachmentRecord[]
  ): Promise<{ syncedIds: string[]; skippedIds: string[] }> {
    const syncedIds: string[] = [];
    const skippedIds: string[] = [];
    if (!Array.isArray(attachments) || attachments.length === 0) {
      return { syncedIds, skippedIds };
    }

    const conn = this.getDb();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const checkCust = conn.prepare(
        'SELECT 1 AS ok FROM customers WHERE store_id = ? AND customer_id = ? LIMIT 1'
      );
      const checkById = conn.prepare(
        `SELECT attachment_id, attachment_type FROM ledger_attachments
         WHERE store_id = ? AND attachment_id = ? LIMIT 1`
      );
      const checkTx = conn.prepare(
        `SELECT attachment_id, attachment_type FROM ledger_attachments
         WHERE store_id = ? AND customer_id = ? AND transaction_id = ? LIMIT 1`
      );
      const insertStmt = conn.prepare(
        `INSERT OR IGNORE INTO ledger_attachments (
           store_id, attachment_id, customer_id, transaction_id, bill_id,
           attachment_type, mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
           width, height, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const updateAutoReceiptStmt = conn.prepare(
        `UPDATE ledger_attachments
         SET bill_id = ?, mime_type = ?, data_url = ?, storage_backend = ?,
             object_key = ?, sha256 = ?, size_bytes = ?, width = ?, height = ?, created_at = ?
         WHERE store_id = ? AND attachment_id = ? AND attachment_type = 'AUTO_RECEIPT'`
      );

      for (const att of attachments) {
        if (!att || !att.id || !att.customerId || !att.transactionId) continue;
        const custExists = checkCust.get(storeId, att.customerId) as { ok: number } | undefined;
        if (!custExists) {
          skippedIds.push(att.id);
          continue;
        }
        const existingForTx = checkTx.get(storeId, att.customerId, att.transactionId) as
          | { attachment_id: string; attachment_type: 'AUTO_RECEIPT' | 'MANUAL_UDHAR_BILL' }
          | undefined;
        if (existingForTx && existingForTx.attachment_id !== att.id) {
          syncedIds.push(att.id);
          continue;
        }

        const existingById = checkById.get(storeId, att.id) as
          | { attachment_id: string; attachment_type: 'AUTO_RECEIPT' | 'MANUAL_UDHAR_BILL' }
          | undefined;

        if (existingById) {
          if (existingById.attachment_type === 'AUTO_RECEIPT' && att.type === 'AUTO_RECEIPT') {
            updateAutoReceiptStmt.run(
              att.billId || null,
              att.mimeType,
              att.dataUrl || '',
              att.storageBackend || 'sqlite_inline',
              att.objectKey || null,
              att.sha256 || null,
              Math.max(0, Math.round(att.sizeBytes || 0)),
              Math.max(0, Math.round(att.width || 0)),
              Math.max(0, Math.round(att.height || 0)),
              att.createdAt || new Date().toISOString(),
              storeId,
              att.id
            );
            syncedIds.push(att.id);
          } else {
            skippedIds.push(att.id);
          }
          continue;
        }

        insertStmt.run(
          storeId,
          att.id,
          att.customerId,
          att.transactionId,
          att.billId || null,
          att.type,
          att.mimeType,
          att.dataUrl || '',
          att.storageBackend || 'sqlite_inline',
          att.objectKey || null,
          att.sha256 || null,
          Math.max(0, Math.round(att.sizeBytes || 0)),
          Math.max(0, Math.round(att.width || 0)),
          Math.max(0, Math.round(att.height || 0)),
          att.createdAt || new Date().toISOString()
        );
        syncedIds.push(att.id);
      }

      conn.exec('COMMIT');
      return { syncedIds, skippedIds };
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  private mapAttachmentRow(row: {
    attachment_id: string;
    customer_id: string;
    transaction_id: string;
    bill_id: string | null;
    attachment_type: 'AUTO_RECEIPT' | 'MANUAL_UDHAR_BILL';
    mime_type: string;
    data_url: string;
    storage_backend: string;
    object_key: string | null;
    sha256: string | null;
    size_bytes: number;
    width: number;
    height: number;
    created_at: string;
  }): AttachmentRecord {
    return {
      id: row.attachment_id,
      customerId: row.customer_id,
      transactionId: row.transaction_id,
      billId: row.bill_id || undefined,
      type: row.attachment_type,
      mimeType: row.mime_type,
      dataUrl: row.data_url,
      storageBackend: row.storage_backend,
      objectKey: row.object_key,
      sha256: row.sha256,
      sizeBytes: row.size_bytes,
      width: row.width,
      height: row.height,
      createdAt: row.created_at,
      syncStatus: 'synced',
    };
  }

  async getStoreAttachmentById(
    storeId: string,
    attachmentId: string
  ): Promise<AttachmentRecord | null> {
    const row = this.getDb()
      .prepare(
        `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
                mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
                width, height, created_at
         FROM ledger_attachments
         WHERE store_id = ? AND attachment_id = ?
         LIMIT 1`
      )
      .get(storeId, attachmentId) as Parameters<SqliteDatabaseProvider['mapAttachmentRow']>[0] | undefined;

    return row ? this.mapAttachmentRow(row) : null;
  }

  async listStoreAttachmentsForCustomer(
    storeId: string,
    customerId: string
  ): Promise<AttachmentRecord[]> {
    const rows = this.getDb()
      .prepare(
        `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
                mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
                width, height, created_at
         FROM ledger_attachments
         WHERE store_id = ? AND customer_id = ?
         ORDER BY created_at DESC`
      )
      .all(storeId, customerId) as Array<Parameters<SqliteDatabaseProvider['mapAttachmentRow']>[0]>;
    return rows.map((r) => this.mapAttachmentRow(r));
  }

  async listAllStoreAttachments(storeId: string): Promise<AttachmentRecord[]> {
    const rows = this.getDb()
      .prepare(
        `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
                mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
                width, height, created_at
         FROM ledger_attachments
         WHERE store_id = ?
         ORDER BY created_at DESC`
      )
      .all(storeId) as Array<Parameters<SqliteDatabaseProvider['mapAttachmentRow']>[0]>;
    return rows.map((r) => this.mapAttachmentRow(r));
  }

  async getFullStoreRestore(
    storeId: string,
    baseUrl?: string
  ): Promise<FullStoreRestorePayload | null> {
    return this.getFullStoreRestoreSync(storeId, baseUrl);
  }

  private getFullStoreRestoreSync(
    storeId: string,
    baseUrl?: string
  ): FullStoreRestorePayload | null {
    const conn = this.getDb();
    const storeRow = conn
      .prepare(
        `SELECT store_id, shop_name, sharing_preference, custom_share_template, state_json, updated_at
         FROM stores WHERE store_id = ? LIMIT 1`
      )
      .get(storeId) as
      | {
          store_id: string;
          shop_name: string;
          sharing_preference: string;
          custom_share_template: string;
          state_json: string;
          updated_at: string;
        }
      | undefined;
    if (!storeRow) return null;

    let products: Product[] = [];
    let bills: Bill[] = [];
    let stockLots: StockLot[] = [];
    let profitPeriods: ProfitPeriodRecord[] = [];
    let activeProfitPeriodId: string | undefined;
    let posSortMode: PosSortMode = 'best_selling';
    let customProductOrder: CustomProductOrder = { loose: [], packed: [] };
    try {
      const parsed = JSON.parse(storeRow.state_json);
      if (Array.isArray(parsed?.products)) products = parsed.products;
      if (Array.isArray(parsed?.bills)) bills = parsed.bills;
      if (Array.isArray(parsed?.stockLots)) stockLots = parsed.stockLots;
      if (Array.isArray(parsed?.profitPeriods)) profitPeriods = parsed.profitPeriods;
      if (typeof parsed?.activeProfitPeriodId === 'string') {
        activeProfitPeriodId = parsed.activeProfitPeriodId;
      }
      posSortMode = normalizePosSortMode(parsed?.posSortMode);
      customProductOrder = normalizeCustomProductOrder(parsed?.customProductOrder);
    } catch {
      products = [];
      bills = [];
      stockLots = [];
      profitPeriods = [];
    }

    const deletedProdRows = conn
      .prepare('SELECT product_id FROM deleted_products WHERE store_id = ?')
      .all(storeId) as Array<{ product_id: string }>;
    const deletedProdSet = new Set(deletedProdRows.map((r) => r.product_id));
    products = products.filter((p) => p && typeof p.id === 'string' && !deletedProdSet.has(p.id));
    stockLots = stockLots.filter((l) => l && typeof l.productId === 'string' && !deletedProdSet.has(l.productId));

    const activeTokens = this.getActiveTokensMapSync(storeId);
    const custRows = conn
      .prepare(
        `SELECT customer_id, name, phone, portal_code, ledger_json
         FROM customers WHERE store_id = ? ORDER BY updated_at DESC`
      )
      .all(storeId) as Array<{
      customer_id: string;
      name: string;
      phone: string;
      portal_code: string;
      ledger_json: string;
    }>;

    const customers: Customer[] = custRows.map((row) => {
      let ledger: LedgerEntry[] = [];
      try {
        const parsed = JSON.parse(row.ledger_json);
        if (Array.isArray(parsed)) ledger = mergeLedgerEntries([], parsed);
      } catch {
        ledger = [];
      }
      const acc = computeLedgerAccounting(ledger);
      const token = activeTokens[row.customer_id] || null;
      const shareUrl =
        token && baseUrl ? `${baseUrl}/shared-ledger?token=${encodeURIComponent(token)}` : null;

      return {
        id: row.customer_id,
        name: row.name,
        phone: row.phone,
        portalCode: row.portal_code,
        balance: acc.netBalance,
        ledger,
        shareToken: token,
        shareUrl,
      };
    });

    const accRow = conn
      .prepare(
        `SELECT account_id, phone_e164, owner_name, created_at
         FROM owner_accounts WHERE store_id = ? LIMIT 1`
      )
      .get(storeId) as
      | { account_id: string; phone_e164: string; owner_name: string; created_at: string }
      | undefined;

    const attRows = conn
      .prepare(
        `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
                mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
                width, height, created_at
         FROM ledger_attachments
         WHERE store_id = ?
         ORDER BY created_at DESC`
      )
      .all(storeId) as Array<Parameters<SqliteDatabaseProvider['mapAttachmentRow']>[0]>;

    return {
      storeId: storeRow.store_id,
      shopName: storeRow.shop_name || '',
      sharingPreference: storeRow.sharing_preference === 'sms' ? 'sms' : 'whatsapp',
      customShareTemplate: storeRow.custom_share_template || '',
      posSortMode,
      customProductOrder,
      lastSync: storeRow.updated_at,
      products,
      deletedProductIds: Array.from(deletedProdSet),
      stockLots,
      profitPeriods,
      activeProfitPeriodId,
      bills,
      customers,
      activeTokens,
      attachments: attRows.map((r) => this.mapAttachmentRow(r)),
      account: accRow
        ? {
            accountId: accRow.account_id,
            phone: accRow.phone_e164,
            ownerName: accRow.owner_name || '',
            linkedAt: accRow.created_at,
          }
        : null,
    };
  }

  async getPublicLedgerByToken(token: string): Promise<PublicLedgerRecord | null> {
    if (!token || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
    const conn = this.getDb();
    const now = new Date().toISOString();
    const statusClause = this.hasShareStatusCol ? "AND (t.status IS NULL OR t.status = 'active')" : '';
    const row = conn
      .prepare(
        `SELECT
           t.store_id,
           t.customer_id,
           s.shop_name,
           s.updated_at AS store_updated_at,
           c.name,
           c.phone,
           c.portal_code,
           c.ledger_json,
           c.updated_at AS customer_updated_at
         FROM customer_share_tokens t
         INNER JOIN customers c
           ON t.store_id = c.store_id AND t.customer_id = c.customer_id
         INNER JOIN stores s
           ON t.store_id = s.store_id
         WHERE t.token = ?
           AND t.revoked_at IS NULL
           ${statusClause}
           AND (t.expires_at IS NULL OR t.expires_at > ?)
         LIMIT 1`
      )
      .get(token, now) as
      | {
          store_id: string;
          customer_id: string;
          shop_name: string;
          store_updated_at: string;
          name: string;
          phone: string;
          portal_code: string;
          ledger_json: string;
          customer_updated_at: string;
        }
      | undefined;

    if (!row) return null;

    let parsedLedger: LedgerEntry[] = [];
    try {
      const raw = JSON.parse(row.ledger_json);
      if (Array.isArray(raw)) parsedLedger = mergeLedgerEntries([], raw);
    } catch {
      parsedLedger = [];
    }

    const attRows = conn
      .prepare(
        `SELECT attachment_id FROM ledger_attachments
         WHERE store_id = ? AND customer_id = ?`
      )
      .all(row.store_id, row.customer_id) as Array<{ attachment_id: string }>;

    return {
      storeId: row.store_id,
      customerId: row.customer_id,
      businessName: row.shop_name?.trim() || 'KhataPOS',
      customerName: row.name,
      customerPhone: row.phone,
      portalCode: row.portal_code,
      lastSynced: row.customer_updated_at || row.store_updated_at,
      ledger: parsedLedger,
      availableAttachmentIds: attRows.map((a) => a.attachment_id),
    };
  }

  async getPublicAttachmentByToken(
    token: string,
    attachmentId: string
  ): Promise<AttachmentRecord | null> {
    if (!token || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
    if (!attachmentId || attachmentId.length > 128) return null;

    const conn = this.getDb();
    const now = new Date().toISOString();
    const statusClause = this.hasShareStatusCol ? "AND (t.status IS NULL OR t.status = 'active')" : '';
    const row = conn
      .prepare(
        `SELECT
           a.attachment_id,
           a.customer_id,
           a.transaction_id,
           a.bill_id,
           a.attachment_type,
           a.mime_type,
           a.data_url,
           a.storage_backend,
           a.object_key,
           a.sha256,
           a.size_bytes,
           a.width,
           a.height,
           a.created_at
         FROM customer_share_tokens t
         INNER JOIN ledger_attachments a
           ON t.store_id = a.store_id AND t.customer_id = a.customer_id
         WHERE t.token = ?
           AND t.revoked_at IS NULL
           ${statusClause}
           AND (t.expires_at IS NULL OR t.expires_at > ?)
           AND a.attachment_id = ?
         LIMIT 1`
      )
      .get(token, now, attachmentId) as
      | Parameters<SqliteDatabaseProvider['mapAttachmentRow']>[0]
      | undefined;

    return row ? this.mapAttachmentRow(row) : null;
  }

  async createOtpChallenge(
    phoneRaw: string,
    purpose: OtpPurpose
  ): Promise<OtpChallengeCreateResult> {
    const phoneE164 = normalizePhoneE164(phoneRaw);
    if (!phoneE164) {
      throw new AuthFlowError(
        400,
        'Enter a valid mobile phone number with country code (e.g. 03001234567 or +923001234567)'
      );
    }
    if (purpose !== 'register' && purpose !== 'login' && purpose !== 'recover') {
      throw new AuthFlowError(400, 'Invalid OTP purpose');
    }

    const conn = this.getDb();
    const existingAcc = conn
      .prepare('SELECT account_id FROM owner_accounts WHERE phone_e164 = ? LIMIT 1')
      .get(phoneE164) as { account_id: string } | undefined;

    if (purpose === 'register' && existingAcc) {
      throw new AuthFlowError(
        409,
        'This phone number is already registered. Choose "Sign In / Restore" to connect this device.'
      );
    }
    if ((purpose === 'login' || purpose === 'recover') && !existingAcc) {
      throw new AuthFlowError(404, 'No KhataPOS cloud account found for this phone number.');
    }

    const windowStart = new Date(Date.now() - OTP_RATE_WINDOW_MS).toISOString();
    const countRow = conn
      .prepare(
        `SELECT COUNT(*) AS cnt FROM otp_challenges
         WHERE phone_e164 = ? AND created_at > ?`
      )
      .get(phoneE164, windowStart) as { cnt: number } | undefined;

    if ((countRow?.cnt || 0) >= OTP_RATE_MAX_PER_WINDOW) {
      throw new AuthFlowError(
        429,
        'Too many OTP requests for this phone number. Wait a few minutes.'
      );
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const challengeId = `otp_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS).toISOString();

    conn
      .prepare(
        `INSERT INTO otp_challenges (challenge_id, phone_e164, purpose, otp_hash, attempts, expires_at, consumed_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, NULL, ?)`
      )
      .run(challengeId, phoneE164, purpose, hashScryptValue(otp), expiresAt, now.toISOString());

    return { challengeId, phoneE164, otp, expiresAt };
  }

  async verifyOtpChallengeAndAuthenticate(params: {
    phoneRaw: string;
    challengeId: string;
    otp: string;
    purpose: OtpPurpose;
    deviceName?: string;
    ownerName?: string;
    existingStoreId?: string;
    existingSyncSecret?: string;
    baseUrl?: string;
  }): Promise<AuthCompleteResult> {
    const phoneE164 = normalizePhoneE164(params.phoneRaw);
    if (!phoneE164) {
      throw new AuthFlowError(400, 'Invalid phone number');
    }
    const cleanOtp = String(params.otp || '').trim();
    const cleanChallengeId = String(params.challengeId || '').trim();
    if (!cleanChallengeId || !/^\d{6}$/.test(cleanOtp)) {
      throw new AuthFlowError(400, 'Enter the 6-digit verification OTP');
    }

    const conn = this.getDb();
    const challenge = conn
      .prepare(
        `SELECT challenge_id, phone_e164, purpose, otp_hash, attempts, expires_at, consumed_at
         FROM otp_challenges
         WHERE challenge_id = ? LIMIT 1`
      )
      .get(cleanChallengeId) as
      | {
          challenge_id: string;
          phone_e164: string;
          purpose: string;
          otp_hash: string;
          attempts: number;
          expires_at: string;
          consumed_at: string | null;
        }
      | undefined;

    if (!challenge || challenge.phone_e164 !== phoneE164 || challenge.purpose !== params.purpose) {
      throw new AuthFlowError(400, 'Invalid OTP verification challenge');
    }
    if (challenge.consumed_at) {
      throw new AuthFlowError(400, 'This OTP code has already been used. Request a new code.');
    }
    if (Date.parse(challenge.expires_at) <= Date.now()) {
      throw new AuthFlowError(400, 'Verification OTP expired. Request a new code.');
    }
    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      throw new AuthFlowError(429, 'Too many wrong OTP attempts. Request a new verification code.');
    }

    if (!verifyScryptValue(cleanOtp, challenge.otp_hash)) {
      const nextAttempts = challenge.attempts + 1;
      conn
        .prepare('UPDATE otp_challenges SET attempts = ? WHERE challenge_id = ?')
        .run(nextAttempts, cleanChallengeId);
      const remaining = Math.max(0, OTP_MAX_ATTEMPTS - nextAttempts);
      throw new AuthFlowError(
        401,
        remaining > 0
          ? `Incorrect OTP code (${remaining} attempts remaining)`
          : 'Maximum OTP attempts exceeded. Request a new OTP code.'
      );
    }

    const now = new Date().toISOString();
    const cleanDeviceName =
      String(params.deviceName || '').trim().slice(0, 80) || 'KhataPOS Device';
    const cleanOwnerName = String(params.ownerName || '').trim().slice(0, 80);

    conn.exec('BEGIN IMMEDIATE');
    try {
      conn
        .prepare('UPDATE otp_challenges SET consumed_at = ? WHERE challenge_id = ?')
        .run(now, cleanChallengeId);

      const existingAcc = conn
        .prepare(
          'SELECT account_id, phone_e164, store_id, owner_name, created_at FROM owner_accounts WHERE phone_e164 = ? LIMIT 1'
        )
        .get(phoneE164) as
        | {
            account_id: string;
            phone_e164: string;
            store_id: string;
            owner_name: string;
            created_at: string;
          }
        | undefined;

      let storeId: string;
      let accountId: string;
      let ownerName: string;
      let linkedAt: string;
      let recoveryKey: string | undefined;

      if (params.purpose === 'register') {
        if (existingAcc) {
          throw new AuthFlowError(409, 'Phone number is already registered.');
        }

        let reuseStoreId: string | null = null;
        if (params.existingStoreId && params.existingSyncSecret) {
          if (this.verifyDeviceAuthSync(params.existingStoreId, params.existingSyncSecret).ok) {
            const linked = conn
              .prepare('SELECT 1 AS ok FROM owner_accounts WHERE store_id = ? LIMIT 1')
              .get(params.existingStoreId) as { ok: number } | undefined;
            if (!linked) {
              reuseStoreId = params.existingStoreId;
            }
          }
        }

        if (reuseStoreId) {
          storeId = reuseStoreId;
        } else {
          storeId = `st_${crypto.randomBytes(12).toString('hex')}`;
          const rootSecret = crypto.randomBytes(32).toString('hex');
          conn
            .prepare(
              `INSERT INTO stores (store_id, sync_secret_hash, shop_name, sharing_preference, custom_share_template, state_json, updated_at)
               VALUES (?, ?, '', 'whatsapp', '', '{"products":[],"bills":[]}', ?)`
            )
            .run(storeId, hashSecret(rootSecret), now);
        }

        accountId = `acc_${crypto.randomBytes(10).toString('hex')}`;
        ownerName = cleanOwnerName;
        linkedAt = now;
        recoveryKey = generateRecoveryKeyPlain();

        conn
          .prepare(
            `INSERT INTO owner_accounts (account_id, phone_e164, store_id, owner_name, recovery_key_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            accountId,
            phoneE164,
            storeId,
            ownerName,
            hashScryptValue(normalizeRecoveryKeyInput(recoveryKey)),
            now,
            now
          );
      } else {
        if (!existingAcc) {
          throw new AuthFlowError(404, 'No KhataPOS cloud account found for this phone number.');
        }
        storeId = existingAcc.store_id;
        accountId = existingAcc.account_id;
        ownerName = cleanOwnerName || existingAcc.owner_name || '';
        linkedAt = existingAcc.created_at;

        if (cleanOwnerName && cleanOwnerName !== existingAcc.owner_name) {
          conn
            .prepare('UPDATE owner_accounts SET owner_name = ?, updated_at = ? WHERE account_id = ?')
            .run(cleanOwnerName, now, accountId);
        }
      }

      const deviceId = `dev_${crypto.randomBytes(10).toString('hex')}`;
      const deviceSecret = crypto.randomBytes(32).toString('hex');
      conn
        .prepare(
          `INSERT INTO owner_devices (device_id, account_id, store_id, device_name, secret_hash, created_at, last_seen_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          deviceId,
          accountId,
          storeId,
          cleanDeviceName,
          hashSecret(deviceSecret),
          now,
          now
        );

      conn.exec('COMMIT');

      const restore = this.getFullStoreRestoreSync(storeId, params.baseUrl);
      if (!restore) {
        throw new AuthFlowError(500, 'Unable to load store records after authentication');
      }

      return {
        storeId,
        syncSecret: deviceSecret,
        deviceId,
        deviceName: cleanDeviceName,
        account: {
          accountId,
          phone: phoneE164,
          ownerName,
          deviceId,
          deviceName: cleanDeviceName,
          linkedAt,
        },
        recoveryKey,
        restore,
      };
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async recoverAccountWithRecoveryKey(params: {
    phoneRaw: string;
    recoveryKey: string;
    deviceName?: string;
    baseUrl?: string;
  }): Promise<AuthCompleteResult> {
    const phoneE164 = normalizePhoneE164(params.phoneRaw);
    if (!phoneE164) {
      throw new AuthFlowError(400, 'Enter a valid registered phone number');
    }
    const cleanKey = normalizeRecoveryKeyInput(params.recoveryKey);
    if (!cleanKey || cleanKey.length < 8) {
      throw new AuthFlowError(400, 'Enter your valid Account Recovery Key (KP-XXXX-XXXX-XXXX)');
    }

    const conn = this.getDb();
    const acc = conn
      .prepare(
        `SELECT account_id, phone_e164, store_id, owner_name, recovery_key_hash, created_at
         FROM owner_accounts WHERE phone_e164 = ? LIMIT 1`
      )
      .get(phoneE164) as
      | {
          account_id: string;
          phone_e164: string;
          store_id: string;
          owner_name: string;
          recovery_key_hash: string;
          created_at: string;
        }
      | undefined;

    if (!acc || !verifyScryptValue(cleanKey, acc.recovery_key_hash)) {
      throw new AuthFlowError(401, 'Phone number or Account Recovery Key is incorrect');
    }

    const now = new Date().toISOString();
    const cleanDeviceName =
      String(params.deviceName || '').trim().slice(0, 80) || 'Recovered Device';
    const deviceId = `dev_${crypto.randomBytes(10).toString('hex')}`;
    const deviceSecret = crypto.randomBytes(32).toString('hex');

    conn
      .prepare(
        `INSERT INTO owner_devices (device_id, account_id, store_id, device_name, secret_hash, created_at, last_seen_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        deviceId,
        acc.account_id,
        acc.store_id,
        cleanDeviceName,
        hashSecret(deviceSecret),
        now,
        now
      );

    const restore = this.getFullStoreRestoreSync(acc.store_id, params.baseUrl);
    if (!restore) {
      throw new AuthFlowError(500, 'Store data missing during recovery');
    }

    return {
      storeId: acc.store_id,
      syncSecret: deviceSecret,
      deviceId,
      deviceName: cleanDeviceName,
      account: {
        accountId: acc.account_id,
        phone: acc.phone_e164,
        ownerName: acc.owner_name || '',
        deviceId,
        deviceName: cleanDeviceName,
        linkedAt: acc.created_at,
      },
      restore,
    };
  }

  async listStoreDevices(storeId: string, currentDeviceId?: string): Promise<OwnerDeviceInfo[]> {
    const rows = this.getDb()
      .prepare(
        `SELECT device_id, device_name, created_at, last_seen_at, revoked_at
         FROM owner_devices
         WHERE store_id = ?
         ORDER BY last_seen_at DESC`
      )
      .all(storeId) as Array<{
      device_id: string;
      device_name: string;
      created_at: string;
      last_seen_at: string;
      revoked_at: string | null;
    }>;

    return rows.map((r) => ({
      deviceId: r.device_id,
      deviceName: r.device_name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      revokedAt: r.revoked_at,
      current: Boolean(currentDeviceId && r.device_id === currentDeviceId),
    }));
  }

  async revokeStoreDevice(storeId: string, deviceId: string): Promise<boolean> {
    const now = new Date().toISOString();
    const res = this.getDb()
      .prepare(
        `UPDATE owner_devices
         SET revoked_at = ?
         WHERE store_id = ? AND device_id = ? AND revoked_at IS NULL`
      )
      .run(now, storeId, deviceId);
    return Number(res.changes || 0) > 0;
  }

  async rotateAccountRecoveryKey(storeId: string): Promise<string | null> {
    const conn = this.getDb();
    const acc = conn
      .prepare('SELECT account_id FROM owner_accounts WHERE store_id = ? LIMIT 1')
      .get(storeId) as { account_id: string } | undefined;
    if (!acc) return null;

    const newKey = generateRecoveryKeyPlain();
    const now = new Date().toISOString();
    conn
      .prepare('UPDATE owner_accounts SET recovery_key_hash = ?, updated_at = ? WHERE account_id = ?')
      .run(hashScryptValue(normalizeRecoveryKeyInput(newKey)), now, acc.account_id);
    return newKey;
  }

  async deleteOwnerAccountAndStoreTx(storeId: string): Promise<boolean> {
    if (!storeId) return false;
    const conn = this.getDb();
    conn.exec('BEGIN IMMEDIATE');
    try {
      conn.prepare('DELETE FROM owner_devices WHERE store_id = ?').run(storeId);
      conn.prepare('DELETE FROM owner_accounts WHERE store_id = ?').run(storeId);
      const res = conn.prepare('DELETE FROM stores WHERE store_id = ?').run(storeId);
      conn.exec('COMMIT');
      return Number(res.changes || 0) > 0;
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  }

  async recordAuditLog(params: {
    storeId?: string | null;
    actorType: string;
    action: string;
    detail?: string;
  }): Promise<void> {
    try {
      this.getDb()
        .prepare(
          `INSERT INTO audit_logs (store_id, actor_type, action, detail, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          params.storeId || null,
          params.actorType.slice(0, 64),
          params.action.slice(0, 128),
          (params.detail || '').slice(0, 500),
          new Date().toISOString()
        );
    } catch {
      // Non-fatal audit write error
    }
  }

  async createDatabaseSnapshot(reason: 'auto' | 'manual' = 'auto'): Promise<DatabaseBackupRecord> {
    fs.mkdirSync(this.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeReason = reason.replace(/[^a-z0-9_-]/gi, '').slice(0, 20) || 'auto';
    const fileName = `khatapos-${safeReason}-${stamp}.db`;
    const filePath = path.join(this.backupDir, fileName);
    const escapedSqlPath = filePath.replace(/'/g, "''");

    this.getDb().exec(`VACUUM INTO '${escapedSqlPath}'`);

    try {
      const entries = fs
        .readdirSync(this.backupDir)
        .filter((f) => f.endsWith('.db'))
        .map((name) => {
          const full = path.join(this.backupDir, name);
          const st = fs.statSync(full);
          return { name, full, mtimeMs: st.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      for (const stale of entries.slice(MAX_SNAPSHOT_RETENTION)) {
        fs.unlinkSync(stale.full);
      }
    } catch {
      // Non-fatal rotation cleanup failure
    }

    const stat = fs.statSync(filePath);
    return {
      fileName,
      filePath,
      sizeBytes: stat.size,
      createdAt: new Date().toISOString(),
    };
  }

  async listDatabaseSnapshots(): Promise<DatabaseBackupRecord[]> {
    try {
      if (!fs.existsSync(this.backupDir)) return [];
      return fs
        .readdirSync(this.backupDir)
        .filter((f) => f.endsWith('.db'))
        .map((name) => {
          const full = path.join(this.backupDir, name);
          const st = fs.statSync(full);
          return {
            fileName: name,
            filePath: full,
            sizeBytes: st.size,
            createdAt: st.mtime.toISOString(),
          };
        })
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    } catch {
      return [];
    }
  }

  listAllStoreIds(): string[] {
    const rows = this.getDb()
      .prepare('SELECT store_id FROM stores ORDER BY updated_at ASC')
      .all() as Array<{ store_id: string }>;
    return rows.map((r) => r.store_id);
  }

  exportStoreDump(storeId: string): StoreMigrationDump | null {
    const conn = this.getDb();
    const storeRow = conn
      .prepare(
        `SELECT store_id, sync_secret_hash, shop_name, sharing_preference, custom_share_template, state_json, updated_at
         FROM stores WHERE store_id = ? LIMIT 1`
      )
      .get(storeId) as
      | {
          store_id: string;
          sync_secret_hash: string;
          shop_name: string;
          sharing_preference: string;
          custom_share_template: string;
          state_json: string;
          updated_at: string;
        }
      | undefined;
    if (!storeRow) return null;

    let stateJson: StoreMigrationDump['store']['stateJson'] = { products: [], bills: [] };
    try {
      const parsed = JSON.parse(storeRow.state_json);
      stateJson = {
        products: Array.isArray(parsed?.products) ? parsed.products : [],
        bills: Array.isArray(parsed?.bills) ? parsed.bills : [],
        ...(Array.isArray(parsed?.stockLots) ? { stockLots: parsed.stockLots } : {}),
        ...(Array.isArray(parsed?.profitPeriods) ? { profitPeriods: parsed.profitPeriods } : {}),
        ...(typeof parsed?.activeProfitPeriodId === 'string'
          ? { activeProfitPeriodId: parsed.activeProfitPeriodId }
          : {}),
        ...(parsed?.posSortMode ? { posSortMode: normalizePosSortMode(parsed.posSortMode) } : {}),
        ...(parsed?.customProductOrder
          ? { customProductOrder: normalizeCustomProductOrder(parsed.customProductOrder) }
          : {}),
      };
    } catch {
      stateJson = { products: [], bills: [] };
    }

    const accRow = conn
      .prepare(
        `SELECT account_id, phone_e164, owner_name, recovery_key_hash, created_at, updated_at
         FROM owner_accounts WHERE store_id = ? LIMIT 1`
      )
      .get(storeId) as
      | {
          account_id: string;
          phone_e164: string;
          owner_name: string;
          recovery_key_hash: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    const deviceRows = conn
      .prepare(
        `SELECT device_id, account_id, device_name, secret_hash, created_at, last_seen_at, revoked_at
         FROM owner_devices WHERE store_id = ?`
      )
      .all(storeId) as Array<{
      device_id: string;
      account_id: string;
      device_name: string;
      secret_hash: string;
      created_at: string;
      last_seen_at: string;
      revoked_at: string | null;
    }>;

    const deletedProdRows = conn
      .prepare('SELECT product_id, deleted_at FROM deleted_products WHERE store_id = ?')
      .all(storeId) as Array<{ product_id: string; deleted_at: string }>;

    const customerRows = conn
      .prepare(
        `SELECT customer_id, name, phone, portal_code, ledger_json, balance, updated_at
         FROM customers WHERE store_id = ?`
      )
      .all(storeId) as Array<{
      customer_id: string;
      name: string;
      phone: string;
      portal_code: string;
      ledger_json: string;
      balance: number;
      updated_at: string;
    }>;

    const deletedCustRows = conn
      .prepare('SELECT customer_id, deleted_at FROM deleted_customers WHERE store_id = ?')
      .all(storeId) as Array<{ customer_id: string; deleted_at: string }>;

    const tokenRows = conn
      .prepare(
        `SELECT token, customer_id, created_at, expires_at, revoked_at
         FROM customer_share_tokens WHERE store_id = ?`
      )
      .all(storeId) as Array<{
      token: string;
      customer_id: string;
      created_at: string;
      expires_at: string | null;
      revoked_at: string | null;
    }>;

    const attRows = conn
      .prepare(
        `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
                mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
                width, height, created_at
         FROM ledger_attachments WHERE store_id = ?`
      )
      .all(storeId) as Array<Parameters<SqliteDatabaseProvider['mapAttachmentRow']>[0]>;

    return {
      store: {
        storeId: storeRow.store_id,
        syncSecretHash: storeRow.sync_secret_hash,
        shopName: storeRow.shop_name,
        sharingPreference: storeRow.sharing_preference === 'sms' ? 'sms' : 'whatsapp',
        customShareTemplate: storeRow.custom_share_template,
        stateJson,
        updatedAt: storeRow.updated_at,
      },
      account: accRow
        ? {
            accountId: accRow.account_id,
            phoneE164: accRow.phone_e164,
            ownerName: accRow.owner_name,
            recoveryKeyHash: accRow.recovery_key_hash,
            createdAt: accRow.created_at,
            updatedAt: accRow.updated_at,
          }
        : null,
      devices: deviceRows.map((d) => ({
        deviceId: d.device_id,
        accountId: d.account_id,
        deviceName: d.device_name,
        secretHash: d.secret_hash,
        createdAt: d.created_at,
        lastSeenAt: d.last_seen_at,
        revokedAt: d.revoked_at,
      })),
      deletedProducts: deletedProdRows.map((p) => ({
        productId: p.product_id,
        deletedAt: p.deleted_at,
      })),
      customers: customerRows.map((c) => {
        let ledger: LedgerEntry[] = [];
        try {
          const parsed = JSON.parse(c.ledger_json);
          if (Array.isArray(parsed)) ledger = parsed;
        } catch {
          ledger = [];
        }
        return {
          customerId: c.customer_id,
          name: c.name,
          phone: c.phone,
          portalCode: c.portal_code,
          ledgerJson: ledger,
          balance: c.balance,
          updatedAt: c.updated_at,
        };
      }),
      deletedCustomers: deletedCustRows.map((c) => ({
        customerId: c.customer_id,
        deletedAt: c.deleted_at,
      })),
      shareTokens: tokenRows.map((t) => ({
        token: t.token,
        customerId: t.customer_id,
        createdAt: t.created_at,
        expiresAt: t.expires_at,
        revokedAt: t.revoked_at,
      })),
      attachments: attRows.map((a) => this.mapAttachmentRow(a)),
    };
  }
}
