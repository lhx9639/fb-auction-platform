package com.shin.fbauction;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.PackageInstaller;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.app.PendingIntent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.DownloadListener;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;


import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * FB競標 thin shell.
 *
 * The platform (Muse Space "fbjing-biao-zhi-hui-ping-tai") has no public
 * HTTPS URL yet, so this shell deliberately hard-codes NO platform URL:
 * on first launch the user pastes the platform URL, it is persisted in
 * SharedPreferences, and every later launch loads it directly. It can be
 * changed any time via 更多 → 修改平台網址.
 *
 * Self-update reads version.json from the GitHub repo and installs the
 * APK attached to the "apk-latest" release (fixed signing key, so the
 * update installs over the previous version).
 */
public class MainActivity extends Activity {

    private static final String TAG = "FbAuctionShell";
    private static final String PREFS = "fb_auction_shell";
    private static final String KEY_PLATFORM_URL = "platform_url";
    private static final String VERSION_JSON_URL =
            "https://raw.githubusercontent.com/lhx9639/fb-auction-platform/main/version.json";
    // endpoint.json (repo root) is the auto-redirect source of truth:
    // when a real platform URL exists (tunnel / Tailscale / public host),
    // publishing it there redirects every installed shell on next launch
    // with NO APK update. Empty platformUrl = scenario B (no external URL).
    private static final String ENDPOINT_JSON_URL =
            "https://raw.githubusercontent.com/lhx9639/fb-auction-platform/main/endpoint.json";
    private static final String FILE_PROVIDER_AUTHORITY = "com.shin.fbauction.fileprovider";
    private static final int FILE_CHOOSER_REQUEST = 1001;

    private static final int COLOR_BG = Color.parseColor("#0A0B0E");
    private static final int COLOR_SURFACE = Color.parseColor("#14161C");
    private static final int COLOR_GOLD = Color.parseColor("#E8B84B");
    private static final int COLOR_TEXT = Color.parseColor("#F2F3F5");
    private static final int COLOR_MUTED = Color.parseColor("#9AA0AE");
    private static final int COLOR_RED = Color.parseColor("#FF6B6B");
    // Built-in fallback: Shin's laptop local backend on the Tailscale
    // private network. endpoint.json (repo root) can override this
    // without an APK update; cleartext is allowed only to this IP via
    // res/xml/network_security_config.xml.
    private static final String DEFAULT_PLATFORM_URL = "http://100.80.141.119:8787";
    private static final String FB_WARNING =
            "這是 FB 貼文連結，不是代標平台網址！請先進入平台首頁再貼連結拆標";

    private SharedPreferences prefs;
    private WebView webView;
    private View setupView;
    private EditText setupUrlInput;
    private TextView setupError;
    private View splashView;
    private View disconnectCard;
    private TextView disconnectReason;
    private boolean pageLoadedOnce = false;
    private final android.os.Handler mainHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private Runnable loadTimeoutRunnable;
    private ProgressBar pageProgress;

    private ValueCallback<Uri[]> filePathCallback;
    private long lastBackPressAt = 0L;
    private volatile boolean downloadCancelled = false;
    private volatile boolean updateCheckInFlight = false;
    /** 防連點: true from download start until a terminal install status.
     *  InstallStatusReceiver clears it on success/abort/failure. */
    static volatile boolean updateInFlight = false;
    private static final String KEY_LAST_VERSION_CODE = "last_version_code";
    private String pendingUpdateApkUrl = null;
    private Toast currentToast = null;
    private static volatile MainActivity foreground;

    static MainActivity foregroundActivity() { return foreground; }
    private String latestWebBuildVersion = null;

    // ------------------------------------------------------------------ UI

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        foreground = this;
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        int lastCode = prefs.getInt(KEY_LAST_VERSION_CODE, 0);
        if (lastCode > 0 && lastCode < currentVersionCode()) {
            mainHandler.post(() -> toast("已更新至 v" + currentVersionName()));
        }
        prefs.edit().putInt(KEY_LAST_VERSION_CODE, currentVersionCode()).apply();

        Window window = getWindow();
        window.setStatusBarColor(COLOR_BG);
        window.setNavigationBarColor(COLOR_BG);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(COLOR_BG);

        pageProgress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        pageProgress.setMax(100);
        pageProgress.setVisibility(View.GONE);
        root.addView(pageProgress, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3)));

        FrameLayout content = new FrameLayout(this);
        webView = buildWebView();
        content.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setupView = buildSetupView();
        content.addView(setupView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        disconnectCard = buildDisconnectCard();
        disconnectCard.setVisibility(View.GONE);
        content.addView(disconnectCard, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        splashView = buildSplashView();
        content.addView(splashView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(content, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);

        String platformUrl = getPlatformUrl();
        if (platformUrl != null && isFacebookHost(Uri.parse(platformUrl).getHost())) {
            prefs.edit().remove(KEY_PLATFORM_URL).apply();
        }
        // endpoint.json wins over any saved URL so the platform address
        // can move (new Tailscale IP / tunnel) without an APK update.
        // Splash stays up during the check; on failure we fall back to
        // the saved URL, then the built-in Tailscale default.
        setupView.setVisibility(View.GONE);
        webView.setVisibility(View.GONE);
        resolveEndpointThenSetup();

        // Silent update check on every launch.
        checkForUpdate(false);
    }

    private View buildSetupView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(COLOR_BG);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24), dp(40), dp(24), dp(24));
        scroll.addView(box);

        TextView title = new TextView(this);
        title.setText("第一次使用：貼上平台網址");
        title.setTextColor(COLOR_TEXT);
        title.setTextSize(20f);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        box.addView(title);

        TextView hint = new TextView(this);
        hint.setText("平台跑在你的筆電上（Tailscale 私網 http://100.80.141.119:8787）。"
                + "正常情況開 App 會自動直達，不用貼網址；會看到這頁代表筆電後端沒啟動"
                + "或手機／筆電 Tailscale 沒連上。先啟動筆電後端再重開 App，"
                + "或在下方貼上平台網址（儲存前會驗證，FB 貼文連結會被擋下）。");
        hint.setTextColor(COLOR_MUTED);
        hint.setTextSize(14f);
        hint.setPadding(0, dp(12), 0, dp(20));
        box.addView(hint);

        setupUrlInput = new EditText(this);
        setupUrlInput.setHint("http://100.80.141.119:8787（長按可貼上）");
        setupUrlInput.setHintTextColor(COLOR_MUTED);
        setupUrlInput.setTextColor(COLOR_TEXT);
        setupUrlInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        setupUrlInput.setSingleLine(false);
        box.addView(setupUrlInput, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setupError = new TextView(this);
        setupError.setTextColor(COLOR_RED);
        setupError.setTextSize(14f);
        setupError.setPadding(0, dp(10), 0, 0);
        setupError.setVisibility(View.GONE);
        box.addView(setupError);

        Button paste = new Button(this);
        paste.setText("從剪貼簿貼上");
        paste.setAllCaps(false);
        paste.setOnClickListener(v -> {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            ClipData clip = cm != null ? cm.getPrimaryClip() : null;
            if (clip != null && clip.getItemCount() > 0) {
                CharSequence text = clip.getItemAt(0).coerceToText(this);
                if (text != null && text.length() > 0) {
                    setupUrlInput.setText(text.toString().trim());
                    setupUrlInput.setSelection(setupUrlInput.getText().length());
                    return;
                }
            }
            toast("剪貼簿是空的，請先複製平台網址");
        });
        LinearLayout.LayoutParams pasteLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pasteLp.topMargin = dp(12);
        box.addView(paste, pasteLp);

        Button save = new Button(this);
        save.setText("儲存並開啟平台");
        save.setAllCaps(false);
        save.setTextColor(Color.BLACK);
        save.setBackgroundColor(COLOR_GOLD);
        save.setOnClickListener(v -> validateAndSave(setupUrlInput.getText().toString(), true));
        LinearLayout.LayoutParams saveLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        saveLp.topMargin = dp(12);
        box.addView(save, saveLp);
        Button update = new Button(this);
        update.setText("手動檢查更新");
        update.setAllCaps(false);
        update.setOnClickListener(v -> checkForUpdate(true));
        LinearLayout.LayoutParams updLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        updLp.topMargin = dp(12);
        box.addView(update, updLp);
        Button ver = new Button(this);
        ver.setText("版本資訊");
        ver.setAllCaps(false);
        ver.setOnClickListener(v -> showVersionInfo());
        box.addView(ver, updLp);
        return scroll;
    }

    private void showSetup(String prefill) {
        hideSplash();
        disconnectCard.setVisibility(View.GONE);
        setupView.setVisibility(View.VISIBLE);
        webView.setVisibility(View.GONE);
        if (prefill != null) {
            setupUrlInput.setText(prefill);
        }
    }

    private void hideSetup() {
        disconnectCard.setVisibility(View.GONE);
        setupView.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
    }

    // -------------------------------------------------------------- WebView

    private WebView buildWebView() {
        WebView wv = new WebView(this);
        wv.setBackgroundColor(COLOR_BG);

        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        String ua = s.getUserAgentString();
        s.setUserAgentString(ua + " FbAuctionShell/" + currentVersionName());

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(wv, true);

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl().toString());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
                cancelLoadTimeout();
                pageLoadedOnce = true;
                disconnectCard.setVisibility(View.GONE);
                hideSplash();
                injectMoreSection(view);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        WebResourceError error) {
                if (request.isForMainFrame()) {
                    showDisconnectCard("頁面載入失敗（" + error.getDescription() + "）");
                }
            }
        });

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100) {
                    pageProgress.setVisibility(View.GONE);
                } else {
                    pageProgress.setVisibility(View.VISIBLE);
                    pageProgress.setProgress(newProgress);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    filePathCallback = null;
                    toast("找不到可選擇檔案的 App");
                    return false;
                }
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("確定", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("確定", (d, w) -> result.confirm())
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message,
                                      String defaultValue, JsPromptResult result) {
                EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue);
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setView(input)
                        .setPositiveButton("確定",
                                (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }
        });

        wv.addJavascriptInterface(new ShellBridge(), "FbAuctionShell");
        wv.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimeType, long contentLength) {
                openExternal(url);
            }
        });
        return wv;
    }

    /**
     * Platform host (and its subdomains) stays inside the shell; every other
     * host — facebook.com, snkrdunk.com, getcollectr.com, … — opens in the
     * external app / browser so logins and marketplaces use their own apps.
     * Returns true when the navigation was handled externally.
     */
    private boolean handleNavigation(String url) {
        if (url == null) {
            return true;
        }
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        if (scheme.equals("about") || scheme.equals("data")
                || scheme.equals("blob") || scheme.equals("javascript")) {
            return false;
        }
        if (!scheme.equals("http") && !scheme.equals("https")) {
            openExternal(url);
            return true;
        }
        String host = uri.getHost();
        if (host != null && isPlatformHost(host)) {
            return false;
        }
        openExternal(url);
        return true;
    }

    private boolean isPlatformHost(String host) {
        String platformUrl = getPlatformUrl();
        if (platformUrl == null) {
            return false;
        }
        String platformHost = Uri.parse(platformUrl).getHost();
        if (platformHost == null) {
            return false;
        }
        String h = host.toLowerCase();
        String p = platformHost.toLowerCase();
        return h.equals(p) || h.endsWith("." + p);
    }

    private void openExternal(String url) {
        try {
            Intent intent;
            if (url.startsWith("intent:")) {
                intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
            } else {
                intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            Log.w(TAG, "No external app for " + url, e);
            toast("找不到可開啟此連結的 App");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (setupView.getVisibility() == View.VISIBLE) {
            confirmExit();
            return;
        }
        if (webView.canGoBack()) {
            webView.goBack();
            return;
        }
        confirmExit();
    }

    private void confirmExit() {
        long now = System.currentTimeMillis();
        if (now - lastBackPressAt < 2000L) {
            super.onBackPressed();
        } else {
            lastBackPressAt = now;
            toast("再按一次返回鍵退出");
        }
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
        // Returned from the "allow install unknown apps" settings page:
        // continue the pending update automatically once allowed.
        if (pendingUpdateApkUrl != null && canInstallPackages()) {
            String url = pendingUpdateApkUrl;
            pendingUpdateApkUrl = null;
            downloadAndInstall(url);
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    // --------------------------------------------------------- 更多 / 設定

    private void showMoreMenu() {
        String[] items = {
                "手動檢查更新",
                "網頁熱更新（清快取重載）",
                "修改平台網址",
                "回平台首頁",
                "版本資訊",
        };
        new AlertDialog.Builder(this)
                .setTitle("FB競標 v" + currentVersionName() + " (" + currentVersionCode() + ")")
                .setItems(items, (dialog, which) -> {
                    switch (which) {
                        case 0:
                            checkForUpdate(true);
                            break;
                        case 1:
                            hotReloadWeb();
                            break;
                        case 2:
                            showChangeUrlDialog();
                            break;
                        case 3: {
                            String url = getPlatformUrl();
                            if (url == null) {
                                showSetup(null);
                            } else {
                                hideSetup();
                                webView.loadUrl(url);
                            }
                            break;
                        }
                        case 4:
                            showVersionInfo();
                            break;
                        default:
                            break;
                    }
                })
                .show();
    }

    private void hotReloadWeb() {
        String url = getPlatformUrl();
        if (url == null) {
            showSetup(null);
            return;
        }
        // Clear only the HTTP cache (cookies / login stay), then reload so a
        // freshly deployed web build is picked up without reinstalling.
        webView.clearCache(true);
        hideSetup();
        webView.loadUrl(url);
        toast("已清快取，重新載入最新網頁");
    }

    private void showChangeUrlDialog() {
        EditText input = new EditText(this);
        input.setHint("https://…");
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        String current = getPlatformUrl();
        if (current != null) {
            input.setText(current);
            input.setSelection(current.length());
        }
        new AlertDialog.Builder(this)
                .setTitle("修改平台網址")
                .setMessage("貼上新的平台網址，儲存後立即載入。")
                .setView(input)
                .setPositiveButton("儲存並開啟", (d, w) ->
                        validateAndSave(input.getText().toString(), false))
                .setNeutralButton("清除網址", (d, w) -> {
                    prefs.edit().remove(KEY_PLATFORM_URL).apply();
                    showSetup(null);
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void showVersionInfo() {
        String platformUrl = getPlatformUrl();
        String message = "App 版本：" + currentVersionName() + " (" + currentVersionCode() + ")\n"
                + "網頁版本：" + (latestWebBuildVersion != null
                        ? latestWebBuildVersion : "尚未取得（檢查更新後顯示）") + "\n"
                + "平台網址：" + (platformUrl != null ? platformUrl : "尚未設定");
        new AlertDialog.Builder(this)
                .setTitle("版本資訊")
                .setMessage(message)
                .setPositiveButton("確定", null)
                .show();
    }

    // ------------------------------------------------------------- 更新

    private void checkForUpdate(boolean manual) {
        if (updateCheckInFlight) {
            if (manual) {
                toast("正在檢查更新…");
            }
            return;
        }
        updateCheckInFlight = true;
        if (manual) {
            toast("正在檢查更新…");
        }
        new Thread(() -> {
            try {
                JSONObject info = fetchJson(VERSION_JSON_URL);
                int remoteCode = info.optInt("versionCode", 0);
                String remoteName = info.optString("versionName", "");
                String apkUrl = info.optString("apkUrl", "");
                String changelog = info.optString("changelog", "");
                boolean force = info.optBoolean("forceUpdate", false);
                String webBuild = info.optString("webBuildVersion", "");
                runOnUiThread(() -> {
                    updateCheckInFlight = false;
                    if (!webBuild.isEmpty()) {
                        latestWebBuildVersion = webBuild;
                    }
                    if (remoteCode > currentVersionCode() && !apkUrl.isEmpty()) {
                        showUpdateDialog(remoteName, remoteCode, changelog, apkUrl, force);
                    } else if (manual) {
                        toast("已是最新版 v" + currentVersionName());
                    }
                });
            } catch (Exception e) {
                Log.w(TAG, "Update check failed", e);
                runOnUiThread(() -> {
                    updateCheckInFlight = false;
                    if (manual) {
                        showUpdateError("檢查更新", "無法取得版本資訊，請確認網路後再試。"
                                + "\n\n原始錯誤：" + e);
                    }
                });
            }
        }, "update-check").start();
    }

    private void showUpdateDialog(String remoteName, int remoteCode, String changelog,
                                  String apkUrl, boolean force) {
        cancelToast();
        String message = "新版本 v" + remoteName + " (" + remoteCode + ")\n"
                + "目前版本 v" + currentVersionName() + " (" + currentVersionCode() + ")"
                + (changelog.isEmpty() ? "" : "\n\n" + changelog);
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(force ? "必須更新" : "有新版本可用")
                .setMessage(message)
                .setCancelable(!force)
                .setPositiveButton("立即更新", (d, w) -> startUpdate(apkUrl, force));
        if (!force) {
            builder.setNegativeButton("稍後", null);
        }
        AlertDialog dialog = builder.create();
        dialog.setCanceledOnTouchOutside(!force);
        dialog.show();
    }

    private void startUpdate(String apkUrl, boolean force) {
        if (updateInFlight) { toast("更新進行中，請勿重複點擊"); return; }
        if (!canInstallPackages()) {
            pendingUpdateApkUrl = apkUrl;
            AlertDialog.Builder guide = new AlertDialog.Builder(this)
                    .setCancelable(!force)
                    .setTitle("需要允許安裝")
                    .setMessage("一鍵更新需要先允許這個 App 安裝未知應用程式。"
                            + "點「前往設定」開啟允許後，回到 App 就會自動繼續下載安裝。")
                    .setPositiveButton("前往設定", (d, w) -> {
                        try {
                            Intent intent = new Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getPackageName()));
                            startActivity(intent);
                        } catch (Exception e) {
                            toast("無法開啟系統設定，請手動到設定中允許安裝未知應用程式");
                        }
                    })
                    ;
            if (!force) {
                guide.setNegativeButton("取消", (d, w) -> pendingUpdateApkUrl = null);
            }
            guide.show();
            return;
        }
        downloadAndInstall(apkUrl);
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return true;
        }
        return getPackageManager().canRequestPackageInstalls();
    }

    private void downloadAndInstall(String apkUrl) {
        if (updateInFlight) { toast("更新進行中，請勿重複點擊"); return; }
        updateInFlight = true;
        downloadCancelled = false;

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24), dp(16), dp(24), dp(8));
        ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setIndeterminate(true);
        box.addView(bar);
        TextView percent = new TextView(this);
        percent.setText("下載中…");
        percent.setPadding(0, dp(10), 0, 0);
        box.addView(percent);

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("下載更新")
                .setView(box)
                .setCancelable(false)
                .setNegativeButton("取消下載", (d, w) -> downloadCancelled = true)
                .create();
        dialog.show();

        new Thread(() -> {
            File apkFile = null;
            try {
                File dir = new File(getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new IllegalStateException("Cannot create " + dir);
                }
                apkFile = new File(dir, "fb-auction.apk");

                HttpURLConnection conn = (HttpURLConnection) new URL(apkUrl).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setRequestProperty("User-Agent", "FbAuctionShell/" + currentVersionName());
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IllegalStateException("HTTP " + status);
                }
                long total = conn.getContentLengthLong();
                long done = 0L;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(apkFile)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (downloadCancelled) {
                            throw new InterruptedException("cancelled");
                        }
                        out.write(buffer, 0, read);
                        done += read;
                        final long doneSnapshot = done;
                        runOnUiThread(() -> {
                            if (total > 0) {
                                int pct = (int) (doneSnapshot * 100L / total);
                                bar.setIndeterminate(false);
                                bar.setProgress(pct);
                                percent.setText("下載中… " + pct + "%（"
                                        + (doneSnapshot / 1024) + " / " + (total / 1024) + " KB）");
                            } else {
                                percent.setText("下載中… " + (doneSnapshot / 1024) + " KB");
                            }
                        });
                    }
                } finally {
                    conn.disconnect();
                }

                // Integrity check: must be a ZIP (APK) and match the
                // advertised length, else we downloaded an HTML error
                // page or a truncated file.
                if (total > 0 && done != total) {
                    throw new IllegalStateException(
                            "下載不完整：收到 " + done + " bytes，預期 " + total + " bytes");
                }
                try (InputStream head = new java.io.FileInputStream(apkFile)) {
                    int b0 = head.read();
                    int b1 = head.read();
                    if (b0 != 'P' || b1 != 'K') {
                        throw new IllegalStateException(
                                "下載的檔案不是 APK（檔頭非 ZIP PK，大小 "
                                        + apkFile.length() + " bytes）");
                    }
                }

                final File ready = apkFile;
                runOnUiThread(() -> {
                    dialog.dismiss();
                    installApk(ready);
                });
            } catch (InterruptedException e) {
                deleteQuietly(apkFile);
                runOnUiThread(() -> {
                    updateInFlight = false;
                    dialog.dismiss();
                    toast("已取消更新");
                });
            } catch (Exception e) {
                Log.w(TAG, "Update download failed", e);
                deleteQuietly(apkFile);
                runOnUiThread(() -> {
                    updateInFlight = false;
                    dialog.dismiss();
                    showUpdateError("下載", "下載更新失敗，請確認網路後再試"
                            + "（更多 → 手動檢查更新）。\n\n原始錯誤：" + e);
                });
            }
        }, "update-download").start();
    }

    /**
     * Install via PackageInstaller session API: no ACTION_VIEW chooser
     * (Termux etc.), and InstallStatusReceiver surfaces the real failure
     * code. Before committing, verify the downloaded APK is this package,
     * a newer versionCode, and signed with the SAME certificate as the
     * installed app — a wrong/debug-signed asset (e.g. clobbered release)
     * is rejected here with a clear message instead of 「未安裝應用程式」.
     */
    private void installApk(File apkFile) {
        if (!canInstallPackages()) {
            // Permission may have been revoked / reset by reinstall:
            // guide to the system setting, never abort silently.
            new AlertDialog.Builder(this)
                    .setTitle("需要允許安裝")
                    .setMessage("尚未允許這個 App 安裝未知應用程式，"
                            + "所以系統不會彈出安裝畫面。點「前往設定」開啟允許後，"
                            + "再點一次手動檢查更新。")
                    .setPositiveButton("前往設定", (d, w) -> {
                        try {
                            startActivity(new Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getPackageName())));
                        } catch (Exception e) {
                            showUpdateError("開啟設定",
                                    "無法開啟系統設定，請手動到設定中允許安裝未知應用程式。"
                                            + "\n\n原始錯誤：" + e);
                        }
                    })
                    .setNegativeButton("取消", (d, w) -> updateInFlight = false)
                    .show();
            return;
        }
        String problem = verifyUpdateApk(apkFile);
        if (problem != null) {
            updateInFlight = false;
            new AlertDialog.Builder(this)
                    .setTitle("更新包驗證失敗，未安裝")
                    .setMessage(problem)
                    .setPositiveButton("知道了", null)
                    .show();
            return;
        }
        new Thread(() -> {
            PackageInstaller installer = getPackageManager().getPackageInstaller();
            int sessionId = -1;
            try {
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                        PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(getPackageName());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    // Explicitly require the system confirmation UI.
                    // NOT_REQUIRED is only honoured for trusted
                    // installers; here it can leave the session waiting
                    // with no UI at all (silent disappearance).
                    params.setRequireUserAction(
                            PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
                }
                sessionId = installer.createSession(params);
                // PackageInstaller.Session.commit() throws
                // IllegalStateException("Files still open") if any stream
                // from openWrite() is still open, so the write stream must
                // be fsynced AND closed (and the input closed) BEFORE
                // commit — not left to try-with-resources, which only
                // closes after the commit call inside the block.
                try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                    OutputStream out = session.openWrite(
                            "fb-auction.apk", 0, apkFile.length());
                    try (InputStream in = new java.io.FileInputStream(apkFile)) {
                        byte[] buffer = new byte[64 * 1024];
                        int read;
                        while ((read = in.read(buffer)) != -1) {
                            out.write(buffer, 0, read);
                        }
                        out.flush();
                        session.fsync(out);
                    } finally {
                        out.close();
                    }
                    Intent statusIntent = new Intent(this, InstallStatusReceiver.class)
                            .setAction(InstallStatusReceiver.ACTION_INSTALL_STATUS);
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        flags |= PendingIntent.FLAG_MUTABLE;
                    }
                    PendingIntent pending = PendingIntent.getBroadcast(
                            this, sessionId, statusIntent, flags);
                    final long commitAt = System.currentTimeMillis();
                    session.commit(pending.getIntentSender());
                    // Committed: the system owns the session now; do not
                    // abandon it in the catch path below.
                    sessionId = -1;
                    runOnUiThread(() -> {
                        toast("已送出安裝，等待系統確認畫面…");
                        // Watchdog: if no install status arrives, say so
                        // loudly instead of silently doing nothing.
                        mainHandler.postDelayed(() -> {
                            if (InstallStatusReceiver.lastStatusAt < commitAt
                                    && !isFinishing()) {
                                showUpdateError("等待系統安裝回應",
                                        "已把更新包交給系統安裝器，但 20 秒內沒有收到"
                                                + "任何安裝狀態（也沒有彈出確認畫面）。"
                                                + "\n\n請確認已允許安裝未知應用程式，"
                                                + "或手動下載 APK 覆蓋安裝。");
                            }
                        }, 20000);
                    });
                }
            } catch (Exception e) {
                Log.w(TAG, "PackageInstaller session failed", e);
                if (sessionId >= 0) {
                    try { installer.abandonSession(sessionId); } catch (Exception ignored) {}
                }
                updateInFlight = false;
                runOnUiThread(() -> new AlertDialog.Builder(this)
                        .setTitle("安裝失敗")
                        .setMessage("無法建立安裝工作階段。\n\n原始錯誤：" + e)
                        .setPositiveButton("知道了", null)
                        .show());
            }
        }, "update-install").start();
    }

    /** Returns null if OK, else a user-facing reason. */
    private String verifyUpdateApk(File apkFile) {
        try {
            PackageManager pm = getPackageManager();
            PackageInfo archive = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(),
                    PackageManager.GET_SIGNING_CERTIFICATES);
            if (archive == null) {
                return "下載的檔案不是有效的 APK（INSTALL_FAILED_INVALID_APK）。";
            }
            if (!getPackageName().equals(archive.packageName)) {
                return "下載的 APK 套件名稱不符：" + archive.packageName
                        + "（預期 " + getPackageName() + "），已拒絕安裝。";
            }
            long archiveCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? archive.getLongVersionCode() : archive.versionCode;
            if (archiveCode <= currentVersionCode()) {
                return "下載的版本 v" + archive.versionName + " (" + archiveCode
                        + ") 沒有比目前 v" + currentVersionName() + " ("
                        + currentVersionCode() + ") 新，已拒絕安裝。";
            }
            String mine = signingCertSha256(pm.getPackageInfo(getPackageName(),
                    PackageManager.GET_SIGNING_CERTIFICATES));
            String theirs = signingCertSha256(archive);
            if (mine == null || theirs == null || !mine.equals(theirs)) {
                return "下載的 APK 簽章與目前 App 不一致，已拒絕安裝"
                        + "（避免 INSTALL_FAILED_UPDATE_INCOMPATIBLE）。\n\n"
                        + "目前 App 簽章 SHA-256：\n" + mine + "\n\n"
                        + "下載 APK 簽章 SHA-256：\n" + theirs;
            }
            return null;
        } catch (Exception e) {
            Log.w(TAG, "verifyUpdateApk failed", e);
            return "無法驗證下載的 APK：" + e.getMessage();
        }
    }

    private String signingCertSha256(PackageInfo info) throws Exception {
        SigningInfo signing = info.signingInfo;
        if (signing == null) return null;
        Signature[] sigs = signing.hasMultipleSigners()
                ? signing.getApkContentsSigners()
                : signing.getSigningCertificateHistory();
        if (sigs == null || sigs.length == 0) return null;
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(sigs[0].toByteArray());
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) {
            if (sb.length() > 0) sb.append(':');
            sb.append(String.format("%02X", b));
        }
        return sb.toString();
    }

    private JSONObject fetchJson(String url) throws Exception {
        // raw.githubusercontent.com serves Cache-Control: max-age=300, so a
        // just-published version.json can read stale for up to 5 minutes.
        // Cache-bust with a timestamp query + no-store headers.
        String bust = url + (url.contains("?") ? "&" : "?") + "t="
                + System.currentTimeMillis();
        HttpURLConnection conn = (HttpURLConnection) new URL(bust).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setUseCaches(false);
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(15000);
        conn.setRequestProperty("User-Agent", "FbAuctionShell/" + currentVersionName());
        conn.setRequestProperty("Cache-Control", "no-cache, no-store");
        conn.setRequestProperty("Pragma", "no-cache");
        try {
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IllegalStateException("HTTP " + status);
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                    conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
            }
            return new JSONObject(sb.toString());
        } finally {
            conn.disconnect();
        }
    }

    // ------------------------------------------------------------- helpers

    private String getPlatformUrl() {
        String url = prefs.getString(KEY_PLATFORM_URL, null);
        return (url == null || url.trim().isEmpty()) ? null : url.trim();
    }

    private void savePlatformUrl(String url) {
        prefs.edit().putString(KEY_PLATFORM_URL, url).apply();
    }

    private void showSetupError(String msg) {
        if (setupError != null) { setupError.setText(msg); setupError.setVisibility(View.VISIBLE); }
        toast(msg);
    }
    private boolean isFacebookHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase();
        return h.equals("facebook.com") || h.endsWith(".facebook.com")
                || h.equals("fb.com") || h.endsWith(".fb.com")
                || h.equals("fb.watch") || h.endsWith(".fb.watch");
    }
    /** Guard + verify platform marker before saving; never save FB links. */
    private void validateAndSave(String raw, boolean fromSetup) {
        String normalized = normalizeUrl(raw);
        if (normalized == null) { showSetupError("網址格式不正確，請貼上完整網址（例 http://100.80.141.119:8787）"); return; }
        if (isFacebookHost(Uri.parse(normalized).getHost())) { showSetupError(FB_WARNING); return; }
        toast("驗證平台網址中…");
        new Thread(() -> {
            String err = verifyPlatformUrl(normalized);
            runOnUiThread(() -> {
                if (err != null) { showSetupError(err); return; }
                if (setupError != null) setupError.setVisibility(View.GONE);
                savePlatformUrl(normalized);
                hideSetup();
                webView.clearCache(true);
                loadPlatform(normalized);
            });
        }, "verify-url").start();
    }
    private String verifyPlatformUrl(String url) {
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(8000); conn.setReadTimeout(8000);
            conn.setRequestProperty("User-Agent", "FbAuctionShell/" + currentVersionName());
            int status = conn.getResponseCode();
            String finalHost = conn.getURL().getHost();
            if (isFacebookHost(finalHost)) { conn.disconnect(); return FB_WARNING; }
            if (status < 200 || status >= 400) { conn.disconnect(); return "驗證失敗：網址回應 HTTP " + status + "，未儲存"; }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                char[] buf = new char[4096]; int n;
                while ((n = r.read(buf)) != -1 && sb.length() < 200000) sb.append(buf, 0, n);
            } finally { conn.disconnect(); }
            String body = sb.toString();
            if (body.contains("FB競標") || body.contains("fbjing-biao") || body.contains("競標智慧平台")
                    || body.contains("FbAuctionShell") || body.contains("fb-auction-platform")) return null;
            return "驗證失敗：這個網址看起來不是代標平台，未儲存。請確認是平台首頁網址";
        } catch (Exception e) {
            return "驗證失敗：連不上這個網址（" + e.getClass().getSimpleName() + "），未儲存";
        }
    }
    private void loadPlatform(String url) {
        cancelLoadTimeout();
        loadTimeoutRunnable = () -> showDisconnectCard("載入超過 8 秒，平台可能未連通");
        mainHandler.postDelayed(loadTimeoutRunnable, 8000);
        webView.loadUrl(url);
    }
    private void cancelLoadTimeout() {
        if (loadTimeoutRunnable != null) mainHandler.removeCallbacks(loadTimeoutRunnable);
    }
    // ------------------------------------------- endpoint / splash / 斷線卡

    /** endpoint.json 自動導流: fetch repo endpoint.json; a non-empty,
     *  non-Facebook platformUrl that passes the platform-marker check is
     *  saved and loaded directly. Empty/unreachable = scenario B setup. */
    private void resolveEndpointThenSetup() {
        new Thread(() -> {
            String endpointUrl = null;
            try {
                JSONObject info = fetchJson(ENDPOINT_JSON_URL);
                String raw = info.optString("platformUrl", "").trim();
                if (!raw.isEmpty()) {
                    String normalized = normalizeUrl(raw);
                    if (normalized != null
                            && !isFacebookHost(Uri.parse(normalized).getHost())
                            && verifyPlatformUrl(normalized) == null) {
                        endpointUrl = normalized;
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "endpoint.json check failed", e);
            }
            final String resolved = endpointUrl;
            runOnUiThread(() -> {
                if (isFinishing()) return;
                if (resolved != null) {
                    savePlatformUrl(resolved);
                    hideSetup();
                    loadPlatform(resolved);
                } else {
                    String saved = getPlatformUrl();
                    String target = saved != null ? saved : DEFAULT_PLATFORM_URL;
                    if (target != null && !target.isEmpty()) {
                        savePlatformUrl(target);
                        hideSetup();
                        loadPlatform(target);
                    } else {
                        showSetup(null);
                    }
                }
            });
        }, "endpoint-check").start();
    }

    /** VIP 啟動過場: obsidian + champagne gold, fades out on first load. */
    private View buildSplashView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(COLOR_BG);
        TextView logo = new TextView(this);
        logo.setText("FB競標");
        logo.setTextColor(COLOR_GOLD);
        logo.setTextSize(34f);
        logo.setTypeface(logo.getTypeface(), android.graphics.Typeface.BOLD);
        logo.setGravity(Gravity.CENTER);
        box.addView(logo);
        TextView sub = new TextView(this);
        sub.setText("競標智慧平台");
        sub.setTextColor(COLOR_MUTED);
        sub.setTextSize(15f);
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, dp(8), 0, dp(24));
        box.addView(sub);
        ProgressBar spin = new ProgressBar(this);
        box.addView(spin);
        return box;
    }

    private void hideSplash() {
        if (splashView == null || splashView.getVisibility() != View.VISIBLE) return;
        splashView.animate().alpha(0f).setDuration(300)
                .withEndAction(() -> splashView.setVisibility(View.GONE)).start();
    }

    /** 8 秒斷線卡片: replaces the old native top bar as the only
     *  fallback UI; normal use is fullscreen + JS Bridge in 更多. */
    private View buildDisconnectCard() {
        LinearLayout outer = new LinearLayout(this);
        outer.setGravity(Gravity.CENTER);
        outer.setBackgroundColor(COLOR_BG);
        outer.setPadding(dp(24), dp(24), dp(24), dp(24));
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundColor(COLOR_SURFACE);
        card.setPadding(dp(24), dp(24), dp(24), dp(24));
        TextView title = new TextView(this);
        title.setText("平台連不上");
        title.setTextColor(COLOR_TEXT);
        title.setTextSize(20f);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        card.addView(title);
        disconnectReason = new TextView(this);
        disconnectReason.setTextColor(COLOR_MUTED);
        disconnectReason.setTextSize(14f);
        disconnectReason.setPadding(0, dp(10), 0, dp(16));
        card.addView(disconnectReason);
        Button retry = new Button(this);
        retry.setText("重新整理");
        retry.setAllCaps(false);
        retry.setTextColor(Color.BLACK);
        retry.setBackgroundColor(COLOR_GOLD);
        retry.setOnClickListener(v -> {
            disconnectCard.setVisibility(View.GONE);
            String url = getPlatformUrl();
            if (url != null) loadPlatform(url); else resolveEndpointThenSetup();
        });
        card.addView(retry);
        Button change = new Button(this);
        change.setText("修改平台網址");
        change.setAllCaps(false);
        change.setOnClickListener(v -> showChangeUrlDialog());
        card.addView(change);
        Button update = new Button(this);
        update.setText("手動檢查更新");
        update.setAllCaps(false);
        update.setOnClickListener(v -> checkForUpdate(true));
        card.addView(update);
        outer.addView(card, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return outer;
    }

    private void showDisconnectCard(String reason) {
        hideSplash();
        if (disconnectReason != null) disconnectReason.setText(reason
                + "\n\n平台在筆電上（http://100.80.141.119:8787）：請確認筆電已開機、"
                + "後端已啟動（雙擊 start-windows.bat），且手機與筆電 Tailscale 都已連線，"
                + "再按重新整理。");
        disconnectCard.setVisibility(View.VISIBLE);
    }

    /** JS bridge used by injected 更多 section. */
    public class ShellBridge {
        @JavascriptInterface public void checkUpdate() { runOnUiThread(() -> checkForUpdate(true)); }
        @JavascriptInterface public void hotReload() { runOnUiThread(() -> hotReloadWeb()); }
        @JavascriptInterface public void changeUrl() { runOnUiThread(() -> showChangeUrlDialog()); }
        @JavascriptInterface public void versionInfo() { runOnUiThread(() -> showVersionInfo()); }
        @JavascriptInterface public String versionName() { return currentVersionName(); }
    }
    /** Inject native actions into platform 更多 page when detected. */
    private void injectMoreSection(WebView view) {
        String js = "(function(){if(window.__fbShellInjected)return;window.__fbShellInjected=1;"
          + "function add(){var t=document.body?document.body.innerText:'';"
          + "if(t.indexOf('下載 Android APK')<0&&t.indexOf('網頁熱更新')<0)return;"
          + "if(document.getElementById('fb-shell-section'))return;"
          + "var d=document.createElement('div');d.id='fb-shell-section';"
          + "d.style.cssText='margin:16px;padding:16px;border:1px solid rgba(255,255,255,.12);border-radius:16px;background:#13161D;color:#F2F3F5;font-family:sans-serif';"
          + "d.innerHTML='<div style=\"font-weight:700;margin-bottom:10px\">App 殼 v'+FbAuctionShell.versionName()+'</div>';"
          + "[['手動檢查更新','checkUpdate'],['網頁熱更新','hotReload'],['修改平台網址','changeUrl'],['版本資訊','versionInfo']].forEach(function(x){"
          + "var b=document.createElement('button');b.textContent=x[0];"
          + "b.style.cssText='display:block;width:100%;margin:8px 0;padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,.15);background:transparent;color:#E2B95F;font-size:15px';"
          + "b.onclick=function(){FbAuctionShell[x[1]]()};d.appendChild(b)});"
          + "document.body.appendChild(d)}"
          + "setInterval(add,800);add()})()";
        view.evaluateJavascript(js, null);
    }

    /** Returns a normalized http(s) URL, or null when the input is not one. */
    private String normalizeUrl(String raw) {
        if (raw == null) {
            return null;
        }
        String url = raw.trim();
        if (url.isEmpty() || url.contains(" ") || url.contains("\n")) {
            return null;
        }
        if (!url.contains("://")) {
            url = "https://" + url;
        }
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        if (!scheme.equals("https") && !scheme.equals("http")) {
            return null;
        }
        String host = uri.getHost();
        if (host == null || (!host.contains(".") && !host.equals("localhost"))) {
            return null;
        }
        return url;
    }

    private int currentVersionCode() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            // getLongVersionCode() is API 28+; minSdk is 26.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return (int) info.getLongVersionCode();
            }
            return info.versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    private String currentVersionName() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            return info.versionName != null ? info.versionName : "?";
        } catch (PackageManager.NameNotFoundException e) {
            return "?";
        }
    }

    private void deleteQuietly(File file) {
        if (file != null && file.exists() && !file.delete()) {
            Log.w(TAG, "Could not delete " + file);
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void toast(String message) {
        cancelToast();
        currentToast = Toast.makeText(this, message, Toast.LENGTH_SHORT);
        currentToast.show();
    }

    private void cancelToast() {
        if (currentToast != null) {
            currentToast.cancel();
            currentToast = null;
        }
    }

    /** Never swallow an update failure: always a dialog with the stage
     *  and the raw error, never just closing the progress box. */
    private void showUpdateError(String stage, String detail) {
        cancelToast();
        new AlertDialog.Builder(this)
                .setTitle("更新失敗（" + stage + "）")
                .setMessage(detail)
                .setPositiveButton("知道了", null)
                .show();
    }
}
