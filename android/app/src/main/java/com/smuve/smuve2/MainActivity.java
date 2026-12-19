package com.smuve.smuve2;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Install crash and ANR handlers before the WebView or plugins start.
        StudioCrashReporter.install(getApplicationContext());
        registerPlugin(StudioNativePlugin.class);
        registerPlugin(ScreenCapturePlugin.class);
        registerPlugin(PlayBillingPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
