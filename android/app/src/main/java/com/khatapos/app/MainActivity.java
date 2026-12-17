package com.khatapos.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BiometricLockPlugin.class);
        registerPlugin(ReceiptBridgePlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);

        // Keep Android's launch screen visible until the first themed WebView frame is ready.
        // Removing the splash view here exposes the WebView's temporary hardcoded background.
        ReceiptBridgePlugin.applyPersistedSystemBarTheme(
            this,
            bridge != null ? bridge.getWebView() : null
        );
    }
}
