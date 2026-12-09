import path from 'node:path';

export type OperatingMode = 'auto' | 'local' | 'cloud';
export type DatabaseBackendKind = 'sqlite' | 'postgresql';
export type StorageBackendKind = 'local_fs' | 'gcs';
export type ProviderStatusState = 'ACTIVE' | 'CONFIGURED' | 'INACTIVE' | 'ERROR';

export interface ProviderReadiness {
  state: ProviderStatusState;
  backend: string;
  detail: string;
}

export interface LocalServerConfig {
  dataDir: string;
  publicAppUrl: string;
}

export interface ServerConfig {
  port: number;
  isProduction: boolean;
  requestedMode: OperatingMode;
  operatingMode: 'local' | 'cloud';
  strictCloud: boolean;
  dataDir: string;
  publicAppUrl: string;
  effectiveDbKind: DatabaseBackendKind;
  databaseUrl: string;
  pgPoolMax: number;
  pgSslMode: 'require' | 'disable' | 'no-verify';
  effectiveStorageKind: StorageBackendKind;
  gcsBucket: string;
  gcsPrefix: string;
  twilio: {
    accountSid: string;
    authToken: string;
    fromNumber: string;
  } | null;
  smsWebhook: {
    url: string;
    token: string;
  } | null;
  smsConfigured: boolean;
  cloudBlockers: string[];
}

export function isPlaceholderValue(val: string | undefined): boolean {
  const trimmed = String(val || '').trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return (
    /^MY_[A-Z0-9_]+$/i.test(trimmed) ||
    lower.includes('your-') ||
    lower.includes('your_') ||
    lower === 'changeme' ||
    lower === 'placeholder'
  );
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const raw = String(env.KHATAPOS_DATA_DIR || '').trim();
  if (raw && !isPlaceholderValue(raw)) {
    return path.resolve(raw);
  }
  return path.resolve(process.cwd(), '.data');
}

function parseBoolEnv(val: string | undefined, defaultVal = false): boolean {
  const clean = String(val || '').trim().toLowerCase();
  if (!clean) return defaultVal;
  return clean === '1' || clean === 'true' || clean === 'yes';
}

function parsePoolMax(val: string | undefined): number {
  const raw = String(val || '').trim();
  if (!raw || isPlaceholderValue(raw)) return 10;
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || num < 1) return 10;
  return Math.min(num, 50);
}

function isValidPostgresUrl(raw: string): boolean {
  if (isPlaceholderValue(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

function isValidHttpOrHttpsUrl(raw: string, allowLoopbackHttp: boolean): boolean {
  if (isPlaceholderValue(raw)) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return true;
    if (allowLoopbackHttp && parsed.protocol === 'http:') {
      const host = parsed.hostname.toLowerCase();
      return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    }
    return false;
  } catch {
    return false;
  }
}

export function readLocalServerConfig(
  env: NodeJS.ProcessEnv = process.env
): LocalServerConfig {
  const rawAppUrl = String(env.APP_URL || env.VITE_PUBLIC_APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const publicAppUrl =
    !rawAppUrl || isPlaceholderValue(rawAppUrl) ? '' : rawAppUrl;
  return {
    dataDir: resolveDataDir(env),
    publicAppUrl,
  };
}

export function readServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawPort = Number.parseInt(String(env.PORT || ''), 10);
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000;
  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';

  const rawMode = String(env.KHATAPOS_MODE || 'auto').trim().toLowerCase();
  const requestedMode: OperatingMode =
    rawMode === 'local' || rawMode === 'cloud' ? rawMode : 'auto';
  const strictCloud = parseBoolEnv(env.KHATAPOS_STRICT_CLOUD, false);
  const dataDir = resolveDataDir(env);

  const rawAppUrl = String(env.APP_URL || env.VITE_PUBLIC_APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const publicAppUrl =
    !rawAppUrl || isPlaceholderValue(rawAppUrl) ? '' : rawAppUrl;

  const rawDbUrl = String(env.DATABASE_URL || '').trim();
  const databaseUrl = isValidPostgresUrl(rawDbUrl) ? rawDbUrl : '';
  const pgPoolMax = parsePoolMax(env.PG_POOL_MAX);
  const rawSsl = String(env.PG_SSL || '').trim().toLowerCase();
  const pgSslMode: 'require' | 'disable' | 'no-verify' =
    rawSsl === 'disable'
      ? 'disable'
      : rawSsl === 'no-verify'
        ? 'no-verify'
        : 'require';

  const rawBucket = String(env.GCS_BUCKET || '').trim();
  const gcsBucket = !isPlaceholderValue(rawBucket) ? rawBucket : '';
  const rawPrefix = String(env.GCS_PREFIX || '').trim().replace(/^\/+|\/+$/g, '');
  const gcsPrefix =
    rawPrefix && !isPlaceholderValue(rawPrefix) ? rawPrefix : 'khatapos-attachments';

  const twSid = String(env.TWILIO_ACCOUNT_SID || '').trim();
  const twToken = String(env.TWILIO_AUTH_TOKEN || '').trim();
  const twFrom = String(env.TWILIO_FROM_NUMBER || '').trim();
  const twilio =
    !isPlaceholderValue(twSid) &&
    !isPlaceholderValue(twToken) &&
    !isPlaceholderValue(twFrom) &&
    /^AC[a-f0-9]{32}$/i.test(twSid) &&
    /^\+\d{7,15}$/.test(twFrom)
      ? { accountSid: twSid, authToken: twToken, fromNumber: twFrom }
      : null;

  const rawWebhookUrl = String(env.SMS_WEBHOOK_URL || '').trim();
  const rawWebhookToken = String(env.SMS_WEBHOOK_TOKEN || '').trim();
  const smsWebhook = isValidHttpOrHttpsUrl(rawWebhookUrl, true)
    ? {
        url: rawWebhookUrl,
        token: isPlaceholderValue(rawWebhookToken) ? '' : rawWebhookToken,
      }
    : null;

  const smsConfigured = Boolean(twilio || smsWebhook);

  const forceLocal = requestedMode === 'local';
  const effectiveDbKind: DatabaseBackendKind =
    !forceLocal && databaseUrl ? 'postgresql' : 'sqlite';
  const effectiveStorageKind: StorageBackendKind =
    !forceLocal && gcsBucket ? 'gcs' : 'local_fs';

  const operatingMode: 'local' | 'cloud' =
    !forceLocal &&
    (requestedMode === 'cloud' ||
      effectiveDbKind === 'postgresql' ||
      effectiveStorageKind === 'gcs')
      ? 'cloud'
      : 'local';

  const cloudBlockers: string[] = [];
  if (!forceLocal) {
    if (!databaseUrl) {
      cloudBlockers.push('DATABASE_URL is not configured for PostgreSQL');
    }
    if (!gcsBucket) {
      cloudBlockers.push('GCS_BUCKET is not configured for Google Cloud Storage');
    }
    if (!smsConfigured) {
      cloudBlockers.push('Neither Twilio nor SMS_WEBHOOK_URL is configured for SMS OTP');
    }
  }

  return {
    port,
    isProduction,
    requestedMode,
    operatingMode,
    strictCloud,
    dataDir,
    publicAppUrl,
    effectiveDbKind,
    databaseUrl,
    pgPoolMax,
    pgSslMode,
    effectiveStorageKind,
    gcsBucket,
    gcsPrefix,
    twilio,
    smsWebhook,
    smsConfigured,
    cloudBlockers,
  };
}

export function assertStrictCloudReady(config: ServerConfig): void {
  if (!config.strictCloud) return;
  if (config.requestedMode === 'local') {
    throw new Error('KHATAPOS_STRICT_CLOUD=true cannot be combined with KHATAPOS_MODE=local');
  }
  const missing: string[] = [];
  if (config.effectiveDbKind !== 'postgresql') {
    missing.push('DATABASE_URL (PostgreSQL)');
  }
  if (config.effectiveStorageKind !== 'gcs') {
    missing.push('GCS_BUCKET (Google Cloud Storage)');
  }
  if (missing.length > 0) {
    throw new Error(
      `KHATAPOS_STRICT_CLOUD=true requires cloud backends to be configured: ${missing.join(', ')}`
    );
  }
}
