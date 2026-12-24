package com.fishpool.mobilegallery;

import android.app.Activity;
import android.app.DownloadManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Size;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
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

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.List;

/**
 * 手机图库壳：全屏 WebView 打开电脑端 mobile-viewer 服务。
 * 支持：下载到手机（DownloadManager）、加载失败改地址重试、返回键、外部链接。
 */
public class MainActivity extends Activity {

    // 占位地址：首次启动连不上会进入错误页，在页面上填入电脑端服务地址即可（会保存在本地）。
    private static final String DEFAULT_URL = "http://127.0.0.1:8787/";
    private static final String PREFS = "mobile_gallery";
    private static final String KEY_URL = "server_url";
    private static final int FILE_PICK = 4001;
    private static final int PICK_MEDIA = 4002;
    private static final int DELETE_REQUEST = 4003;
    private static final int REQ_READ_PERM = 4004;

    private Runnable pendingPermAction = null;
    private String albumType = "image";

    private WebView web;
    private ValueCallback<Uri[]> filePathCallback;
    private String currentUrl = DEFAULT_URL;
    private boolean onErrorPage = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        WebView.setWebContentsDebuggingEnabled(true);

        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        currentUrl = sp.getString(KEY_URL, DEFAULT_URL);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setAllowFileAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        // 给前端一个标记，用来适配壳内行为（如 PDF 走外部打开）
        s.setUserAgentString(s.getUserAgentString() + " MobileGalleryShell/1.0");
        web.setInitialScale(0);
        web.setLongClickable(false);
        web.setHapticFeedbackEnabled(false);
        web.setBackgroundColor(0xFF0B0D12);

        CookieManager.getInstance().setAcceptCookie(true);

        // 错误页上的「保存并重试」通过这个桥回传新地址；另外提供相册批量导入
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void setServerUrl(String url) {
                if (url == null || url.trim().isEmpty()) return;
                final String u = url.trim();
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_URL, u).apply();
                        currentUrl = u;
                        onErrorPage = false;
                        web.loadUrl(u);
                    }
                });
            }

            @JavascriptInterface
            public void pickAndImport(String tab) {
                MainActivity.this.startImportPicker(tab);
            }

            /** 直接查系统媒体库（相册里能看到什么，就返回什么） */
            @JavascriptInterface
            public void queryMedia(String type, int offset, int limit) {
                MainActivity.this.startQueryMedia(type, offset, limit);
            }

            /** 按 MediaStore id 列表批量导入（上传后删除手机端） */
            @JavascriptInterface
            public void importByMediaIds(String type, String idsJson) {
                MainActivity.this.startImportByIds(type, idsJson);
            }
        }, "AndroidBridge");

        final String hostPort = originOf(currentUrl);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return false;
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    // 同一台电脑就内部加载，别的一律交给系统浏览器
                    if (originOf(url).equalsIgnoreCase(originOf(currentUrl))) return false;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String u = request.getUrl().toString();
                if (u.startsWith("https://mgthumb.local/")) {
                    try {
                        String rest = u.substring("https://mgthumb.local/".length());
                        int slash = rest.indexOf('/');
                        boolean video = slash > 0 && "video".equals(rest.substring(0, slash));
                        long id = Long.parseLong(rest.substring(slash + 1));
                        Uri base = video
                                ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                                : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                        Uri target = ContentUris.withAppendedId(base, id);
                        Bitmap bmp;
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            bmp = getContentResolver().loadThumbnail(target, new Size(360, 360), null);
                        } else {
                            bmp = video
                                    ? MediaStore.Video.Thumbnails.getThumbnail(getContentResolver(), id, MediaStore.Video.Thumbnails.MINI_KIND, null)
                                    : MediaStore.Images.Thumbnails.getThumbnail(getContentResolver(), id, MediaStore.Images.Thumbnails.MINI_KIND, null);
                        }
                        if (bmp == null) return null;
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        bmp.compress(Bitmap.CompressFormat.JPEG, 80, bos);
                        bmp.recycle();
                        return new WebResourceResponse("image/jpeg", "utf-8",
                                new ByteArrayInputStream(bos.toByteArray()));
                    } catch (Exception e) {
                        return null;
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    String desc = error != null && error.getDescription() != null
                            ? error.getDescription().toString() : "";
                    showErrorPage(desc);
                }
                super.onReceivedError(view, request, error);
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                filePathCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_PICK);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        // 下载：交给系统 DownloadManager，存进「下载」目录
        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                try {
                    String fileName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    req.setTitle(fileName);
                    req.setDescription("来自手机图库");
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                    if (mimetype != null) req.setMimeType(mimetype);
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    dm.enqueue(req);
                    Toast.makeText(MainActivity.this, "开始下载：" + fileName, Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "下载失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            }
        });

        // Android 15 强制 edge-to-edge：给 WebView 留出状态栏和导航栏，避免内容被系统条遮住
        int statusId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        int statusH = statusId > 0 ? getResources().getDimensionPixelSize(statusId) : 0;
        int navId = getResources().getIdentifier("navigation_bar_height", "dimen", "android");
        int navHeight = navId > 0 ? getResources().getDimensionPixelSize(navId) : 0;
        if (statusH > 0 || navHeight > 0) {
            web.setPadding(0, statusH, 0, navHeight);
            web.setClipToPadding(true);
        }

        setContentView(web, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.loadUrl(currentUrl);
    }

    private static String originOf(String url) {
        try {
            Uri u = Uri.parse(url);
            String host = u.getHost();
            int port = u.getPort();
            if (host == null) return "";
            return host + (port > 0 ? ":" + port : "");
        } catch (Exception e) {
            return "";
        }
    }

    /** 加载失败：展示可改地址、可重试的错误页 */
    private void showErrorPage(String detail) {
        if (onErrorPage) return;
        onErrorPage = true;
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        String saved = sp.getString(KEY_URL, DEFAULT_URL);
        String safeDetail = detail == null ? "" : detail.replace("<", "&lt;");
        String html = "<!DOCTYPE html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{background:#0b0d12;color:#e8ecf4;font-family:-apple-system,sans-serif;"
                + "margin:0;padding:40px 22px;text-align:center}h1{font-size:19px;margin:26px 0 8px}"
                + "p{color:#8b95a8;font-size:13.5px;line-height:1.7;margin:6px 0}"
                + "input{width:100%;max-width:320px;padding:13px;border-radius:12px;border:1px solid #2b3345;"
                + "background:#151a24;color:#e8ecf4;font-size:15px;margin:18px 0 12px;box-sizing:border-box}"
                + "button{width:100%;max-width:320px;padding:13px;border-radius:12px;border:0;"
                + "background:#4f8cff;color:#fff;font-size:15px;font-weight:600;margin:6px 0}</style></head><body>"
                + "<div style='font-size:44px'>📡</div>"
                + "<h1>连不上电脑端服务</h1>"
                + "<p>" + safeDetail + "</p>"
                + "<p style='margin-top:20px'>电脑端地址</p>"
                + "<input id='u' value='" + saved + "' spellcheck='false' />"
                + "<button onclick=\"save()\">保存并重试</button>"
                + "<p style='margin-top:26px;font-size:12px;color:#5f6879'>"
                + "电脑上要运行 mobile-viewer（start.bat，或自行配置开机自启）<br>"
                + "手机和电脑要在同一个局域网或 Tailscale 私有网络</p>"
                + "<script>function save(){var v=document.getElementById('u').value.trim();"
                + "if(v) AndroidBridge.setServerUrl(v);}</script>"
                + "</body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_PICK) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(
                        WebChromeClient.FileChooserParams.parseResult(resultCode, data));
                filePathCallback = null;
            }
            return;
        }
        if (requestCode == PICK_MEDIA) {
            List<Uri> uris = new ArrayList<>();
            if (data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
                } else if (data.getData() != null) {
                    uris.add(data.getData());
                }
            }
            if (uris.isEmpty()) {
                jsCall("onImportProgress", jsStr("已取消"));
            } else {
                doImport(uris);
            }
            return;
        }
        if (requestCode == DELETE_REQUEST) {
            jsCall("onImportProgress", jsStr(resultCode == RESULT_OK ? "手机端文件已删除" : "手机端文件已保留"));
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /* ---------------- 相册批量导入 ---------------- */

    private void startImportPicker(final String tab) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                importTab = "video".equals(tab) ? "video" : "image";
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType(importTab.equals("video") ? "video/*" : "image/*");
                    i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(i, PICK_MEDIA);
                } catch (Exception e) {
                    jsCall("onImportDone", "false," + jsStr("打不开相册：" + e.getMessage()));
                }
            }
        });
    }

    private void doImport(final List<Uri> uris) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                final ContentResolver cr = getContentResolver();
                int ok = 0, fail = 0;
                final List<Uri> uploaded = new ArrayList<>();
                for (int idx = 0; idx < uris.size(); idx++) {
                    Uri u = uris.get(idx);
                    jsCall("onImportProgress", jsStr("正在上传 " + (idx + 1) + "/" + uris.size()));
                    try {
                        String name = queryName(cr, u);
                        long mtime = queryMtime(cr, u);
                        long size = querySize(cr, u);
                        String mime = cr.getType(u);
                        String type = (mime != null && mime.startsWith("video")) || "video".equals(importTab) ? "video" : "image";
                        if (upload(cr, u, name, mtime, type, size)) {
                            ok++;
                            uploaded.add(u);
                        } else {
                            fail++;
                        }
                    } catch (Exception e) {
                        fail++;
                    }
                }
                final int fok = ok, ffail = fail;
                if (!uploaded.isEmpty()) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() { requestDeleteMedia(uploaded); }
                    });
                } else {
                    jsCall("onImportDone", "false," + jsStr("导入失败 " + ffail + " 个"));
                }
                jsCall("onImportDone", (fok > 0 ? "true" : "false") + "," +
                        jsStr("导入完成：成功 " + fok + "，失败 " + ffail));
            }
        }).start();
    }

    private boolean upload(ContentResolver cr, Uri uri, String name, long mtime, String type, long size) {
        HttpURLConnection conn = null;
        try {
            String base = currentUrl.replaceAll("/+$", "");
            String qs = "/api/import?name=" + URLEncoder.encode(name == null ? "import" : name, "UTF-8")
                    + "&mtime=" + mtime + "&type=" + type;
            URL url = new URL(base + qs);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(180000);
            conn.setRequestProperty("Content-Type", "application/octet-stream");
            if (size > 0) conn.setFixedLengthStreamingMode(size);
            InputStream in = cr.openInputStream(uri);
            OutputStream out = conn.getOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
            out.close();
            in.close();
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String queryName(ContentResolver cr, Uri u) {
        try (Cursor c = cr.query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String v = c.getString(0);
                if (v != null && !v.isEmpty()) return v;
            }
        } catch (Exception ignored) { }
        String seg = u.getLastPathSegment();
        return (seg == null || seg.isEmpty()) ? ("import_" + System.currentTimeMillis()) : seg;
    }

    private long queryMtime(ContentResolver cr, Uri u) {
        // 优先 DATE_TAKEN（拍摄时间），再退到 DATE_MODIFIED
        String[] cols = new String[]{MediaStore.MediaColumns.DATE_TAKEN, MediaStore.MediaColumns.DATE_MODIFIED};
        try (Cursor c = cr.query(u, cols, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                long taken = c.getLong(0);
                if (taken > 0) return taken;
                long mod = c.getLong(1);
                if (mod > 0) return mod * 1000L;
            }
        } catch (Exception ignored) { }
        return System.currentTimeMillis();
    }

    private long querySize(ContentResolver cr, Uri u) {
        try (Cursor c = cr.query(u, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getLong(0);
        } catch (Exception ignored) { }
        return -1;
    }

    private void requestDeleteMedia(final List<Uri> uris) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                PendingIntent pi = MediaStore.createDeleteRequest(getContentResolver(), uris);
                startIntentSenderForResult(pi.getIntentSender(), DELETE_REQUEST, null, 0, 0, 0);
            } else {
                int n = 0;
                for (Uri u : uris) {
                    try { getContentResolver().delete(u, null, null); n++; } catch (Exception ignored) { }
                }
                jsCall("onImportProgress", jsStr("已删除手机端 " + n + " 个文件"));
            }
        } catch (Exception e) {
            jsCall("onImportProgress", jsStr("删除手机端文件失败：" + e.getMessage()));
        }
    }

    private String importTab = "image";

    /* ---------------- 直接读系统媒体库（相册的真实内容） ---------------- */

    private void startQueryMedia(final String type, final int offset, final int limit) {
        albumType = type;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                ensureReadPermission(new Runnable() {
                    @Override
                    public void run() {
                        new Thread(new Runnable() {
                            @Override
                            public void run() {
                                String json = queryMediaJson(type, offset, limit);
                                jsCall("onMediaList", jsStr(type) + "," + jsStr(json));
                            }
                        }).start();
                    }
                });
            }
        });
    }

    private String queryMediaJson(String type, int offset, int limit) {
        boolean video = "video".equals(type);
        Uri collection = video
                ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        String[] proj = new String[]{
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_TAKEN,
                MediaStore.MediaColumns.DATE_MODIFIED,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.BUCKET_DISPLAY_NAME,
        };
        StringBuilder sb = new StringBuilder("[");
        Cursor c = null;
        try {
            Bundle args = new Bundle();
            args.putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER,
                    MediaStore.MediaColumns.DATE_TAKEN + " DESC, " + MediaStore.MediaColumns._ID + " DESC");
            args.putInt(ContentResolver.QUERY_ARG_LIMIT, limit);
            args.putInt(ContentResolver.QUERY_ARG_OFFSET, offset);
            c = getContentResolver().query(collection, proj, args, null);
            boolean first = true;
            while (c != null && c.moveToNext()) {
                long id = c.getLong(0);
                String name = c.getString(1);
                long size = c.getLong(2);
                long taken = c.getLong(3);
                long mod = c.getLong(4);
                String mime = c.getString(5);
                String bucket = c.getString(6);
                long date = taken > 0 ? taken : (mod > 0 ? mod * 1000L : 0);
                if (!first) sb.append(',');
                first = false;
                sb.append("{\"id\":").append(id)
                        .append(",\"name\":\"").append(jsEscape(name)).append('"')
                        .append(",\"size\":").append(size)
                        .append(",\"date\":").append(date)
                        .append(",\"mime\":\"").append(jsEscape(mime)).append('"')
                        .append(",\"bucket\":\"").append(jsEscape(bucket)).append('"')
                        .append('}');
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        sb.append(']');
        return sb.toString();
    }

    private String jsEscape(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ").replace("\r", " ");
    }

    private void startImportByIds(final String type, final String idsJson) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                ensureReadPermission(new Runnable() {
                    @Override
                    public void run() {
                        List<Uri> uris = new ArrayList<>();
                        boolean video = "video".equals(type);
                        Uri base = video
                                ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                                : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                        try {
                            org.json.JSONArray arr = new org.json.JSONArray(idsJson);
                            for (int i = 0; i < arr.length(); i++) {
                                uris.add(ContentUris.withAppendedId(base, arr.getLong(i)));
                            }
                        } catch (Exception ignored) { }
                        if (uris.isEmpty()) {
                            jsCall("onImportDone", "false," + jsStr("没有选中任何文件"));
                            return;
                        }
                        doImport(uris);
                    }
                });
            }
        });
    }

    private void ensureReadPermission(Runnable then) {
        String perm;
        if (Build.VERSION.SDK_INT >= 33) {
            perm = android.Manifest.permission.READ_MEDIA_IMAGES;
            if (checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) {
                pendingPermAction = then;
                requestPermissions(new String[]{
                        android.Manifest.permission.READ_MEDIA_IMAGES,
                        android.Manifest.permission.READ_MEDIA_VIDEO
                }, REQ_READ_PERM);
                return;
            }
        } else {
            perm = android.Manifest.permission.READ_EXTERNAL_STORAGE;
            if (checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) {
                pendingPermAction = then;
                requestPermissions(new String[]{perm}, REQ_READ_PERM);
                return;
            }
        }
        then.run();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_READ_PERM) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            Runnable act = pendingPermAction;
            pendingPermAction = null;
            if (granted && act != null) {
                act.run();
            } else {
                jsCall("onMediaList", jsStr(albumType) + "," + jsStr("[]"));
                jsCall("onImportDone", "false," + jsStr("没有相册读取权限，请在系统设置里授予"));
            }
        }
    }

    private String jsStr(String s) {
        if (s == null) return "''";
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ").replace("\r", " ") + "'";
    }

    private void jsCall(final String fn, final String argList) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (web != null) {
                    web.evaluateJavascript("window." + fn + " && window." + fn + "(" + argList + ")", null);
                }
            }
        });
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null && web.canGoBack()) {
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
