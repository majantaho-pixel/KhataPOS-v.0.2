import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { computeNativeCompatInfo } from './compute-native-compat.mjs';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const OUT_DIR = path.resolve(ROOT_DIR, 'ota-output');
const OTA_LIVE_DIR = path.join(OUT_DIR, 'ota-live');

const REPO = (process.env.GITHUB_REPOSITORY || 'majantaho-pixel/KhataPOS').trim();
const BUILD_NUMBER = Math.max(
  1,
  Number.parseInt(process.env.ANDROID_VERSION_CODE || process.env.GITHUB_RUN_NUMBER || '1', 10) || 1
);
const VERSION_NAME = (process.env.ANDROID_VERSION_NAME || `1.0.${BUILD_NUMBER}`).trim();
const MIN_NATIVE_VERSION_CODE = Math.max(
  1,
  Number.parseInt(process.env.MIN_NATIVE_VERSION_CODE || '1', 10) || 1
);

function shouldIncludeFile(relPath) {
  const base = path.posix.basename(relPath);
  if (base === 'sw.js' || base.startsWith('workbox-') || relPath.endsWith('.map')) {
    return false;
  }
  return true;
}

function collectFiles(dirPath, baseDir = dirPath) {
  const results = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(abs, baseDir));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, abs).split(path.sep).join('/');
      if (shouldIncludeFile(rel)) {
        results.push({ rel, abs });
      }
    }
  }
  return results;
}

// CRC32 table for pure-Node ZIP builder (no external zip binary required)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : raw;
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function main() {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error('dist directory not found. Run npm run build first.');
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OTA_LIVE_DIR, { recursive: true });

  const collected = collectFiles(DIST_DIR);
  const manifestFiles = [];
  const zipEntries = [];
  let totalBytes = 0;
  const bundleDigest = crypto.createHash('sha256');

  for (const item of collected) {
    const data = fs.readFileSync(item.abs);
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const size = data.length;
    totalBytes += size;
    bundleDigest.update(`${item.rel}:${sha256}\n`);

    manifestFiles.push({
      path: item.rel,
      sha256,
      size,
    });

    zipEntries.push({
      name: item.rel,
      data,
    });

    const liveTarget = path.join(OTA_LIVE_DIR, item.rel);
    fs.mkdirSync(path.dirname(liveTarget), { recursive: true });
    fs.writeFileSync(liveTarget, data);
  }

  const nativeCompat = computeNativeCompatInfo(ROOT_DIR);

  const manifest = {
    schemaVersion: 1,
    versionName: VERSION_NAME,
    buildNumber: BUILD_NUMBER,
    minNativeVersionCode: MIN_NATIVE_VERSION_CODE,
    nativeCompatHash: nativeCompat.nativeCompatHash,
    bundleHash: bundleDigest.digest('hex'),
    publishedAt: new Date().toISOString(),
    totalBytes,
    rawBaseUrl: `https://raw.githubusercontent.com/${REPO}/ota-live`,
    bundleAssetName: 'khatapos-web-bundle.zip',
    files: manifestFiles,
  };

  const manifestJson = JSON.stringify(manifest, null, 2);
  fs.writeFileSync(path.join(OUT_DIR, 'khatapos-ota-manifest.json'), manifestJson);
  fs.writeFileSync(path.join(OTA_LIVE_DIR, 'khatapos-ota-manifest.json'), manifestJson);

  const zipBuf = createZipBuffer(zipEntries);
  fs.writeFileSync(path.join(OUT_DIR, 'khatapos-web-bundle.zip'), zipBuf);

  console.log(
    `Generated OTA bundle: ${manifestFiles.length} files (${Math.round(totalBytes / 1024)} KB raw, ${Math.round(zipBuf.length / 1024)} KB zip), build #${BUILD_NUMBER}, nativeCompat ${nativeCompat.nativeCompatHash.slice(0, 12)}`
  );
}

main();
