package com.khatapos.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import java.io.File;

/**
 * Runs immediately after Android replaces com.khatapos.app in-place during an update.
 * Preserves all SQLite databases, WebView IndexedDB/localStorage, and filesDir records,
 * promotes the pending installed asset metadata, prunes temporary update cache APKs,
 * and launches MainActivity where Android OS permits.
 */
public class PackageUpdateReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) {
            return;
        }
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) {
            return;
        }

        try {
            SharedPreferences prefs = context.getSharedPreferences(
                AppUpdaterPlugin.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            SharedPreferences.Editor editor = prefs.edit()
                .remove(AppUpdaterPlugin.KEY_CACHED_APK_PATH)
                .remove(AppUpdaterPlugin.KEY_CACHED_ASSET_ID)
                .remove(AppUpdaterPlugin.KEY_CACHED_VERSION_CODE)
                .remove(AppUpdaterPlugin.KEY_CACHED_APK_SHA256)
                .remove(AppUpdaterPlugin.KEY_CACHED_EXPECTED_SIZE);

            long pendingAssetId = prefs.getLong(AppUpdaterPlugin.KEY_PENDING_ASSET_ID, 0L);
            if (pendingAssetId > 0L) {
                editor
                    .putLong(AppUpdaterPlugin.KEY_INSTALLED_ASSET_ID, pendingAssetId)
                    .remove(AppUpdaterPlugin.KEY_PENDING_ASSET_ID)
                    .remove(AppUpdaterPlugin.KEY_PENDING_TRIGGER_TIME);
            }
            editor.apply();

            File updatesDir = new File(context.getCacheDir(), "updates");
            if (updatesDir.isDirectory()) {
                File[] cachedFiles = updatesDir.listFiles();
                if (cachedFiles != null) {
                    for (File file : cachedFiles) {
                        if (file.isFile()) {
                            file.delete();
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Never disrupt post-update app startup
        }

        // Reopen KhataPOS after successful update where Android permits background launch
        try {
            Intent launchIntent = context
                .getPackageManager()
                .getLaunchIntentForPackage(context.getPackageName());
            if (launchIntent != null) {
                launchIntent.addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP
                );
                context.startActivity(launchIntent);
            }
        } catch (Exception ignored) {
            // Android 10+ background activity launch restrictions may block automatic relaunch;
            // user can tap "Open" in the system PackageInstaller dialog.
        }
    }
}
