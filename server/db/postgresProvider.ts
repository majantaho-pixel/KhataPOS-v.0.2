import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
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
  OTP_MAX_ATTEMPTS,
  OTP_RATE_MAX_PER_WINDOW,
  OTP_RATE_WINDOW_MS,
  OTP_TTL_MS,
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class PostgresDatabaseProvider implements DatabaseProvider {
  readonly kind = 'postgresql' as const;
  private readonly pool: Pool;

  constructor(options: {
    connectionString: string;
    poolMax?: number;
    sslMode?: 'require' | 'disable' | 'no-verify';
  }) {
    const ssl =
      options.sslMode === 'disable'
        ? false
        : options.sslMode === 'no-verify'
          ? { rejectUnauthorized: false }
          : { rejectUnauthorized: true };

    this.pool = new Pool({
      connectionString: options.connectionString,
      max: options.poolMax || 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl,
    });
  }

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async initAndMigrate(): Promise<void> {
    const migrationPath = path.resolve(
      __dirname,
      '../../migrations/postgres/001_initial_schema.sql'
    );
    const sql = fs.readFileSync(migrationPath, 'utf8');
    await this.pool.query(sql);
    await this.pool.query(
      `INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)
       ON CONFLICT (version) DO NOTHING`,
      ['001_initial_schema', new Date().toISOString()]
    );
  }

  async checkHealth(): Promise<{ ok: boolean; kind: 'sqlite' | 'postgresql'; detail?: string }> {
    try {
      const res = await this.pool.query<{ ok: number }>('SELECT 1 AS ok');
      return { ok: res.rows[0]?.ok === 1, kind: 'postgresql' };
    } catch (err) {
      return {
        ok: false,
        kind: 'postgresql',
        detail: err instanceof Error ? err.message : 'PostgreSQL health check failed',
      };
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async verifyDeviceAuth(
    storeId: string,
    syncSecret: string
  ): Promise<{ ok: boolean; deviceId?: string; accountId?: string }> {
    if (!storeId || !syncSecret) return { ok: false };
    const providedHash = hashSecret(syncSecret);

    const storeRes = await this.pool.query<{ sync_secret_hash: string }>(
      'SELECT sync_secret_hash FROM stores WHERE store_id = $1 LIMIT 1',
      [storeId]
    );
    if (!storeRes.rows[0]) return { ok: false };
    if (constantTimeEquals(providedHash, storeRes.rows[0].sync_secret_hash)) {
      return { ok: true };
    }

    const devRes = await this.pool.query<{
      device_id: string;
      account_id: string;
      secret_hash: string;
    }>(
      `SELECT device_id, account_id, secret_hash FROM owner_devices
       WHERE store_id = $1 AND revoked_at IS NULL`,
      [storeId]
    );

    for (const dev of devRes.rows) {
      if (constantTimeEquals(providedHash, dev.secret_hash)) {
        await this.pool.query(
          'UPDATE owner_devices SET last_seen_at = $1 WHERE device_id = $2',
          [new Date().toISOString(), dev.device_id]
        );
        return { ok: true, deviceId: dev.device_id, accountId: dev.account_id };
      }
    }

    return { ok: false };
  }

  async verifyStoreSecret(storeId: string, syncSecret: string): Promise<boolean> {
    const auth = await this.verifyDeviceAuth(storeId, syncSecret);
    return auth.ok;
  }

  private async getActiveTokensMap(
    client: Pick<PoolClient, 'query'>,
    storeId: string
  ): Promise<Record<string, string>> {
    const res = await client.query<{ customer_id: string; token: string }>(
      `SELECT customer_id, token FROM customer_share_tokens
       WHERE store_id = $1 AND revoked_at IS NULL`,
      [storeId]
    );
    const map: Record<string, string> = {};
    for (const row of res.rows) {
      map[row.customer_id] = row.token;
    }
    return map;
  }

  private async upsertCustomersTx(
    client: PoolClient,
    storeId: string,
    incomingCustomers: Customer[],
    now: string,
    respectDeletedTombstones: boolean
  ): Promise<void> {
    let deletedCustSet = new Set<string>();
    if (respectDeletedTombstones) {
      const delRes = await client.query<{ customer_id: string }>(
        'SELECT customer_id FROM deleted_customers WHERE store_id = $1',
        [storeId]
      );
      deletedCustSet = new Set(delRes.rows.map((r) => r.customer_id));
    }

    for (const c of incomingCustomers) {
      if (!c || typeof c.id !== 'string' || !c.id.trim()) continue;
      if (deletedCustSet.has(c.id)) continue;

      const existingRes = await client.query<{
        name: string;
        phone: string;
        portal_code: string;
        ledger_json: string;
      }>(
        `SELECT name, phone, portal_code, ledger_json
         FROM customers WHERE store_id = $1 AND customer_id = $2 LIMIT 1`,
        [storeId, c.id]
      );

      let existingLedger: LedgerEntry[] = [];
      if (existingRes.rows[0]?.ledger_json) {
        try {
          const parsed = JSON.parse(existingRes.rows[0].ledger_json);
          if (Array.isArray(parsed)) existingLedger = parsed;
        } catch {
          existingLedger = [];
        }
      }

      const merged = buildMergedCustomerRecord({
        existing: existingRes.rows[0]
          ? {
              name: existingRes.rows[0].name,
              phone: existingRes.rows[0].phone,
              portalCode: existingRes.rows[0].portal_code,
              ledger: existingLedger,
            }
          : undefined,
        incoming: c,
      });

      await client.query(
        `INSERT INTO customers (store_id, customer_id, name, phone, portal_code, ledger_json, balance, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (store_id, customer_id) DO UPDATE SET
           name = EXCLUDED.name,
           phone = EXCLUDED.phone,
           portal_code = EXCLUDED.portal_code,
           ledger_json = EXCLUDED.ledger_json,
           balance = EXCLUDED.balance,
           updated_at = EXCLUDED.updated_at`,
        [
          storeId,
          c.id,
          merged.name,
          merged.phone,
          merged.portalCode,
          JSON.stringify(merged.ledger),
          Math.round(merged.balance),
          now,
        ]
      );

      const tokRes = await client.query<{ token: string }>(
        `SELECT token FROM customer_share_tokens
         WHERE store_id = $1 AND customer_id = $2 AND revoked_at IS NULL LIMIT 1`,
        [storeId, c.id]
      );
      if (!tokRes.rows[0]) {
        const token = crypto.randomBytes(18).toString('base64url');
        await client.query(
          `INSERT INTO customer_share_tokens (token, store_id, customer_id, created_at, expires_at, revoked_at)
           VALUES ($1, $2, $3, $4, NULL, NULL)`,
          [token, storeId, c.id, now]
        );
      }
    }
  }

  async createNewStoreAndSync(payload: SyncStorePayload): Promise<SyncStoreResult> {
    const storeId = `st_${crypto.randomBytes(12).toString('hex')}`;
    const syncSecret = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const safeProducts = Array.isArray(payload.products) ? payload.products : [];
    const safeBills = mergeBills([], Array.isArray(payload.bills) ? payload.bills : []);
    const safeLots = mergeStockLots(
      [],
      Array.isArray(payload.stockLots) ? payload.stockLots : [],
      new Set()
    );
    const safePeriods = mergeProfitPeriods(
      [],
      Array.isArray(payload.profitPeriods) ? payload.profitPeriods : []
    );
    const safePosSort: PosSortMode = normalizePosSortMode(payload.posSortMode);
    const safeCustomOrder: CustomProductOrder = normalizeCustomProductOrder(payload.customProductOrder);

    return this.withTx(async (client) => {
      await client.query(
        `INSERT INTO stores (store_id, sync_secret_hash, shop_name, sharing_preference, custom_share_template, state_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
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
          now,
        ]
      );

      await this.upsertCustomersTx(client, storeId, payload.customers || [], now, false);
      const activeTokens = await this.getActiveTokensMap(client, storeId);

      if (payload.idempotencyKey) {
        await client.query(
          `INSERT INTO sync_operations (store_id, idempotency_key, response_json, created_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (store_id, idempotency_key) DO NOTHING`,
          [storeId, payload.idempotencyKey, JSON.stringify({ storeId, lastSync: now }), now]
        );
      }

      return { storeId, syncSecret, lastSync: now, activeTokens };
    });
  }

  async syncExistingStore(storeId: string, payload: SyncStorePayload): Promise<SyncStoreResult> {
    const now = new Date().toISOString();
    const idemKey = String(payload.idempotencyKey || '').trim();

    if (idemKey) {
      const prior = await this.pool.query<{ created_at: string }>(
        `SELECT created_at FROM sync_operations
         WHERE store_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [storeId, idemKey]
      );
      if (prior.rows[0]) {
        return {
          storeId,
          lastSync: prior.rows[0].created_at,
          activeTokens: await this.getActiveTokensMap(this.pool, storeId),
          deduplicated: true,
        };
      }
    }

    return this.withTx(async (client) => {
      const existingRes = await client.query<{
        shop_name: string;
        sharing_preference: string;
        custom_share_template: string;
        state_json: string;
      }>(
        `SELECT shop_name, sharing_preference, custom_share_template, state_json
         FROM stores WHERE store_id = $1 FOR UPDATE`,
        [storeId]
      );
      const existingStore = existingRes.rows[0];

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
          if (Array.isArray(parsedState?.profitPeriods)) {
            serverPeriods = parsedState.profitPeriods;
          }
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
      for (const pid of incomingDeletedIds) {
        await client.query(
          `INSERT INTO deleted_products (store_id, product_id, deleted_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (store_id, product_id) DO NOTHING`,
          [storeId, pid, now]
        );
      }

      const delProdRes = await client.query<{ product_id: string }>(
        'SELECT product_id FROM deleted_products WHERE store_id = $1',
        [storeId]
      );
      const deletedProdSet = new Set(delProdRes.rows.map((r) => r.product_id));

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

      await client.query(
        `UPDATE stores
         SET shop_name = $1, sharing_preference = $2, custom_share_template = $3, state_json = $4, updated_at = $5
         WHERE store_id = $6`,
        [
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
          storeId,
        ]
      );

      await this.upsertCustomersTx(client, storeId, payload.customers || [], now, true);

      if (idemKey) {
        await client.query(
          `INSERT INTO sync_operations (store_id, idempotency_key, response_json, created_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (store_id, idempotency_key) DO UPDATE SET
             response_json = EXCLUDED.response_json,
             created_at = EXCLUDED.created_at`,
          [storeId, idemKey, JSON.stringify({ storeId, lastSync: now }), now]
        );
      }

      return {
        storeId,
        lastSync: now,
        activeTokens: await this.getActiveTokensMap(client, storeId),
      };
    });
  }

  async deleteProductTx(storeId: string, productId: string): Promise<boolean> {
    const now = new Date().toISOString();
    return this.withTx(async (client) => {
      await client.query(
        `INSERT INTO deleted_products (store_id, product_id, deleted_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (store_id, product_id) DO UPDATE SET deleted_at = EXCLUDED.deleted_at`,
        [storeId, productId, now]
      );

      const res = await client.query<{ state_json: string }>(
        'SELECT state_json FROM stores WHERE store_id = $1 FOR UPDATE',
        [storeId]
      );
      if (res.rows[0]?.state_json) {
        try {
          const parsed = JSON.parse(res.rows[0].state_json);
          const nextProducts = Array.isArray(parsed?.products)
            ? parsed.products.filter((p: Product) => p?.id !== productId)
            : [];
          const nextLots = Array.isArray(parsed?.stockLots)
            ? parsed.stockLots.filter((l: StockLot) => l?.productId !== productId)
            : [];
          await client.query(
            'UPDATE stores SET state_json = $1, updated_at = $2 WHERE store_id = $3',
            [
              JSON.stringify({ ...parsed, products: nextProducts, stockLots: nextLots }),
              now,
              storeId,
            ]
          );
        } catch {
          // ignore malformed json
        }
      }
      return true;
    });
  }

  async getOrCreateCustomerShareToken(
    storeId: string,
    customerId: string,
    regenerate = false
  ): Promise<ShareTokenResult | null> {
    const now = new Date().toISOString();
    return this.withTx(async (client) => {
      const custRes = await client.query<{ customer_id: string }>(
        'SELECT customer_id FROM customers WHERE store_id = $1 AND customer_id = $2 LIMIT 1',
        [storeId, customerId]
      );
      if (!custRes.rows[0]) return null;

      if (!regenerate) {
        const existing = await client.query<{
          token: string;
          created_at: string;
          expires_at: string | null;
        }>(
          `SELECT token, created_at, expires_at FROM customer_share_tokens
           WHERE store_id = $1 AND customer_id = $2 AND revoked_at IS NULL
           ORDER BY created_at DESC LIMIT 1`,
          [storeId, customerId]
        );
        if (existing.rows[0]) {
          return {
            token: existing.rows[0].token,
            createdAt: existing.rows[0].created_at,
            expiresAt: existing.rows[0].expires_at,
            permanent: true,
          };
        }
      }

      await client.query(
        `UPDATE customer_share_tokens SET revoked_at = $1
         WHERE store_id = $2 AND customer_id = $3 AND revoked_at IS NULL`,
        [now, storeId, customerId]
      );

      const token = crypto.randomBytes(18).toString('base64url');
      await client.query(
        `INSERT INTO customer_share_tokens (token, store_id, customer_id, created_at, expires_at, revoked_at)
         VALUES ($1, $2, $3, $4, NULL, NULL)`,
        [token, storeId, customerId, now]
      );
      return { token, createdAt: now, expiresAt: null, permanent: true };
    });
  }

  async revokeCustomerShareTokens(storeId: string, customerId: string): Promise<number> {
    const now = new Date().toISOString();
    const res = await this.pool.query(
      `UPDATE customer_share_tokens SET revoked_at = $1
       WHERE store_id = $2 AND customer_id = $3 AND revoked_at IS NULL`,
      [now, storeId, customerId]
    );
    return res.rowCount || 0;
  }

  async clearCustomerKhataTx(storeId: string, customerId: string): Promise<boolean> {
    const now = new Date().toISOString();
    return this.withTx(async (client) => {
      const res = await client.query(
        `UPDATE customers SET ledger_json = '[]', balance = 0, updated_at = $1
         WHERE store_id = $2 AND customer_id = $3`,
        [now, storeId, customerId]
      );
      if (!res.rowCount) return false;
      await client.query(
        'DELETE FROM ledger_attachments WHERE store_id = $1 AND customer_id = $2',
        [storeId, customerId]
      );
      return true;
    });
  }

  async deleteCustomerTx(storeId: string, customerId: string): Promise<boolean> {
    const now = new Date().toISOString();
    return this.withTx(async (client) => {
      await client.query(
        `INSERT INTO deleted_customers (store_id, customer_id, deleted_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (store_id, customer_id) DO UPDATE SET deleted_at = EXCLUDED.deleted_at`,
        [storeId, customerId, now]
      );
      await client.query(
        `UPDATE customer_share_tokens SET revoked_at = $1
         WHERE store_id = $2 AND customer_id = $3 AND revoked_at IS NULL`,
        [now, storeId, customerId]
      );
      await client.query(
        'DELETE FROM ledger_attachments WHERE store_id = $1 AND customer_id = $2',
        [storeId, customerId]
      );
      const del = await client.query(
        'DELETE FROM customers WHERE store_id = $1 AND customer_id = $2',
        [storeId, customerId]
      );
      return (del.rowCount || 0) > 0;
    });
  }

  private mapAttachmentRow(row: {
    attachment_id: string;
    customer_id: string;
    transaction_id: string;
    bill_id: string | null;
    attachment_type: string;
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
      type:
        row.attachment_type === 'AUTO_RECEIPT' ? 'AUTO_RECEIPT' : 'MANUAL_UDHAR_BILL',
      mimeType: row.mime_type,
      dataUrl: row.data_url,
      storageBackend: row.storage_backend,
      objectKey: row.object_key,
      sha256: row.sha256,
      sizeBytes: Number(row.size_bytes || 0),
      width: Number(row.width || 0),
      height: Number(row.height || 0),
      createdAt: row.created_at,
      syncStatus: 'synced',
    };
  }

  async upsertAttachmentsForStoreTx(
    storeId: string,
    attachments: AttachmentRecord[]
  ): Promise<{ syncedIds: string[]; skippedIds: string[] }> {
    const syncedIds: string[] = [];
    const skippedIds: string[] = [];

    await this.withTx(async (client) => {
      for (const att of attachments) {
        const existingTx = await client.query<{
          attachment_id: string;
          attachment_type: 'AUTO_RECEIPT' | 'MANUAL_UDHAR_BILL';
        }>(
          `SELECT attachment_id, attachment_type FROM ledger_attachments
           WHERE store_id = $1 AND customer_id = $2 AND transaction_id = $3 LIMIT 1`,
          [storeId, att.customerId, att.transactionId]
        );
        if (existingTx.rows[0] && existingTx.rows[0].attachment_id !== att.id) {
          skippedIds.push(att.id);
          continue;
        }
        const existingId = await client.query<{
          attachment_id: string;
          attachment_type: 'AUTO_RECEIPT' | 'MANUAL_UDHAR_BILL';
        }>(
          `SELECT attachment_id, attachment_type FROM ledger_attachments
           WHERE store_id = $1 AND attachment_id = $2 LIMIT 1`,
          [storeId, att.id]
        );
        if (existingId.rows[0]) {
          if (existingId.rows[0].attachment_type === 'AUTO_RECEIPT' && att.type === 'AUTO_RECEIPT') {
            await client.query(
              `UPDATE ledger_attachments
               SET bill_id = $1, mime_type = $2, data_url = $3, storage_backend = $4,
                   object_key = $5, sha256 = $6, size_bytes = $7, width = $8, height = $9, created_at = $10
               WHERE store_id = $11 AND attachment_id = $12 AND attachment_type = 'AUTO_RECEIPT'`,
              [
                att.billId || null,
                att.mimeType,
                att.objectKey ? '' : att.dataUrl,
                att.storageBackend || 'gcs',
                att.objectKey || null,
                att.sha256 || null,
                att.sizeBytes || 0,
                att.width || 0,
                att.height || 0,
                att.createdAt || new Date().toISOString(),
                storeId,
                att.id,
              ]
            );
            syncedIds.push(att.id);
          } else {
            skippedIds.push(att.id);
          }
          continue;
        }

        await client.query(
          `INSERT INTO ledger_attachments (
             store_id, attachment_id, customer_id, transaction_id, bill_id,
             attachment_type, mime_type, data_url, storage_backend, object_key,
             sha256, size_bytes, width, height, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            storeId,
            att.id,
            att.customerId,
            att.transactionId,
            att.billId || null,
            att.type,
            att.mimeType,
            att.objectKey ? '' : att.dataUrl,
            att.storageBackend || 'gcs',
            att.objectKey || null,
            att.sha256 || null,
            att.sizeBytes || 0,
            att.width || 0,
            att.height || 0,
            att.createdAt || new Date().toISOString(),
          ]
        );
        syncedIds.push(att.id);
      }
    });

    return { syncedIds, skippedIds };
  }

  async getStoreAttachmentById(
    storeId: string,
    attachmentId: string
  ): Promise<AttachmentRecord | null> {
    const res = await this.pool.query<Parameters<PostgresDatabaseProvider['mapAttachmentRow']>[0]>(
      `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
              mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
              width, height, created_at
       FROM ledger_attachments
       WHERE store_id = $1 AND attachment_id = $2 LIMIT 1`,
      [storeId, attachmentId]
    );
    return res.rows[0] ? this.mapAttachmentRow(res.rows[0]) : null;
  }

  async listStoreAttachmentsForCustomer(
    storeId: string,
    customerId: string
  ): Promise<AttachmentRecord[]> {
    const res = await this.pool.query<Parameters<PostgresDatabaseProvider['mapAttachmentRow']>[0]>(
      `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
              mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
              width, height, created_at
       FROM ledger_attachments
       WHERE store_id = $1 AND customer_id = $2
       ORDER BY created_at DESC`,
      [storeId, customerId]
    );
    return res.rows.map((r) => this.mapAttachmentRow(r));
  }

  async listAllStoreAttachments(storeId: string): Promise<AttachmentRecord[]> {
    const res = await this.pool.query<Parameters<PostgresDatabaseProvider['mapAttachmentRow']>[0]>(
      `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
              mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
              width, height, created_at
       FROM ledger_attachments
       WHERE store_id = $1
       ORDER BY created_at DESC`,
      [storeId]
    );
    return res.rows.map((r) => this.mapAttachmentRow(r));
  }

  async getFullStoreRestore(
    storeId: string,
    baseUrl?: string
  ): Promise<FullStoreRestorePayload | null> {
    return this.getFullStoreRestoreWithQuery(this.pool, storeId, baseUrl);
  }

  private async getFullStoreRestoreWithQuery(
    client: Pick<PoolClient, 'query'>,
    storeId: string,
    baseUrl?: string
  ): Promise<FullStoreRestorePayload | null> {
    const storeRes = await client.query<{
      store_id: string;
      shop_name: string;
      sharing_preference: string;
      custom_share_template: string;
      state_json: string;
      updated_at: string;
    }>(
      `SELECT store_id, shop_name, sharing_preference, custom_share_template, state_json, updated_at
       FROM stores WHERE store_id = $1 LIMIT 1`,
      [storeId]
    );
    const storeRow = storeRes.rows[0];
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

    const delProdRes = await client.query<{ product_id: string }>(
      'SELECT product_id FROM deleted_products WHERE store_id = $1',
      [storeId]
    );
    const deletedProdSet = new Set(delProdRes.rows.map((r) => r.product_id));
    products = products.filter((p) => p && typeof p.id === 'string' && !deletedProdSet.has(p.id));
    stockLots = stockLots.filter(
      (l) => l && typeof l.productId === 'string' && !deletedProdSet.has(l.productId)
    );

    const activeTokens = await this.getActiveTokensMap(client, storeId);
    const custRes = await client.query<{
      customer_id: string;
      name: string;
      phone: string;
      portal_code: string;
      ledger_json: string;
    }>(
      `SELECT customer_id, name, phone, portal_code, ledger_json
       FROM customers WHERE store_id = $1 ORDER BY updated_at DESC`,
      [storeId]
    );

    const customers: Customer[] = custRes.rows.map((row) => {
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

    const accRes = await client.query<{
      account_id: string;
      phone_e164: string;
      owner_name: string;
      created_at: string;
    }>(
      `SELECT account_id, phone_e164, owner_name, created_at
       FROM owner_accounts WHERE store_id = $1 LIMIT 1`,
      [storeId]
    );
    const accRow = accRes.rows[0];

    const attRes = await client.query<Parameters<PostgresDatabaseProvider['mapAttachmentRow']>[0]>(
      `SELECT attachment_id, customer_id, transaction_id, bill_id, attachment_type,
              mime_type, data_url, storage_backend, object_key, sha256, size_bytes,
              width, height, created_at
       FROM ledger_attachments WHERE store_id = $1 ORDER BY created_at DESC`,
      [storeId]
    );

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
      attachments: attRes.rows.map((r) => this.mapAttachmentRow(r)),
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
    const now = new Date().toISOString();
    const res = await this.pool.query<{
      store_id: string;
      customer_id: string;
      shop_name: string;
      store_updated_at: string;
      name: string;
      phone: string;
      portal_code: string;
      ledger_json: string;
      customer_updated_at: string;
    }>(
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
       WHERE t.token = $1
         AND t.revoked_at IS NULL
         AND (t.expires_at IS NULL OR t.expires_at > $2)
       LIMIT 1`,
      [token, now]
    );
    const row = res.rows[0];
    if (!row) return null;

    let ledger: LedgerEntry[] = [];
    try {
      const parsed = JSON.parse(row.ledger_json);
      if (Array.isArray(parsed)) ledger = mergeLedgerEntries([], parsed);
    } catch {
      ledger = [];
    }

    const attRes = await this.pool.query<{ attachment_id: string }>(
      'SELECT attachment_id FROM ledger_attachments WHERE store_id = $1 AND customer_id = $2',
      [row.store_id, row.customer_id]
    );

    return {
      storeId: row.store_id,
      customerId: row.customer_id,
      businessName: row.shop_name || '',
      customerName: row.name,
      customerPhone: row.phone,
      portalCode: row.portal_code,
      ledger,
      lastSynced: row.customer_updated_at || row.store_updated_at,
      availableAttachmentIds: attRes.rows.map((a) => a.attachment_id),
    };
  }

  async getPublicAttachmentByToken(
    token: string,
    attachmentId: string
  ): Promise<AttachmentRecord | null> {
    if (!token || !attachmentId || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
    const now = new Date().toISOString();
    const res = await this.pool.query<Parameters<PostgresDatabaseProvider['mapAttachmentRow']>[0]>(
      `SELECT a.attachment_id, a.customer_id, a.transaction_id, a.bill_id,
              a.attachment_type, a.mime_type, a.data_url, a.storage_backend,
              a.object_key, a.sha256, a.size_bytes, a.width, a.height, a.created_at
       FROM customer_share_tokens t
       INNER JOIN ledger_attachments a
         ON t.store_id = a.store_id AND t.customer_id = a.customer_id
       WHERE t.token = $1
         AND a.attachment_id = $2
         AND t.revoked_at IS NULL
         AND (t.expires_at IS NULL OR t.expires_at > $3)
       LIMIT 1`,
      [token, attachmentId, now]
    );
    return res.rows[0] ? this.mapAttachmentRow(res.rows[0]) : null;
  }

  async createOtpChallenge(
    phoneRaw: string,
    purpose: OtpPurpose
  ): Promise<OtpChallengeCreateResult> {
    const phoneE164 = normalizePhoneE164(phoneRaw);
    if (!phoneE164) {
      throw new AuthFlowError(
        400,
        'Enter a valid phone number with country code or 03XX mobile number'
      );
    }

    const windowStartIso = new Date(Date.now() - OTP_RATE_WINDOW_MS).toISOString();
    const countRes = await this.pool.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM otp_challenges
       WHERE phone_e164 = $1 AND created_at > $2`,
      [phoneE164, windowStartIso]
    );
    const recentCount = Number.parseInt(countRes.rows[0]?.cnt || '0', 10);
    if (recentCount >= OTP_RATE_MAX_PER_WINDOW) {
      throw new AuthFlowError(
        429,
        'Too many OTP requests for this number. Please wait 10 minutes.'
      );
    }

    if (purpose === 'register') {
      const existingAcc = await this.pool.query<{ account_id: string }>(
        'SELECT account_id FROM owner_accounts WHERE phone_e164 = $1 LIMIT 1',
        [phoneE164]
      );
      if (existingAcc.rows[0]) {
        throw new AuthFlowError(
          409,
          'This phone number already owns a KhataPOS account. Sign in instead.'
        );
      }
    } else if (purpose === 'login' || purpose === 'recover') {
      const existingAcc = await this.pool.query<{ account_id: string }>(
        'SELECT account_id FROM owner_accounts WHERE phone_e164 = $1 LIMIT 1',
        [phoneE164]
      );
      if (!existingAcc.rows[0]) {
        throw new AuthFlowError(
          404,
          'No KhataPOS cloud account found for this phone number.'
        );
      }
    }

    const challengeId = `otp_${crypto.randomBytes(12).toString('hex')}`;
    const otp = String(crypto.randomInt(100000, 1000000));
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

    await this.pool.query(
      `INSERT INTO otp_challenges (challenge_id, phone_e164, purpose, otp_hash, attempts, expires_at, consumed_at, created_at)
       VALUES ($1, $2, $3, $4, 0, $5, NULL, $6)`,
      [challengeId, phoneE164, purpose, hashScryptValue(otp), expiresAt, nowIso]
    );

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
    if (!phoneE164) throw new AuthFlowError(400, 'Invalid phone number');

    const cleanOtp = String(params.otp || '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      throw new AuthFlowError(400, 'Enter the 6-digit OTP code');
    }

    const chRes = await this.pool.query<{
      challenge_id: string;
      phone_e164: string;
      purpose: string;
      otp_hash: string;
      attempts: number;
      expires_at: string;
      consumed_at: string | null;
    }>('SELECT * FROM otp_challenges WHERE challenge_id = $1 LIMIT 1', [params.challengeId]);
    const ch = chRes.rows[0];
    if (!ch || ch.phone_e164 !== phoneE164 || ch.purpose !== params.purpose) {
      throw new AuthFlowError(400, 'Invalid or unknown OTP verification session');
    }
    if (ch.consumed_at) {
      throw new AuthFlowError(400, 'This OTP code has already been used. Request a new code.');
    }
    if (Date.parse(ch.expires_at) < Date.now()) {
      throw new AuthFlowError(400, 'OTP code expired. Request a new 6-digit code.');
    }
    if (ch.attempts >= OTP_MAX_ATTEMPTS) {
      throw new AuthFlowError(429, 'Maximum OTP verification attempts exceeded. Request a new code.');
    }

    if (!verifyScryptValue(cleanOtp, ch.otp_hash)) {
      await this.pool.query(
        'UPDATE otp_challenges SET attempts = attempts + 1 WHERE challenge_id = $1',
        [ch.challenge_id]
      );
      throw new AuthFlowError(401, 'Incorrect OTP code. Please check and try again.');
    }

    const nowIso = new Date().toISOString();
    const deviceName =
      String(params.deviceName || '').trim().slice(0, 80) || 'KhataPOS Device';
    const ownerName = String(params.ownerName || '').trim().slice(0, 80);

    return this.withTx(async (client) => {
      const consumeRes = await client.query(
        `UPDATE otp_challenges SET consumed_at = $1
         WHERE challenge_id = $2 AND consumed_at IS NULL`,
        [nowIso, ch.challenge_id]
      );
      if (!consumeRes.rowCount) {
        throw new AuthFlowError(400, 'OTP code already consumed');
      }

      if (params.purpose === 'register') {
        const dupAcc = await client.query<{ account_id: string }>(
          'SELECT account_id FROM owner_accounts WHERE phone_e164 = $1 LIMIT 1',
          [phoneE164]
        );
        if (dupAcc.rows[0]) {
          throw new AuthFlowError(
            409,
            'This phone number already owns a KhataPOS account. Sign in instead.'
          );
        }

        let storeId = '';
        if (
          params.existingStoreId &&
          params.existingSyncSecret &&
          (await this.verifyDeviceAuth(params.existingStoreId, params.existingSyncSecret)).ok
        ) {
          const linked = await client.query<{ account_id: string }>(
            'SELECT account_id FROM owner_accounts WHERE store_id = $1 LIMIT 1',
            [params.existingStoreId]
          );
          if (!linked.rows[0]) storeId = params.existingStoreId;
        }

        if (!storeId) {
          storeId = `st_${crypto.randomBytes(12).toString('hex')}`;
          const initialSecret = crypto.randomBytes(32).toString('hex');
          await client.query(
            `INSERT INTO stores (store_id, sync_secret_hash, shop_name, sharing_preference, custom_share_template, state_json, updated_at)
             VALUES ($1, $2, '', 'whatsapp', '', $3, $4)`,
            [
              storeId,
              hashSecret(initialSecret),
              JSON.stringify({ products: [], bills: [], stockLots: [], profitPeriods: [] }),
              nowIso,
            ]
          );
        }

        const accountId = `acc_${crypto.randomBytes(10).toString('hex')}`;
        const recoveryKey = generateRecoveryKeyPlain();
        await client.query(
          `INSERT INTO owner_accounts (account_id, phone_e164, store_id, owner_name, recovery_key_hash, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            accountId,
            phoneE164,
            storeId,
            ownerName,
            hashScryptValue(normalizeRecoveryKeyInput(recoveryKey)),
            nowIso,
            nowIso,
          ]
        );

        const deviceId = `dev_${crypto.randomBytes(8).toString('hex')}`;
        const deviceSecret = crypto.randomBytes(32).toString('hex');
        await client.query(
          `INSERT INTO owner_devices (device_id, account_id, store_id, device_name, secret_hash, created_at, last_seen_at, revoked_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)`,
          [deviceId, accountId, storeId, deviceName, hashSecret(deviceSecret), nowIso, nowIso]
        );

        await client.query(
          `INSERT INTO audit_logs (store_id, actor_type, action, detail, created_at)
           VALUES ($1, 'owner', 'ACCOUNT_REGISTERED', $2, $3)`,
          [storeId, `Phone ${phoneE164} (${deviceName})`, nowIso]
        );

        const restore = (await this.getFullStoreRestoreWithQuery(
          client,
          storeId,
          params.baseUrl
        ))!;
        return {
          storeId,
          syncSecret: deviceSecret,
          deviceId,
          deviceName,
          account: {
            accountId,
            phone: phoneE164,
            ownerName,
            deviceId,
            deviceName,
            linkedAt: nowIso,
          },
          recoveryKey,
          restore,
        };
      }

      const accRes = await client.query<{
        account_id: string;
        phone_e164: string;
        store_id: string;
        owner_name: string;
        created_at: string;
      }>(
        `SELECT account_id, phone_e164, store_id, owner_name, created_at
         FROM owner_accounts WHERE phone_e164 = $1 LIMIT 1`,
        [phoneE164]
      );
      const acc = accRes.rows[0];
      if (!acc) {
        throw new AuthFlowError(404, 'Account not found for this phone number');
      }

      const deviceId = `dev_${crypto.randomBytes(8).toString('hex')}`;
      const deviceSecret = crypto.randomBytes(32).toString('hex');
      await client.query(
        `INSERT INTO owner_devices (device_id, account_id, store_id, device_name, secret_hash, created_at, last_seen_at, revoked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)`,
        [deviceId, acc.account_id, acc.store_id, deviceName, hashSecret(deviceSecret), nowIso, nowIso]
      );

      await client.query(
        `INSERT INTO audit_logs (store_id, actor_type, action, detail, created_at)
         VALUES ($1, 'owner', 'DEVICE_SIGNED_IN_OTP', $2, $3)`,
        [acc.store_id, `Device ${deviceName}`, nowIso]
      );

      const restore = (await this.getFullStoreRestoreWithQuery(
        client,
        acc.store_id,
        params.baseUrl
      ))!;
      return {
        storeId: acc.store_id,
        syncSecret: deviceSecret,
        deviceId,
        deviceName,
        account: {
          accountId: acc.account_id,
          phone: acc.phone_e164,
          ownerName: acc.owner_name || '',
          deviceId,
          deviceName,
          linkedAt: acc.created_at,
        },
        restore,
      };
    });
  }

  async recoverAccountWithRecoveryKey(params: {
    phoneRaw: string;
    recoveryKey: string;
    deviceName?: string;
    baseUrl?: string;
  }): Promise<AuthCompleteResult> {
    const phoneE164 = normalizePhoneE164(params.phoneRaw);
    if (!phoneE164) throw new AuthFlowError(400, 'Enter a valid registered phone number');

    const normalizedKey = normalizeRecoveryKeyInput(params.recoveryKey);
    if (normalizedKey.length < 10) {
      throw new AuthFlowError(400, 'Enter your complete backup Recovery Key');
    }

    const accRes = await this.pool.query<{
      account_id: string;
      phone_e164: string;
      store_id: string;
      owner_name: string;
      recovery_key_hash: string;
      created_at: string;
    }>('SELECT * FROM owner_accounts WHERE phone_e164 = $1 LIMIT 1', [phoneE164]);
    const acc = accRes.rows[0];
    if (!acc || !verifyScryptValue(normalizedKey, acc.recovery_key_hash)) {
      throw new AuthFlowError(401, 'Phone number or Recovery Key is incorrect');
    }

    const nowIso = new Date().toISOString();
    const deviceName =
      String(params.deviceName || '').trim().slice(0, 80) || 'Recovered Device';
    const deviceId = `dev_${crypto.randomBytes(8).toString('hex')}`;
    const deviceSecret = crypto.randomBytes(32).toString('hex');

    await this.pool.query(
      `INSERT INTO owner_devices (device_id, account_id, store_id, device_name, secret_hash, created_at, last_seen_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)`,
      [deviceId, acc.account_id, acc.store_id, deviceName, hashSecret(deviceSecret), nowIso, nowIso]
    );

    await this.recordAuditLog({
      storeId: acc.store_id,
      actorType: 'owner',
      action: 'ACCOUNT_RECOVERED_BY_KEY',
      detail: `Device ${deviceName}`,
    });

    const restore = (await this.getFullStoreRestore(acc.store_id, params.baseUrl))!;
    return {
      storeId: acc.store_id,
      syncSecret: deviceSecret,
      deviceId,
      deviceName,
      account: {
        accountId: acc.account_id,
        phone: acc.phone_e164,
        ownerName: acc.owner_name || '',
        deviceId,
        deviceName,
        linkedAt: acc.created_at,
      },
      restore,
    };
  }

  async listStoreDevices(
    storeId: string,
    currentDeviceId?: string
  ): Promise<OwnerDeviceInfo[]> {
    const res = await this.pool.query<{
      device_id: string;
      device_name: string;
      created_at: string;
      last_seen_at: string;
      revoked_at: string | null;
    }>(
      `SELECT device_id, device_name, created_at, last_seen_at, revoked_at
       FROM owner_devices WHERE store_id = $1 ORDER BY last_seen_at DESC`,
      [storeId]
    );
    return res.rows.map((r) => ({
      deviceId: r.device_id,
      deviceName: r.device_name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      revokedAt: r.revoked_at,
      current: Boolean(currentDeviceId && r.device_id === currentDeviceId),
    }));
  }

  async revokeStoreDevice(storeId: string, deviceId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE owner_devices SET revoked_at = $1
       WHERE store_id = $2 AND device_id = $3 AND revoked_at IS NULL`,
      [new Date().toISOString(), storeId, deviceId]
    );
    return (res.rowCount || 0) > 0;
  }

  async rotateAccountRecoveryKey(storeId: string): Promise<string | null> {
    const nextKey = generateRecoveryKeyPlain();
    const res = await this.pool.query(
      `UPDATE owner_accounts SET recovery_key_hash = $1, updated_at = $2
       WHERE store_id = $3`,
      [hashScryptValue(normalizeRecoveryKeyInput(nextKey)), new Date().toISOString(), storeId]
    );
    return (res.rowCount || 0) > 0 ? nextKey : null;
  }

  async deleteOwnerAccountAndStoreTx(storeId: string): Promise<boolean> {
    return this.withTx(async (client) => {
      const del = await client.query('DELETE FROM stores WHERE store_id = $1', [storeId]);
      return (del.rowCount || 0) > 0;
    });
  }

  async recordAuditLog(params: {
    storeId?: string | null;
    actorType: string;
    action: string;
    detail?: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_logs (store_id, actor_type, action, detail, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        params.storeId || null,
        params.actorType,
        params.action,
        params.detail || '',
        new Date().toISOString(),
      ]
    );
  }

  async createDatabaseSnapshot(reason: 'auto' | 'manual' = 'auto'): Promise<DatabaseBackupRecord> {
    const now = new Date().toISOString();
    return {
      fileName: `postgresql-${reason}-${now.replace(/[:.]/g, '-')}.json`,
      filePath: 'postgresql://managed-cloud-snapshot',
      sizeBytes: 0,
      createdAt: now,
    };
  }

  async listDatabaseSnapshots(): Promise<DatabaseBackupRecord[]> {
    return [];
  }

  async importStoreDump(dump: StoreMigrationDump): Promise<void> {
    await this.withTx(async (client) => {
      await client.query(
        `INSERT INTO stores (store_id, sync_secret_hash, shop_name, sharing_preference, custom_share_template, state_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (store_id) DO UPDATE SET
           shop_name = EXCLUDED.shop_name,
           sharing_preference = EXCLUDED.sharing_preference,
           custom_share_template = EXCLUDED.custom_share_template,
           state_json = EXCLUDED.state_json,
           updated_at = EXCLUDED.updated_at`,
        [
          dump.store.storeId,
          dump.store.syncSecretHash,
          dump.store.shopName,
          dump.store.sharingPreference,
          dump.store.customShareTemplate,
          JSON.stringify(dump.store.stateJson),
          dump.store.updatedAt,
        ]
      );

      if (dump.account) {
        await client.query(
          `INSERT INTO owner_accounts (account_id, phone_e164, store_id, owner_name, recovery_key_hash, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (store_id) DO NOTHING`,
          [
            dump.account.accountId,
            dump.account.phoneE164,
            dump.store.storeId,
            dump.account.ownerName,
            dump.account.recoveryKeyHash,
            dump.account.createdAt,
            dump.account.updatedAt,
          ]
        );
      }

      for (const d of dump.devices) {
        await client.query(
          `INSERT INTO owner_devices (device_id, account_id, store_id, device_name, secret_hash, created_at, last_seen_at, revoked_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (device_id) DO NOTHING`,
          [
            d.deviceId,
            d.accountId,
            dump.store.storeId,
            d.deviceName,
            d.secretHash,
            d.createdAt,
            d.lastSeenAt,
            d.revokedAt,
          ]
        );
      }

      for (const dp of dump.deletedProducts) {
        await client.query(
          `INSERT INTO deleted_products (store_id, product_id, deleted_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (store_id, product_id) DO NOTHING`,
          [dump.store.storeId, dp.productId, dp.deletedAt]
        );
      }

      for (const c of dump.customers) {
        await client.query(
          `INSERT INTO customers (store_id, customer_id, name, phone, portal_code, ledger_json, balance, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (store_id, customer_id) DO UPDATE SET
             name = EXCLUDED.name,
             phone = EXCLUDED.phone,
             portal_code = EXCLUDED.portal_code,
             ledger_json = EXCLUDED.ledger_json,
             balance = EXCLUDED.balance,
             updated_at = EXCLUDED.updated_at`,
          [
            dump.store.storeId,
            c.customerId,
            c.name,
            c.phone,
            c.portalCode,
            JSON.stringify(c.ledgerJson),
            Math.round(c.balance),
            c.updatedAt,
          ]
        );
      }

      for (const dc of dump.deletedCustomers) {
        await client.query(
          `INSERT INTO deleted_customers (store_id, customer_id, deleted_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (store_id, customer_id) DO NOTHING`,
          [dump.store.storeId, dc.customerId, dc.deletedAt]
        );
      }

      for (const tok of dump.shareTokens) {
        await client.query(
          `INSERT INTO customer_share_tokens (token, store_id, customer_id, created_at, expires_at, revoked_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (token) DO NOTHING`,
          [tok.token, dump.store.storeId, tok.customerId, tok.createdAt, tok.expiresAt, tok.revokedAt]
        );
      }

      for (const att of dump.attachments) {
        await client.query(
          `INSERT INTO ledger_attachments (
             store_id, attachment_id, customer_id, transaction_id, bill_id,
             attachment_type, mime_type, data_url, storage_backend, object_key,
             sha256, size_bytes, width, height, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           ON CONFLICT (store_id, attachment_id) DO NOTHING`,
          [
            dump.store.storeId,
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
            att.sizeBytes || 0,
            att.width || 0,
            att.height || 0,
            att.createdAt,
          ]
        );
      }
    });
  }
}
