package com.redpanda.app;

import android.app.Activity;
import android.Manifest;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.content.ClipboardManager;
import android.content.ClipData;
import android.content.Context;
import android.database.Cursor;
import android.graphics.drawable.ColorDrawable;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.FrameLayout;
import android.webkit.WebChromeClient;
import android.webkit.GeolocationPermissions;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.ValueCallback;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient.FileChooserParams;

import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.util.Locale;

/**
 * Thin native shell around the shared web client in assets/www.
 * The same HTML/CSS/JS is served at /app/ for the HTML5 version and can be
 * wrapped by a WKWebView shell on iOS later.
 */
public class MainActivity extends Activity {
    private static final String START_URL = "file:///android_asset/www/index.html";
    private static final int PAPER_COLOR = Color.rgb(246, 246, 244);
    private static final int DARK_PAPER_COLOR = Color.rgb(18, 18, 18);
    private static final String PREFS_NAME = "red-panda";
    private static final String PREF_THEME = "theme_mode";
    private static final int GEOLOCATION_REQUEST_CODE = 7101;

    private WebView webView;
    private FrameLayout root;
    private int barsLeft;
    private int barsTop;
    private int barsRight;
    private int barsBottom;
    private int imeBottom;
    private String themeMode = "system";
    private boolean darkMode = false;
    private GeolocationPermissions.Callback geolocationCallback;
    private String geolocationOrigin;
    private ValueCallback<Uri[]> fileChooserCallback;
    private volatile boolean backupChooserLaunched;
    private final BackupBridge backupBridge = new BackupBridge();
    private volatile int documentVersion;
    private static final int FILE_CHOOSER_REQUEST_CODE = 7102;
    private static final int BACKUP_SAVE_REQUEST_CODE = 7103;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Remember the appearance chosen inside the web UI so the next launch
        // does not flash the light paper background before the page loads.
        themeMode = getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getString(PREF_THEME, "system");
        if (!"light".equals(themeMode) && !"dark".equals(themeMode)) themeMode = "system";
        darkMode = "dark".equals(themeMode) || ("system".equals(themeMode) && isSystemDarkMode());
        int paperColor = darkMode ? DARK_PAPER_COLOR : PAPER_COLOR;
        getWindow().setBackgroundDrawable(new ColorDrawable(paperColor));

        // Allow chrome://inspect debugging only in debuggable builds.
        boolean isDebuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(isDebuggable);

        // Wrap the WebView in a container that owns the system-bar and
        // display-cutout insets (see configureSystemBars).
        root = new FrameLayout(this);
        root.setBackgroundColor(paperColor);
        webView = new WebView(this);
        webView.setBackgroundColor(paperColor);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
                fileChooserCallback = callback;
                backupChooserLaunched = acceptsBackupFile(params.getAcceptTypes());
                try {
                    Intent intent = backupChooserLaunched ? backupDocumentIntent() : params.createIntent();
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST_CODE);
                    return true;
                } catch (Exception error) {
                    fileChooserCallback = null;
                    backupChooserLaunched = false;
                    return false;
                }
            }
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                // Dismiss immediately; never replace a web toast with a native dialog.
                result.confirm();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                // The app uses in-page cards for confirmations, so any leftover
                // script prompt is treated as cancelled without interrupting.
                result.cancel();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                result.cancel();
                return true;
            }

            @Override
            public boolean onJsBeforeUnload(WebView view, String url, String message, JsResult result) {
                result.confirm();
                return true;
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                    return;
                }
                // Use the system runtime permission sheet so the in-app choice
                // stays consistent with the permission toggle in system settings.
                geolocationOrigin = origin;
                geolocationCallback = callback;
                requestPermissions(new String[] {
                        Manifest.permission.ACCESS_COARSE_LOCATION,
                        Manifest.permission.ACCESS_FINE_LOCATION
                }, GEOLOCATION_REQUEST_CODE);
            }
        });
        webView.addJavascriptInterface(backupBridge, "AndroidBackup");
        webView.addJavascriptInterface(new ClipboardBridge(), "AndroidClipboard");
        webView.addJavascriptInterface(new ThemeBridge(), "AndroidTheme");
        webView.addJavascriptInterface(new BarsBridge(), "AndroidBars");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("file".equals(uri.getScheme())) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                    // No browser installed; keep the WebView where it is.
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                backupBridge.onPageStarted();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // The first insets callback may arrive before the page defines
                // __redPandaInsets, so repeat it once the document is ready.
                publishInsets();
            }
        });

        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        configureSystemBars();
        applyWindowTheme();
        webView.loadUrl(START_URL);
    }

    // JS interface calls run on WebView's bridge thread. Picker results and
    // destruction run on the main thread. All staging state uses the same lock.
    private class BackupBridge {
        private boolean busy;
        private boolean pickerOpen;
        private boolean destroyed;
        private int owner;
        private String legacy;
        private String filename;
        private File staged;
        private FileOutputStream stream;

        synchronized void onPageStarted() {
            documentVersion++;
            // The old JS cannot finish an open stream after a document reload.
            // A picker or a worker already owns its own completion path.
            if (stream != null) release();
        }

        private void release() {
            if (stream != null) {
                try { stream.close(); } catch (Exception ignored) {}
                stream = null;
            }
            if (staged != null) {
                staged.delete();
                staged = null;
            }
            legacy = null;
            filename = null;
            pickerOpen = false;
            busy = false;
        }

        @JavascriptInterface
        public synchronized void saveBackup(String name, String base64) {
            if (destroyed) return;
            if (busy) {
                runOnUiThread(() -> reportBackupSave(false, "busy"));
                return;
            }
            owner = documentVersion;
            busy = true;
            legacy = base64;
            filename = name;
            runOnUiThread(this::openPicker);
        }

        // A false return is the error notification for synchronous calls. An
        // additional delayed JS callback could otherwise reject the next save.
        @JavascriptInterface
        public synchronized boolean beginBackup(String name) {
            if (busy || destroyed) return false;
            owner = documentVersion;
            busy = true;
            filename = name;
            try {
                staged = File.createTempFile("red-panda-backup-", ".rpd", getCacheDir());
                stream = new FileOutputStream(staged);
                return true;
            } catch (Exception error) {
                release();
                return false;
            }
        }

        @JavascriptInterface
        public synchronized boolean appendBackupChunk(String chunk) {
            if (stream == null) return false;
            try {
                stream.write(Base64.decode(chunk, Base64.DEFAULT));
                return true;
            } catch (Exception error) {
                release();
                return false;
            }
        }

        @JavascriptInterface
        public synchronized void finishBackup() {
            if (stream == null) return;
            try {
                stream.close();
                stream = null;
                runOnUiThread(this::openPicker);
            } catch (Exception error) {
                runOnUiThread(() -> finish(false, "saveFailed"));
            }
        }

        @JavascriptInterface
        public synchronized void cancelBackup() {
            if (stream != null) release();
        }

        private synchronized void openPicker() {
            if (destroyed || owner != documentVersion || isFinishing()) {
                release();
                return;
            }
            if (legacy == null && (staged == null || !staged.exists())) {
                finish(false, "bufferMissing");
                return;
            }
            pickerOpen = true;
            try {
                launchBackupPicker(filename == null ? "red-panda-backup.rpd" : filename);
            } catch (Exception error) {
                finish(false, "saveFailed");
            }
        }

        synchronized void onResult(Uri destination) {
            if (!pickerOpen) return;
            pickerOpen = false;
            if (destination == null) {
                release();
                if (owner == documentVersion) reportBackupSave(false, "cancelled");
                return;
            }
            // Detach before starting the worker. Activity destruction can now
            // clean up an unfinished stage without removing the worker's file.
            File source = staged;
            String encoded = legacy;
            staged = null;
            legacy = null;
            BackupCopy.start(source, encoded, () -> getContentResolver().openOutputStream(destination), ok -> {
                String message = ok ? displayName(destination) : "saveFailed";
                runOnUiThread(() -> finish(ok, message));
            });
        }

        private synchronized void finish(boolean ok, String message) {
            release();
            if (!destroyed && owner == documentVersion) reportBackupSave(ok, message);
        }

        synchronized void destroy() {
            destroyed = true;
            release();
        }
    }

    /**
     * The backup input is the only non-media file chooser in the app. Chromium
     * normalizes custom suffixes such as .rpd unpredictably, so detect the
     * media chooser instead of trying to match a particular MIME string.
     */
    private static boolean acceptsBackupFile(String[] types) {
        if (types == null || types.length == 0) return false;
        for (String type : types) {
            if (type == null) continue;
            String value = type.toLowerCase(Locale.ROOT);
            if (value.startsWith("image/") || value.startsWith("video/") || value.startsWith("audio/")) {
                return false;
            }
        }
        return true;
    }

    /**
     * Android has no registered MIME type for .rpd, so it reports those files as
     * application/octet-stream. Restricting the picker to JSON + octet-stream
     * hides unrelated files (images, text, video) while still showing backups.
     */
    private static Intent backupDocumentIntent() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/json", "application/octet-stream"});
        intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false);
        return intent;
    }

    private boolean hasBackupExtension(Uri uri) {
        if (uri == null) return false;
        String name = displayName(uri);
        if (!name.contains(".")) {
            String segment = uri.getLastPathSegment();
            name = segment == null ? "" : segment;
        }
        String lower = name.toLowerCase(Locale.ROOT);
        return lower.endsWith(".rpd") || lower.endsWith(".json");
    }

    private void launchBackupPicker(String filename) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        // octet-stream keeps the .rpd name instead of letting the picker
        // append .gz for the gzip MIME type. The file is still gzip data.
        intent.setType("application/octet-stream");
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        startActivityForResult(intent, BACKUP_SAVE_REQUEST_CODE);
    }

    private class ClipboardBridge {
        @JavascriptInterface
        public void copyToClipboard(String text) {
            runOnUiThread(() -> {
                if (text == null) return;
                ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard == null) return;
                clipboard.setPrimaryClip(ClipData.newPlainText("Red Panda", text));
            });
        }
    }

    /** Gives the page the inset values synchronously, before the first paint. */
    private class BarsBridge {
        @JavascriptInterface
        public int getTopInsetDp() {
            return Math.round(barsTop / getResources().getDisplayMetrics().density);
        }
        @JavascriptInterface
        public int getLeftInsetDp() {
            return Math.round(barsLeft / getResources().getDisplayMetrics().density);
        }
        @JavascriptInterface
        public int getRightInsetDp() {
            return Math.round(barsRight / getResources().getDisplayMetrics().density);
        }
    }

    /** Bridges the web appearance setting to the Android window and system bars. */
    private class ThemeBridge {
        @JavascriptInterface
        public boolean isSystemDark() {
            return isSystemDarkMode();
        }

        @JavascriptInterface
        public void apply(String mode, boolean dark) {
            String normalized = "light".equals(mode) || "dark".equals(mode) ? mode : "system";
            runOnUiThread(() -> {
                themeMode = normalized;
                darkMode = dark;
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                        .putString(PREF_THEME, normalized).apply();
                applyWindowTheme();
            });
        }
    }

    private boolean isSystemDarkMode() {
        int night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return night == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Repaint the native layers to match the web theme. */
    private void applyWindowTheme() {
        int paperColor = darkMode ? DARK_PAPER_COLOR : PAPER_COLOR;
        if (root != null) root.setBackgroundColor(paperColor);
        if (webView != null) webView.setBackgroundColor(paperColor);
        Window window = getWindow();
        if (window != null) window.setBackgroundDrawable(new ColorDrawable(paperColor));
        applySystemBarAppearance();
    }

    private void applySystemBarAppearance() {
        Window window = getWindow();
        if (window == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller == null) return;
            int lightAppearance = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            int appearance = darkMode ? 0 : lightAppearance;
            controller.setSystemBarsAppearance(appearance, lightAppearance);
        } else {
            int flags = 0;
            if (!darkMode) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                }
            }
            window.getDecorView().setSystemUiVisibility(flags);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if ("system".equals(themeMode)) {
            darkMode = isSystemDarkMode();
            applyWindowTheme();
            if (webView != null) {
                webView.evaluateJavascript(
                        "window.__redPandaSystemThemeChanged && window.__redPandaSystemThemeChanged()", null);
            }
        }
    }

    private void reportBackupSave(boolean ok, String message) {
        if (webView == null || isFinishing() || isDestroyed()) return;
        String script = "window.__backupSaveResult && window.__backupSaveResult(" + ok + "," + JSONObject.quote(message == null ? "" : message) + ")";
        webView.evaluateJavascript(script, null);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (fileChooserCallback != null) {
                Uri[] result = resultCode == RESULT_OK && data != null ? FileChooserParams.parseResult(resultCode, data) : null;
                if (backupChooserLaunched) {
                    if (result != null) {
                        for (Uri uri : result) {
                            if (!hasBackupExtension(uri)) {
                                result = null;
                                webView.evaluateJavascript(
                                        "window.__redPandaInvalidImportFile && window.__redPandaInvalidImportFile()", null);
                                break;
                            }
                        }
                    }
                    backupChooserLaunched = false;
                }
                fileChooserCallback.onReceiveValue(result);
                fileChooserCallback = null;
            }
        } else if (requestCode == BACKUP_SAVE_REQUEST_CODE) {
            backupBridge.onResult(resultCode == RESULT_OK && data != null ? data.getData() : null);
        }
    }

    /** Human-readable name for a content:// URI, falling back to its last path segment. */
    private String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(
                uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String name = cursor.getString(index);
                    if (name != null && !name.isEmpty()) return name;
                }
            }
        } catch (Exception ignored) {
            // Fall through to the URI segment below.
        }
        String segment = uri.getLastPathSegment();
        return segment == null ? "" : segment;
    }

    /**
     * The root owns bottom/side insets only. The WebView always extends under the
     * status bar and the page adds the top inset itself, so navigating to the
     * full-bleed plan page never resizes the viewport (and never makes the old
     * page jump before the new one appears).
     */
    private void applyRootPadding() {
        if (root == null) return;
        // Let web handle all insets for consistent background; only ime bottom.
        root.setPadding(0, 0, 0, imeBottom);
        publishInsets();
    }

    /** Tell the page about insets (dp) it may need to account for. */
    private void publishInsets() {
        if (webView == null) return;
        float density = getResources().getDisplayMetrics().density;
        float topDp = barsTop / density;
        float leftDp = barsLeft / density;
        float rightDp = barsRight / density;
        // Keyboard (ime) bottom is applied exactly once, natively, by padding the
        // root container above; it must NOT also be reported to the page as a
        // safe-area inset. Otherwise the bottom padding inside the nav bar and
        // the measured --nav-h both grow by the keyboard height, floating the
        // nav bar and the offline banner to ~double the keyboard height.
        // Only report the system navigation bar / display-cutout inset here.
        float bottomDp = barsBottom / density;
        String js = "window.__redPandaInsets && window.__redPandaInsets({top:" + topDp
                + ",left:" + leftDp + ",right:" + rightDp + ",bottom:" + bottomDp + "})";
        webView.evaluateJavascript(js, null);
    }

    private void configureSystemBars() {
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int appearance = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(appearance, appearance);
            }
            // Pad the container (not the WebView itself — the WebView resets its
            // own padding) so page content never renders under the status bar,
            // the punch-hole cutout, or the keyboard.
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                barsLeft = bars.left;
                barsTop = bars.top;
                barsRight = bars.right;
                barsBottom = bars.bottom;
                imeBottom = ime.bottom;
                applyRootPadding();
                // Consume the insets so the WebView does not apply them a second
                // time (which would double-pad or scroll content).
                return WindowInsets.CONSUMED;
            });
        } else {
            int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            window.getDecorView().setSystemUiVisibility(flags);
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == GEOLOCATION_REQUEST_CODE && geolocationCallback != null) {
            geolocationCallback.invoke(geolocationOrigin, hasLocationPermission(), false);
            geolocationCallback = null;
            geolocationOrigin = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null) {
            // 把返回键统一交给 Web 层决定：草稿浮层 / 展开预览 / 子页面 / 设置页。
            // Web 层返回 false 时，才真正退出应用。
            webView.evaluateJavascript("window.__redPandaSystemBack && window.__redPandaSystemBack()", new android.webkit.ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if ("true".equals(value)) return;
                    // A false result explicitly marks the root of the app.
                    // Only fall back to native history before the JS handler loads.
                    if (!"false".equals(value) && webView != null && webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        finish();
                    }
                }
            });
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        backupBridge.destroy();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
