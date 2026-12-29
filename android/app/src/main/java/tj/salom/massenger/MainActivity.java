package tj.salom.massenger;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final String SERVER = "https://salommassenger.onrender.com";
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (sameServer(r.getUrl())) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl()));
                return true;
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) showOffline();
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
            requestPermissions(new String[]{Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO}, 2);
        }
        web.loadUrl(SERVER);
    }

    private boolean sameServer(Uri u) {
        Uri mine = Uri.parse(SERVER);
        return u != null && "https".equals(u.getScheme()) && u.getAuthority() != null
                && u.getAuthority().equals(mine.getAuthority());
    }

    private void showOffline() {
        new AlertDialog.Builder(this)
                .setTitle("Нет связи")
                .setMessage("Проверьте интернет и попробуйте ещё раз.")
                .setCancelable(false)
                .setPositiveButton("Повторить", (d, w) -> web.loadUrl(SERVER))
                .show();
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
                "(function(){var b=document.querySelector('#layer [aria-label=\\'Назад\\'], #layer [aria-label=\\'Закрыть\\']');if(b){b.click();return true}return false})()",
                handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
    }
}
