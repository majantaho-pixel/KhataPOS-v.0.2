package com.khatapos.app;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONObject;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    static final String PREFS_NAME = "khatapos_updater_prefs";
    static final String KEY_INSTALLED_ASSET_ID = "installed_asset_id";
    static final String KEY_PENDING_ASSET_ID = "pending_asset_id";
    static final String KEY_PENDING_TRIGGER_TIME = "pending_trigger_time";
    static final String KEY_CACHED_APK_PATH = "cached_apk_path";
    static final String KEY_CACHED_ASSET_ID = "cached_asset_id";
    static final String KEY_CACHED_VERSION_CODE = "cached_version_code";
    static final String KEY_CACHED_APK_SHA256 = "cached_apk_sha256";
    static final String KEY_CACHED_EXPECTED_SIZE = "cached_expected_size";

    // Incremental OTA Web Bundle state keys (preserved strictly separate from user Khata/POS storage)
    static final String KEY_OTA_VERSION_NAME = "ota_version_name";
    static final String KEY_OTA_BUILD_NUMBER = "ota_build_number";
    static final String KEY_OTA_BUNDLE_HASH = "ota_bundle_hash";
    static final String KEY_OTA_APPLIED_AT = "ota_applied_at";

    private static final String OTA_BUNDLES_DIR = "ota_bundles";
    private static final long MIN_VALID_APK_BYTES = 100 * 1024L;
    private static final int MAX_REDIRECTS = 6;
    private static final int INSTALL_REQUEST_BASE = 4100;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloadInProgress = new AtomicBoolean(false);
    private final AtomicBoolean downloadCancelled = new AtomicBoolean(false);
    private final AtomicInteger installRequestCounter = new AtomicInteger(INSTALL_REQUEST_BASE);

    private BroadcastReceiver activeInstallReceiver = null;
    private int activeSessionId = -1;

    private static final class VerificationResult {
        final boolean valid;
        final String errorMessage;
        final long archiveVersionCode;
        final String actualSha256;

        VerificationResult(
            boolean valid,
            String errorMessage,
            long archiveVersionCode,
            String actualSha256
        ) {
            this.valid = valid;
            this.errorMessage = errorMessage;
            this.archiveVersionCode = archiveVersionCode;
            this.actualSha256 = actualSha256;
        }
    }

    private static final class CachedApkCandidate {
        final File file;
        final long assetId;
        final VerificationResult verification;

        CachedApkCandidate(File file, long assetId, VerificationResult verification) {
            this.file = file;
            this.assetId = assetId;
            this.verification = verification;
        }
    }

    private static final class OtaFileSpec {
        final String relPath;
        final String expectedSha256;
        final long expectedSize;

        OtaFileSpec(String relPath, String expectedSha256, long expectedSize) {
            this.relPath = relPath;
            this.expectedSha256 = expectedSha256;
            this.expectedSize = expectedSize;
        }
    }

    private static final class OtaPlannedItem {
        final OtaFileSpec spec;
        final File reusableLocalFile;
        final boolean reusableFromApkAsset;

        OtaPlannedItem(OtaFileSpec spec, File reusableLocalFile, boolean reusableFromApkAsset) {
            this.spec = spec;
            this.reusableLocalFile = reusableLocalFile;
            this.reusableFromApkAsset = reusableFromApkAsset;
        }
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SharedPreferences getCapWebViewPrefs() {
        return getContext().getSharedPreferences(
            com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME,
            Context.MODE_PRIVATE
        );
    }

    private String resolveActiveOtaBasePath() {
        String configuredPath = getCapWebViewPrefs()
            .getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, null);
        if (configuredPath != null && !configuredPath.trim().isEmpty()) {
            File dir = new File(configuredPath.trim());
            File indexFile = new File(dir, "index.html");
            if (dir.isDirectory() && indexFile.isFile()) {
                return dir.getAbsolutePath();
            }
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private PackageInfo getCurrentPackageInfo(boolean includeSignatures)
        throws PackageManager.NameNotFoundException {
        PackageManager pm = getContext().getPackageManager();
        String pkgName = getContext().getPackageName();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            long flags = includeSignatures ? PackageManager.GET_SIGNING_CERTIFICATES : 0L;
            return pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(flags));
        }
        int flags = 0;
        if (includeSignatures) {
            flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        }
        return pm.getPackageInfo(pkgName, flags);
    }

    @SuppressWarnings("deprecation")
    private PackageInfo getArchivePackageInfo(String apkPath) {
        PackageManager pm = getContext().getPackageManager();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PackageInfo info = pm.getPackageArchiveInfo(
                apkPath,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES)
            );
            if (info != null && !extractSigningCertSha256(info).isEmpty()) {
                return info;
            }
            return pm.getPackageArchiveInfo(
                apkPath,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNATURES)
            );
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageInfo info = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNING_CERTIFICATES);
            if (info != null && !extractSigningCertSha256(info).isEmpty()) {
                return info;
            }
        }
        return pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNATURES);
    }

    @SuppressWarnings("deprecation")
    private static Set<String> extractSigningCertSha256(PackageInfo pkgInfo) {
        Set<String> digests = new LinkedHashSet<>();
        if (pkgInfo == null) {
            return digests;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && pkgInfo.signingInfo != null) {
            SigningInfo signingInfo = pkgInfo.signingInfo;
            Signature[] signers = signingInfo.getApkContentsSigners();
            if (signers != null) {
                for (Signature sig : signers) {
                    String hex = sha256Hex(sig);
                    if (hex != null) digests.add(hex);
                }
            }
            Signature[] history = signingInfo.getSigningCertificateHistory();
            if (history != null) {
                for (Signature sig : history) {
                    String hex = sha256Hex(sig);
                    if (hex != null) digests.add(hex);
                }
            }
        }
        if (digests.isEmpty() && pkgInfo.signatures != null) {
            for (Signature sig : pkgInfo.signatures) {
                String hex = sha256Hex(sig);
                if (hex != null) digests.add(hex);
            }
        }
        return digests;
    }

    private static String sha256Hex(Signature signature) {
        if (signature == null) return null;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(signature.toByteArray());
            return bytesToHexUpper(digest);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String bytesToHexUpper(byte[] digest) {
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02X", b));
        }
        return sb.toString();
    }

    private static String bytesToHexLower(byte[] digest) {
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02x", b));
        }
        return sb.toString();
    }

    private static String computeStreamSha256Lower(InputStream in) throws IOException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[16 * 1024];
            int read;
            while ((read = in.read(buf)) != -1) {
                md.update(buf, 0, read);
            }
            return bytesToHexLower(md.digest());
        } catch (IOException ioEx) {
            throw ioEx;
        } catch (Exception ex) {
            throw new IOException("SHA-256 unavailable", ex);
        }
    }

    private static String computeFileSha256Lower(File file) {
        if (file == null || !file.isFile()) return null;
        try (InputStream in = new BufferedInputStream(new FileInputStream(file), 16 * 1024)) {
            return computeStreamSha256Lower(in);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String computeAssetSha256Lower(AssetManager am, String assetPath) {
        if (am == null || assetPath == null) return null;
        try (InputStream in = new BufferedInputStream(am.open(assetPath), 16 * 1024)) {
            return computeStreamSha256Lower(in);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String shortCertLabel(Set<String> digests) {
        if (digests == null || digests.isEmpty()) return "unknown";
        String first = digests.iterator().next();
        return first.length() > 12 ? first.substring(0, 12) + "..." : first;
    }

    private static String formatColonFingerprint(Set<String> digests) {
        if (digests == null || digests.isEmpty()) return null;
        String hex = digests.iterator().next();
        if (hex == null || hex.isEmpty()) return null;
        StringBuilder sb = new StringBuilder(hex.length() + hex.length() / 2);
        for (int i = 0; i < hex.length(); i += 2) {
            if (i > 0) sb.append(':');
            sb.append(hex, i, Math.min(i + 2, hex.length()));
        }
        return sb.toString();
    }

    private String readApkNativeCompatHash() {
        try (InputStream in = getContext().getAssets().open("khatapos-native-compat.json")) {
            byte[] buf = new byte[4096];
            StringBuilder sb = new StringBuilder();
            int read;
            while ((read = in.read(buf)) != -1) {
                sb.append(new String(buf, 0, read, java.nio.charset.StandardCharsets.UTF_8));
            }
            JSONObject json = new JSONObject(sb.toString());
            String hash = json.optString("nativeCompatHash", "").trim().toLowerCase(Locale.US);
            return hash.length() == 64 ? hash : null;
        } catch (Exception ignored) {
            return null;
        }
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return getContext().getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private static boolean isTrustedGitHubHttpsUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            return false;
        }
        try {
            URL url = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(url.getProtocol())) {
                return false;
            }
            String host = url.getHost() != null ? url.getHost().toLowerCase(Locale.US) : "";
            return host.equals("github.com")
                || host.equals("api.github.com")
                || host.equals("raw.githubusercontent.com")
                || host.equals("objects.githubusercontent.com")
                || host.endsWith(".githubusercontent.com");
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String sanitizeRelativeOtaPath(String rawPath) {
        if (rawPath == null) return null;
        String normalized = rawPath.trim().replace('\\', '/');
        while (normalized.startsWith("/")) {
            normalized = normalized.substring(1);
        }
        if (normalized.isEmpty() || normalized.contains(":") || normalized.contains("\0")) {
            return null;
        }
        String[] parts = normalized.split("/");
        StringBuilder clean = new StringBuilder();
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part) || "..".equals(part)) {
                return null;
            }
            if (clean.length() > 0) {
                clean.append('/');
            }
            clean.append(part);
        }
        return clean.toString();
    }

    private static String encodeUrlPathSegments(String baseUrl, String relPath) {
        String trimmedBase = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
        String[] parts = relPath.split("/");
        StringBuilder out = new StringBuilder(trimmedBase);
        for (String part : parts) {
            out.append('/');
            out.append(Uri.encode(part));
        }
        return out.toString();
    }

    private static String sanitizeApkName(String rawName) {
        String base = (rawName == null || rawName.trim().isEmpty())
            ? "KhataPOS-update.apk"
            : rawName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (base.startsWith(".")) {
            base = base.substring(1);
        }
        if (base.isEmpty()) {
            base = "KhataPOS-update.apk";
        }
        if (!base.toLowerCase(Locale.US).endsWith(".apk")) {
            base = base + ".apk";
        }
        return base;
    }

    private static boolean hasValidApkZipHeader(File file) {
        if (file == null || !file.isFile() || file.length() < MIN_VALID_APK_BYTES) {
            return false;
        }
        byte[] header = new byte[4];
        try (FileInputStream fis = new FileInputStream(file)) {
            int read = fis.read(header);
            return read == 4
                && header[0] == 0x50
                && header[1] == 0x4B
                && header[2] == 0x03
                && header[3] == 0x04;
        } catch (IOException ignored) {
            return false;
        }
    }

    private static boolean isValidSha256Hex(String value) {
        if (value == null) return false;
        String trimmed = value.trim();
        return trimmed.length() == 64 && trimmed.matches("^[0-9a-fA-F]{64}$");
    }

    private void clearCachedApkPrefs(SharedPreferences prefs) {
        prefs.edit()
            .remove(KEY_CACHED_APK_PATH)
            .remove(KEY_CACHED_ASSET_ID)
            .remove(KEY_CACHED_VERSION_CODE)
            .remove(KEY_CACHED_APK_SHA256)
            .remove(KEY_CACHED_EXPECTED_SIZE)
            .apply();
    }

    private VerificationResult verifyApkForInPlaceUpdate(
        File apkFile,
        long expectedVersionCode,
        String expectedSha256
    ) {
        if (!hasValidApkZipHeader(apkFile)) {
            return new VerificationResult(false, "Downloaded file is not a valid Android APK package.", 0L, null);
        }

        try {
            PackageInfo installedInfo = getCurrentPackageInfo(true);
            String installedPkg = getContext().getPackageName();
            long installedVersionCode = PackageInfoCompat.getLongVersionCode(installedInfo);
            Set<String> installedCerts = extractSigningCertSha256(installedInfo);

            PackageInfo archiveInfo = getArchivePackageInfo(apkFile.getAbsolutePath());
            if (archiveInfo == null) {
                return new VerificationResult(false, "Unable to parse downloaded APK package.", 0L, null);
            }

            if (archiveInfo.packageName == null || !installedPkg.equals(archiveInfo.packageName)) {
                return new VerificationResult(
                    false,
                    "Update blocked: APK package name ("
                        + archiveInfo.packageName
                        + ") does not match installed app ("
                        + installedPkg
                        + ").",
                    0L,
                    null
                );
            }

            long archiveVersionCode = PackageInfoCompat.getLongVersionCode(archiveInfo);
            if (archiveVersionCode <= installedVersionCode) {
                return new VerificationResult(
                    false,
                    "Downloaded APK (Build "
                        + archiveVersionCode
                        + ") is not newer than your installed version (Build "
                        + installedVersionCode
                        + ").",
                    archiveVersionCode,
                    null
                );
            }

            if (expectedVersionCode > 0L && archiveVersionCode != expectedVersionCode) {
                return new VerificationResult(
                    false,
                    "Downloaded APK version (Build "
                        + archiveVersionCode
                        + ") does not match the published update (Build "
                        + expectedVersionCode
                        + ").",
                    archiveVersionCode,
                    null
                );
            }

            Set<String> archiveCerts = extractSigningCertSha256(archiveInfo);
            if (installedCerts.isEmpty() || archiveCerts.isEmpty()) {
                return new VerificationResult(
                    false,
                    "Unable to verify APK signing certificate before update.",
                    archiveVersionCode,
                    null
                );
            }

            if (Collections.disjoint(installedCerts, archiveCerts)) {
                return new VerificationResult(
                    false,
                    "Incompatible APK signature: this APK's signing certificate ("
                        + shortCertLabel(archiveCerts)
                        + ") does not match the installed app ("
                        + shortCertLabel(installedCerts)
                        + "). Installation rejected to protect your store data.",
                    archiveVersionCode,
                    null
                );
            }

            String actualSha256 = computeFileSha256Lower(apkFile);
            if (actualSha256 == null) {
                return new VerificationResult(
                    false,
                    "Unable to verify APK SHA-256 integrity.",
                    archiveVersionCode,
                    null
                );
            }

            if (isValidSha256Hex(expectedSha256) && !expectedSha256.trim().equalsIgnoreCase(actualSha256)) {
                return new VerificationResult(
                    false,
                    "APK checksum verification failed. The file may be incomplete or corrupted.",
                    archiveVersionCode,
                    actualSha256
                );
            }

            return new VerificationResult(true, "", archiveVersionCode, actualSha256);
        } catch (Exception ex) {
            return new VerificationResult(false, "Failed to verify update APK: " + ex.getMessage(), 0L, null);
        }
    }

    private CachedApkCandidate findAndValidateCachedApk(
        long requestedAssetId,
        long expectedVersionCode,
        long expectedSize,
        String expectedSha256
    ) {
        SharedPreferences prefs = getPrefs();
        String cachedPath = prefs.getString(KEY_CACHED_APK_PATH, "");
        long cachedAssetId = prefs.getLong(KEY_CACHED_ASSET_ID, 0L);
        long cachedVersionCode = prefs.getLong(KEY_CACHED_VERSION_CODE, 0L);
        String cachedSha256 = prefs.getString(KEY_CACHED_APK_SHA256, "");
        long cachedExpectedSize = prefs.getLong(KEY_CACHED_EXPECTED_SIZE, 0L);

        if (cachedPath == null || cachedPath.trim().isEmpty()) {
            return null;
        }

        File cachedFile = new File(cachedPath);
        try {
            File updatesDir = new File(getContext().getCacheDir(), "updates");
            String canonicalUpdatesDir = updatesDir.getCanonicalPath();
            if (!cachedFile.isFile() || !cachedFile.getCanonicalPath().startsWith(canonicalUpdatesDir + File.separator)) {
                clearCachedApkPrefs(prefs);
                return null;
            }
        } catch (IOException ignored) {
            clearCachedApkPrefs(prefs);
            return null;
        }

        boolean mismatch = false;
        if (cachedFile.length() < MIN_VALID_APK_BYTES) {
            mismatch = true;
        }
        if (expectedSize > 0L && cachedFile.length() != expectedSize) {
            mismatch = true;
        }
        if (cachedExpectedSize > 0L && cachedFile.length() != cachedExpectedSize) {
            mismatch = true;
        }
        if (expectedVersionCode > 0L && cachedVersionCode != expectedVersionCode) {
            mismatch = true;
        }
        if (requestedAssetId > 0L && cachedAssetId > 0L && cachedAssetId != requestedAssetId) {
            mismatch = true;
        }
        if (
            isValidSha256Hex(expectedSha256)
                && isValidSha256Hex(cachedSha256)
                && !expectedSha256.trim().equalsIgnoreCase(cachedSha256.trim())
        ) {
            mismatch = true;
        }

        if (mismatch) {
            cachedFile.delete();
            clearCachedApkPrefs(prefs);
            return null;
        }

        String shaToVerify = isValidSha256Hex(expectedSha256)
            ? expectedSha256.trim()
            : (isValidSha256Hex(cachedSha256) ? cachedSha256.trim() : "");

        VerificationResult verification = verifyApkForInPlaceUpdate(
            cachedFile,
            expectedVersionCode > 0L ? expectedVersionCode : cachedVersionCode,
            shaToVerify
        );

        if (!verification.valid) {
            cachedFile.delete();
            clearCachedApkPrefs(prefs);
            return null;
        }

        return new CachedApkCandidate(cachedFile, cachedAssetId > 0L ? cachedAssetId : requestedAssetId, verification);
    }

    private void emitProgress(long downloadedBytes, long totalBytes, String phase) {
        JSObject payload = new JSObject();
        payload.put("downloadedBytes", downloadedBytes);
        payload.put("totalBytes", totalBytes);
        int percent = totalBytes > 0
            ? (int) Math.min(100, Math.round((downloadedBytes * 100.0) / totalBytes))
            : 0;
        payload.put("percent", percent);
        payload.put("phase", phase);
        notifyListeners("downloadProgress", payload);
    }

    private void emitOtaProgress(
        long downloadedBytes,
        long totalBytes,
        String phase,
        int changedFilesCount,
        int reusedFilesCount,
        int totalFilesCount,
        long savedBytes
    ) {
        JSObject payload = new JSObject();
        payload.put("downloadedBytes", downloadedBytes);
        payload.put("totalBytes", totalBytes);
        int percent;
        if ("verifying".equals(phase) || "applying".equals(phase)) {
            percent = 100;
        } else if (totalBytes > 0) {
            percent = (int) Math.min(100, Math.round((downloadedBytes * 100.0) / totalBytes));
        } else {
            percent = 100;
        }
        payload.put("percent", percent);
        payload.put("phase", phase);
        payload.put("changedFilesCount", changedFilesCount);
        payload.put("reusedFilesCount", reusedFilesCount);
        payload.put("totalFilesCount", totalFilesCount);
        payload.put("savedBytes", savedBytes);
        notifyListeners("downloadProgress", payload);
    }

    private void emitInstallStatus(String status, String message, String detail) {
        JSObject payload = new JSObject();
        payload.put("status", status);
        payload.put("message", message != null ? message : "");
        if (detail != null && !detail.trim().isEmpty()) {
            payload.put("detail", detail.trim());
        }
        notifyListeners("installStatus", payload);
    }

    private HttpURLConnection openTrustedConnection(String initialUrl, String acceptHeader) throws IOException {
        String currentUrl = initialUrl.trim();
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (downloadCancelled.get()) {
                throw new IOException("Download cancelled.");
            }
            if (!isTrustedGitHubHttpsUrl(currentUrl)) {
                throw new IOException("Blocked untrusted download URL.");
            }
            URL urlObj = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) urlObj.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15_000);
            conn.setReadTimeout(30_000);
            conn.setRequestProperty("Accept", acceptHeader);
            conn.setRequestProperty("Cache-Control", "no-cache");
            conn.setRequestProperty("User-Agent", "KhataPOS-Android-Updater");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || !isTrustedGitHubHttpsUrl(location)) {
                    throw new IOException("Blocked unsafe redirect during update download.");
                }
                currentUrl = location;
                continue;
            }
            return conn;
        }
        throw new IOException("Too many redirects while downloading update.");
    }

    private static void copyStreamToFile(InputStream in, File destFile) throws IOException {
        File parent = destFile.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Unable to create OTA directory: " + parent.getAbsolutePath());
        }
        try (FileOutputStream out = new FileOutputStream(destFile)) {
            byte[] buf = new byte[16 * 1024];
            int read;
            while ((read = in.read(buf)) != -1) {
                out.write(buf, 0, read);
            }
            out.flush();
        }
    }

    private static void deleteRecursive(File file) {
        if (file == null || !file.exists()) return;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        file.delete();
    }

    private static boolean copyDirectoryRecursive(File srcDir, File dstDir) throws IOException {
        if (srcDir.isDirectory()) {
            if (!dstDir.exists() && !dstDir.mkdirs()) {
                return false;
            }
            File[] children = srcDir.listFiles();
            if (children != null) {
                for (File child : children) {
                    if (!copyDirectoryRecursive(child, new File(dstDir, child.getName()))) {
                        return false;
                    }
                }
            }
            return true;
        }
        try (InputStream in = new BufferedInputStream(new FileInputStream(srcDir), 16 * 1024)) {
            copyStreamToFile(in, dstDir);
            return true;
        }
    }

    private synchronized void unregisterInstallReceiver() {
        if (activeInstallReceiver != null) {
            try {
                getContext().unregisterReceiver(activeInstallReceiver);
            } catch (Exception ignored) {
                // Already unregistered
            }
            activeInstallReceiver = null;
        }
    }

    private static String mapPackageInstallerError(int status, String rawMessage) {
        switch (status) {
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
                return "One-time signing migration or package conflict: Android rejected replacing the older signing key directly. Save a verified backup in Settings \u203A Backup & Restore, install the permanently signed APK once, then restore your backup.";
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                return "This update APK is incompatible with your Android device.";
            case PackageInstaller.STATUS_FAILURE_INVALID:
                return "The downloaded APK package appears invalid or corrupted.";
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                return "Insufficient device storage to install this update.";
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                return "Update installation was cancelled.";
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                return "Installation was blocked by Android security or device policy.";
            default:
                if (rawMessage != null && !rawMessage.trim().isEmpty()) {
                    return "Android PackageInstaller error: " + rawMessage.trim();
                }
                return "Android PackageInstaller could not complete the update.";
        }
    }

    private boolean launchPackageInstallerSession(File apkFile, long assetId) {
        if (getActivity() == null || !hasValidApkZipHeader(apkFile)) {
            return false;
        }

        PackageInstaller packageInstaller = getContext().getPackageManager().getPackageInstaller();
        PackageInstaller.Session session = null;

        try {
            // Abandon any stale incomplete sessions owned by KhataPOS to avoid session quota exhaustion
            List<PackageInstaller.SessionInfo> existingSessions = packageInstaller.getMySessions();
            if (existingSessions != null) {
                for (PackageInstaller.SessionInfo info : existingSessions) {
                    if (info != null && info.getSessionId() != activeSessionId) {
                        try {
                            packageInstaller.abandonSession(info.getSessionId());
                        } catch (Exception ignored) {
                            // Best-effort cleanup
                        }
                    }
                }
            }

            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL
            );
            params.setAppPackageName(getContext().getPackageName());
            params.setSize(apkFile.length());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                params.setInstallReason(PackageManager.INSTALL_REASON_USER);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
            }

            int sessionId = packageInstaller.createSession(params);
            activeSessionId = sessionId;
            session = packageInstaller.openSession(sessionId);

            try (InputStream in = new BufferedInputStream(new FileInputStream(apkFile), 32 * 1024);
                 OutputStream out = session.openWrite("base.apk", 0, apkFile.length())) {
                byte[] buffer = new byte[32 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
                session.fsync(out);
            }

            String commitAction = getContext().getPackageName() + ".ACTION_INSTALL_COMMIT_" + sessionId;
            unregisterInstallReceiver();

            BroadcastReceiver receiver = new BroadcastReceiver() {
                @Override
                @SuppressWarnings("deprecation")
                public void onReceive(Context context, Intent intent) {
                    if (intent == null) return;
                    int status = intent.getIntExtra(
                        PackageInstaller.EXTRA_STATUS,
                        PackageInstaller.STATUS_FAILURE
                    );
                    String rawMsg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);

                    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                        Intent confirmIntent = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                            ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                            : intent.getParcelableExtra(Intent.EXTRA_INTENT);
                        if (confirmIntent != null && getActivity() != null) {
                            confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            getActivity().runOnUiThread(() -> {
                                try {
                                    getActivity().startActivity(confirmIntent);
                                    emitInstallStatus(
                                        "pending_user_action",
                                        "Tap Update in the Android confirmation dialog to complete installation.",
                                        null
                                    );
                                } catch (Exception ex) {
                                    unregisterInstallReceiver();
                                    emitInstallStatus(
                                        "error",
                                        "Unable to open Android system update dialog: " + ex.getMessage(),
                                        null
                                    );
                                }
                            });
                        } else {
                            unregisterInstallReceiver();
                            emitInstallStatus(
                                "error",
                                "Android did not return a system install confirmation screen.",
                                rawMsg
                            );
                        }
                        return;
                    }

                    unregisterInstallReceiver();
                    if (status == PackageInstaller.STATUS_SUCCESS) {
                        getPrefs().edit()
                            .putLong(KEY_INSTALLED_ASSET_ID, assetId)
                            .remove(KEY_PENDING_ASSET_ID)
                            .remove(KEY_PENDING_TRIGGER_TIME)
                            .apply();
                        emitInstallStatus(
                            "success",
                            "Update installed! Your Khata & store data are safe.",
                            null
                        );
                    } else {
                        emitInstallStatus("error", mapPackageInstallerError(status, rawMsg), rawMsg);
                    }
                }
            };

            synchronized (this) {
                activeInstallReceiver = receiver;
            }
            ContextCompat.registerReceiver(
                getContext(),
                receiver,
                new IntentFilter(commitAction),
                ContextCompat.RECEIVER_NOT_EXPORTED
            );

            getPrefs().edit()
                .putLong(KEY_PENDING_ASSET_ID, assetId)
                .putLong(KEY_PENDING_TRIGGER_TIME, System.currentTimeMillis())
                .apply();

            Intent callbackIntent = new Intent(commitAction);
            callbackIntent.setPackage(getContext().getPackageName());

            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                pendingFlags |= PendingIntent.FLAG_MUTABLE;
            }

            PendingIntent statusPendingIntent = PendingIntent.getBroadcast(
                getContext(),
                installRequestCounter.incrementAndGet(),
                callbackIntent,
                pendingFlags
            );

            session.commit(statusPendingIntent.getIntentSender());
            session.close();
            session = null;
            return true;
        } catch (Exception ex) {
            unregisterInstallReceiver();
            if (session != null) {
                try {
                    session.abandon();
                } catch (Exception ignored) {
                    // Best-effort cleanup
                }
                try {
                    session.close();
                } catch (Exception ignored) {
                    // Best-effort cleanup
                }
            }
            emitInstallStatus("error", "PackageInstaller failed to start: " + ex.getMessage(), null);
            return false;
        }
    }

    @Override
    protected void handleOnDestroy() {
        unregisterInstallReceiver();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getInstalledAppInfo(PluginCall call) {
        try {
            PackageInfo info = getCurrentPackageInfo(true);
            SharedPreferences prefs = getPrefs();

            long pendingAssetId = prefs.getLong(KEY_PENDING_ASSET_ID, 0L);
            long pendingTriggerTime = prefs.getLong(KEY_PENDING_TRIGGER_TIME, 0L);
            long installedAssetId = prefs.getLong(KEY_INSTALLED_ASSET_ID, 0L);

            if (pendingAssetId > 0L && pendingTriggerTime > 0L && info.lastUpdateTime >= pendingTriggerTime) {
                installedAssetId = pendingAssetId;
                prefs.edit()
                    .putLong(KEY_INSTALLED_ASSET_ID, installedAssetId)
                    .remove(KEY_PENDING_ASSET_ID)
                    .remove(KEY_PENDING_TRIGGER_TIME)
                    .apply();
            }

            String activeOtaPath = resolveActiveOtaBasePath();
            String activeOtaVersionName = null;
            long activeOtaBuildNumber = 0L;
            String activeOtaBundleHash = null;

            if (activeOtaPath != null) {
                activeOtaVersionName = prefs.getString(KEY_OTA_VERSION_NAME, null);
                activeOtaBuildNumber = prefs.getLong(KEY_OTA_BUILD_NUMBER, 0L);
                activeOtaBundleHash = prefs.getString(KEY_OTA_BUNDLE_HASH, null);
            } else if (
                prefs.contains(KEY_OTA_VERSION_NAME)
                    || prefs.contains(KEY_OTA_BUILD_NUMBER)
                    || prefs.contains(KEY_OTA_BUNDLE_HASH)
            ) {
                // Capacitor cleared CAP_SERVER_PATH on binary upgrade -> keep OTA metadata consistent
                prefs.edit()
                    .remove(KEY_OTA_VERSION_NAME)
                    .remove(KEY_OTA_BUILD_NUMBER)
                    .remove(KEY_OTA_BUNDLE_HASH)
                    .remove(KEY_OTA_APPLIED_AT)
                    .apply();
            }

            Set<String> certDigests = extractSigningCertSha256(info);

            JSObject ret = new JSObject();
            ret.put("packageName", info.packageName);
            ret.put("versionName", info.versionName != null ? info.versionName : "1.0.0");
            ret.put("versionCode", PackageInfoCompat.getLongVersionCode(info));
            ret.put("lastUpdateTime", info.lastUpdateTime);
            ret.put("canRequestPackageInstalls", canInstallPackages());
            ret.put("installedAssetId", installedAssetId > 0L ? installedAssetId : null);
            ret.put("signingCertSha256", shortCertLabel(certDigests));
            ret.put("signingCertSha256Full", formatColonFingerprint(certDigests));
            ret.put("nativeCompatHash", readApkNativeCompatHash());
            ret.put("sdkInt", Build.VERSION.SDK_INT);
            ret.put("otaSupported", true);
            ret.put("activeOtaVersionName", activeOtaVersionName);
            ret.put("activeOtaBuildNumber", activeOtaBuildNumber > 0L ? activeOtaBuildNumber : null);
            ret.put("activeOtaBundleHash", activeOtaBundleHash);
            ret.put("activeOtaBasePath", activeOtaPath);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Unable to read installed app version info: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || canInstallPackages()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }

        Intent intent = new Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + getContext().getPackageName())
        );
        try {
            startActivityForResult(call, intent, "handleInstallPermissionResult");
        } catch (Exception ex) {
            call.reject("Unable to open install permission settings: " + ex.getMessage());
        }
    }

    @ActivityCallback
    private void handleInstallPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", canInstallPackages());
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        downloadCancelled.set(true);
        JSObject ret = new JSObject();
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void applyOtaDeltaUpdate(PluginCall call) {
        final String versionName = call.getString("versionName", "");
        final long buildNumber = call.getLong("buildNumber", 0L);
        final long minNativeVersionCode = call.getLong("minNativeVersionCode", 1L);
        final String bundleHash = call.getString("bundleHash", "").trim().toLowerCase(Locale.US);
        final String rawBaseUrl = call.getString("rawBaseUrl", "").trim();
        final String bundleZipUrl = call.getString("bundleZipUrl", "").trim();
        final JSArray filesArray = call.getArray("files");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }
        if (bundleHash.isEmpty() || filesArray == null || filesArray.length() == 0) {
            call.reject("Invalid OTA update manifest payload.");
            return;
        }
        if (!isTrustedGitHubHttpsUrl(rawBaseUrl)
            && (bundleZipUrl.isEmpty() || !isTrustedGitHubHttpsUrl(bundleZipUrl))) {
            call.reject("OTA update source must be a trusted HTTPS GitHub URL.");
            return;
        }

        long installedVersionCode;
        try {
            PackageInfo pkgInfo = getCurrentPackageInfo(false);
            installedVersionCode = PackageInfoCompat.getLongVersionCode(pkgInfo);
        } catch (Exception ex) {
            call.reject("Unable to verify installed app version: " + ex.getMessage());
            return;
        }

        if (minNativeVersionCode > installedVersionCode) {
            call.reject(
                "This release requires native Android APK Build "
                    + minNativeVersionCode
                    + " before background delta updates can be applied."
            );
            return;
        }

        final List<OtaFileSpec> specs = new ArrayList<>();
        boolean hasIndexHtml = false;
        try {
            for (int i = 0; i < filesArray.length(); i++) {
                JSONObject item = filesArray.getJSONObject(i);
                String safePath = sanitizeRelativeOtaPath(item.optString("path", ""));
                String sha = item.optString("sha256", "").trim().toLowerCase(Locale.US);
                long size = item.optLong("size", 0L);
                if (safePath == null || sha.length() != 64 || size < 0L) {
                    call.reject("OTA manifest contains an invalid file entry.");
                    return;
                }
                if ("index.html".equals(safePath)) {
                    hasIndexHtml = true;
                }
                specs.add(new OtaFileSpec(safePath, sha, size));
            }
        } catch (Exception ex) {
            call.reject("Unable to parse OTA file list: " + ex.getMessage());
            return;
        }

        if (!hasIndexHtml) {
            call.reject("OTA manifest is missing index.html.");
            return;
        }

        if (!downloadInProgress.compareAndSet(false, true)) {
            call.reject("An update download is already in progress.");
            return;
        }

        downloadCancelled.set(false);

        executor.execute(() -> {
            File stagingDir = null;
            try {
                File otaRootDir = new File(getContext().getFilesDir(), OTA_BUNDLES_DIR);
                if (!otaRootDir.exists() && !otaRootDir.mkdirs()) {
                    call.reject("Unable to create local OTA bundle directory.");
                    return;
                }

                String shortHash = bundleHash.length() > 12 ? bundleHash.substring(0, 12) : bundleHash;
                File targetDir = new File(otaRootDir, "build_" + buildNumber + "_" + shortHash);
                stagingDir = new File(otaRootDir, "staging_" + System.currentTimeMillis());
                if (!stagingDir.mkdirs()) {
                    call.reject("Unable to create OTA staging directory.");
                    return;
                }
                final String stagingCanonical = stagingDir.getCanonicalPath();

                String activeOtaPath = resolveActiveOtaBasePath();
                File activeOtaDir = activeOtaPath != null ? new File(activeOtaPath) : null;
                AssetManager assetManager = getContext().getAssets();

                List<OtaPlannedItem> plan = new ArrayList<>(specs.size());
                List<OtaFileSpec> toDownload = new ArrayList<>();
                Map<String, OtaFileSpec> remainingZipLookup = new HashMap<>();
                long downloadTotalBytes = 0L;
                long savedBytes = 0L;
                int reusedCount = 0;

                for (OtaFileSpec spec : specs) {
                    if (downloadCancelled.get()) {
                        call.reject("Download cancelled.");
                        return;
                    }
                    File matchedLocal = null;
                    boolean matchedApk = false;

                    if (activeOtaDir != null) {
                        File candidate = new File(activeOtaDir, spec.relPath);
                        if (candidate.isFile()) {
                            String sha = computeFileSha256Lower(candidate);
                            if (spec.expectedSha256.equalsIgnoreCase(sha)) {
                                matchedLocal = candidate;
                            }
                        }
                    }

                    if (matchedLocal == null) {
                        String assetSha = computeAssetSha256Lower(assetManager, "public/" + spec.relPath);
                        if (spec.expectedSha256.equalsIgnoreCase(assetSha)) {
                            matchedApk = true;
                        }
                    }

                    if (matchedLocal != null || matchedApk) {
                        reusedCount++;
                        savedBytes += spec.expectedSize;
                    } else {
                        toDownload.add(spec);
                        remainingZipLookup.put(spec.relPath, spec);
                        downloadTotalBytes += spec.expectedSize;
                    }
                    plan.add(new OtaPlannedItem(spec, matchedLocal, matchedApk));
                }

                final int totalCount = specs.size();
                final int changedCount = toDownload.size();
                emitOtaProgress(
                    0L,
                    downloadTotalBytes,
                    "delta_downloading",
                    changedCount,
                    reusedCount,
                    totalCount,
                    savedBytes
                );

                // Step 1: Copy all unchanged files locally (0 network bytes downloaded)
                for (OtaPlannedItem item : plan) {
                    if (downloadCancelled.get()) {
                        call.reject("Download cancelled.");
                        return;
                    }
                    if (item.reusableLocalFile == null && !item.reusableFromApkAsset) {
                        continue;
                    }
                    File destFile = new File(stagingDir, item.spec.relPath);
                    if (!destFile.getCanonicalPath().startsWith(stagingCanonical + File.separator)) {
                        call.reject("Blocked invalid relative file path in OTA manifest.");
                        return;
                    }
                    if (item.reusableLocalFile != null) {
                        try (InputStream in = new BufferedInputStream(new FileInputStream(item.reusableLocalFile), 16 * 1024)) {
                            copyStreamToFile(in, destFile);
                        }
                    } else {
                        try (InputStream in = new BufferedInputStream(assetManager.open("public/" + item.spec.relPath), 16 * 1024)) {
                            copyStreamToFile(in, destFile);
                        }
                    }
                }

                // Step 2: Download ONLY changed / new files from rawBaseUrl (with ZIP fallback on HTTP error)
                long downloadedBytes = 0L;
                long lastEmitTime = 0L;
                boolean needZipFallback = false;

                if (isTrustedGitHubHttpsUrl(rawBaseUrl) && !toDownload.isEmpty()) {
                    for (OtaFileSpec spec : toDownload) {
                        if (downloadCancelled.get()) {
                            call.reject("Download cancelled.");
                            return;
                        }
                        File destFile = new File(stagingDir, spec.relPath);
                        if (!destFile.getCanonicalPath().startsWith(stagingCanonical + File.separator)) {
                            call.reject("Blocked invalid relative file path in OTA manifest.");
                            return;
                        }
                        File parent = destFile.getParentFile();
                        if (parent != null && !parent.exists() && !parent.mkdirs()) {
                            call.reject("Unable to create folder for updated file.");
                            return;
                        }

                        String fileUrl = encodeUrlPathSegments(rawBaseUrl, spec.relPath);
                        HttpURLConnection conn = null;
                        try {
                            conn = openTrustedConnection(fileUrl, "*/*");
                            int code = conn.getResponseCode();
                            if (code != HttpURLConnection.HTTP_OK) {
                                if (!bundleZipUrl.isEmpty() && isTrustedGitHubHttpsUrl(bundleZipUrl)) {
                                    needZipFallback = true;
                                    break;
                                }
                                call.reject("Server returned HTTP " + code + " for updated file " + spec.relPath);
                                return;
                            }

                            MessageDigest md = MessageDigest.getInstance("SHA-256");
                            try (InputStream in = new BufferedInputStream(conn.getInputStream(), 16 * 1024);
                                 FileOutputStream out = new FileOutputStream(destFile)) {
                                byte[] buf = new byte[16 * 1024];
                                int read;
                                while ((read = in.read(buf)) != -1) {
                                    if (downloadCancelled.get()) {
                                        call.reject("Download cancelled.");
                                        return;
                                    }
                                    out.write(buf, 0, read);
                                    md.update(buf, 0, read);
                                    downloadedBytes += read;
                                    long now = System.currentTimeMillis();
                                    if (now - lastEmitTime >= 100) {
                                        lastEmitTime = now;
                                        emitOtaProgress(
                                            downloadedBytes,
                                            downloadTotalBytes,
                                            "delta_downloading",
                                            changedCount,
                                            reusedCount,
                                            totalCount,
                                            savedBytes
                                        );
                                    }
                                }
                                out.flush();
                            }

                            String actualSha = bytesToHexLower(md.digest());
                            if (!spec.expectedSha256.equalsIgnoreCase(actualSha)) {
                                destFile.delete();
                                if (!bundleZipUrl.isEmpty() && isTrustedGitHubHttpsUrl(bundleZipUrl)) {
                                    needZipFallback = true;
                                    break;
                                }
                                call.reject("Checksum mismatch while verifying updated file: " + spec.relPath);
                                return;
                            }

                            remainingZipLookup.remove(spec.relPath);
                        } finally {
                            if (conn != null) {
                                conn.disconnect();
                            }
                        }
                    }
                } else if (!toDownload.isEmpty()) {
                    needZipFallback = true;
                }

                // Fallback: extract ONLY remaining missing files from compact web bundle ZIP if needed
                if (needZipFallback && !remainingZipLookup.isEmpty()) {
                    if (bundleZipUrl.isEmpty() || !isTrustedGitHubHttpsUrl(bundleZipUrl)) {
                        call.reject("Unable to download changed OTA files cleanly.");
                        return;
                    }
                    HttpURLConnection zipConn = null;
                    try {
                        zipConn = openTrustedConnection(bundleZipUrl, "application/octet-stream");
                        int code = zipConn.getResponseCode();
                        if (code != HttpURLConnection.HTTP_OK) {
                            call.reject("Server returned HTTP " + code + " while fetching OTA bundle archive.");
                            return;
                        }
                        long zipLen = Math.max(zipConn.getContentLengthLong(), downloadTotalBytes);
                        long zipRead = 0L;
                        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(zipConn.getInputStream(), 16 * 1024))) {
                            ZipEntry entry;
                            byte[] buf = new byte[16 * 1024];
                            while ((entry = zis.getNextEntry()) != null) {
                                if (downloadCancelled.get()) {
                                    call.reject("Download cancelled.");
                                    return;
                                }
                                if (entry.isDirectory()) {
                                    zis.closeEntry();
                                    continue;
                                }
                                String cleanName = sanitizeRelativeOtaPath(entry.getName());
                                OtaFileSpec needed = cleanName != null ? remainingZipLookup.get(cleanName) : null;
                                if (needed == null) {
                                    zis.closeEntry();
                                    continue;
                                }
                                File destFile = new File(stagingDir, cleanName);
                                if (!destFile.getCanonicalPath().startsWith(stagingCanonical + File.separator)) {
                                    call.reject("Blocked unsafe ZIP entry path: " + entry.getName());
                                    return;
                                }
                                File parent = destFile.getParentFile();
                                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                                    call.reject("Unable to prepare folder for " + cleanName);
                                    return;
                                }

                                MessageDigest md = MessageDigest.getInstance("SHA-256");
                                try (FileOutputStream out = new FileOutputStream(destFile)) {
                                    int read;
                                    while ((read = zis.read(buf)) != -1) {
                                        if (downloadCancelled.get()) {
                                            call.reject("Download cancelled.");
                                            return;
                                        }
                                        out.write(buf, 0, read);
                                        md.update(buf, 0, read);
                                        zipRead += read;
                                        long now = System.currentTimeMillis();
                                        if (now - lastEmitTime >= 100) {
                                            lastEmitTime = now;
                                            emitOtaProgress(
                                                zipRead,
                                                zipLen,
                                                "delta_downloading",
                                                changedCount,
                                                reusedCount,
                                                totalCount,
                                                savedBytes
                                            );
                                        }
                                    }
                                    out.flush();
                                }
                                downloadedBytes = Math.max(downloadedBytes, zipRead);
                                String actualSha = bytesToHexLower(md.digest());
                                if (!needed.expectedSha256.equalsIgnoreCase(actualSha)) {
                                    call.reject("Archive checksum mismatch for " + cleanName);
                                    return;
                                }
                                remainingZipLookup.remove(cleanName);
                                zis.closeEntry();
                            }
                        }
                    } finally {
                        if (zipConn != null) {
                            zipConn.disconnect();
                        }
                    }
                }

                // Step 3: Verify completeness & integrity of every single staged file before activation
                emitOtaProgress(
                    downloadedBytes,
                    Math.max(downloadTotalBytes, downloadedBytes),
                    "verifying",
                    changedCount,
                    reusedCount,
                    totalCount,
                    savedBytes
                );

                for (OtaFileSpec spec : specs) {
                    File stagedFile = new File(stagingDir, spec.relPath);
                    String actualSha = computeFileSha256Lower(stagedFile);
                    if (!spec.expectedSha256.equalsIgnoreCase(actualSha)) {
                        call.reject("Update verification failed for " + spec.relPath);
                        return;
                    }
                }

                // Step 4: Atomically promote staging -> target & activate Capacitor serverBasePath
                emitOtaProgress(
                    downloadedBytes,
                    Math.max(downloadTotalBytes, downloadedBytes),
                    "applying",
                    changedCount,
                    reusedCount,
                    totalCount,
                    savedBytes
                );

                if (targetDir.exists()) {
                    deleteRecursive(targetDir);
                }
                if (!stagingDir.renameTo(targetDir)) {
                    if (!copyDirectoryRecursive(stagingDir, targetDir)) {
                        call.reject("Unable to activate staged OTA update directory.");
                        return;
                    }
                    deleteRecursive(stagingDir);
                }
                stagingDir = null;

                File activatedIndex = new File(targetDir, "index.html");
                if (!activatedIndex.isFile()) {
                    call.reject("Activated OTA bundle is missing index.html.");
                    return;
                }

                final String activePath = targetDir.getAbsolutePath();
                getCapWebViewPrefs()
                    .edit()
                    .putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, activePath)
                    .commit();

                getPrefs()
                    .edit()
                    .putString(KEY_OTA_VERSION_NAME, versionName)
                    .putLong(KEY_OTA_BUILD_NUMBER, buildNumber)
                    .putString(KEY_OTA_BUNDLE_HASH, bundleHash)
                    .putLong(KEY_OTA_APPLIED_AT, System.currentTimeMillis())
                    .commit();

                // Clean up older inactive OTA bundle versions only (never touching databases/localStorage/user files)
                File[] siblingDirs = otaRootDir.listFiles();
                if (siblingDirs != null) {
                    for (File child : siblingDirs) {
                        if (!child.getName().equals(targetDir.getName())) {
                            deleteRecursive(child);
                        }
                    }
                }

                JSObject ret = new JSObject();
                ret.put("applied", true);
                ret.put("changedFilesCount", changedCount);
                ret.put("reusedFilesCount", reusedCount);
                ret.put("totalFilesCount", totalCount);
                ret.put("downloadedBytes", downloadedBytes);
                ret.put("savedBytes", savedBytes);
                ret.put("versionName", versionName);
                ret.put("buildNumber", buildNumber);
                ret.put("bundleHash", bundleHash);
                call.resolve(ret);

                if (getActivity() != null && bridge != null) {
                    getActivity().runOnUiThread(() -> {
                        try {
                            if (bridge.getWebView() != null) {
                                // Clears only cached HTTP/asset responses in memory, preserving localStorage, IndexedDB & SQLite
                                bridge.getWebView().clearCache(false);
                                bridge.getWebView().postDelayed(() -> bridge.setServerBasePath(activePath), 250L);
                            } else {
                                bridge.setServerBasePath(activePath);
                            }
                        } catch (Exception ignored) {
                            // Server base path is already persisted for next launch even if reload throws
                        }
                    });
                }
            } catch (Exception ex) {
                call.reject("Background delta update failed: " + ex.getMessage());
            } finally {
                if (stagingDir != null && stagingDir.exists()) {
                    deleteRecursive(stagingDir);
                }
                downloadInProgress.set(false);
            }
        });
    }

    @PluginMethod
    public void installCachedApk(PluginCall call) {
        long expectedVersionCode = call.getLong("expectedVersionCode", 0L);
        String expectedSha256 = call.getString("expectedSha256", "");
        long assetId = call.getLong("assetId", 0L);

        SharedPreferences prefs = getPrefs();
        String cachedPath = prefs.getString(KEY_CACHED_APK_PATH, "");
        if (cachedPath == null || cachedPath.isEmpty()) {
            call.reject("No downloaded update package found. Download the update first.");
            return;
        }

        CachedApkCandidate candidate = findAndValidateCachedApk(
            assetId,
            expectedVersionCode,
            0L,
            expectedSha256
        );
        if (candidate == null) {
            call.reject("Cached APK is incomplete, outdated, or corrupted. Tap Update Now to download it again.");
            return;
        }

        if (!canInstallPackages()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("needsInstallPermission", true);
            ret.put("downloaded", true);
            ret.put("reusedCache", true);
            ret.put("archiveVersionCode", candidate.verification.archiveVersionCode);
            call.resolve(ret);
            return;
        }

        executor.execute(() -> {
            if (!launchPackageInstallerSession(candidate.file, candidate.assetId)) {
                call.reject("Unable to open Android PackageInstaller.");
                return;
            }
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("downloaded", true);
            ret.put("reusedCache", true);
            ret.put("archiveVersionCode", candidate.verification.archiveVersionCode);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String downloadUrl = call.getString("url", "");
        String rawFileName = call.getString("fileName", "KhataPOS-update.apk");
        long expectedSize = call.getLong("expectedSize", 0L);
        long assetId = call.getLong("assetId", 0L);
        long expectedVersionCode = call.getLong("expectedVersionCode", 0L);
        String expectedSha256 = call.getString("expectedSha256", "");

        if (!isTrustedGitHubHttpsUrl(downloadUrl)) {
            call.reject("Update download URL must be a valid HTTPS GitHub release URL.");
            return;
        }
        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }
        if (!downloadInProgress.compareAndSet(false, true)) {
            call.reject("An update download is already in progress.");
            return;
        }

        downloadCancelled.set(false);
        final String safeFileName = expectedVersionCode > 0L
            ? "KhataPOS-build-" + expectedVersionCode + ".apk"
            : sanitizeApkName(rawFileName);

        executor.execute(() -> {
            HttpURLConnection conn = null;
            File tempFile = null;
            try {
                // Step 1: Check whether this exact build APK is already cached & intact BEFORE downloading
                CachedApkCandidate cached = findAndValidateCachedApk(
                    assetId,
                    expectedVersionCode,
                    expectedSize,
                    expectedSha256
                );
                if (cached != null) {
                    long cachedLen = cached.file.length();
                    emitProgress(cachedLen, cachedLen, "verifying");

                    if (!canInstallPackages()) {
                        JSObject ret = new JSObject();
                        ret.put("started", false);
                        ret.put("needsInstallPermission", true);
                        ret.put("downloaded", true);
                        ret.put("reusedCache", true);
                        ret.put("archiveVersionCode", cached.verification.archiveVersionCode);
                        call.resolve(ret);
                        return;
                    }

                    if (!launchPackageInstallerSession(cached.file, cached.assetId)) {
                        call.reject("Unable to start Android PackageInstaller.");
                        return;
                    }

                    JSObject ret = new JSObject();
                    ret.put("started", true);
                    ret.put("downloaded", true);
                    ret.put("reusedCache", true);
                    ret.put("archiveVersionCode", cached.verification.archiveVersionCode);
                    call.resolve(ret);
                    return;
                }

                File updatesDir = new File(getContext().getCacheDir(), "updates");
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    call.reject("Unable to prepare local update cache directory.");
                    return;
                }

                // Prune any older/invalid cached files only after cache validation confirmed no reuse
                File[] existing = updatesDir.listFiles();
                if (existing != null) {
                    for (File f : existing) {
                        if (f.isFile()) {
                            f.delete();
                        }
                    }
                }
                clearCachedApkPrefs(getPrefs());

                File targetFile = new File(updatesDir, safeFileName);
                tempFile = new File(updatesDir, safeFileName + ".part");
                String canonicalDir = updatesDir.getCanonicalPath();
                if (!targetFile.getCanonicalPath().startsWith(canonicalDir + File.separator)) {
                    call.reject("Invalid APK file path.");
                    return;
                }

                conn = openTrustedConnection(downloadUrl, "application/octet-stream");
                int code = conn.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK) {
                    call.reject("Download failed. Please try again. (HTTP " + code + ")");
                    return;
                }

                long contentLength = conn.getContentLengthLong();
                long totalBytes = contentLength > 0L ? contentLength : expectedSize;
                emitProgress(0L, totalBytes, "downloading");

                long downloadedBytes = 0L;
                long lastEmitTime = 0L;
                int lastEmitPct = -1;

                try (InputStream in = new BufferedInputStream(conn.getInputStream(), 16 * 1024);
                     FileOutputStream out = new FileOutputStream(tempFile)) {
                    byte[] buf = new byte[16 * 1024];
                    int bytesRead;
                    while ((bytesRead = in.read(buf)) != -1) {
                        if (downloadCancelled.get()) {
                            tempFile.delete();
                            call.reject("Download cancelled.");
                            return;
                        }
                        out.write(buf, 0, bytesRead);
                        downloadedBytes += bytesRead;

                        long now = System.currentTimeMillis();
                        int pct = totalBytes > 0
                            ? (int) Math.min(100, Math.round((downloadedBytes * 100.0) / totalBytes))
                            : 0;
                        if (now - lastEmitTime >= 120 || pct != lastEmitPct) {
                            lastEmitTime = now;
                            lastEmitPct = pct;
                            emitProgress(downloadedBytes, totalBytes, "downloading");
                        }
                    }
                    out.flush();
                }

                if ((contentLength > 0L && downloadedBytes != contentLength)
                    || (expectedSize > 0L && downloadedBytes != expectedSize)) {
                    tempFile.delete();
                    call.reject("Download failed. Incomplete APK received. Please try again.");
                    return;
                }

                if (targetFile.exists()) {
                    targetFile.delete();
                }
                if (!tempFile.renameTo(targetFile)) {
                    tempFile.delete();
                    call.reject("Unable to finalize downloaded APK file.");
                    return;
                }

                emitProgress(downloadedBytes, Math.max(totalBytes, downloadedBytes), "verifying");

                VerificationResult verification = verifyApkForInPlaceUpdate(
                    targetFile,
                    expectedVersionCode,
                    expectedSha256
                );
                if (!verification.valid) {
                    targetFile.delete();
                    clearCachedApkPrefs(getPrefs());
                    call.reject(verification.errorMessage);
                    return;
                }

                getPrefs().edit()
                    .putString(KEY_CACHED_APK_PATH, targetFile.getAbsolutePath())
                    .putLong(KEY_CACHED_ASSET_ID, assetId)
                    .putLong(KEY_CACHED_VERSION_CODE, verification.archiveVersionCode)
                    .putString(KEY_CACHED_APK_SHA256, verification.actualSha256 != null ? verification.actualSha256 : "")
                    .putLong(KEY_CACHED_EXPECTED_SIZE, targetFile.length())
                    .commit();

                if (!canInstallPackages()) {
                    JSObject ret = new JSObject();
                    ret.put("started", false);
                    ret.put("needsInstallPermission", true);
                    ret.put("downloaded", true);
                    ret.put("reusedCache", false);
                    ret.put("archiveVersionCode", verification.archiveVersionCode);
                    call.resolve(ret);
                    return;
                }

                if (!launchPackageInstallerSession(targetFile, assetId)) {
                    call.reject("Unable to start Android PackageInstaller.");
                    return;
                }

                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("downloaded", true);
                ret.put("reusedCache", false);
                ret.put("archiveVersionCode", verification.archiveVersionCode);
                call.resolve(ret);
            } catch (Exception ex) {
                if (tempFile != null && tempFile.exists()) {
                    tempFile.delete();
                }
                String msg = ex.getMessage();
                if (msg != null && msg.toLowerCase(Locale.US).contains("cancel")) {
                    call.reject("Download cancelled.");
                } else {
                    call.reject("Download failed. Please try again.");
                }
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
                downloadInProgress.set(false);
            }
        });
    }
}
