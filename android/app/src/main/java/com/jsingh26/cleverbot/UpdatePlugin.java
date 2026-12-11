package com.jsingh26.cleverbot;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

/**
 * "Check for updates": reads version.json from the latest GitHub release of
 * Jsingh-26/Cleverbot, and when its versionCode is higher than this build's,
 * downloads the APK and opens Android's installer. Every release is signed
 * with the same key, so it installs over this one and keeps the app's data.
 * Resolves { updateAvailable, state } with state up-to-date, allow-installs
 * (Android needs "Install unknown apps" switched on first) or installing.
 */
@CapacitorPlugin(name = "CleverbotUpdates")
public class UpdatePlugin extends Plugin {
    private static final String LATEST = "https://github.com/Jsingh-26/Cleverbot/releases/latest/download/";

    @PluginMethod
    public void checkForUpdates(PluginCall call) {
        new Thread(() -> {
            try {
                JSONObject latest = fetchLatest();
                long current = getContext().getPackageManager()
                    .getPackageInfo(getContext().getPackageName(), 0).versionCode;
                if (latest == null || latest.optLong("versionCode", 0) <= current) {
                    resolve(call, false, "up-to-date");
                    return;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && !getContext().getPackageManager().canRequestPackageInstalls()) {
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
                    settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(settings);
                    resolve(call, true, "allow-installs");
                    return;
                }
                File apk = download(LATEST + latest.optString("apk", "Cleverbot.apk"));
                Uri uri = FileProvider.getUriForFile(getContext(),
                    getContext().getPackageName() + ".fileprovider", apk);
                Intent install = new Intent(Intent.ACTION_VIEW);
                install.setDataAndType(uri, "application/vnd.android.package-archive");
                install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(install);
                resolve(call, true, "installing");
            } catch (Exception e) {
                call.reject("Couldn't check for updates. Check the connection and try again.", e);
            }
        }).start();
    }

    private void resolve(PluginCall call, boolean available, String state) {
        JSObject result = new JSObject();
        result.put("updateAvailable", available);
        result.put("state", state);
        call.resolve(result);
    }

    /** version.json of the latest release, or null when that release has none. */
    private JSONObject fetchLatest() throws Exception {
        HttpURLConnection c = open(LATEST + "version.json");
        try {
            if (c.getResponseCode() == 404) return null;
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                return new JSONObject(out.toString("UTF-8"));
            }
        } finally {
            c.disconnect();
        }
    }

    private File download(String url) throws Exception {
        File dir = new File(getContext().getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("no cache folder");
        File apk = new File(dir, "Cleverbot-update.apk");
        HttpURLConnection c = open(url);
        try {
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(apk)) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
        } finally {
            c.disconnect();
        }
        return apk;
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true); // github.com -> its download host, both https
        c.setConnectTimeout(15000);
        c.setReadTimeout(60000);
        return c;
    }
}
