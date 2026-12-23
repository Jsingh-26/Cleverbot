package com.jsingh26.cleverbot;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    static final int DARK_BAR = Color.parseColor("#0B0F17");
    static final int LIGHT_BAR = Color.parseColor("#FFFFFF");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Android 12+ system splash: dark background with the Cleverbot mascot,
        // so launching never flashes white before the dark web app appears.
        SplashScreen.installSplashScreen(this);
        registerPlugin(UpdatePlugin.class);
        registerPlugin(SystemBarsPlugin.class);
        super.onCreate(savedInstanceState);

        // Default look until the web app reports its theme: Cleverbot's dark theme.
        applySystemBars(this, true);
        installBackHandler();
    }

    /** Paints the status and navigation bars to match the web app's theme. */
    static void applySystemBars(android.app.Activity activity, boolean dark) {
        Window window = activity.getWindow();
        int color = dark ? DARK_BAR : LIGHT_BAR;
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
        View decor = window.getDecorView();
        decor.setBackgroundColor(color);
    }

    /**
     * Hardware/gesture Back asks the web app first (window.__cleverbotHandleBack).
     * It closes the top overlay (Knowledge Base, chat history, Nora's call screen)
     * and returns true; only when nothing is left to close does Back leave the app,
     * so a call is never killed by an accidental Back press.
     */
    private void installBackHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    leaveApp(this);
                    return;
                }
                webView.evaluateJavascript(
                    "(function(){try{return !!(window.__cleverbotHandleBack&&window.__cleverbotHandleBack());}catch(e){return false;}})()",
                    value -> {
                        if (!"true".equals(value)) leaveApp(this);
                    });
            }
        });
    }

    private void leaveApp(OnBackPressedCallback callback) {
        callback.setEnabled(false);
        getOnBackPressedDispatcher().onBackPressed();
        callback.setEnabled(true);
    }
}
