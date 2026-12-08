package com.firecash.wallet;

import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;

/**
 * Read-only access to this app's OWN WebView localStorage files, for one purpose: finding a
 * wallet key that the December 2026 "Add account" bug overwrote (src/lib/keyrecovery.ts).
 *
 * The WebView keeps localStorage in LevelDB, which appends every new value and drops old ones only
 * at a compaction, so the overwritten key can still be in these files. This returns the raw bytes
 * of the log and table files of that one directory, inside the app's private data directory; the
 * JS side parses them, tests every candidate by deriving its address, and files only a key that
 * derives the wallet that lacks one. Nothing here writes, deletes, logs or sends anything; the
 * files are opened read-only and the database itself is never opened (the WebView holds its lock).
 */
@CapacitorPlugin(name = "LocalStoreHistory")
public class LocalStoreHistoryPlugin extends Plugin {

    /** Never hand more than this to the WebView in one call (localStorage is capped at 10 MB). */
    private static final long MAX_TOTAL = 48L * 1024 * 1024;

    @PluginMethod
    public void readFiles(PluginCall call) {
        new Thread(() -> {
            try {
                File dir = new File(getContext().getDataDir(), "app_webview/Default/Local Storage/leveldb");
                JSArray out = new JSArray();
                long total = 0;
                File[] files = dir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        String n = f.getName();
                        if (!f.isFile() || !(n.endsWith(".log") || n.endsWith(".ldb") || n.endsWith(".sst"))) continue;
                        long len = f.length();
                        if (len <= 0 || total + len > MAX_TOTAL) continue;
                        byte[] b = new byte[(int) len];
                        int got = 0;
                        try (FileInputStream in = new FileInputStream(f)) {
                            while (got < b.length) {
                                int r = in.read(b, got, b.length - got);
                                if (r < 0) break;
                                got += r;
                            }
                        } catch (IOException e) {
                            continue;
                        }
                        total += got;
                        JSObject o = new JSObject();
                        o.put("name", n);
                        o.put("b64", Base64.encodeToString(b, 0, got, Base64.NO_WRAP));
                        java.util.Arrays.fill(b, (byte) 0);
                        out.put(o);
                    }
                }
                JSObject ret = new JSObject();
                ret.put("files", out);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("unavailable");
            }
        }).start();
    }
}
