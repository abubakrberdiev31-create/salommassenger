package tj.salom.massenger;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.IOException;

public class MainActivity extends Activity {
    static final String SERVER = "https://salommassenger.onrender.com";
    private volatile boolean useBundled;
    private WebView web;
    static volatile boolean visible; // приложение сейчас на экране
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(0); // пока страница не нарисована, видна заставка
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setUserAgentString(s.getUserAgentString() + " SalomApp/1.4");
        // системное окно с паролем не показываем: у приложения есть своё
        if (Build.VERSION.SDK_INT >= 26) web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            Uri u = Uri.parse(url);
            if (!sameServer(u)) return;
            String name = URLUtil.guessFileName(url, disposition, mime);
            int at = disposition == null ? -1 : disposition.indexOf("filename*=UTF-8''");
            if (at >= 0) name = Uri.decode(disposition.substring(at + 17)).replace("/", "_");
            try {
                DownloadManager.Request r = new DownloadManager.Request(u);
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null) r.addRequestHeader("Cookie", cookie);
                r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                r.setTitle(name);
                if (Build.VERSION.SDK_INT >= 29) r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                else r.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
                ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(r);
                Toast.makeText(this, "Скачиваем: " + name, Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Toast.makeText(this, "Не удалось скачать файл", Toast.LENGTH_SHORT).show();
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (sameServer(r.getUrl())) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl()));
                return true;
            }
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                if ("GET".equals(r.getMethod()) && sameServer(r.getUrl()) && (useBundled || !online()))
                    return bundled(r.getUrl());
                return null;
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                // страница не открылась: берём копию из приложения, без окон и ошибок
                if (r.isForMainFrame() && !useBundled) {
                    useBundled = true;
                    v.post(() -> v.loadUrl(SERVER));
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    // камера и микрофон только для своего сервера
                    if (sameServer(request.getOrigin())) request.grant(request.getResources());
                    else request.deny();
                });
            }
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try {
                    startActivityForResult(params.createIntent(), 1);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(Build.VERSION.SDK_INT >= 33
                    ? new String[]{Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO, "android.permission.POST_NOTIFICATIONS"}
                    : new String[]{Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO}, 2);
        }
        web.loadUrl(SERVER);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 3);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancelAll();
        Intent service = new Intent(this, NotifyService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(service); else startService(service);
    }

    @Override
    protected void onPause() {
        visible = false;
        CookieManager.getInstance().flush();
        super.onPause();
    }

    private boolean sameServer(Uri u) {
        Uri mine = Uri.parse(SERVER);
        return u != null && "https".equals(u.getScheme()) && u.getAuthority() != null
                && u.getAuthority().equals(mine.getAuthority());
    }

    private boolean online() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        NetworkInfo net = cm.getActiveNetworkInfo();
        return net != null && net.isConnected();
    }

    // Экраны приложения, вложенные в APK: показываются, когда до сервера не достучаться.
    private WebResourceResponse bundled(Uri u) {
        String path = u.getPath() == null ? "/" : u.getPath();
        String name, type;
        switch (path) {
            case "":
            case "/": name = "index.html"; type = "text/html"; break;
            case "/app.js": name = "app.js"; type = "text/javascript"; break;
            case "/style.css": name = "style.css"; type = "text/css"; break;
            case "/manifest.json": name = "manifest.json"; type = "application/json"; break;
            case "/icon-192.png": name = "icon-192.png"; type = "image/png"; break;
            default: return null;
        }
        try {
            return new WebResourceResponse(type, "utf-8", getAssets().open(name));
        } catch (IOException e) {
            return null;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code == 1 && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            fileCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        // «Назад» закрывает открытый чат или статус, потом сворачивает приложение
        web.evaluateJavascript(
                "(function(){var b=document.querySelector('.ask button, .menu, .photo button, #layer [aria-label=\\'Назад\\'], #layer [aria-label=\\'Закрыть\\']');if(b){b.click();return true}return false})()",
                handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
    }
}
