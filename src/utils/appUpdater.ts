export const DEFAULT_GITHUB_UPDATE_REPO = 'majantaho-pixel/KhataPOS';

export interface GitHubReleaseAsset {
  id: number;
  name: string;
  browser_download_url: string;
  size: number;
  updated_at: string;
  content_type?: string;
  digest?: string | null;
}

export interface GitHubReleasePayload {
  id?: number;
  tag_name?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  html_url?: string;
  assets?: GitHubReleaseAsset[];
}

export interface OtaManifestFile {
  path: string;
  sha256: string;
  size: number;
}

export interface OtaManifest {
  schemaVersion: number;
  versionName: string;
  buildNumber: number;
  minNativeVersionCode: number;
  nativeCompatHash?: string;
  apkSha256?: string;
  bundleHash: string;
  publishedAt: string;
  totalBytes: number;
  rawBaseUrl: string;
  bundleAssetName?: string;
  files: OtaManifestFile[];
}

export interface OtaDeltaPlan {
  changedFiles: OtaManifestFile[];
  reusedFiles: OtaManifestFile[];
  downloadBytes: number;
  savedBytes: number;
  totalBytes: number;
}

export interface OtaApplyResult {
  applied: boolean;
  changedFilesCount: number;
  reusedFilesCount: number;
  totalFilesCount: number;
  downloadedBytes: number;
  savedBytes: number;
  versionName: string;
  buildNumber: number;
  bundleHash: string;
}

export interface InstalledAppInfo {
  isNativeAndroid: boolean;
  nativePluginAvailable: boolean;
  packageName: string;
  versionName: string;
  versionCode: number;
  lastUpdateTime: number;
  canRequestPackageInstalls: boolean;
  installedAssetId: number | null;
  signingCertSha256?: string | null;
  signingCertSha256Full?: string | null;
  nativeCompatHash?: string | null;
  otaSupported?: boolean;
  activeOtaVersionName?: string | null;
  activeOtaBuildNumber?: number | null;
  activeOtaBundleHash?: string | null;
}

export interface UpdateDownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  phase: 'downloading' | 'delta_downloading' | 'verifying' | 'applying';
  changedFilesCount?: number;
  reusedFilesCount?: number;
  totalFilesCount?: number;
  savedBytes?: number;
}

export interface UpdateInstallStatusEvent {
  status: 'pending_user_action' | 'success' | 'error';
  message: string;
  detail?: string;
}

export interface ParsedReleaseMetadata {
  semver: [number, number, number] | null;
  buildNumber: number | null;
  versionLabel: string;
  apkSha256: string | null;
}

export type UpdateKind = 'ota_delta' | 'native_apk' | 'pwa_sw' | 'none';

export interface UpdateCheckResult {
  repo: string;
  updateAvailable: boolean;
  updateKind: UpdateKind;
  reason: string;
  currentVersionLabel: string;
  latestVersionLabel: string;
  installedVersionCode?: number;
  latestVersionCode?: number | null;
  isInstalledNewer?: boolean;
  apkSha256?: string | null;
  publishedAt: string | null;
  releaseUrl: string;
  releaseNotes: string;
  apkAsset: GitHubReleaseAsset | null;
  bundleZipAsset: GitHubReleaseAsset | null;
  otaManifest: OtaManifest | null;
  installedInfo: InstalledAppInfo;
}

interface AppUpdaterNativePlugin {
  getInstalledAppInfo(): Promise<{
    packageName?: string;
    versionName?: string;
    versionCode?: number;
    lastUpdateTime?: number;
    canRequestPackageInstalls?: boolean;
    installedAssetId?: number | null;
    signingCertSha256?: string | null;
    signingCertSha256Full?: string | null;
    nativeCompatHash?: string | null;
    otaSupported?: boolean;
    activeOtaVersionName?: string | null;
    activeOtaBuildNumber?: number | null;
    activeOtaBundleHash?: string | null;
  }>;
  openInstallPermissionSettings(): Promise<{ granted?: boolean }>;
  applyOtaDeltaUpdate(opts: {
    versionName: string;
    buildNumber: number;
    minNativeVersionCode: number;
    bundleHash: string;
    rawBaseUrl: string;
    bundleZipUrl?: string;
    files: OtaManifestFile[];
  }): Promise<OtaApplyResult>;
  downloadAndInstallApk(opts: {
    url: string;
    fileName: string;
    expectedSize?: number;
    assetId?: number;
    releaseTag?: string;
    expectedVersionCode?: number;
    expectedSha256?: string;
  }): Promise<{
    started?: boolean;
    needsInstallPermission?: boolean;
    downloaded?: boolean;
    reusedCache?: boolean;
    archiveVersionCode?: number;
  }>;
  installCachedApk(opts?: {
    assetId?: number;
    expectedVersionCode?: number;
    expectedSha256?: string;
  }): Promise<{
    started?: boolean;
    needsInstallPermission?: boolean;
    downloaded?: boolean;
    reusedCache?: boolean;
    archiveVersionCode?: number;
  }>;
  cancelDownload(): Promise<{ cancelled?: boolean }>;
  addListener?: (
    eventName: 'downloadProgress' | 'installStatus',
    listenerFunc: (payload: unknown) => void
  ) => Promise<{ remove: () => Promise<void> | void }> | { remove: () => Promise<void> | void };
}

function getCapacitorState(): {
  isNativeAndroid: boolean;
  plugin: AppUpdaterNativePlugin | null;
} {
  if (typeof window === 'undefined') {
    return { isNativeAndroid: false, plugin: null };
  }
  const cap = (window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: { AppUpdater?: AppUpdaterNativePlugin };
    };
  }).Capacitor;
  const isNative = Boolean(cap?.isNativePlatform?.());
  const platform = cap?.getPlatform?.() || (isNative ? 'android' : 'web');
  return {
    isNativeAndroid: isNative && platform === 'android',
    plugin: isNative && platform === 'android' ? cap?.Plugins?.AppUpdater || null : null,
  };
}

export function resolveConfiguredUpdateRepo(): string {
  const envRepo =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_UPDATE_REPO === 'string'
      ? import.meta.env.VITE_UPDATE_REPO.trim()
      : '';
  if (/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(envRepo)) {
    return envRepo;
  }
  return DEFAULT_GITHUB_UPDATE_REPO;
}

export function parseSemverTuple(raw: string | null | undefined): [number, number, number] | null {
  if (!raw) return null;
  const match = /\bv?(\d+)\.(\d+)(?:\.(\d+))?\b/i.exec(String(raw));
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = match[3] ? Number.parseInt(match[3], 10) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return [major, minor, patch];
}

export function compareSemverTuples(
  a: [number, number, number],
  b: [number, number, number]
): -1 | 0 | 1 {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return 1;
    if (a[i] < b[i]) return -1;
  }
  return 0;
}

export function extractAssetSha256(asset: GitHubReleaseAsset | null | undefined): string | null {
  if (!asset || typeof asset.digest !== 'string') return null;
  const match = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest.trim());
  return match ? match[1].toLowerCase() : null;
}

export function parseReleaseVersionMetadata(
  release: Pick<GitHubReleasePayload, 'tag_name' | 'name' | 'body'>
): ParsedReleaseMetadata {
  const tag = String(release.tag_name || '').trim();
  const title = String(release.name || '').trim();
  const body = String(release.body || '').trim();

  const semver =
    parseSemverTuple(tag) ||
    parseSemverTuple(title) ||
    parseSemverTuple(body);

  let buildNumber: number | null = null;
  const buildMatch = /\b(?:build|versionCode)\s*[:#]?\s*`?(\d+)`?/i.exec(`${title}\n${body}`);
  if (buildMatch) {
    const parsedBuild = Number.parseInt(buildMatch[1], 10);
    if (Number.isFinite(parsedBuild) && parsedBuild > 0) {
      buildNumber = parsedBuild;
    }
  }

  let apkSha256: string | null = null;
  const shaMatch = /APK\s*SHA-?256\s*:\s*`?([a-f0-9]{64})`?/i.exec(body);
  if (shaMatch) {
    apkSha256 = shaMatch[1].toLowerCase();
  }

  const versionLabel = semver
    ? `v${semver[0]}.${semver[1]}.${semver[2]}`
    : buildNumber
      ? `Build #${buildNumber}`
      : tag || title || 'Latest Release';

  return {
    semver,
    buildNumber,
    versionLabel,
    apkSha256,
  };
}

export function pickApkReleaseAsset(
  assets: GitHubReleaseAsset[] | undefined | null
): GitHubReleaseAsset | null {
  const list = Array.isArray(assets) ? assets : [];
  const apks = list.filter(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      typeof a.browser_download_url === 'string' &&
      a.browser_download_url.startsWith('https://')
  );
  if (apks.length === 0) return null;
  const preferred = apks.find((a) => a.name.toLowerCase().includes('khatapos'));
  return preferred || apks[0];
}

export function pickBundleZipAsset(
  assets: GitHubReleaseAsset[] | undefined | null
): GitHubReleaseAsset | null {
  const list = Array.isArray(assets) ? assets : [];
  const zips = list.filter(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.zip') &&
      typeof a.browser_download_url === 'string' &&
      a.browser_download_url.startsWith('https://')
  );
  if (zips.length === 0) return null;
  const preferred = zips.find((a) => a.name.toLowerCase().includes('web-bundle'));
  return preferred || zips[0];
}

export function pickOtaManifestAsset(
  assets: GitHubReleaseAsset[] | undefined | null
): GitHubReleaseAsset | null {
  const list = Array.isArray(assets) ? assets : [];
  return (
    list.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase() === 'khatapos-ota-manifest.json' &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://')
    ) || null
  );
}

export function isValidOtaManifest(raw: unknown): raw is OtaManifest {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.bundleHash !== 'string' || !/^[a-f0-9]{16,}$/i.test(obj.bundleHash.trim())) {
    return false;
  }
  if (typeof obj.buildNumber !== 'number' || !Number.isFinite(obj.buildNumber) || obj.buildNumber <= 0) {
    return false;
  }
  if (typeof obj.rawBaseUrl !== 'string' || !obj.rawBaseUrl.trim().startsWith('https://')) {
    return false;
  }
  if (
    obj.nativeCompatHash !== undefined &&
    obj.nativeCompatHash !== null &&
    (typeof obj.nativeCompatHash !== 'string' || !/^[a-f0-9]{64}$/i.test(obj.nativeCompatHash.trim()))
  ) {
    return false;
  }
  if (!Array.isArray(obj.files) || obj.files.length === 0) {
    return false;
  }
  let hasIndex = false;
  for (const item of obj.files) {
    if (!item || typeof item !== 'object') return false;
    const f = item as Record<string, unknown>;
    if (
      typeof f.path !== 'string' ||
      !f.path.trim() ||
      f.path.includes('..') ||
      typeof f.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(f.sha256.trim()) ||
      typeof f.size !== 'number' ||
      !Number.isFinite(f.size) ||
      f.size < 0
    ) {
      return false;
    }
    if (f.path === 'index.html') {
      hasIndex = true;
    }
  }
  return hasIndex;
}

export function planOtaDeltaDiff(
  manifestFiles: OtaManifestFile[],
  localShaByPath: Record<string, string>
): OtaDeltaPlan {
  const changedFiles: OtaManifestFile[] = [];
  const reusedFiles: OtaManifestFile[] = [];
  let downloadBytes = 0;
  let savedBytes = 0;
  let totalBytes = 0;

  for (const file of manifestFiles) {
    const size = Number.isFinite(file.size) && file.size > 0 ? file.size : 0;
    totalBytes += size;
    const localSha = localShaByPath[file.path];
    if (localSha && localSha.toLowerCase() === file.sha256.toLowerCase()) {
      reusedFiles.push(file);
      savedBytes += size;
    } else {
      changedFiles.push(file);
      downloadBytes += size;
    }
  }

  return {
    changedFiles,
    reusedFiles,
    downloadBytes,
    savedBytes,
    totalBytes,
  };
}

export function evaluateUpdateStatus(params: {
  repo: string;
  installed: InstalledAppInfo;
  release?: GitHubReleasePayload | null;
  otaManifest?: OtaManifest | null;
  pwaHasWaitingUpdate?: boolean;
}): UpdateCheckResult {
  const { repo, installed, release = null, otaManifest = null, pwaHasWaitingUpdate = false } = params;
  const apkAsset = pickApkReleaseAsset(release?.assets);
  const bundleZipAsset = pickBundleZipAsset(release?.assets);
  const meta = release
    ? parseReleaseVersionMetadata(release)
    : {
        semver: otaManifest ? parseSemverTuple(otaManifest.versionName) : null,
        buildNumber: otaManifest ? otaManifest.buildNumber : null,
        versionLabel: otaManifest ? `v${otaManifest.versionName}` : 'Latest',
        apkSha256: null,
      };

  // Strict native Android validation always uses the real installed Android versionCode & versionName.
  const installedVersionCode = Number(installed.versionCode || 0);
  const installedSemver = parseSemverTuple(installed.versionName);

  const currentVersionLabel = installed.isNativeAndroid
    ? `v${installed.versionName} (Build ${installedVersionCode || 1})`
    : `v${installed.versionName}`;

  // If a GitHub Release carries a newer buildNumber than a stale CDN-cached OTA manifest,
  // ignore the stale manifest so the newer published build is never hidden.
  const effectiveOtaManifest =
    otaManifest && meta.buildNumber !== null && meta.buildNumber > otaManifest.buildNumber
      ? null
      : otaManifest;

  const latestVersionCode =
    effectiveOtaManifest?.buildNumber !== undefined
      ? Math.max(effectiveOtaManifest.buildNumber, meta.buildNumber || 0)
      : meta.buildNumber;
  const latestSemver =
    (effectiveOtaManifest ? parseSemverTuple(effectiveOtaManifest.versionName) : null) || meta.semver;
  const latestVersionLabel = effectiveOtaManifest
    ? `v${effectiveOtaManifest.versionName} (Build ${effectiveOtaManifest.buildNumber})`
    : meta.semver && meta.buildNumber !== null
      ? `v${meta.semver[0]}.${meta.semver[1]}.${meta.semver[2]} (Build ${meta.buildNumber})`
      : meta.versionLabel;

  const apkSha256 =
    extractAssetSha256(apkAsset) ||
    (typeof effectiveOtaManifest?.apkSha256 === 'string' && /^[a-f0-9]{64}$/i.test(effectiveOtaManifest.apkSha256)
      ? effectiveOtaManifest.apkSha256.toLowerCase()
      : null) ||
    meta.apkSha256;

  const baseResult: Omit<UpdateCheckResult, 'updateAvailable' | 'updateKind' | 'reason'> = {
    repo,
    currentVersionLabel,
    latestVersionLabel,
    installedVersionCode,
    latestVersionCode,
    isInstalledNewer: false,
    apkSha256,
    publishedAt:
      effectiveOtaManifest?.publishedAt || apkAsset?.updated_at || release?.published_at || null,
    releaseUrl: release?.html_url || `https://github.com/${repo}/releases`,
    releaseNotes: String(release?.body || '').trim(),
    apkAsset,
    bundleZipAsset,
    otaManifest: effectiveOtaManifest,
    installedInfo: installed,
  };

  // Web / PWA browser path — incremental Service Worker update (never downloads full APK)
  if (!installed.isNativeAndroid) {
    if (pwaHasWaitingUpdate) {
      return {
        ...baseResult,
        updateAvailable: true,
        updateKind: 'pwa_sw',
        reason: 'Updated app files are downloaded and ready to apply.',
      };
    }
    if (latestSemver && installedSemver && compareSemverTuples(latestSemver, installedSemver) > 0) {
      return {
        ...baseResult,
        updateAvailable: true,
        updateKind: 'pwa_sw',
        reason: `Update ${latestVersionLabel} is available — only changed files will update.`,
      };
    }
    return {
      ...baseResult,
      updateAvailable: false,
      updateKind: 'none',
      reason: 'App is already up to date.',
    };
  }

  // Native Android strict numeric versionCode comparison
  if (latestVersionCode !== null && installedVersionCode > 0) {
    if (latestVersionCode < installedVersionCode) {
      return {
        ...baseResult,
        updateAvailable: false,
        updateKind: 'none',
        isInstalledNewer: true,
        reason: 'Installed version is newer than the published version.',
      };
    }

    if (latestVersionCode === installedVersionCode) {
      return {
        ...baseResult,
        updateAvailable: false,
        updateKind: 'none',
        isInstalledNewer: false,
        reason: 'App is already up to date.',
      };
    }

    // latestVersionCode > installedVersionCode: a newer build is published
    if (installed.otaSupported && effectiveOtaManifest) {
      const nativeCompatMismatch = Boolean(
        effectiveOtaManifest.nativeCompatHash &&
        installed.nativeCompatHash &&
        effectiveOtaManifest.nativeCompatHash.toLowerCase() !==
          installed.nativeCompatHash.toLowerCase()
      );
      const needsNativeApk =
        nativeCompatMismatch || effectiveOtaManifest.minNativeVersionCode > installedVersionCode;

      if (needsNativeApk) {
        if (!apkAsset) {
          return {
            ...baseResult,
            updateAvailable: false,
            updateKind: 'none',
            reason: 'A native Android update is pending publication.',
          };
        }
        return {
          ...baseResult,
          updateAvailable: true,
          updateKind: 'native_apk',
          reason: nativeCompatMismatch
            ? 'Native Android components changed — updating APK in-place while preserving all store & Khata data.'
            : `Native Android Build ${effectiveOtaManifest.minNativeVersionCode} is required for this update.`,
        };
      }

      if (
        installed.activeOtaBundleHash &&
        installed.activeOtaBundleHash.toLowerCase() ===
          effectiveOtaManifest.bundleHash.toLowerCase() &&
        (installed.activeOtaBuildNumber || 0) >= effectiveOtaManifest.buildNumber
      ) {
        return {
          ...baseResult,
          updateAvailable: false,
          updateKind: 'none',
          reason: 'App is already up to date.',
        };
      }

      return {
        ...baseResult,
        updateAvailable: true,
        updateKind: 'ota_delta',
        reason: `Update v${effectiveOtaManifest.versionName} (Build #${effectiveOtaManifest.buildNumber}) is ready — only changed files will download.`,
      };
    }

    // Direct / Legacy APK path when no OTA manifest applies
    if (!apkAsset) {
      return {
        ...baseResult,
        updateAvailable: false,
        updateKind: 'none',
        reason: 'Latest release does not contain an Android APK asset.',
      };
    }

    return {
      ...baseResult,
      updateAvailable: true,
      updateKind: 'native_apk',
      reason: `New update ${latestVersionLabel} is available.`,
    };
  }

  // Fallback only when release metadata lacks a numeric buildNumber / versionCode
  if (!apkAsset) {
    return {
      ...baseResult,
      updateAvailable: false,
      updateKind: 'none',
      reason: 'Latest release does not contain an Android APK asset.',
    };
  }

  if (
    installed.installedAssetId !== null &&
    installed.installedAssetId === apkAsset.id
  ) {
    return {
      ...baseResult,
      updateAvailable: false,
      updateKind: 'none',
      reason: 'App is already up to date.',
    };
  }

  if (latestSemver && installedSemver) {
    const cmp = compareSemverTuples(latestSemver, installedSemver);
    if (cmp > 0) {
      return {
        ...baseResult,
        updateAvailable: true,
        updateKind: 'native_apk',
        reason: `New version ${latestVersionLabel} is available.`,
      };
    }
    if (cmp < 0) {
      return {
        ...baseResult,
        updateAvailable: false,
        updateKind: 'none',
        isInstalledNewer: true,
        reason: 'Installed version is newer than the published version.',
      };
    }
    return {
      ...baseResult,
      updateAvailable: false,
      updateKind: 'none',
      reason: 'App is already up to date.',
    };
  }

  if (installed.lastUpdateTime > 0 && release) {
    const assetTimeMs = Date.parse(apkAsset.updated_at || release.published_at || '');
    if (!Number.isNaN(assetTimeMs)) {
      if (assetTimeMs > installed.lastUpdateTime + 120_000) {
        return {
          ...baseResult,
          updateAvailable: true,
          updateKind: 'native_apk',
          reason: 'A newer APK release was published on GitHub Releases.',
        };
      }
      return {
        ...baseResult,
        updateAvailable: false,
        updateKind: 'none',
        reason: 'App is already up to date.',
      };
    }
  }

  return {
    ...baseResult,
    updateAvailable: false,
    updateKind: 'none',
    reason: 'App is already up to date.',
  };
}

export async function getInstalledAppInfo(): Promise<InstalledAppInfo> {
  const { isNativeAndroid, plugin } = getCapacitorState();
  const webFallbackVersion =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_APP_VERSION === 'string' &&
    import.meta.env.VITE_APP_VERSION.trim()
      ? import.meta.env.VITE_APP_VERSION.trim()
      : '1.0.0';

  if (isNativeAndroid && plugin) {
    const nativeInfo = await plugin.getInstalledAppInfo();
    return {
      isNativeAndroid: true,
      nativePluginAvailable: true,
      packageName: nativeInfo.packageName || 'com.khatapos.app',
      versionName: nativeInfo.versionName || webFallbackVersion,
      versionCode: Number(nativeInfo.versionCode || 1),
      lastUpdateTime: Number(nativeInfo.lastUpdateTime || 0),
      canRequestPackageInstalls: Boolean(nativeInfo.canRequestPackageInstalls),
      installedAssetId:
        typeof nativeInfo.installedAssetId === 'number'
          ? nativeInfo.installedAssetId
          : null,
      signingCertSha256:
        typeof nativeInfo.signingCertSha256 === 'string'
          ? nativeInfo.signingCertSha256
          : null,
      signingCertSha256Full:
        typeof nativeInfo.signingCertSha256Full === 'string'
          ? nativeInfo.signingCertSha256Full
          : null,
      nativeCompatHash:
        typeof nativeInfo.nativeCompatHash === 'string'
          ? nativeInfo.nativeCompatHash
          : null,
      otaSupported: Boolean(nativeInfo.otaSupported),
      activeOtaVersionName:
        typeof nativeInfo.activeOtaVersionName === 'string'
          ? nativeInfo.activeOtaVersionName
          : null,
      activeOtaBuildNumber:
        typeof nativeInfo.activeOtaBuildNumber === 'number'
          ? nativeInfo.activeOtaBuildNumber
          : null,
      activeOtaBundleHash:
        typeof nativeInfo.activeOtaBundleHash === 'string'
          ? nativeInfo.activeOtaBundleHash
          : null,
    };
  }

  if (isNativeAndroid && !plugin) {
    return {
      isNativeAndroid: true,
      nativePluginAvailable: false,
      packageName: 'com.khatapos.app',
      versionName: webFallbackVersion,
      versionCode: 1,
      lastUpdateTime: 0,
      canRequestPackageInstalls: false,
      installedAssetId: null,
      signingCertSha256: null,
      signingCertSha256Full: null,
      nativeCompatHash: null,
      otaSupported: false,
      activeOtaVersionName: null,
      activeOtaBuildNumber: null,
      activeOtaBundleHash: null,
    };
  }

  return {
    isNativeAndroid: false,
    nativePluginAvailable: false,
    packageName: 'com.khatapos.app',
    versionName: webFallbackVersion,
    versionCode: 1,
    lastUpdateTime: 0,
    canRequestPackageInstalls: false,
    installedAssetId: null,
    signingCertSha256: null,
    signingCertSha256Full: null,
    nativeCompatHash: null,
    otaSupported: false,
    activeOtaVersionName: null,
    activeOtaBuildNumber: null,
    activeOtaBundleHash: null,
  };
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs = 12_000,
  accept = 'application/vnd.github+json'
): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      headers: {
        Accept: accept,
      },
      cache: 'no-store',
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function fetchLiveOtaManifest(repo: string): Promise<OtaManifest | null> {
  try {
    const rawUrl = `https://raw.githubusercontent.com/${repo}/ota-live/khatapos-ota-manifest.json?t=${Date.now()}`;
    const res = await fetchJsonWithTimeout(rawUrl, 10_000, 'application/json');
    if (!res.ok) return null;
    const json = await res.json();
    return isValidOtaManifest(json) ? json : null;
  } catch {
    return null;
  }
}

async function checkPwaServiceWorkerWaiting(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return false;
    await reg.update().catch(() => undefined);
    return Boolean(reg.waiting || reg.installing);
  } catch {
    return false;
  }
}

export async function applyPwaIncrementalUpdate(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    if (typeof window !== 'undefined') {
      window.location.reload();
      return true;
    }
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.update().catch(() => undefined);
      const pending = reg.waiting || reg.installing;
      if (pending) {
        const reloadPromise = new Promise<void>((resolve) => {
          let resolved = false;
          const finish = () => {
            if (!resolved) {
              resolved = true;
              resolve();
            }
          };
          navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true });
          globalThis.setTimeout(finish, 1800);
        });
        pending.postMessage({ type: 'SKIP_WAITING' });
        await reloadPromise;
      }
    }
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
    return true;
  } catch {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
    return true;
  }
}

let inFlightUpdateCheck: Promise<UpdateCheckResult> | null = null;
let inFlightApkDownload: Promise<{
  started: boolean;
  needsInstallPermission: boolean;
  downloaded: boolean;
  reusedCache: boolean;
}> | null = null;

export async function checkForAppUpdate(
  repoOverride?: string
): Promise<UpdateCheckResult> {
  if (inFlightUpdateCheck) {
    return inFlightUpdateCheck;
  }

  inFlightUpdateCheck = (async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Unable to check for updates. Please try again.');
    }

    const repo = repoOverride?.trim() || resolveConfiguredUpdateRepo();
    const installed = await getInstalledAppInfo();

    const [liveManifest, pwaWaiting] = await Promise.all([
      fetchLiveOtaManifest(repo),
      installed.isNativeAndroid ? Promise.resolve(false) : checkPwaServiceWorkerWaiting(),
    ]);

    let otaManifest: OtaManifest | null = liveManifest;
    let latestRelease: GitHubReleasePayload | null = null;

    try {
      const latestRes = await fetchJsonWithTimeout(
        `https://api.github.com/repos/${repo}/releases/latest`
      );

      if (latestRes.ok) {
        const candidate = (await latestRes.json()) as GitHubReleasePayload;
        if (pickApkReleaseAsset(candidate.assets) || pickOtaManifestAsset(candidate.assets)) {
          latestRelease = candidate;
        }
      } else if ((latestRes.status === 403 || latestRes.status === 429) && !otaManifest) {
        throw new Error('Unable to check for updates. Please try again.');
      }

      if (!latestRelease) {
        const listRes = await fetchJsonWithTimeout(
          `https://api.github.com/repos/${repo}/releases?per_page=10`
        );
        if (!listRes.ok) {
          if (!otaManifest) {
            throw new Error('Unable to check for updates. Please try again.');
          }
        } else {
          const releases = (await listRes.json()) as GitHubReleasePayload[];
          const candidates = (Array.isArray(releases) ? releases : []).filter(
            (rel) =>
              rel &&
              !rel.draft &&
              (pickApkReleaseAsset(rel.assets) !== null || pickOtaManifestAsset(rel.assets) !== null)
          );
          if (candidates.length > 0) {
            // Pick the release with the highest published numeric buildNumber
            latestRelease = candidates.reduce((best, current) => {
              const bestBuild = parseReleaseVersionMetadata(best).buildNumber || 0;
              const curBuild = parseReleaseVersionMetadata(current).buildNumber || 0;
              return curBuild > bestBuild ? current : best;
            }, candidates[0]);
          } else if (!otaManifest) {
            throw new Error('Unable to check for updates. Please try again.');
          }
        }
      }

      if (latestRelease) {
        const releaseMeta = parseReleaseVersionMetadata(latestRelease);
        const releaseHasNewerBuild =
          releaseMeta.buildNumber !== null &&
          otaManifest !== null &&
          releaseMeta.buildNumber > otaManifest.buildNumber;

        if (!otaManifest || releaseHasNewerBuild) {
          const releaseManifestAsset = pickOtaManifestAsset(latestRelease.assets);
          if (releaseManifestAsset) {
            try {
              const assetRes = await fetchJsonWithTimeout(
                releaseManifestAsset.browser_download_url,
                10_000,
                'application/json'
              );
              if (assetRes.ok) {
                const parsed = await assetRes.json();
                if (
                  isValidOtaManifest(parsed) &&
                  (!otaManifest || parsed.buildNumber >= otaManifest.buildNumber)
                ) {
                  otaManifest = parsed;
                }
              }
            } catch {
              // Optional manifest fallback
            }
          }
        }
      }
    } catch {
      if (!otaManifest && !latestRelease) {
        throw new Error('Unable to check for updates. Please try again.');
      }
    }

    if (!otaManifest && !latestRelease) {
      throw new Error('Unable to check for updates. Please try again.');
    }

    return evaluateUpdateStatus({
      repo,
      installed,
      release: latestRelease,
      otaManifest,
      pwaHasWaitingUpdate: pwaWaiting,
    });
  })();

  try {
    return await inFlightUpdateCheck;
  } finally {
    inFlightUpdateCheck = null;
  }
}

export async function subscribeUpdateDownloadProgress(
  onProgress: (progress: UpdateDownloadProgress) => void
): Promise<() => Promise<void>> {
  const { isNativeAndroid, plugin } = getCapacitorState();
  if (!isNativeAndroid || !plugin?.addListener) {
    return async () => undefined;
  }
  const handle = await plugin.addListener('downloadProgress', (payload) => {
    onProgress(payload as UpdateDownloadProgress);
  });
  return async () => {
    await handle?.remove?.();
  };
}

export async function subscribeInstallStatus(
  onStatus: (event: UpdateInstallStatusEvent) => void
): Promise<() => Promise<void>> {
  const { isNativeAndroid, plugin } = getCapacitorState();
  if (!isNativeAndroid || !plugin?.addListener) {
    return async () => undefined;
  }
  const handle = await plugin.addListener('installStatus', (payload) => {
    onStatus(payload as UpdateInstallStatusEvent);
  });
  return async () => {
    await handle?.remove?.();
  };
}

export async function startNativeOtaDeltaUpdate(
  manifest: OtaManifest,
  bundleZipAsset?: GitHubReleaseAsset | null
): Promise<OtaApplyResult> {
  const { isNativeAndroid, plugin } = getCapacitorState();
  if (!isNativeAndroid || !plugin || typeof plugin.applyOtaDeltaUpdate !== 'function') {
    throw new Error('Background delta updater is not available in this Android APK build.');
  }
  return await plugin.applyOtaDeltaUpdate({
    versionName: manifest.versionName,
    buildNumber: manifest.buildNumber,
    minNativeVersionCode: manifest.minNativeVersionCode,
    bundleHash: manifest.bundleHash,
    rawBaseUrl: manifest.rawBaseUrl,
    bundleZipUrl: bundleZipAsset?.browser_download_url || '',
    files: manifest.files,
  });
}

export async function startNativeApkDownloadAndInstall(
  asset: GitHubReleaseAsset,
  releaseTag?: string,
  options?: {
    expectedVersionCode?: number | null;
    expectedSha256?: string | null;
  }
): Promise<{
  started: boolean;
  needsInstallPermission: boolean;
  downloaded: boolean;
  reusedCache: boolean;
}> {
  if (inFlightApkDownload) {
    return inFlightApkDownload;
  }

  const { isNativeAndroid, plugin } = getCapacitorState();
  if (!isNativeAndroid || !plugin) {
    throw new Error('In-app APK installer is only available in the Android app.');
  }

  inFlightApkDownload = (async () => {
    try {
      const res = await plugin.downloadAndInstallApk({
        url: asset.browser_download_url,
        fileName: asset.name || 'KhataPOS.apk',
        expectedSize: asset.size,
        assetId: asset.id,
        releaseTag,
        expectedVersionCode:
          typeof options?.expectedVersionCode === 'number' && options.expectedVersionCode > 0
            ? options.expectedVersionCode
            : undefined,
        expectedSha256:
          typeof options?.expectedSha256 === 'string' && options.expectedSha256.trim()
            ? options.expectedSha256.trim()
            : extractAssetSha256(asset) || undefined,
      });
      return {
        started: Boolean(res?.started),
        needsInstallPermission: Boolean(res?.needsInstallPermission),
        downloaded: Boolean(res?.downloaded),
        reusedCache: Boolean(res?.reusedCache),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/cancel|incompatible|signature|package name|not newer|checksum/i.test(msg)) {
        throw err;
      }
      throw new Error('Download failed. Please try again.');
    } finally {
      inFlightApkDownload = null;
    }
  })();

  return inFlightApkDownload;
}

export async function openAndroidInstallPermissionSettings(): Promise<{ granted: boolean }> {
  const { isNativeAndroid, plugin } = getCapacitorState();
  if (!isNativeAndroid || !plugin) {
    return { granted: false };
  }
  const res = await plugin.openInstallPermissionSettings();
  return { granted: Boolean(res?.granted) };
}

export async function installCachedAndroidApk(options?: {
  assetId?: number;
  expectedVersionCode?: number | null;
  expectedSha256?: string | null;
}): Promise<{
  started: boolean;
  needsInstallPermission: boolean;
  reusedCache: boolean;
}> {
  const { isNativeAndroid, plugin } = getCapacitorState();
  if (!isNativeAndroid || !plugin) {
    throw new Error('In-app APK installer is only available in the Android app.');
  }
  const res = await plugin.installCachedApk({
    assetId: options?.assetId,
    expectedVersionCode:
      typeof options?.expectedVersionCode === 'number' && options.expectedVersionCode > 0
        ? options.expectedVersionCode
        : undefined,
    expectedSha256:
      typeof options?.expectedSha256 === 'string' && options.expectedSha256.trim()
        ? options.expectedSha256.trim()
        : undefined,
  });
  return {
    started: Boolean(res?.started),
    needsInstallPermission: Boolean(res?.needsInstallPermission),
    reusedCache: Boolean(res?.reusedCache),
  };
}

export async function cancelNativeApkDownload(): Promise<void> {
  const { isNativeAndroid, plugin } = getCapacitorState();
  if (!isNativeAndroid || !plugin) return;
  await plugin.cancelDownload();
}

export function formatApkFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
