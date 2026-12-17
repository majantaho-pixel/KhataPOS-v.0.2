package com.khatapos.app;

import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        ReceiptBridgePlugin.applyPersistedActivityTheme(this);
        registerPlugin(BiometricLockPlugin.class);
        registerPlugin(ReceiptBridgePlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            getSplashScreen().setOnExitAnimationListener(splashScreenView -> splashScreenView.remove());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                getSplashScreen().setSplashScreenTheme(
                    ReceiptBridgePlugin.getPersistedLaunchStyleResId(this)
                );
            }
        }

        ReceiptBridgePlugin.applyPersistedSystemBarTheme(
            this,
            bridge != null ? bridge.getWebView() : null
        );
    }
}
