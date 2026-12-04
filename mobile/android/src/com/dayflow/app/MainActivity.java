package com.dayflow.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 51426;
    private static final String ASSET_ORIGIN = "https://appassets.local";
    private static final int MAX_RESPONSE_BYTES = DayflowPolicy.MAX_SYNC_BYTES + 16 * 1024;

    private final ThreadPoolExecutor syncExecutor = new ThreadPoolExecutor(
        1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(4)
    );
    private WebView webView;
    private ValueCallback<Uri[]> pendingFileCallback;
    private Runnable unregisterBack;
    private boolean backPending;

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        applySystemBars(isSystemDark());
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setDefaultTextEncodingName("utf-8");

        webView.addJavascriptInterface(new NativeBridge(), "DayflowNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isAssetUri(request.getUrl());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isAssetUri(uri)) return serveAsset(uri.getPath());
                if (request.isForMainFrame() || !"https".equals(uri.getScheme())) return notFound();
                return null;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) pendingFileCallback.onReceiveValue(null);
                pendingFileCallback = filePathCallback;
                try {
                    Intent intent = fileChooserParams.createIntent();
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception error) {
                    pendingFileCallback = null;
                    return false;
                }
            }
        });

        setContentView(webView);
        if (Build.VERSION.SDK_INT >= 33) unregisterBack = BackApi33.register(this);
        webView.loadUrl(ASSET_ORIGIN + "/www/index.html");
    }

    private static boolean isAssetUri(Uri uri) {
        return uri != null && DayflowPolicy.isAssetOrigin(uri.getScheme(), uri.getHost(), uri.getPort(), uri.getUserInfo());
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", new HashMap<>(), null);
    }

    private WebResourceResponse serveAsset(String path) {
        if (path == null || !path.startsWith("/www/") || path.contains("..") || path.indexOf('\\') >= 0) {
            return notFound();
        }
        String assetPath = path.substring(1);
        String mime = mimeFor(assetPath);
        String encoding = mime.startsWith("text/") || mime.startsWith("application/javascript")
            || mime.endsWith("+json") || mime.equals("application/json") || mime.endsWith("+xml") ? "UTF-8" : null;
        Map<String, String> headers = new HashMap<>();
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
                + "img-src 'self' data: blob:; connect-src 'self' https:; frame-src 'none'; "
                + "object-src 'none'; base-uri 'none'; form-action 'none'");
        try {
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, getAssets().open(assetPath));
        } catch (IOException error) {
            return notFound();
        }
    }

    private static String mimeFor(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST && pendingFileCallback != null) {
            ValueCallback<Uri[]> callback = pendingFileCallback;
            pendingFileCallback = null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (Build.VERSION.SDK_INT < 33) handleBack();
    }

    private void handleBack() {
        if (webView == null || backPending) return;
        backPending = true;
        webView.evaluateJavascript(
            "typeof window.dayflowHandleBack === 'function' && window.dayflowHandleBack()",
            value -> {
                backPending = false;
                if (!"true".equals(value)) finish();
            }
        );
    }

    private static final class BackApi33 {
        static Runnable register(MainActivity activity) {
            OnBackInvokedDispatcher dispatcher = activity.getOnBackInvokedDispatcher();
            OnBackInvokedCallback callback = activity::handleBack;
            dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            return () -> dispatcher.unregisterOnBackInvokedCallback(callback);
        }
    }

    @Override
    protected void onDestroy() {
        if (unregisterBack != null) unregisterBack.run();
        syncExecutor.shutdownNow();
        if (pendingFileCallback != null) {
            pendingFileCallback.onReceiveValue(null);
            pendingFileCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("DayflowNative");
            setContentView(new View(this));
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (webView != null) {
            webView.evaluateJavascript("window.dayflowSystemThemeChanged&&window.dayflowSystemThemeChanged()", null);
        }
    }

    private boolean isSystemDark() {
        int night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return night == Configuration.UI_MODE_NIGHT_YES;
    }

    @SuppressWarnings("deprecation")
    private void applySystemBars(boolean dark) {
        int color = dark ? getColor(R.color.dayflow_dark) : getColor(R.color.dayflow_light);
        Window window = getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        window.setNavigationBarContrastEnforced(false);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(dark ? 0 : lightBars, lightBars);
            }
        } else {
            View decor = window.getDecorView();
            int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(dark ? decor.getSystemUiVisibility() & ~flags : decor.getSystemUiVisibility() | flags);
        }
        if (webView != null) webView.setBackgroundColor(color);
    }

    private void sendSyncResult(int id, int status, String body) {
        String literal = JSONObject.quote(body).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
        runOnUiThread(() -> {
            if (webView != null && isAssetUri(Uri.parse(webView.getUrl() == null ? "" : webView.getUrl()))) {
                webView.evaluateJavascript(
                    "if(window.dayflowNativeSyncResult)window.dayflowNativeSyncResult(" + id + "," + status + "," + literal + ")", null
                );
            }
        });
    }

    private void requestLocalSync(int id, URI endpoint, String method, String token, byte[] data) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) endpoint.toURL().openConnection(Proxy.NO_PROXY);
            connection.setRequestMethod(method);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(12000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Origin", ASSET_ORIGIN);
            connection.setRequestProperty("Accept", "application/json");
            if (!token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (data != null) {
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(data.length);
                connection.setRequestProperty("Content-Type", "application/json");
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(data);
                }
            }
            int status = connection.getResponseCode();
            if (status >= 300 && status < 400) {
                sendSyncResult(id, 0, "");
                return;
            }
            String type = connection.getContentType();
            if (type == null || !type.toLowerCase(Locale.ROOT).startsWith("application/json")
                    || connection.getContentLengthLong() > MAX_RESPONSE_BYTES) {
                sendSyncResult(id, 0, "");
                return;
            }
            InputStream response = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (response == null) throw new IOException("Missing response");
            try (InputStream input = response; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int length;
                long deadline = android.os.SystemClock.elapsedRealtime() + 15000;
                while ((length = input.read(buffer)) != -1) {
                    if (bytes.size() + length > MAX_RESPONSE_BYTES || android.os.SystemClock.elapsedRealtime() > deadline) {
                        throw new IOException("Response limit exceeded");
                    }
                    bytes.write(buffer, 0, length);
                }
                sendSyncResult(id, status, new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            }
        } catch (IOException error) {
            sendSyncResult(id, 0, "");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private final class NativeBridge {
        @JavascriptInterface
        public String getPlatform() {
            return "android";
        }

        @JavascriptInterface
        public String getVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (PackageManager.NameNotFoundException error) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean isSystemDark() {
            return MainActivity.this.isSystemDark();
        }

        @JavascriptInterface
        public void setTheme(final boolean dark) {
            runOnUiThread(() -> applySystemBars(dark));
        }

        @JavascriptInterface
        public boolean fetchLocalSync(int id, String url, String method, String token, String body) {
            if (id < 1 || token == null || !token.matches("[A-Za-z0-9_-]{0,128}")
                    || (body != null && body.length() > DayflowPolicy.MAX_SYNC_BYTES)) return false;
            try {
                URI endpoint = DayflowPolicy.localSyncEndpoint(url, method);
                if (endpoint == null) return false;
                boolean hasBody = !"GET".equals(method);
                byte[] data = hasBody ? (body == null ? "{}" : body).getBytes(StandardCharsets.UTF_8) : null;
                if (data != null && data.length > DayflowPolicy.MAX_SYNC_BYTES) return false;
                syncExecutor.execute(() -> requestLocalSync(id, endpoint, method, token, data));
                return true;
            } catch (java.net.URISyntaxException | RejectedExecutionException error) {
                return false;
            }
        }

        @JavascriptInterface
        public String saveFile(String filename, String mime, String base64) {
            String safeMime = DayflowPolicy.exportMime(filename);
            if (safeMime == null) return "保存失败：仅支持有效文件名的 JSON 或 ICS 文件";
            if (DayflowPolicy.decodedExportLength(base64) < 0) return "保存失败：文件无效或超过 10 MB";
            Uri item = null;
            try {
                byte[] bytes = Base64.getDecoder().decode(base64);
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
                values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Dayflow");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                item = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (item == null) return "保存失败：无法创建文件";
                try (OutputStream stream = getContentResolver().openOutputStream(item)) {
                    if (stream == null) throw new IOException("Missing output stream");
                    stream.write(bytes);
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                if (getContentResolver().update(item, done, null, null) != 1) throw new IOException("Export commit failed");
                return "已保存到 下载/Dayflow/" + filename;
            } catch (Exception error) {
                if (item != null) {
                    try { getContentResolver().delete(item, null, null); } catch (Exception ignored) { }
                }
                return "保存失败，请重试";
            }
        }
    }
}
