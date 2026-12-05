package com.firecash.wallet;

import android.app.Activity;
import android.view.WindowManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * FLAG_SECURE while the web app shows a secret: the recovery phrase, the encrypted
 * backup, the viewing key, or the unlock screen (src/screenprivacy.ts decides when).
 *
 * The flag stops screenshots and screen recording of the window, and makes the app
 * switcher show a blank card instead of the screen. It is toggled rather than left on
 * for the whole app so that a payment request or an address can still be screenshotted.
 *
 * The app switcher thumbnail of every OTHER screen (the balance) is handled in
 * MainActivity: on Android 13+ with setRecentsScreenshotEnabled(false), which hides the
 * thumbnail without blocking screenshots.
 */
@CapacitorPlugin(name = "ScreenPrivacy")
public class ScreenPrivacyPlugin extends Plugin {

    @PluginMethod
    public void setSecure(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("secure", false));
        final Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            apply(activity, on);
            call.resolve();
        });
    }

    static void apply(Activity activity, boolean on) {
        if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }
}
