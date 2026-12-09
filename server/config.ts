import path from 'node:path';

export interface LocalServerConfig {
  dataDir: string;
  publicAppUrl: string;
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const raw = String(env.KHATAPOS_DATA_DIR || '').trim();
  if (raw) {
    return path.resolve(raw);
  }
  return path.resolve(process.cwd(), '.data');
}

export function readLocalServerConfig(
  env: NodeJS.ProcessEnv = process.env
): LocalServerConfig {
  const rawAppUrl = String(env.APP_URL || '').trim().replace(/\/+$/, '');
  const publicAppUrl =
    !rawAppUrl || /^MY_[A-Z0-9_]+$/i.test(rawAppUrl) ? '' : rawAppUrl;
  return {
    dataDir: resolveDataDir(env),
    publicAppUrl,
  };
}
