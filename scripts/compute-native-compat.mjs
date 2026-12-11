import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const ANDROID_ASSET_OUTPUT = path.resolve(
  ROOT_DIR,
  'android/app/src/main/assets/khatapos-native-compat.json'
);

const NATIVE_ROOT_FILES = [
  'capacitor.config.json',
  'android/build.gradle',
  'android/variables.gradle',
  'android/settings.gradle',
  'android/gradle.properties',
  'android/app/build.gradle',
  'android/app/proguard-rules.pro',
  'android/app/src/main/AndroidManifest.xml',
];

const NATIVE_DIRS = [
  'android/app/src/main/java',
  'android/app/src/main/res',
];

function collectSortedFiles(dirPath, rootDir) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSortedFiles(abs, rootDir));
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, abs).split(path.sep).join('/');
      results.push({ rel, abs });
    }
  }
  return results;
}

function readCapacitorNativeDependencies(rootDir) {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return {};
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const allDeps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };
    const nativeDeps = {};
    for (const key of Object.keys(allDeps).sort()) {
      if (key.startsWith('@capacitor/') || key.startsWith('capacitor-')) {
        nativeDeps[key] = allDeps[key];
      }
    }
    return nativeDeps;
  } catch {
    return {};
  }
}

/**
 * Computes a deterministic SHA-256 fingerprint of ONLY native Android & Capacitor layers.
 * Web-only changes (src/, public/, dist/, CSS) intentionally do NOT change this hash,
 * allowing compatible updates to deliver cleanly via OTA delta without forcing a full APK install.
 */
export function computeNativeCompatInfo(rootDir = ROOT_DIR) {
  const hash = crypto.createHash('sha256');
  const includedFiles = [];

  for (const rel of NATIVE_ROOT_FILES) {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const data = fs.readFileSync(abs);
      const fileSha = crypto.createHash('sha256').update(data).digest('hex');
      hash.update(`${rel}:${fileSha}\n`);
      includedFiles.push(rel);
    }
  }

  for (const relDir of NATIVE_DIRS) {
    const absDir = path.join(rootDir, relDir);
    const nested = collectSortedFiles(absDir, rootDir);
    for (const item of nested) {
      const data = fs.readFileSync(item.abs);
      const fileSha = crypto.createHash('sha256').update(data).digest('hex');
      hash.update(`${item.rel}:${fileSha}\n`);
      includedFiles.push(item.rel);
    }
  }

  const nativeDeps = readCapacitorNativeDependencies(rootDir);
  hash.update(`capacitor_deps:${JSON.stringify(nativeDeps)}\n`);

  return {
    nativeCompatHash: hash.digest('hex'),
    fileCount: includedFiles.length,
    capacitorDeps: nativeDeps,
  };
}

export function writeAndroidNativeCompatAsset(rootDir = ROOT_DIR) {
  const info = computeNativeCompatInfo(rootDir);
  const outFile = path.resolve(rootDir, 'android/app/src/main/assets/khatapos-native-compat.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(
    outFile,
    JSON.stringify(
      {
        schemaVersion: 1,
        nativeCompatHash: info.nativeCompatHash,
        fileCount: info.fileCount,
      },
      null,
      2
    )
  );
  return { ...info, assetPath: outFile };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && invokedPath.endsWith('compute-native-compat.mjs')) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--write-asset')) {
    const res = writeAndroidNativeCompatAsset(ROOT_DIR);
    console.log(
      `Wrote ${path.relative(ROOT_DIR, res.assetPath)} (${res.nativeCompatHash.slice(0, 12)}..., ${res.fileCount} native files)`
    );
  } else {
    const info = computeNativeCompatInfo(ROOT_DIR);
    console.log(JSON.stringify(info, null, 2));
  }
}
