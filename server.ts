import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import {
  assertStrictCloudReady,
  readServerConfig,
  type ServerConfig,
} from './server/config.ts';
import { createDatabaseProvider } from './server/db/index.ts';
import {
  AuthFlowError,
  type AttachmentRecord,
  type DatabaseProvider,
  type FullStoreRestorePayload,
  type OtpPurpose,
} from './server/db/types.ts';
import { ConfiguredSmsProvider, type SmsProvider } from './server/sms/provider.ts';
import { createStorageProvider } from './server/storage/index.ts';
import {
  parseDataUrlToBuffer,
  type AttachmentObjectStorageProvider,
} from './server/storage/types.ts';
import { renderRevokedPortalHtml, renderSharedLedgerHtml } from './server/portalHtml.ts';
import { computeLedgerAccounting } from './src/utils/ledgerAccounting.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Lightweight sliding-window rate limiter to protect API, auth & portal endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(req: express.Request, scope: string, maxPerMin = 120): boolean {
  const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
  const key = `${scope}:${ip}`;
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= maxPerMin) {
    return false;
  }
  bucket.count += 1;
  return true;
}

export function isExternallyReachableUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function resolvePublicBaseUrl(req: express.Request, configuredPublicAppUrl = ''): string {
  const forwardedHost = String(req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim();
  const forwardedProto = String(req.get('x-forwarded-proto') || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const isLocalHost =
    forwardedHost.startsWith('localhost') || forwardedHost.startsWith('127.0.0.1');

  if (forwardedHost && !isLocalHost) {
    return `https://${forwardedHost}`.replace(/\/+$/, '');
  }
  const envUrl = String(configuredPublicAppUrl || process.env.APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (envUrl && !/^MY_[A-Z0-9_]+$/i.test(envUrl)) return envUrl;
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`.replace(/\/+$/, '');
  }
  return `http://localhost:${PORT}`;
}

function extractStoreAuth(req: express.Request): { storeId: string; syncSecret: string } {
  const storeId = String(req.get('x-store-id') || '').trim();
  const authHeader = String(req.get('authorization') || '').trim();
  const syncSecret = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  return { storeId, syncSecret };
}

function isAllowedCorsOrigin(
  origin: string,
  req: express.Request,
  configuredPublicAppUrl = ''
): boolean {
  if (!origin) return false;
  if (
    origin === 'https://localhost' ||
    origin === 'capacitor://localhost' ||
    origin === 'http://localhost' ||
    origin.startsWith('http://localhost:') ||
    origin.startsWith('http://127.0.0.1:')
  ) {
    return true;
  }
  const baseUrl = resolvePublicBaseUrl(req, configuredPublicAppUrl);
  if (origin === baseUrl) return true;
  const envUrl = String(configuredPublicAppUrl || process.env.APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (envUrl && origin === envUrl) return true;
  return false;
}

function isValidSyncBody(body: unknown): body is {
  shopName?: string;
  sharingPreference?: 'whatsapp' | 'sms';
  customShareTemplate?: string;
  posSortMode?: 'best_selling' | 'alphabetical' | 'custom';
  customProductOrder?: { loose?: unknown; packed?: unknown };
  products?: unknown[];
  deletedProductIds?: unknown[];
  stockLots?: unknown[];
  profitPeriods?: unknown[];
  activeProfitPeriodId?: string;
  bills?: unknown[];
  customers: unknown[];
  idempotencyKey?: string;
} {
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.customers) || b.customers.length > 5000) return false;
  if (b.products !== undefined && (!Array.isArray(b.products) || b.products.length > 5000)) {
    return false;
  }
  if (
    b.deletedProductIds !== undefined &&
    (!Array.isArray(b.deletedProductIds) || b.deletedProductIds.length > 5000)
  ) {
    return false;
  }
  if (b.stockLots !== undefined && (!Array.isArray(b.stockLots) || b.stockLots.length > 25000)) {
    return false;
  }
  if (
    b.profitPeriods !== undefined &&
    (!Array.isArray(b.profitPeriods) || b.profitPeriods.length > 2000)
  ) {
    return false;
  }
  if (b.bills !== undefined && (!Array.isArray(b.bills) || b.bills.length > 25000)) {
    return false;
  }
  return true;
}

function scheduleAutomaticSnapshots(dbProvider: DatabaseProvider): void {
  if (dbProvider.kind !== 'sqlite') return;
  void (async () => {
    try {
      const existing = await dbProvider.listDatabaseSnapshots();
      const latestTs = existing[0] ? Date.parse(existing[0].createdAt) : 0;
      if (!latestTs || Date.now() - latestTs > 12 * 60 * 60 * 1000) {
        await dbProvider.createDatabaseSnapshot('auto');
      }
    } catch {
      // Non-fatal initial snapshot check
    }
  })();

  const timer = setInterval(() => {
    void dbProvider.createDatabaseSnapshot('auto').catch(() => undefined);
  }, 12 * 60 * 60 * 1000);
  timer.unref();
}

export interface CreateServerAppOptions {
  config?: ServerConfig;
  dbProvider?: DatabaseProvider;
  storageProvider?: AttachmentObjectStorageProvider;
  smsProvider?: SmsProvider;
}

export interface RuntimeServerContext {
  app: express.Express;
  dbProvider: DatabaseProvider;
  storageProvider: AttachmentObjectStorageProvider;
  smsProvider: SmsProvider;
  config: ServerConfig;
}

export async function createConfiguredServerApp(
  options: CreateServerAppOptions = {}
): Promise<RuntimeServerContext> {
  const config = options.config || readServerConfig();
  assertStrictCloudReady(config);

  const dbProvider: DatabaseProvider = options.dbProvider
    ? options.dbProvider
    : await createDatabaseProvider(config);
  if (options.dbProvider) {
    await dbProvider.initAndMigrate();
  }

  const storageProvider: AttachmentObjectStorageProvider = options.storageProvider
    ? options.storageProvider
    : await createStorageProvider(config);
  if (options.storageProvider) {
    await storageProvider.validate();
  }

  const smsProvider: SmsProvider = options.smsProvider
    ? options.smsProvider
    : new ConfiguredSmsProvider(config);

  async function authenticateStoreRequest(
    req: express.Request
  ): Promise<{ ok: boolean; storeId: string; syncSecret: string; deviceId?: string }> {
    const { storeId, syncSecret } = extractStoreAuth(req);
    if (!storeId || !syncSecret) {
      return { ok: false, storeId, syncSecret };
    }
    const auth = await dbProvider.verifyDeviceAuth(storeId, syncSecret);
    return {
      ok: auth.ok,
      storeId,
      syncSecret,
      deviceId: auth.deviceId,
    };
  }

  async function hydrateAttachment(
    storeId: string,
    att: AttachmentRecord
  ): Promise<AttachmentRecord> {
    if (att.dataUrl) return att;
    if (!att.objectKey) return att;
    const retrieved = await storageProvider.getObject({
      storeId,
      customerId: att.customerId,
      attachmentId: att.id,
      objectKey: att.objectKey,
      mimeType: att.mimeType,
    });
    if (!retrieved) return att;
    return {
      ...att,
      dataUrl: `data:${retrieved.mimeType};base64,${retrieved.buffer.toString('base64')}`,
    };
  }

  async function hydrateRestorePayload(
    restore: FullStoreRestorePayload
  ): Promise<FullStoreRestorePayload> {
    const hydrated = await Promise.all(
      restore.attachments.map((att) => hydrateAttachment(restore.storeId, att))
    );
    return { ...restore, attachments: hydrated };
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/attachments/sync', express.json({ limit: '25mb' }));
  app.use(
    '/api/attachments/upload',
    express.raw({ type: ['image/*', 'application/octet-stream'], limit: '15mb' })
  );
  app.use(express.json({ limit: '10mb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (IS_PROD || config.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.path.startsWith('/api') || req.path.startsWith('/shared-ledger')) {
      res.setHeader('Referrer-Policy', 'no-referrer');
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    const origin = String(req.get('origin') || '');
    if (origin && isAllowedCorsOrigin(origin, req, config.publicAppUrl)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Store-Id, X-Idempotency-Key, X-Attachment-Id, X-Customer-Id, X-Transaction-Id, X-Attachment-Type, X-Bill-Id'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    if (!checkRateLimit(req, 'api', 240)) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and retry.' });
      return;
    }
    next();
  });

  app.get('/api/health', async (req, res) => {
    const dbHealth = await dbProvider.checkHealth();
    const snapshots = await dbProvider.listDatabaseSnapshots();
    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);
    const storageReadiness = storageProvider.getReadiness();
    const smsReadiness = smsProvider.getReadiness();
    res.status(dbHealth.ok ? 200 : 503).json({
      ok: dbHealth.ok,
      service: 'khatapos-server',
      mode: config.operatingMode,
      requestedMode: config.requestedMode,
      strictCloud: config.strictCloud,
      db: dbHealth.ok ? 'connected' : 'error',
      dbKind: dbProvider.kind,
      storageBackend: storageProvider.kind,
      storageState: storageReadiness.state,
      smsConfigured: smsProvider.isConfigured(),
      cloudConfigured: dbProvider.kind === 'postgresql' && storageProvider.kind === 'gcs',
      cloudBlockers: config.cloudBlockers,
      portalExternallyReachable: isExternallyReachableUrl(baseUrl),
      persistentDir: dbProvider.kind === 'sqlite' ? config.dataDir : undefined,
      snapshotCount: snapshots.length,
      readiness: {
        database: {
          backend: dbProvider.kind,
          state: dbHealth.ok ? 'ACTIVE' : 'ERROR',
          detail: dbHealth.detail || `${dbProvider.kind} ready`,
        },
        storage: storageReadiness,
        sms: smsReadiness,
      },
    });
  });

  app.get('/api/config', (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);
    res.json({
      publicAppUrl: baseUrl,
      mode: config.operatingMode,
      smsConfigured: smsProvider.isConfigured(),
      cloudConfigured: dbProvider.kind === 'postgresql' && storageProvider.kind === 'gcs',
      portalExternallyReachable: isExternallyReachableUrl(baseUrl),
    });
  });

  // Phone OTP request endpoint (requires configured Twilio or custom SMS webhook)
  app.post('/api/auth/request-otp', async (req, res) => {
    if (!checkRateLimit(req, 'auth-otp', 15)) {
      res.status(429).json({ error: 'Too many OTP requests. Please wait a minute.' });
      return;
    }

    if (!smsProvider.isConfigured()) {
      res.status(503).json({
        error:
          'SMS OTP service is not configured on this server. Set TWILIO_* or SMS_WEBHOOK_URL to enable Phone OTP.',
      });
      return;
    }

    const phone = String(req.body?.phone || '').trim();
    const rawPurpose = String(req.body?.purpose || 'login').trim();
    const purpose: OtpPurpose =
      rawPurpose === 'register' || rawPurpose === 'recover' ? rawPurpose : 'login';

    try {
      const created = await dbProvider.createOtpChallenge(phone, purpose);
      const sent = await smsProvider.sendOtp(created.phoneE164, created.otp, purpose);
      res.json({
        ok: true,
        challengeId: created.challengeId,
        phoneE164: created.phoneE164,
        expiresAt: created.expiresAt,
        delivery: sent.delivery,
      });
    } catch (err) {
      if (err instanceof AuthFlowError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('OTP request failed:', err instanceof Error ? err.message : String(err));
      res.status(502).json({ error: 'Failed to dispatch verification OTP via SMS' });
    }
  });

  // Phone OTP verification & multi-device store session creation
  app.post('/api/auth/verify-otp', async (req, res) => {
    if (!checkRateLimit(req, 'auth-verify', 30)) {
      res.status(429).json({ error: 'Too many verification attempts. Please wait a moment.' });
      return;
    }

    const phone = String(req.body?.phone || '').trim();
    const challengeId = String(req.body?.challengeId || '').trim();
    const otp = String(req.body?.otp || '').trim();
    const rawPurpose = String(req.body?.purpose || 'login').trim();
    const purpose: OtpPurpose =
      rawPurpose === 'register' || rawPurpose === 'recover' ? rawPurpose : 'login';
    const deviceName = typeof req.body?.deviceName === 'string' ? req.body.deviceName : undefined;
    const ownerName = typeof req.body?.ownerName === 'string' ? req.body.ownerName : undefined;
    const existingStoreId =
      typeof req.body?.existingStoreId === 'string' ? req.body.existingStoreId : undefined;
    const existingSyncSecret =
      typeof req.body?.existingSyncSecret === 'string' ? req.body.existingSyncSecret : undefined;
    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);

    try {
      const result = await dbProvider.verifyOtpChallengeAndAuthenticate({
        phoneRaw: phone,
        challengeId,
        otp,
        purpose,
        deviceName,
        ownerName,
        existingStoreId,
        existingSyncSecret,
        baseUrl,
      });
      const hydratedRestore = await hydrateRestorePayload(result.restore);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...result,
        restore: hydratedRestore,
      });
    } catch (err) {
      if (err instanceof AuthFlowError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'OTP verification failed' });
    }
  });

  // Account recovery using phone number + permanent Recovery Key
  app.post('/api/auth/recover', async (req, res) => {
    if (!checkRateLimit(req, 'auth-recover', 15)) {
      res.status(429).json({ error: 'Too many recovery attempts. Please wait a minute.' });
      return;
    }

    const phone = String(req.body?.phone || '').trim();
    const recoveryKey = String(req.body?.recoveryKey || '').trim();
    const deviceName = typeof req.body?.deviceName === 'string' ? req.body.deviceName : undefined;
    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);

    try {
      const result = await dbProvider.recoverAccountWithRecoveryKey({
        phoneRaw: phone,
        recoveryKey,
        deviceName,
        baseUrl,
      });
      const hydratedRestore = await hydrateRestorePayload(result.restore);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...result,
        restore: hydratedRestore,
      });
    } catch (err) {
      if (err instanceof AuthFlowError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Account recovery failed' });
    }
  });

  // List authorized owner devices linked to store
  app.get('/api/auth/devices', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    const devices = await dbProvider.listStoreDevices(auth.storeId, auth.deviceId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ devices });
  });

  // Revoke a linked owner device
  app.post('/api/auth/devices/:deviceId/revoke', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    const deviceId = String(req.params.deviceId || '').trim();
    if (!deviceId || deviceId.length > 128) {
      res.status(400).json({ error: 'Invalid device ID' });
      return;
    }
    const revoked = await dbProvider.revokeStoreDevice(auth.storeId, deviceId);
    if (!revoked) {
      res.status(404).json({ error: 'Device not found or already revoked' });
      return;
    }
    await dbProvider.recordAuditLog({
      storeId: auth.storeId,
      actorType: 'owner',
      action: 'DEVICE_REVOKED',
      detail: `Device ${deviceId}`,
    });
    res.json({ ok: true });
  });

  // Rotate account recovery key
  app.post('/api/auth/recovery-key/rotate', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    const recoveryKey = await dbProvider.rotateAccountRecoveryKey(auth.storeId);
    if (!recoveryKey) {
      res.status(404).json({ error: 'No registered owner account linked to this store' });
      return;
    }
    await dbProvider.recordAuditLog({
      storeId: auth.storeId,
      actorType: 'owner',
      action: 'RECOVERY_KEY_ROTATED',
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, recoveryKey });
  });

  // Delete cloud owner account, store records & stored attachment objects
  app.delete('/api/account', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    await storageProvider.deleteStorePrefix(auth.storeId);
    const deleted = await dbProvider.deleteOwnerAccountAndStoreTx(auth.storeId);
    if (!deleted) {
      res.status(404).json({ error: 'Store account not found' });
      return;
    }
    res.json({ ok: true });
  });

  // Store state restore from active database (SQLite or PostgreSQL)
  app.get('/api/store/restore', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);
    const rawRestore = await dbProvider.getFullStoreRestore(auth.storeId, baseUrl);
    if (!rawRestore) {
      res.status(404).json({ error: 'Store records not found' });
      return;
    }
    const restore = await hydrateRestorePayload(rawRestore);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ restore });
  });

  // Portable full store JSON export endpoint
  app.get('/api/backup/export', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);
    const rawRestore = await dbProvider.getFullStoreRestore(auth.storeId, baseUrl);
    if (!rawRestore) {
      res.status(404).json({ error: 'Store records not found' });
      return;
    }
    const restore = await hydrateRestorePayload(rawRestore);
    await dbProvider.recordAuditLog({
      storeId: auth.storeId,
      actorType: 'owner',
      action: 'STORE_BACKUP_EXPORTED',
    });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="khatapos-store-${auth.storeId}.json"`
    );
    res.json({ exportedAt: new Date().toISOString(), restore });
  });

  // Database snapshot backup trigger (authenticated)
  app.post('/api/backup/snapshot', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    try {
      const snapshot = await dbProvider.createDatabaseSnapshot('manual');
      await dbProvider.recordAuditLog({
        storeId: auth.storeId,
        actorType: 'owner',
        action: 'DATABASE_SNAPSHOT_CREATED',
        detail: snapshot.fileName,
      });
      res.json({
        ok: true,
        snapshot: {
          fileName: snapshot.fileName,
          sizeBytes: snapshot.sizeBytes,
          createdAt: snapshot.createdAt,
        },
        snapshots: await dbProvider.listDatabaseSnapshots(),
      });
    } catch {
      res.status(500).json({ error: 'Failed to create database snapshot' });
    }
  });

  // Sync store state to active database (idempotent & non-destructive merge)
  app.post('/api/sync', async (req, res) => {
    try {
      const body = req.body;
      if (!isValidSyncBody(body)) {
        res.status(400).json({ error: 'Invalid sync payload' });
        return;
      }

      const idempotencyKey = String(
        req.get('x-idempotency-key') || body.idempotencyKey || ''
      )
        .trim()
        .slice(0, 128);

      const { storeId, syncSecret } = extractStoreAuth(req);
      const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);

      const syncPayload = {
        shopName: body.shopName,
        sharingPreference: body.sharingPreference,
        customShareTemplate: body.customShareTemplate,
        posSortMode: body.posSortMode,
        customProductOrder: body.customProductOrder as never,
        products: body.products as never,
        deletedProductIds: body.deletedProductIds as never,
        stockLots: body.stockLots as never,
        profitPeriods: body.profitPeriods as never,
        activeProfitPeriodId:
          typeof body.activeProfitPeriodId === 'string' ? body.activeProfitPeriodId : undefined,
        bills: body.bills as never,
        customers: body.customers as never,
        idempotencyKey: idempotencyKey || undefined,
      };

      let result;
      if (storeId && syncSecret) {
        if (!(await dbProvider.verifyStoreSecret(storeId, syncSecret))) {
          res.status(401).json({ error: 'Invalid store credentials' });
          return;
        }
        result = await dbProvider.syncExistingStore(storeId, syncPayload);
      } else {
        result = await dbProvider.createNewStoreAndSync(syncPayload);
      }

      const shareUrls: Record<string, string> = {};
      for (const [custId, token] of Object.entries(result.activeTokens)) {
        shareUrls[custId] = `${baseUrl}/shared-ledger?token=${encodeURIComponent(token)}`;
      }

      res.json({
        storeId: result.storeId,
        syncSecret: result.syncSecret,
        lastSync: result.lastSync,
        activeTokens: result.activeTokens,
        shareUrls,
        publicAppUrl: baseUrl,
        portalExternallyReachable: isExternallyReachableUrl(baseUrl),
        deduplicated: Boolean(result.deduplicated),
      });
    } catch {
      console.error('Store sync failed');
      res.status(500).json({ error: 'Failed to synchronize store backup' });
    }
  });

  app.post('/api/products/:productId/delete', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }
    const productId = String(req.params.productId || '').trim();
    if (!productId || productId.length > 128) {
      res.status(400).json({ error: 'Invalid product ID' });
      return;
    }
    await dbProvider.deleteProductTx(auth.storeId, productId);
    res.json({ ok: true });
  });

  // Generate or retrieve permanent personal customer share link
  app.post('/api/customers/:customerId/share-link', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    const customerId = String(req.params.customerId || '').trim();
    if (!customerId || customerId.length > 128) {
      res.status(400).json({ error: 'Missing or invalid customer ID' });
      return;
    }

    const regenerate = Boolean(req.body?.regenerate);
    const created = await dbProvider.getOrCreateCustomerShareToken(
      auth.storeId,
      customerId,
      regenerate
    );
    if (!created) {
      res.status(404).json({ error: 'Customer not found in synced records. Save store first.' });
      return;
    }

    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);
    const shareUrl = `${baseUrl}/shared-ledger?token=${encodeURIComponent(created.token)}`;
    await dbProvider.recordAuditLog({
      storeId: auth.storeId,
      actorType: 'owner',
      action: regenerate ? 'SHARE_LINK_REGENERATED' : 'SHARE_LINK_CREATED',
      detail: `Customer ${customerId}`,
    });

    res.json({
      token: created.token,
      shareUrl,
      createdAt: created.createdAt,
      expiresAt: created.expiresAt,
      permanent: created.permanent,
      portalExternallyReachable: isExternallyReachableUrl(baseUrl),
    });
  });

  // Revoke active customer share links immediately
  app.post('/api/customers/:customerId/share-link/revoke', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    const customerId = String(req.params.customerId || '').trim();
    if (!customerId || customerId.length > 128) {
      res.status(400).json({ error: 'Missing or invalid customer ID' });
      return;
    }

    const revokedCount = await dbProvider.revokeCustomerShareTokens(auth.storeId, customerId);
    await dbProvider.recordAuditLog({
      storeId: auth.storeId,
      actorType: 'owner',
      action: 'SHARE_LINK_REVOKED',
      detail: `Customer ${customerId} (${revokedCount} tokens)`,
    });
    res.json({ ok: true, revokedCount });
  });

  // Atomic customer Khata clear
  app.post('/api/customers/:customerId/clear-khata', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    const customerId = String(req.params.customerId || '').trim();
    if (!customerId || customerId.length > 128) {
      res.status(400).json({ error: 'Missing or invalid customer ID' });
      return;
    }
    const ok = await dbProvider.clearCustomerKhataTx(auth.storeId, customerId);
    if (!ok) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    await storageProvider.deleteCustomerPrefix(auth.storeId, customerId);
    res.json({ ok: true });
  });

  // Atomic customer delete (cascades share tokens, attachments & records tombstone)
  app.delete('/api/customers/:customerId', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    const customerId = String(req.params.customerId || '').trim();
    if (!customerId || customerId.length > 128) {
      res.status(400).json({ error: 'Missing or invalid customer ID' });
      return;
    }
    const ok = await dbProvider.deleteCustomerTx(auth.storeId, customerId);
    if (!ok) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    await storageProvider.deleteCustomerPrefix(auth.storeId, customerId);
    await dbProvider.recordAuditLog({
      storeId: auth.storeId,
      actorType: 'owner',
      action: 'CUSTOMER_DELETED',
      detail: `Customer ${customerId}`,
    });
    res.json({ ok: true });
  });

  // Binary attachment upload endpoint (persists bytes to GCS or local filesystem + metadata to DB)
  app.post('/api/attachments/upload', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0 || req.body.length > 12 * 1024 * 1024) {
      res.status(400).json({ error: 'Invalid or oversized binary image payload' });
      return;
    }

    const id = String(req.get('x-attachment-id') || '').trim();
    const customerId = String(req.get('x-customer-id') || '').trim();
    const transactionId = String(req.get('x-transaction-id') || '').trim();
    const type = String(req.get('x-attachment-type') || '').trim();
    const billId = String(req.get('x-bill-id') || '').trim() || undefined;
    const rawMime = String(req.get('content-type') || 'image/jpeg')
      .split(';')[0]
      .trim()
      .toLowerCase();

    if (
      !id ||
      id.length > 128 ||
      !customerId ||
      customerId.length > 128 ||
      !transactionId ||
      transactionId.length > 128 ||
      (type !== 'AUTO_RECEIPT' && type !== 'MANUAL_UDHAR_BILL') ||
      !/^image\/(jpeg|jpg|png|webp)$/.test(rawMime)
    ) {
      res.status(400).json({ error: 'Invalid attachment metadata headers' });
      return;
    }

    try {
      const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
      const meta = await storageProvider.putObject({
        storeId: auth.storeId,
        customerId,
        attachmentId: id,
        transactionId,
        mimeType: normalizedMime,
        buffer: req.body,
      });

      const result = await dbProvider.upsertAttachmentsForStoreTx(auth.storeId, [
        {
          id,
          customerId,
          transactionId,
          billId,
          type,
          mimeType: meta.mimeType,
          dataUrl: '',
          storageBackend: meta.storageBackend,
          objectKey: meta.objectKey,
          sha256: meta.sha256,
          sizeBytes: meta.sizeBytes,
          width: 0,
          height: 0,
          createdAt: new Date().toISOString(),
          syncStatus: 'synced',
        },
      ]);

      res.json({ ok: true, syncedIds: result.syncedIds, skippedIds: result.skippedIds });
    } catch {
      res.status(500).json({ error: 'Failed to store uploaded attachment' });
    }
  });

  // Private authenticated sync for digital receipts & manual handwritten Udhar bill photos
  app.post('/api/attachments/sync', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    const rawList = req.body?.attachments;
    if (!Array.isArray(rawList) || rawList.length > 50) {
      res.status(400).json({ error: 'Invalid attachments sync batch' });
      return;
    }

    const cleaned: AttachmentRecord[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') {
        res.status(400).json({ error: 'Malformed attachment record' });
        return;
      }
      const id = String(item.id || '').trim();
      const customerId = String(item.customerId || '').trim();
      const transactionId = String(item.transactionId || '').trim();
      const type = item.type;
      const mimeType = String(item.mimeType || 'image/jpeg').trim();
      const dataUrl = String(item.dataUrl || '').trim();
      const parsed = parseDataUrlToBuffer(dataUrl, mimeType);

      if (
        !id ||
        id.length > 128 ||
        !customerId ||
        customerId.length > 128 ||
        !transactionId ||
        transactionId.length > 128 ||
        (type !== 'AUTO_RECEIPT' && type !== 'MANUAL_UDHAR_BILL') ||
        !parsed ||
        dataUrl.length > 12_000_000
      ) {
        res.status(400).json({ error: 'Invalid or oversized attachment payload' });
        return;
      }

      const stored = await storageProvider.putObject({
        storeId: auth.storeId,
        customerId,
        attachmentId: id,
        transactionId,
        mimeType: parsed.mimeType,
        buffer: parsed.buffer,
      });

      cleaned.push({
        id,
        customerId,
        transactionId,
        billId: typeof item.billId === 'string' ? item.billId.trim().slice(0, 64) : undefined,
        type,
        mimeType: stored.mimeType,
        dataUrl,
        storageBackend: stored.storageBackend,
        objectKey: stored.objectKey,
        sha256: stored.sha256,
        sizeBytes: stored.sizeBytes,
        width: Number.isFinite(Number(item.width)) ? Math.round(Number(item.width)) : 0,
        height: Number.isFinite(Number(item.height)) ? Math.round(Number(item.height)) : 0,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        syncStatus: 'synced',
      });
    }

    try {
      const result = await dbProvider.upsertAttachmentsForStoreTx(auth.storeId, cleaned);
      res.json({ ok: true, syncedIds: result.syncedIds, skippedIds: result.skippedIds });
    } catch {
      res.status(500).json({ error: 'Failed to store attachments' });
    }
  });

  // Private authenticated single-attachment download
  app.get('/api/attachments/:attachmentId', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    const attachmentId = String(req.params.attachmentId || '').trim();
    if (!attachmentId || attachmentId.length > 128) {
      res.status(400).json({ error: 'Invalid attachment ID' });
      return;
    }

    const rawAtt = await dbProvider.getStoreAttachmentById(auth.storeId, attachmentId);
    if (!rawAtt) {
      res.status(404).json({ error: 'Attachment not found' });
      return;
    }

    const attachment = await hydrateAttachment(auth.storeId, rawAtt);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ attachment });
  });

  // Private authenticated list of attachments for a specific store customer
  app.get('/api/customers/:customerId/attachments', async (req, res) => {
    const auth = await authenticateStoreRequest(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Unauthorized store request' });
      return;
    }

    const customerId = String(req.params.customerId || '').trim();
    if (!customerId || customerId.length > 128) {
      res.status(400).json({ error: 'Invalid customer ID' });
      return;
    }

    const rawList = await dbProvider.listStoreAttachmentsForCustomer(auth.storeId, customerId);
    const attachments = await Promise.all(
      rawList.map((att) => hydrateAttachment(auth.storeId, att))
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json({ attachments });
  });

  // Public JSON API for shared customer ledger (strictly single-customer read-only)
  app.get('/api/shared-ledger', async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const record = await dbProvider.getPublicLedgerByToken(token);
    if (!record) {
      res.status(404).json({ error: 'Ledger link is invalid or has been revoked.' });
      return;
    }

    const accounting = computeLedgerAccounting(record.ledger);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      businessName: record.businessName,
      customerName: record.customerName,
      customerPhone: record.customerPhone,
      portalCode: record.portalCode,
      lastSynced: record.lastSynced,
      accounting,
      availableAttachmentIds: record.availableAttachmentIds,
    });
  });

  // Strictly scoped attachment fetch for active customer portal token ONLY
  app.get('/api/shared-ledger/attachment', async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const attachmentId =
      typeof req.query.attachmentId === 'string' ? req.query.attachmentId.trim() : '';

    const ledgerRec = await dbProvider.getPublicLedgerByToken(token);
    const rawAtt = await dbProvider.getPublicAttachmentByToken(token, attachmentId);
    if (!ledgerRec || !rawAtt) {
      res.status(404).json({ error: 'Attachment unavailable or link revoked.' });
      return;
    }

    const attachment = await hydrateAttachment(ledgerRec.storeId, rawAtt);
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.raw === '1') {
      const parsed = parseDataUrlToBuffer(attachment.dataUrl, attachment.mimeType);
      const buf = parsed ? parsed.buffer : Buffer.alloc(0);
      res.setHeader('Content-Type', attachment.mimeType || 'image/jpeg');
      res.send(buf);
      return;
    }

    res.json({
      attachment: {
        id: attachment.id,
        transactionId: attachment.transactionId,
        type: attachment.type,
        mimeType: attachment.mimeType,
        dataUrl: attachment.dataUrl,
        width: attachment.width,
        height: attachment.height,
        createdAt: attachment.createdAt,
      },
    });
  });

  // Server-Rendered Customer Portal Page with full Open Graph WhatsApp link preview tags
  app.get('/shared-ledger', async (req, res) => {
    if (!checkRateLimit(req, 'portal', 180)) {
      res.status(429).send('Too many requests. Please try again shortly.');
      return;
    }

    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const baseUrl = resolvePublicBaseUrl(req, config.publicAppUrl);
    const record = await dbProvider.getPublicLedgerByToken(token);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (!record) {
      res.status(404).send(renderRevokedPortalHtml(baseUrl));
      return;
    }

    res.status(200).send(renderSharedLedgerHtml({ record, token, baseUrl }));
  });

  // Serve static public assets explicitly
  const publicDir = path.resolve(__dirname, 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
  }

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return {
    app,
    dbProvider,
    storageProvider,
    smsProvider,
    config,
  };
}

export async function createServerApp(
  options: CreateServerAppOptions = {}
): Promise<express.Express> {
  const ctx = await createConfiguredServerApp(options);
  return ctx.app;
}

async function startServer() {
  const ctx = await createConfiguredServerApp();
  scheduleAutomaticSnapshots(ctx.dbProvider);
  const listenPort = ctx.config.port || PORT;
  const httpServer = ctx.app.listen(listenPort, '0.0.0.0', () => {
    console.log(
      `KhataPOS server running on http://0.0.0.0:${listenPort} [mode=${ctx.config.operatingMode}, db=${ctx.dbProvider.kind}, storage=${ctx.storageProvider.kind}, sms=${ctx.smsProvider.isConfigured() ? 'enabled' : 'disabled'}]`
    );
  });

  const shutdown = () => {
    httpServer.close(() => {
      void ctx.dbProvider.close().finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.env.KHATAPOS_NO_LISTEN !== '1') {
  startServer().catch((err) => {
    console.error(
      'Failed to start KhataPOS server:',
      err instanceof Error ? err.message : String(err)
    );
    process.exit(1);
  });
}
