package com.khatapos.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.drawable.ColorDrawable;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.print.pdf.PrintedPdfDocument;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

@CapacitorPlugin(name = "ReceiptBridge")
public class ReceiptBridgePlugin extends Plugin {

    private static final int MAX_DECODED_BYTES = 48 * 1024 * 1024;
    private static final int MAX_BACKUP_BYTES = 48 * 1024 * 1024;
    private static final long CACHE_TTL_MS = 24L * 60L * 60L * 1000L;
    private static final String BACKUP_PREFS_NAME = "khatapos_backup_prefs";
    private static final String PREF_BACKUP_FOLDER_URI = "backup_folder_uri";
    private static final String PREF_BACKUP_FOLDER_LABEL = "backup_folder_label";
    private static final String THEME_PREFS_NAME = "khatapos_theme_prefs";
    private static final String PREF_COLOR_THEME = "color_theme";
    private static final String PREF_LAUNCHER_ICON_THEME = "launcher_icon_theme";
    private static final String PREF_STATUS_BAR_COLOR = "status_bar_color";
    private static final String PREF_NAV_BAR_COLOR = "nav_bar_color";
    private static final String PREF_LIGHT_NAV_ICONS = "light_nav_icons";
    private static final String PREF_SPLASH_BG_COLOR = "splash_bg_color";
    private static final String DEFAULT_EMERALD_HEX = "#047857";
    private static final String DEFAULT_NAV_HEX = "#ffffff";
    private static final String[][] LAUNCHER_THEME_ALIASES = new String[][] {
        { "default", ".MainActivityDefault" },
        { "blue", ".MainActivityBlue" },
        { "violet", ".MainActivityViolet" },
        { "gold", ".MainActivityGold" },
        { "turquoise", ".MainActivityTurquoise" },
        { "midnight", ".MainActivityMidnight" },
        { "cream", ".MainActivityCream" },
    };

    private static String sanitizeHexOrDefault(String hex, String fallbackHex) {
        if (hex != null) {
            String trimmed = hex.trim();
            if (!trimmed.isEmpty()) {
                try {
                    Color.parseColor(trimmed);
                    return trimmed;
                } catch (IllegalArgumentException ignored) {
                    // Fall through to default
                }
            }
        }
        return fallbackHex;
    }

    private static String normalizeColorThemeKey(String rawTheme) {
        if (rawTheme == null) return "default";
        String candidate = rawTheme.trim().toLowerCase(Locale.ROOT);
        for (String[] pair : LAUNCHER_THEME_ALIASES) {
            if (pair[0].equals(candidate)) {
                return pair[0];
            }
        }
        return "default";
    }

    private static String resolveDefaultSplashHexForTheme(String colorTheme) {
        switch (normalizeColorThemeKey(colorTheme)) {
            case "blue":
                return "#0369a1";
            case "violet":
                return "#5b21b6";
            case "gold":
            case "cream":
                return "#92400e";
            case "turquoise":
                return "#0f766e";
            case "midnight":
                return "#131321";
            default:
                return DEFAULT_EMERALD_HEX;
        }
    }

    private static int resolveLaunchStyleResIdForTheme(String colorTheme) {
        switch (normalizeColorThemeKey(colorTheme)) {
            case "blue":
                return R.style.AppTheme_Launch_Blue;
            case "violet":
                return R.style.AppTheme_Launch_Violet;
            case "gold":
                return R.style.AppTheme_Launch_Gold;
            case "turquoise":
                return R.style.AppTheme_Launch_Turquoise;
            case "midnight":
                return R.style.AppTheme_Launch_Midnight;
            case "cream":
                return R.style.AppTheme_Launch_Cream;
            default:
                return R.style.AppTheme_Launch_Default;
        }
    }

    static int getPersistedLaunchStyleResId(Context context) {
        if (context == null) return R.style.AppTheme_Launch_Default;
        SharedPreferences prefs = context.getSharedPreferences(THEME_PREFS_NAME, Context.MODE_PRIVATE);
        String colorTheme = normalizeColorThemeKey(prefs.getString(PREF_COLOR_THEME, "default"));
        return resolveLaunchStyleResIdForTheme(colorTheme);
    }

    static void applyPersistedActivityTheme(Activity activity) {
        if (activity == null) return;
        SharedPreferences prefs = activity.getSharedPreferences(THEME_PREFS_NAME, Context.MODE_PRIVATE);
        String colorTheme = normalizeColorThemeKey(prefs.getString(PREF_COLOR_THEME, "default"));
        activity.setTheme(resolveLaunchStyleResIdForTheme(colorTheme));
        applyPersistedSystemBarTheme(activity, null);
    }

    static void applySystemBarColorsOnUiThread(
        Activity activity,
        WebView webView,
        String statusHex,
        String navHex,
        boolean lightNavIcons,
        String splashBgHex
    ) {
        if (activity == null) return;
        Window window = activity.getWindow();
        if (window == null) return;

        int statusColor = Color.parseColor(sanitizeHexOrDefault(statusHex, DEFAULT_EMERALD_HEX));
        int navColor = Color.parseColor(sanitizeHexOrDefault(navHex, DEFAULT_NAV_HEX));
        int bgColor = Color.parseColor(sanitizeHexOrDefault(splashBgHex, DEFAULT_EMERALD_HEX));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(statusColor);
            window.setNavigationBarColor(navColor);
        }

        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
            window,
            window.getDecorView()
        );
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(lightNavIcons);
        }

        window.setBackgroundDrawable(new ColorDrawable(bgColor));
        window.getDecorView().setBackgroundColor(bgColor);
        if (webView != null) {
            webView.setBackgroundColor(bgColor);
        }
    }

    static void applyPersistedSystemBarTheme(Activity activity, WebView webView) {
        if (activity == null) return;
        SharedPreferences prefs = activity.getSharedPreferences(THEME_PREFS_NAME, Context.MODE_PRIVATE);
        String colorTheme = normalizeColorThemeKey(prefs.getString(PREF_COLOR_THEME, "default"));
        String fallbackSplashHex = resolveDefaultSplashHexForTheme(colorTheme);
        String statusHex = prefs.getString(PREF_STATUS_BAR_COLOR, fallbackSplashHex);
        String navHex = prefs.getString(
            PREF_NAV_BAR_COLOR,
            "midnight".equals(colorTheme) ? "#131321" : DEFAULT_NAV_HEX
        );
        boolean lightNavIcons = prefs.getBoolean(PREF_LIGHT_NAV_ICONS, !"midnight".equals(colorTheme));
        String splashBgHex = prefs.getString(PREF_SPLASH_BG_COLOR, fallbackSplashHex);
        applySystemBarColorsOnUiThread(activity, webView, statusHex, navHex, lightNavIcons, splashBgHex);
    }

    private static byte[] decodeBase64Payload(String rawInput) {
        if (rawInput == null || rawInput.trim().isEmpty()) {
            return null;
        }
        String payload = rawInput.trim();
        int commaIdx = payload.indexOf(',');
        if (payload.startsWith("data:") && commaIdx > 0) {
            payload = payload.substring(commaIdx + 1);
        }
        try {
            byte[] decoded = Base64.decode(payload, Base64.DEFAULT);
            if (decoded == null || decoded.length == 0 || decoded.length > MAX_DECODED_BYTES) {
                return null;
            }
            return decoded;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private static String sanitizeFileName(String rawName, String fallback) {
        if (rawName == null || rawName.trim().isEmpty()) {
            return fallback;
        }
        String cleaned = rawName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (cleaned.startsWith(".")) {
            cleaned = cleaned.substring(1);
        }
        if (cleaned.isEmpty()) {
            return fallback;
        }
        return cleaned;
    }

    private static void pruneOldSharedFiles(File shareDir) {
        File[] files = shareDir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - CACHE_TTL_MS;
        for (File file : files) {
            if (file.isFile() && file.lastModified() < cutoff) {
                // Best-effort cleanup of expired cache artifacts
                file.delete();
            }
        }
    }

    private SharedPreferences getBackupPrefs() {
        return getContext().getSharedPreferences(BACKUP_PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static String formatTreeDocLabel(String treeDocId, String queriedName) {
        if (queriedName != null && !queriedName.trim().isEmpty()) {
            if (treeDocId != null && treeDocId.startsWith("primary:")) {
                String rel = treeDocId.substring("primary:".length());
                if (!rel.isEmpty()) {
                    return "Internal Storage / " + rel;
                }
            }
            return queriedName.trim();
        }
        if (treeDocId != null && !treeDocId.trim().isEmpty()) {
            if (treeDocId.startsWith("primary:")) {
                String rel = treeDocId.substring("primary:".length());
                return rel.isEmpty() ? "Internal Storage" : "Internal Storage / " + rel;
            }
            int colon = treeDocId.indexOf(':');
            if (colon >= 0 && colon + 1 < treeDocId.length()) {
                return treeDocId.substring(colon + 1);
            }
            return treeDocId;
        }
        return "Selected Backup Folder";
    }

    private static final class FolderVerificationResult {
        final boolean accessible;
        final String folderLabel;
        final String error;

        FolderVerificationResult(boolean accessible, String folderLabel, String error) {
            this.accessible = accessible;
            this.folderLabel = folderLabel;
            this.error = error;
        }
    }

    private FolderVerificationResult verifyTreeUriAccessible(Uri treeUri) {
        if (treeUri == null) {
            return new FolderVerificationResult(false, "", "No backup folder selected.");
        }

        ContentResolver resolver = getContext().getContentResolver();
        boolean hasPersistedRead = false;
        boolean hasPersistedWrite = false;
        String targetStr = treeUri.toString();
        for (UriPermission perm : resolver.getPersistedUriPermissions()) {
            if (perm.getUri() != null && targetStr.equals(perm.getUri().toString())) {
                hasPersistedRead = perm.isReadPermission();
                hasPersistedWrite = perm.isWritePermission();
                break;
            }
        }
        if (!hasPersistedRead || !hasPersistedWrite) {
            return new FolderVerificationResult(
                false,
                "",
                "Folder read/write permission was revoked. Please select the backup folder again."
            );
        }

        try {
            String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
            Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId);
            String[] docProjection = new String[] {
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_FLAGS
            };

            String queriedName = null;
            String mimeType = null;
            int flags = -1;
            try (Cursor cursor = resolver.query(docUri, docProjection, null, null, null)) {
                if (cursor == null || !cursor.moveToFirst()) {
                    return new FolderVerificationResult(
                        false,
                        "",
                        "Backup folder no longer exists or cannot be opened."
                    );
                }
                int nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    queriedName = cursor.getString(nameIdx);
                }
                int mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) {
                    mimeType = cursor.getString(mimeIdx);
                }
                int flagsIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_FLAGS);
                if (flagsIdx >= 0 && !cursor.isNull(flagsIdx)) {
                    flags = cursor.getInt(flagsIdx);
                }
            }

            if (mimeType != null && !DocumentsContract.Document.MIME_TYPE_DIR.equals(mimeType)) {
                return new FolderVerificationResult(
                    false,
                    "",
                    "Selected backup path is not a folder."
                );
            }
            if (flags >= 0 && (flags & DocumentsContract.Document.FLAG_DIR_SUPPORTS_CREATE) == 0) {
                return new FolderVerificationResult(
                    false,
                    "",
                    "Selected folder is read-only. Choose a writable folder such as Documents or Downloads."
                );
            }

            // Verify child directory listing works
            Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, treeDocId);
            try (Cursor childCursor = resolver.query(
                childrenUri,
                new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID },
                null,
                null,
                null
            )) {
                if (childCursor == null) {
                    return new FolderVerificationResult(
                        false,
                        "",
                        "Unable to list files inside the selected backup folder."
                    );
                }
            }

            return new FolderVerificationResult(
                true,
                formatTreeDocLabel(treeDocId, queriedName),
                ""
            );
        } catch (Exception ex) {
            return new FolderVerificationResult(
                false,
                "",
                "Unable to access backup folder: " + ex.getMessage()
            );
        }
    }

    private static final class FolderBackupEntry {
        final String documentId;
        final String documentUri;
        final String fileName;
        final long sizeBytes;
        final long lastModified;

        FolderBackupEntry(
            String documentId,
            String documentUri,
            String fileName,
            long sizeBytes,
            long lastModified
        ) {
            this.documentId = documentId;
            this.documentUri = documentUri;
            this.fileName = fileName;
            this.sizeBytes = sizeBytes;
            this.lastModified = lastModified;
        }
    }

    private List<FolderBackupEntry> queryJsonBackupsInTree(Uri treeUri) {
        List<FolderBackupEntry> entries = new ArrayList<>();
        ContentResolver resolver = getContext().getContentResolver();
        String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, treeDocId);
        String[] projection = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };

        try (Cursor cursor = resolver.query(childrenUri, projection, null, null, null)) {
            if (cursor == null) {
                return entries;
            }
            int idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
            int nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            int modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
            int mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);

            while (cursor.moveToNext()) {
                String docId = idIdx >= 0 ? cursor.getString(idIdx) : null;
                String displayName = nameIdx >= 0 ? cursor.getString(nameIdx) : null;
                String mime = mimeIdx >= 0 ? cursor.getString(mimeIdx) : null;
                long size = sizeIdx >= 0 && !cursor.isNull(sizeIdx) ? cursor.getLong(sizeIdx) : 0L;
                long modified = modIdx >= 0 && !cursor.isNull(modIdx) ? cursor.getLong(modIdx) : 0L;

                if (docId == null || displayName == null) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) continue;
                String trimmedName = displayName.trim();
                String lower = trimmedName.toLowerCase(Locale.US);
                if (trimmedName.startsWith(".") || !lower.endsWith(".json")) continue;

                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                entries.add(
                    new FolderBackupEntry(
                        docId,
                        docUri.toString(),
                        trimmedName,
                        Math.max(0L, size),
                        Math.max(0L, modified)
                    )
                );
            }
        }

        Collections.sort(entries, (a, b) -> {
            int cmp = Long.compare(b.lastModified, a.lastModified);
            if (cmp != 0) return cmp;
            return b.fileName.compareToIgnoreCase(a.fileName);
        });
        return entries;
    }

    private String pickNonOverwritingFileName(Uri treeUri, String requestedName) {
        String safe = sanitizeFileName(requestedName, "KhataPOS_Backup.json");
        if (!safe.toLowerCase(Locale.US).endsWith(".json")) {
            safe = safe + ".json";
        }
        List<FolderBackupEntry> existing = queryJsonBackupsInTree(treeUri);
        Set<String> existingLower = new HashSet<>();
        for (FolderBackupEntry entry : existing) {
            existingLower.add(entry.fileName.toLowerCase(Locale.US));
        }
        if (!existingLower.contains(safe.toLowerCase(Locale.US))) {
            return safe;
        }
        String stem = safe.substring(0, safe.length() - 5);
        for (int n = 2; n < 1000; n++) {
            String candidate = stem + "_" + String.format(Locale.US, "%02d", n) + ".json";
            if (!existingLower.contains(candidate.toLowerCase(Locale.US))) {
                return candidate;
            }
        }
        return stem + "_" + System.currentTimeMillis() + ".json";
    }

    @PluginMethod
    public void getBackupFolderStatus(PluginCall call) {
        SharedPreferences prefs = getBackupPrefs();
        String uriStr = prefs.getString(PREF_BACKUP_FOLDER_URI, null);
        String savedLabel = prefs.getString(PREF_BACKUP_FOLDER_LABEL, "");
        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("configured", false);
            ret.put("accessible", false);
            ret.put("folderUri", "");
            ret.put("folderLabel", "");
            call.resolve(ret);
            return;
        }

        Uri treeUri = Uri.parse(uriStr);
        FolderVerificationResult check = verifyTreeUriAccessible(treeUri);
        String label = (check.folderLabel != null && !check.folderLabel.isEmpty())
            ? check.folderLabel
            : savedLabel;
        if (check.accessible && label != null && !label.isEmpty() && !label.equals(savedLabel)) {
            prefs.edit().putString(PREF_BACKUP_FOLDER_LABEL, label).apply();
        }

        JSObject ret = new JSObject();
        ret.put("configured", true);
        ret.put("accessible", check.accessible);
        ret.put("folderUri", uriStr);
        ret.put("folderLabel", label != null ? label : "Selected Backup Folder");
        if (!check.accessible && check.error != null && !check.error.isEmpty()) {
            ret.put("error", check.error);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void selectBackupFolder(PluginCall call) {
        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            String existingUriStr = getBackupPrefs().getString(PREF_BACKUP_FOLDER_URI, null);
            if (existingUriStr != null && !existingUriStr.trim().isEmpty()) {
                try {
                    intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, Uri.parse(existingUriStr));
                } catch (Exception ignored) {
                    // Best-effort initial folder hint
                }
            }
        }

        try {
            startActivityForResult(call, intent, "handleSelectBackupFolderResult");
        } catch (Exception ex) {
            call.reject("Unable to open folder selector: " + ex.getMessage());
        }
    }

    @ActivityCallback
    private void handleSelectBackupFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("selected", false);
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }

        Uri treeUri = result.getData().getData();
        ContentResolver resolver = getContext().getContentResolver();
        int takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        try {
            resolver.takePersistableUriPermission(treeUri, takeFlags);
        } catch (SecurityException secEx) {
            int dataFlags = result.getData().getFlags() & takeFlags;
            if (dataFlags != 0) {
                try {
                    resolver.takePersistableUriPermission(treeUri, dataFlags);
                } catch (SecurityException ignored) {
                    call.reject("Android denied persistent folder permissions: " + secEx.getMessage());
                    return;
                }
            } else {
                call.reject("Android denied persistent folder permissions: " + secEx.getMessage());
                return;
            }
        }

        FolderVerificationResult check = verifyTreeUriAccessible(treeUri);
        if (!check.accessible) {
            call.reject(check.error != null && !check.error.isEmpty()
                ? check.error
                : "Selected backup folder is not readable and writable.");
            return;
        }

        String label = check.folderLabel != null && !check.folderLabel.isEmpty()
            ? check.folderLabel
            : "Selected Backup Folder";
        getBackupPrefs()
            .edit()
            .putString(PREF_BACKUP_FOLDER_URI, treeUri.toString())
            .putString(PREF_BACKUP_FOLDER_LABEL, label)
            .apply();

        JSObject ret = new JSObject();
        ret.put("selected", true);
        ret.put("cancelled", false);
        ret.put("folderUri", treeUri.toString());
        ret.put("folderLabel", label);
        call.resolve(ret);
    }

    @PluginMethod
    public void saveBackupToFolder(PluginCall call) {
        final String rawFileName = call.getString("fileName", "KhataPOS_Backup.json");
        final String jsonContent = call.getString("jsonContent");
        if (jsonContent == null || jsonContent.trim().isEmpty()) {
            call.reject("Backup payload is empty.");
            return;
        }

        SharedPreferences prefs = getBackupPrefs();
        final String uriStr = prefs.getString(PREF_BACKUP_FOLDER_URI, null);
        final String savedLabel = prefs.getString(PREF_BACKUP_FOLDER_LABEL, "");
        if (uriStr == null || uriStr.trim().isEmpty()) {
            call.reject("No backup folder selected. Please select a backup folder first.");
            return;
        }

        final byte[] payloadBytes = jsonContent.getBytes(StandardCharsets.UTF_8);
        if (payloadBytes.length == 0 || payloadBytes.length > MAX_BACKUP_BYTES) {
            call.reject("Backup size is invalid or exceeds storage safety limits.");
            return;
        }

        final Uri treeUri = Uri.parse(uriStr);
        new Thread(() -> {
            FolderVerificationResult check = verifyTreeUriAccessible(treeUri);
            if (!check.accessible) {
                call.reject(check.error != null && !check.error.isEmpty()
                    ? check.error
                    : "Backup folder is no longer accessible. Please select a folder again.");
                return;
            }

            ContentResolver resolver = getContext().getContentResolver();
            Uri createdUri = null;
            try {
                String uniqueName = pickNonOverwritingFileName(treeUri, rawFileName);
                Uri parentDocUri = DocumentsContract.buildDocumentUriUsingTree(
                    treeUri,
                    DocumentsContract.getTreeDocumentId(treeUri)
                );
                createdUri = DocumentsContract.createDocument(
                    resolver,
                    parentDocUri,
                    "application/json",
                    uniqueName
                );
                if (createdUri == null) {
                    call.reject("Unable to create backup file in selected folder.");
                    return;
                }

                try (OutputStream out = resolver.openOutputStream(createdUri, "w")) {
                    if (out == null) {
                        throw new IOException("Output stream unavailable for backup file");
                    }
                    out.write(payloadBytes);
                    out.flush();
                }

                // Read-back verification to confirm complete, non-empty file persisted cleanly
                long verifiedBytes = 0L;
                int firstNonSpaceByte = -1;
                byte[] buffer = new byte[8192];
                try (InputStream in = resolver.openInputStream(createdUri)) {
                    if (in == null) {
                        throw new IOException("Unable to verify created backup file");
                    }
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        verifiedBytes += read;
                        if (firstNonSpaceByte == -1) {
                            for (int i = 0; i < read; i++) {
                                byte b = buffer[i];
                                if (b != ' ' && b != '\n' && b != '\r' && b != '\t') {
                                    firstNonSpaceByte = b & 0xFF;
                                    break;
                                }
                            }
                        }
                    }
                }

                if (verifiedBytes != payloadBytes.length || verifiedBytes <= 0 || firstNonSpaceByte != '{') {
                    throw new IOException(
                        "Backup verification failed (wrote " + payloadBytes.length + " bytes, read back " + verifiedBytes + " bytes)"
                    );
                }

                String actualName = uniqueName;
                long modTime = System.currentTimeMillis();
                try (Cursor meta = resolver.query(
                    createdUri,
                    new String[] {
                        OpenableColumns.DISPLAY_NAME,
                        DocumentsContract.Document.COLUMN_LAST_MODIFIED
                    },
                    null,
                    null,
                    null
                )) {
                    if (meta != null && meta.moveToFirst()) {
                        int nIdx = meta.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (nIdx >= 0 && !meta.isNull(nIdx)) {
                            String reportedName = meta.getString(nIdx);
                            if (reportedName != null && !reportedName.trim().isEmpty()) {
                                actualName = reportedName.trim();
                            }
                        }
                        int mIdx = meta.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                        if (mIdx >= 0 && !meta.isNull(mIdx)) {
                            long mVal = meta.getLong(mIdx);
                            if (mVal > 0L) modTime = mVal;
                        }
                    }
                } catch (Exception ignored) {
                    // Use uniqueName & current timestamp if provider omits metadata
                }

                String folderLabel = (check.folderLabel != null && !check.folderLabel.isEmpty())
                    ? check.folderLabel
                    : savedLabel;

                JSObject ret = new JSObject();
                ret.put("saved", true);
                ret.put("cancelled", false);
                ret.put("fileName", actualName);
                ret.put("documentUri", createdUri.toString());
                ret.put("sizeBytes", verifiedBytes);
                ret.put("lastModified", modTime);
                ret.put("folderUri", treeUri.toString());
                ret.put("folderLabel", folderLabel != null ? folderLabel : "Selected Backup Folder");
                call.resolve(ret);
            } catch (Exception ex) {
                if (createdUri != null) {
                    try {
                        DocumentsContract.deleteDocument(resolver, createdUri);
                    } catch (Exception ignored) {
                        // Ignore best-effort cleanup of failed partial write
                    }
                }
                call.reject("Failed to save backup into folder: " + ex.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void listBackupsInFolder(PluginCall call) {
        SharedPreferences prefs = getBackupPrefs();
        final String uriStr = prefs.getString(PREF_BACKUP_FOLDER_URI, null);
        final String savedLabel = prefs.getString(PREF_BACKUP_FOLDER_LABEL, "");
        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("configured", false);
            ret.put("accessible", false);
            ret.put("folderUri", "");
            ret.put("folderLabel", "");
            ret.put("files", new JSArray());
            call.resolve(ret);
            return;
        }

        final Uri treeUri = Uri.parse(uriStr);
        new Thread(() -> {
            FolderVerificationResult check = verifyTreeUriAccessible(treeUri);
            if (!check.accessible) {
                JSObject ret = new JSObject();
                ret.put("configured", true);
                ret.put("accessible", false);
                ret.put("folderUri", uriStr);
                ret.put("folderLabel", savedLabel != null ? savedLabel : "Selected Backup Folder");
                ret.put("error", check.error);
                ret.put("files", new JSArray());
                call.resolve(ret);
                return;
            }

            try {
                List<FolderBackupEntry> entries = queryJsonBackupsInTree(treeUri);
                JSArray arr = new JSArray();
                for (FolderBackupEntry entry : entries) {
                    JSObject item = new JSObject();
                    item.put("documentId", entry.documentId);
                    item.put("documentUri", entry.documentUri);
                    item.put("fileName", entry.fileName);
                    item.put("sizeBytes", entry.sizeBytes);
                    item.put("lastModified", entry.lastModified);
                    arr.put(item);
                }

                String label = (check.folderLabel != null && !check.folderLabel.isEmpty())
                    ? check.folderLabel
                    : savedLabel;

                JSObject ret = new JSObject();
                ret.put("configured", true);
                ret.put("accessible", true);
                ret.put("folderUri", uriStr);
                ret.put("folderLabel", label != null ? label : "Selected Backup Folder");
                ret.put("files", arr);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Unable to read backup history from folder: " + ex.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void readBackupFromFolder(PluginCall call) {
        final String docUriStr = call.getString("documentUri", "");
        if (docUriStr == null || docUriStr.trim().isEmpty()) {
            call.reject("Backup file URI is required.");
            return;
        }

        SharedPreferences prefs = getBackupPrefs();
        final String treeUriStr = prefs.getString(PREF_BACKUP_FOLDER_URI, null);
        if (treeUriStr == null || treeUriStr.trim().isEmpty()) {
            call.reject("No backup folder is currently configured.");
            return;
        }

        final Uri treeUri = Uri.parse(treeUriStr);
        final Uri docUri = Uri.parse(docUriStr.trim());
        if (docUri.getAuthority() == null || !docUri.getAuthority().equals(treeUri.getAuthority())) {
            call.reject("Selected backup file does not belong to the configured folder.");
            return;
        }

        new Thread(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            try {
                String fileName = "KhataPOS_Backup.json";
                long lastModified = 0L;
                try (Cursor meta = resolver.query(
                    docUri,
                    new String[] {
                        OpenableColumns.DISPLAY_NAME,
                        DocumentsContract.Document.COLUMN_LAST_MODIFIED
                    },
                    null,
                    null,
                    null
                )) {
                    if (meta != null && meta.moveToFirst()) {
                        int nIdx = meta.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (nIdx >= 0 && !meta.isNull(nIdx)) {
                            String reportedName = meta.getString(nIdx);
                            if (reportedName != null && !reportedName.trim().isEmpty()) {
                                fileName = reportedName.trim();
                            }
                        }
                        int mIdx = meta.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                        if (mIdx >= 0 && !meta.isNull(mIdx)) {
                            lastModified = meta.getLong(mIdx);
                        }
                    }
                }

                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buffer = new byte[16384];
                int totalRead = 0;
                try (InputStream in = resolver.openInputStream(docUri)) {
                    if (in == null) {
                        call.reject("Unable to open selected backup file.");
                        return;
                    }
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        totalRead += read;
                        if (totalRead > MAX_BACKUP_BYTES) {
                            call.reject("Backup file exceeds maximum supported size.");
                            return;
                        }
                        baos.write(buffer, 0, read);
                    }
                }

                if (totalRead == 0) {
                    call.reject("Selected backup file is empty.");
                    return;
                }

                String jsonContent = new String(baos.toByteArray(), StandardCharsets.UTF_8);
                JSObject ret = new JSObject();
                ret.put("fileName", fileName);
                ret.put("documentUri", docUri.toString());
                ret.put("jsonContent", jsonContent);
                ret.put("sizeBytes", totalRead);
                ret.put("lastModified", lastModified);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Unable to read backup file: " + ex.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String rawBase64 = call.getString("base64Data", "");
        String rawFileName = call.getString("fileName", "KhataPOS_Receipt.png");
        String mimeType = call.getString("mimeType", "image/png");
        String title = call.getString("title", "Share Receipt");
        String text = call.getString("text", "");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        byte[] bytes = decodeBase64Payload(rawBase64);
        if (bytes == null) {
            call.reject("Invalid receipt data payload");
            return;
        }

        String safeName = sanitizeFileName(rawFileName, "KhataPOS_Receipt.png");
        String safeMime = (mimeType == null || mimeType.trim().isEmpty()) ? "image/png" : mimeType.trim();

        try {
            File shareDir = new File(getContext().getCacheDir(), "shared_receipts");
            if (!shareDir.exists() && !shareDir.mkdirs()) {
                call.reject("Unable to prepare temporary share directory");
                return;
            }
            pruneOldSharedFiles(shareDir);

            File targetFile = new File(shareDir, safeName);
            String canonicalDir = shareDir.getCanonicalPath();
            String canonicalTarget = targetFile.getCanonicalPath();
            if (!canonicalTarget.startsWith(canonicalDir + File.separator)) {
                call.reject("Invalid file path");
                return;
            }

            try (FileOutputStream fos = new FileOutputStream(targetFile)) {
                fos.write(bytes);
                fos.flush();
            }

            Uri contentUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                targetFile
            );

            getActivity().runOnUiThread(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType(safeMime);
                    sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                    if (text != null && !text.trim().isEmpty()) {
                        sendIntent.putExtra(Intent.EXTRA_TEXT, text.trim());
                    }
                    sendIntent.setClipData(ClipData.newUri(
                        getContext().getContentResolver(),
                        safeName,
                        contentUri
                    ));
                    sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                    Intent chooser = Intent.createChooser(
                        sendIntent,
                        (title != null && !title.trim().isEmpty()) ? title : "Share Receipt"
                    );
                    chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    getActivity().startActivity(chooser);

                    JSObject ret = new JSObject();
                    ret.put("shared", true);
                    call.resolve(ret);
                } catch (Exception ex) {
                    call.reject("Unable to open share sheet: " + ex.getMessage());
                }
            });
        } catch (IOException ex) {
            call.reject("Failed to write share file: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void printReceipt(PluginCall call) {
        String rawBase64 = call.getString("base64Data", "");
        String rawJobName = call.getString("jobName", "KhataPOS Receipt");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        byte[] bytes = decodeBase64Payload(rawBase64);
        if (bytes == null) {
            call.reject("Invalid receipt image payload");
            return;
        }

        final Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        if (bitmap == null) {
            call.reject("Unable to decode receipt bitmap");
            return;
        }

        final String safeJobName = (rawJobName != null && !rawJobName.trim().isEmpty())
            ? rawJobName.trim()
            : "KhataPOS Receipt";

        getActivity().runOnUiThread(() -> {
            try {
                PrintManager printManager = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                if (printManager == null) {
                    bitmap.recycle();
                    call.reject("Android Print service unavailable");
                    return;
                }

                PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
                    private PrintAttributes currentAttributes;

                    @Override
                    public void onLayout(
                        PrintAttributes oldAttributes,
                        PrintAttributes newAttributes,
                        CancellationSignal cancellationSignal,
                        LayoutResultCallback callback,
                        Bundle extras
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onLayoutCancelled();
                            return;
                        }
                        currentAttributes = newAttributes;
                        PrintDocumentInfo info = new PrintDocumentInfo.Builder(safeJobName)
                            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                            .setPageCount(1)
                            .build();
                        callback.onLayoutFinished(info, true);
                    }

                    @Override
                    public void onWrite(
                        PageRange[] pages,
                        ParcelFileDescriptor destination,
                        CancellationSignal cancellationSignal,
                        WriteResultCallback callback
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onWriteCancelled();
                            return;
                        }

                        PrintedPdfDocument pdfDocument = new PrintedPdfDocument(
                            getContext(),
                            currentAttributes != null ? currentAttributes : new PrintAttributes.Builder().build()
                        );
                        try {
                            PdfDocument.Page page = pdfDocument.startPage(0);
                            Canvas canvas = page.getCanvas();
                            canvas.drawColor(Color.WHITE);

                            float margin = 18f;
                            float availW = Math.max(40f, canvas.getWidth() - margin * 2f);
                            float availH = Math.max(40f, canvas.getHeight() - margin * 2f);
                            float scale = Math.min(availW / bitmap.getWidth(), availH / bitmap.getHeight());
                            float drawW = bitmap.getWidth() * scale;
                            float drawH = bitmap.getHeight() * scale;
                            float left = (canvas.getWidth() - drawW) / 2f;
                            float top = margin;

                            Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                            canvas.drawBitmap(
                                bitmap,
                                null,
                                new RectF(left, top, left + drawW, top + drawH),
                                paint
                            );
                            pdfDocument.finishPage(page);

                            try (FileOutputStream out = new FileOutputStream(destination.getFileDescriptor())) {
                                pdfDocument.writeTo(out);
                            }
                            callback.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
                        } catch (Exception ex) {
                            callback.onWriteFailed(ex.getMessage());
                        } finally {
                            pdfDocument.close();
                        }
                    }

                    @Override
                    public void onFinish() {
                        super.onFinish();
                        if (!bitmap.isRecycled()) {
                            bitmap.recycle();
                        }
                    }
                };

                printManager.print(safeJobName, adapter, null);
                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception ex) {
                if (!bitmap.isRecycled()) {
                    bitmap.recycle();
                }
                call.reject("Unable to start print dialog: " + ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void printPdf(PluginCall call) {
        String rawBase64 = call.getString("base64Data", "");
        String rawJobName = call.getString("jobName", "KhataPOS Rate List");
        Integer requestedPages = call.getInt("pageCount", 1);

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }

        final byte[] pdfBytes = decodeBase64Payload(rawBase64);
        if (pdfBytes == null) {
            call.reject("Invalid PDF payload");
            return;
        }

        final int safePageCount = (requestedPages != null && requestedPages > 0) ? requestedPages : 1;
        final String safeJobName = (rawJobName != null && !rawJobName.trim().isEmpty())
            ? rawJobName.trim()
            : "KhataPOS Rate List";

        getActivity().runOnUiThread(() -> {
            try {
                PrintManager printManager = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                if (printManager == null) {
                    call.reject("Android Print service unavailable");
                    return;
                }

                PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
                    @Override
                    public void onLayout(
                        PrintAttributes oldAttributes,
                        PrintAttributes newAttributes,
                        CancellationSignal cancellationSignal,
                        LayoutResultCallback callback,
                        Bundle extras
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onLayoutCancelled();
                            return;
                        }
                        PrintDocumentInfo info = new PrintDocumentInfo.Builder(safeJobName)
                            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                            .setPageCount(safePageCount)
                            .build();
                        callback.onLayoutFinished(info, true);
                    }

                    @Override
                    public void onWrite(
                        PageRange[] pages,
                        ParcelFileDescriptor destination,
                        CancellationSignal cancellationSignal,
                        WriteResultCallback callback
                    ) {
                        if (cancellationSignal.isCanceled()) {
                            callback.onWriteCancelled();
                            return;
                        }
                        try (FileOutputStream out = new FileOutputStream(destination.getFileDescriptor())) {
                            out.write(pdfBytes);
                            out.flush();
                            callback.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
                        } catch (Exception ex) {
                            callback.onWriteFailed(ex.getMessage());
                        }
                    }
                };

                printManager.print(safeJobName, adapter, null);
                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Unable to start PDF print dialog: " + ex.getMessage());
            }
        });
    }

    private static final String PREF_PENDING_PDF_TEMP_PATH = "pending_save_pdf_temp_path";

    private static boolean hasPdfHeader(byte[] bytes) {
        return bytes != null &&
            bytes.length >= 5 &&
            bytes[0] == '%' &&
            bytes[1] == 'P' &&
            bytes[2] == 'D' &&
            bytes[3] == 'F' &&
            bytes[4] == '-';
    }

    private void launchCreatePdfDocument(PluginCall call, byte[] pdfBytes, String safeName) {
        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }
        File tempPdf = null;
        try {
            File pdfDir = new File(getContext().getCacheDir(), "pending_pdfs");
            if (!pdfDir.exists() && !pdfDir.mkdirs()) {
                call.reject("Unable to prepare temporary PDF staging folder");
                return;
            }
            pruneOldSharedFiles(pdfDir);
            tempPdf = File.createTempFile("khatapos_pdf_", ".pdf", pdfDir);
            try (FileOutputStream fos = new FileOutputStream(tempPdf)) {
                fos.write(pdfBytes);
                fos.flush();
            }
            getBackupPrefs()
                .edit()
                .putString(PREF_PENDING_PDF_TEMP_PATH, tempPdf.getAbsolutePath())
                .commit();

            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/pdf");
            intent.putExtra(Intent.EXTRA_TITLE, safeName);
            startActivityForResult(call, intent, "handleSavePdfResult");
        } catch (Exception ex) {
            if (tempPdf != null && tempPdf.exists()) {
                tempPdf.delete();
            }
            call.reject("Unable to open PDF save dialog: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void savePdfFile(PluginCall call) {
        String rawBase64 = call.getString("base64Data", "");
        String rawFileName = call.getString("fileName", "KhataPOS_Rate_List.pdf");

        final byte[] pdfBytes = decodeBase64Payload(rawBase64);
        if (!hasPdfHeader(pdfBytes)) {
            call.reject("Invalid or empty PDF payload");
            return;
        }

        String candidateName = sanitizeFileName(rawFileName, "KhataPOS_Rate_List.pdf");
        if (!candidateName.toLowerCase(Locale.US).endsWith(".pdf")) {
            candidateName = candidateName + ".pdf";
        }
        final String safeName = candidateName;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            new Thread(() -> {
                ContentResolver resolver = getContext().getContentResolver();
                Uri insertedUri = null;
                try {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, "application/pdf");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);

                    insertedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (insertedUri == null) {
                        throw new IOException("Downloads store returned null URI");
                    }

                    try (OutputStream out = resolver.openOutputStream(insertedUri, "w")) {
                        if (out == null) {
                            throw new IOException("Output stream unavailable for PDF download");
                        }
                        out.write(pdfBytes);
                        out.flush();
                    }

                    ContentValues publishValues = new ContentValues();
                    publishValues.put(MediaStore.Downloads.IS_PENDING, 0);
                    resolver.update(insertedUri, publishValues, null, null);

                    String savedDisplayName = safeName;
                    try (Cursor meta = resolver.query(
                        insertedUri,
                        new String[] { OpenableColumns.DISPLAY_NAME },
                        null,
                        null,
                        null
                    )) {
                        if (meta != null && meta.moveToFirst()) {
                            int nameIdx = meta.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                            if (nameIdx >= 0 && !meta.isNull(nameIdx)) {
                                String queried = meta.getString(nameIdx);
                                if (queried != null && !queried.trim().isEmpty()) {
                                    savedDisplayName = queried.trim();
                                }
                            }
                        }
                    } catch (Exception ignored) {
                        // Keep safeName fallback
                    }

                    JSObject ret = new JSObject();
                    ret.put("saved", true);
                    ret.put("cancelled", false);
                    ret.put("location", "downloads");
                    ret.put("fileName", savedDisplayName);
                    ret.put("uri", insertedUri.toString());
                    ret.put("sizeBytes", pdfBytes.length);
                    call.resolve(ret);
                } catch (Exception mediaEx) {
                    if (insertedUri != null) {
                        try {
                            resolver.delete(insertedUri, null, null);
                        } catch (Exception ignored) {
                            // Ignore cleanup error
                        }
                    }
                    Activity activity = getActivity();
                    if (activity != null) {
                        activity.runOnUiThread(() -> launchCreatePdfDocument(call, pdfBytes, safeName));
                    } else {
                        call.reject("Unable to save PDF file: " + mediaEx.getMessage());
                    }
                }
            }).start();
            return;
        }

        launchCreatePdfDocument(call, pdfBytes, safeName);
    }

    @ActivityCallback
    private void handleSavePdfResult(PluginCall call, ActivityResult result) {
        String tempPath = getBackupPrefs().getString(PREF_PENDING_PDF_TEMP_PATH, null);
        getBackupPrefs().edit().remove(PREF_PENDING_PDF_TEMP_PATH).apply();
        File tempFile = (tempPath != null && !tempPath.trim().isEmpty()) ? new File(tempPath) : null;

        try {
            if (call == null) {
                return;
            }
            if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
                JSObject ret = new JSObject();
                ret.put("saved", false);
                ret.put("cancelled", true);
                call.resolve(ret);
                return;
            }

            Uri uri = result.getData().getData();
            String rawFileName = call.getString("fileName", "KhataPOS_Rate_List.pdf");
            byte[] fallbackBytes = (tempFile != null && tempFile.isFile())
                ? null
                : decodeBase64Payload(call.getString("base64Data", ""));

            if ((tempFile == null || !tempFile.isFile() || tempFile.length() < 5) && !hasPdfHeader(fallbackBytes)) {
                call.reject("Invalid PDF data for saving");
                return;
            }

            ContentResolver resolver = getContext().getContentResolver();
            long writtenBytes = 0L;
            try (OutputStream out = resolver.openOutputStream(uri, "w")) {
                if (out == null) {
                    call.reject("Unable to open selected PDF destination");
                    return;
                }
                if (tempFile != null && tempFile.isFile()) {
                    byte[] buffer = new byte[16384];
                    try (FileInputStream fis = new FileInputStream(tempFile)) {
                        int read;
                        while ((read = fis.read(buffer)) != -1) {
                            out.write(buffer, 0, read);
                            writtenBytes += read;
                        }
                    }
                } else if (fallbackBytes != null) {
                    out.write(fallbackBytes);
                    writtenBytes = fallbackBytes.length;
                }
                out.flush();

                String actualName = sanitizeFileName(rawFileName, "KhataPOS_Rate_List.pdf");
                try (Cursor meta = resolver.query(
                    uri,
                    new String[] { OpenableColumns.DISPLAY_NAME },
                    null,
                    null,
                    null
                )) {
                    if (meta != null && meta.moveToFirst()) {
                        int nIdx = meta.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (nIdx >= 0 && !meta.isNull(nIdx)) {
                            String reported = meta.getString(nIdx);
                            if (reported != null && !reported.trim().isEmpty()) {
                                actualName = reported.trim();
                            }
                        }
                    }
                } catch (Exception ignored) {
                    // Keep fallback file name
                }

                JSObject ret = new JSObject();
                ret.put("saved", true);
                ret.put("cancelled", false);
                ret.put("location", "document_picker");
                ret.put("fileName", actualName);
                ret.put("uri", uri.toString());
                ret.put("sizeBytes", writtenBytes);
                call.resolve(ret);
            } catch (IOException | SecurityException ex) {
                call.reject("Failed to write PDF file: " + ex.getMessage());
            }
        } finally {
            if (tempFile != null && tempFile.exists()) {
                tempFile.delete();
            }
        }
    }

    @PluginMethod
    public void saveBackupFile(PluginCall call) {
        String rawFileName = call.getString("fileName", "khatapos-backup.json");
        String jsonContent = call.getString("jsonContent");

        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }
        if (jsonContent == null || jsonContent.trim().isEmpty()) {
            call.reject("Empty backup payload");
            return;
        }

        String safeName = sanitizeFileName(rawFileName, "khatapos-backup.json");
        if (!safeName.toLowerCase(Locale.US).endsWith(".json")) {
            safeName = safeName + ".json";
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, safeName);

        try {
            startActivityForResult(call, intent, "handleSaveBackupResult");
        } catch (Exception ex) {
            call.reject("Unable to open folder picker: " + ex.getMessage());
        }
    }

    @ActivityCallback
    private void handleSaveBackupResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }

        Uri uri = result.getData().getData();
        String jsonContent = call.getString("jsonContent", "");
        try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
            if (out == null) {
                call.reject("Unable to open selected backup destination");
                return;
            }
            out.write(jsonContent.getBytes(StandardCharsets.UTF_8));
            out.flush();

            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (IOException | SecurityException ex) {
            call.reject("Failed to write backup file: " + ex.getMessage());
        }
    }

    private static String pickUniqueLocalFileName(File dir, String requestedName) {
        String safe = sanitizeFileName(requestedName, "KhataPOS_AutoBackup.json");
        if (!safe.toLowerCase(Locale.US).endsWith(".json")) {
            safe = safe + ".json";
        }
        File direct = new File(dir, safe);
        if (!direct.exists()) {
            return safe;
        }
        String stem = safe.substring(0, safe.length() - 5);
        for (int n = 2; n < 1000; n++) {
            String candidate = stem + "_" + String.format(Locale.US, "%02d", n) + ".json";
            if (!new File(dir, candidate).exists()) {
                return candidate;
            }
        }
        return stem + "_" + System.currentTimeMillis() + ".json";
    }

    @PluginMethod
    public void saveAutoBackup(PluginCall call) {
        final String rawFileName = call.getString("fileName", "KhataPOS_AutoBackup.json");
        final String jsonContent = call.getString("jsonContent");
        if (jsonContent == null || jsonContent.trim().isEmpty()) {
            JSObject fail = new JSObject();
            fail.put("saved", false);
            fail.put("error", "Backup payload is empty.");
            call.resolve(fail);
            return;
        }

        final byte[] payloadBytes = jsonContent.getBytes(StandardCharsets.UTF_8);
        if (payloadBytes.length == 0 || payloadBytes.length > MAX_BACKUP_BYTES) {
            JSObject fail = new JSObject();
            fail.put("saved", false);
            fail.put("error", "Backup size is invalid or exceeds storage safety limits.");
            call.resolve(fail);
            return;
        }

        SharedPreferences prefs = getBackupPrefs();
        final String uriStr = prefs.getString(PREF_BACKUP_FOLDER_URI, null);
        final String savedLabel = prefs.getString(PREF_BACKUP_FOLDER_LABEL, "");

        new Thread(() -> {
            File stagingTmp = null;
            try {
                // Stage & verify payload bytes via temp cache file first so partial writes never corrupt destinations
                stagingTmp = File.createTempFile(".khatapos_autobk_", ".tmp", getContext().getCacheDir());
                try (FileOutputStream stageOut = new FileOutputStream(stagingTmp)) {
                    stageOut.write(payloadBytes);
                    stageOut.flush();
                    stageOut.getFD().sync();
                }
                if (stagingTmp.length() != payloadBytes.length) {
                    throw new IOException("Staged backup byte verification failed.");
                }

                // 1. Prefer user's persistent SAF backup folder if configured & accessible
                if (uriStr != null && !uriStr.trim().isEmpty()) {
                    Uri treeUri = Uri.parse(uriStr);
                    FolderVerificationResult check = verifyTreeUriAccessible(treeUri);
                    if (check.accessible) {
                        ContentResolver resolver = getContext().getContentResolver();
                        Uri createdUri = null;
                        try {
                            String uniqueName = pickNonOverwritingFileName(treeUri, rawFileName);
                            Uri parentDocUri = DocumentsContract.buildDocumentUriUsingTree(
                                treeUri,
                                DocumentsContract.getTreeDocumentId(treeUri)
                            );
                            createdUri = DocumentsContract.createDocument(
                                resolver,
                                parentDocUri,
                                "application/json",
                                uniqueName
                            );
                            if (createdUri != null) {
                                try (OutputStream out = resolver.openOutputStream(createdUri, "w")) {
                                    if (out == null) {
                                        throw new IOException("Output stream unavailable for SAF backup");
                                    }
                                    out.write(payloadBytes);
                                    out.flush();
                                }

                                long verifiedBytes = 0L;
                                int firstNonSpaceByte = -1;
                                byte[] buffer = new byte[8192];
                                try (InputStream in = resolver.openInputStream(createdUri)) {
                                    if (in == null) {
                                        throw new IOException("Unable to verify SAF auto-backup file");
                                    }
                                    int read;
                                    while ((read = in.read(buffer)) != -1) {
                                        verifiedBytes += read;
                                        if (firstNonSpaceByte == -1) {
                                            for (int i = 0; i < read; i++) {
                                                byte b = buffer[i];
                                                if (b != ' ' && b != '\n' && b != '\r' && b != '\t') {
                                                    firstNonSpaceByte = b & 0xFF;
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                }

                                if (verifiedBytes != payloadBytes.length || verifiedBytes <= 0 || firstNonSpaceByte != '{') {
                                    throw new IOException("SAF auto-backup verification failed.");
                                }

                                String actualName = uniqueName;
                                long modTime = System.currentTimeMillis();
                                try (Cursor meta = resolver.query(
                                    createdUri,
                                    new String[] {
                                        OpenableColumns.DISPLAY_NAME,
                                        DocumentsContract.Document.COLUMN_LAST_MODIFIED
                                    },
                                    null,
                                    null,
                                    null
                                )) {
                                    if (meta != null && meta.moveToFirst()) {
                                        int nIdx = meta.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                                        if (nIdx >= 0 && !meta.isNull(nIdx)) {
                                            String reported = meta.getString(nIdx);
                                            if (reported != null && !reported.trim().isEmpty()) {
                                                actualName = reported.trim();
                                            }
                                        }
                                        int mIdx = meta.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                                        if (mIdx >= 0 && !meta.isNull(mIdx)) {
                                            long mVal = meta.getLong(mIdx);
                                            if (mVal > 0L) modTime = mVal;
                                        }
                                    }
                                } catch (Exception ignored) {
                                    // Best-effort metadata query
                                }

                                String folderLabel = (check.folderLabel != null && !check.folderLabel.isEmpty())
                                    ? check.folderLabel
                                    : savedLabel;

                                JSObject ret = new JSObject();
                                ret.put("saved", true);
                                ret.put("location", "android_saf");
                                ret.put("fileName", actualName);
                                ret.put("documentUri", createdUri.toString());
                                ret.put("sizeBytes", verifiedBytes);
                                ret.put("lastModified", modTime);
                                ret.put("folderUri", treeUri.toString());
                                ret.put("folderLabel", folderLabel != null ? folderLabel : "Selected Backup Folder");
                                call.resolve(ret);
                                return;
                            }
                        } catch (Exception safEx) {
                            if (createdUri != null) {
                                try {
                                    DocumentsContract.deleteDocument(resolver, createdUri);
                                } catch (Exception ignored) {
                                    // Clean up failed partial SAF document
                                }
                            }
                            // Fall through to app-private atomic backup storage
                        }
                    }
                }

                // 2. Fallback: Atomic temp-write + fsync + rename inside app-private backup directory
                File backupDir = new File(getContext().getFilesDir(), "khatapos_backups");
                if (!backupDir.exists() && !backupDir.mkdirs()) {
                    throw new IOException("Unable to create app-private backup directory.");
                }

                String uniqueName = pickUniqueLocalFileName(backupDir, rawFileName);
                String canonicalDir = backupDir.getCanonicalPath();
                File targetFile = new File(backupDir, uniqueName);
                File tmpFile = new File(backupDir, "." + uniqueName + ".tmp");
                if (
                    !targetFile.getCanonicalPath().startsWith(canonicalDir + File.separator) ||
                    !tmpFile.getCanonicalPath().startsWith(canonicalDir + File.separator)
                ) {
                    throw new IOException("Invalid backup path.");
                }

                try {
                    try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                        fos.write(payloadBytes);
                        fos.flush();
                        fos.getFD().sync();
                    }

                    long verifiedBytes = 0L;
                    int firstNonSpaceByte = -1;
                    byte[] buf = new byte[8192];
                    try (FileInputStream fis = new FileInputStream(tmpFile)) {
                        int read;
                        while ((read = fis.read(buf)) != -1) {
                            verifiedBytes += read;
                            if (firstNonSpaceByte == -1) {
                                for (int i = 0; i < read; i++) {
                                    byte b = buf[i];
                                    if (b != ' ' && b != '\n' && b != '\r' && b != '\t') {
                                        firstNonSpaceByte = b & 0xFF;
                                        break;
                                    }
                                }
                            }
                        }
                    }

                    if (verifiedBytes != payloadBytes.length || verifiedBytes <= 0 || firstNonSpaceByte != '{') {
                        throw new IOException("App-storage auto-backup verification failed.");
                    }

                    if (!tmpFile.renameTo(targetFile)) {
                        throw new IOException("Atomic backup rename failed.");
                    }

                    JSObject ret = new JSObject();
                    ret.put("saved", true);
                    ret.put("location", "app_storage");
                    ret.put("fileName", targetFile.getName());
                    ret.put("documentUri", targetFile.getAbsolutePath());
                    ret.put("sizeBytes", targetFile.length());
                    ret.put("lastModified", targetFile.lastModified());
                    ret.put("folderLabel", "App Private Backups");
                    call.resolve(ret);
                } finally {
                    if (tmpFile.exists()) {
                        // Clean up stale temp file if rename did not consume it
                        tmpFile.delete();
                    }
                }
            } catch (Exception ex) {
                JSObject fail = new JSObject();
                fail.put("saved", false);
                fail.put("error", ex.getMessage() != null ? ex.getMessage() : "Auto-backup write failed.");
                call.resolve(fail);
            } finally {
                if (stagingTmp != null && stagingTmp.exists()) {
                    stagingTmp.delete();
                }
            }
        }).start();
    }

    @PluginMethod
    public void setSystemBarTheme(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        final String colorTheme = normalizeColorThemeKey(call.getString("colorTheme", "default"));
        final String themeFallbackHex = resolveDefaultSplashHexForTheme(colorTheme);
        final String statusHex = sanitizeHexOrDefault(call.getString("statusBarColor"), themeFallbackHex);
        final String navHex = sanitizeHexOrDefault(call.getString("navigationBarColor"), DEFAULT_NAV_HEX);
        final boolean lightNavIcons = Boolean.TRUE.equals(call.getBoolean("lightNavIcons", true));
        final String splashBgHex = sanitizeHexOrDefault(call.getString("splashBgColor"), themeFallbackHex);

        activity.getSharedPreferences(THEME_PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(PREF_COLOR_THEME, colorTheme)
            .putString(PREF_STATUS_BAR_COLOR, statusHex)
            .putString(PREF_NAV_BAR_COLOR, navHex)
            .putBoolean(PREF_LIGHT_NAV_ICONS, lightNavIcons)
            .putString(PREF_SPLASH_BG_COLOR, splashBgHex)
            .commit();

        final WebView webView = (getBridge() != null) ? getBridge().getWebView() : null;
        activity.runOnUiThread(() -> {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    activity.getSplashScreen().setSplashScreenTheme(
                        resolveLaunchStyleResIdForTheme(colorTheme)
                    );
                }
                applySystemBarColorsOnUiThread(
                    activity,
                    webView,
                    statusHex,
                    navHex,
                    lightNavIcons,
                    splashBgHex
                );
                JSObject ret = new JSObject();
                ret.put("applied", true);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Unable to apply system bar theme: " + ex.getMessage());
            }
        });
    }

    private static boolean isLauncherAliasActive(PackageManager pm, ComponentName component, boolean isDefault) {
        int state = pm.getComponentEnabledSetting(component);
        return state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            || (state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && isDefault);
    }

    @PluginMethod
    public void setLauncherIcon(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("Context unavailable");
            return;
        }

        String rawTheme = call.getString("colorTheme", "default");
        String normalizedTheme = "default";
        String targetAliasSuffix = ".MainActivityDefault";
        if (rawTheme != null) {
            String candidate = rawTheme.trim().toLowerCase(Locale.ROOT);
            for (String[] pair : LAUNCHER_THEME_ALIASES) {
                if (pair[0].equals(candidate)) {
                    normalizedTheme = pair[0];
                    targetAliasSuffix = pair[1];
                    break;
                }
            }
        }

        try {
            PackageManager pm = context.getPackageManager();
            String pkgName = context.getPackageName();
            ComponentName targetComponent = new ComponentName(pkgName, pkgName + targetAliasSuffix);
            boolean targetIsDefault = "default".equals(normalizedTheme);
            boolean targetAlreadyActive = isLauncherAliasActive(pm, targetComponent, targetIsDefault);
            boolean anyOtherActive = false;

            for (String[] pair : LAUNCHER_THEME_ALIASES) {
                if (pair[0].equals(normalizedTheme)) continue;
                ComponentName otherComponent = new ComponentName(pkgName, pkgName + pair[1]);
                if (isLauncherAliasActive(pm, otherComponent, "default".equals(pair[0]))) {
                    anyOtherActive = true;
                    break;
                }
            }

            if (targetAlreadyActive && !anyOtherActive) {
                context.getSharedPreferences(THEME_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(PREF_LAUNCHER_ICON_THEME, normalizedTheme)
                    .apply();

                JSObject ret = new JSObject();
                ret.put("applied", true);
                ret.put("changed", false);
                ret.put("colorTheme", normalizedTheme);
                ret.put("alias", targetAliasSuffix);
                call.resolve(ret);
                return;
            }

            // Enable target alias first so launcher always has an active MAIN/LAUNCHER entry
            pm.setComponentEnabledSetting(
                targetComponent,
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                PackageManager.DONT_KILL_APP
            );

            for (String[] pair : LAUNCHER_THEME_ALIASES) {
                if (pair[0].equals(normalizedTheme)) continue;
                ComponentName otherComponent = new ComponentName(pkgName, pkgName + pair[1]);
                if (isLauncherAliasActive(pm, otherComponent, "default".equals(pair[0]))) {
                    pm.setComponentEnabledSetting(
                        otherComponent,
                        PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                        PackageManager.DONT_KILL_APP
                    );
                }
            }

            context.getSharedPreferences(THEME_PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(PREF_LAUNCHER_ICON_THEME, normalizedTheme)
                .commit();

            JSObject ret = new JSObject();
            ret.put("applied", true);
            ret.put("changed", true);
            ret.put("colorTheme", normalizedTheme);
            ret.put("alias", targetAliasSuffix);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Unable to update launcher icon: " + ex.getMessage());
        }
    }
}
