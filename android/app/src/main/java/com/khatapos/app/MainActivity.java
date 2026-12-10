package com.khatapos.app;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BiometricLockPlugin.class);
        registerPlugin(ReceiptBridgePlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            getSplashScreen().setOnExitAnimationListener(splashScreenView -> splashScreenView.remove());
        }

        int emeraldBg = Color.parseColor("#047857");
        getWindow().getDecorView().setBackgroundColor(emeraldBg);
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().setBackgroundColor(emeraldBg);
        }
    }
}
