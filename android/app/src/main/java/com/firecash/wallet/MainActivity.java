package com.firecash.wallet;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    // The diagnostic log's native collectors, BEFORE super.onCreate so this activity's own
    // creation (cold vs warm start, time since the process began) is on the record.
    DiagCollectors.install(getApplication());
    // Run on this phone: start the engine now, in parallel with the WebView, instead of after
    // the boot script asks for it (see EngineControl.earlyStart). Nothing when not in phone mode.
    EngineControl.earlyStart(getApplicationContext());
    setIntent(normalizePaymentShare(getIntent()));
    // The opt-in background sync (Settings → Background sync): a WorkManager
    // periodic wake that keeps the daemon-side scan warm and announces incoming
    // payments while the app is closed.
    registerPlugin(BackgroundSyncPlugin.class);
    // The on-device wallet engine (Settings → Wallet service → Run on this phone).
    registerPlugin(EmbeddedEnginePlugin.class);
    // The on-device diagnostic log (Settings -> Diagnostics).
    registerPlugin(DiagnosticsPlugin.class);
    // FLAG_SECURE while a secret is on screen (recovery phrase, backup, viewing key,
    // unlock screen); toggled from src/screenprivacy.ts.
    registerPlugin(ScreenPrivacyPlugin.class);
    // Fingerprint unlock whose stored secret needs a real fingerprint to decrypt (the
    // Keystore enforces it); replaces capacitor-native-biometric's store, see biometric.ts.
    registerPlugin(BiometricKeyPlugin.class);
    // The payment sounds, on the notification stream and quiet in silent mode (see src/sounds.ts).
    registerPlugin(PaySoundPlugin.class);
    // Read-only view of this app's own localStorage files, to find a wallet key that the
    // December 2026 "Add account" bug overwrote (src/lib/keyrecovery.ts).
    registerPlugin(LocalStoreHistoryPlugin.class);
    super.onCreate(savedInstanceState);
    // The app switcher card of every other screen shows the balance and history. On
    // Android 13+ hide that thumbnail without blocking screenshots; older versions only
    // get the blank card while a secret screen holds FLAG_SECURE.
    if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
    keepWebViewClearOfSystemBars();
  }

  /**
   * Android 15 draws every targetSdk 35 app edge to edge: the WebView spans the status bar and
   * the navigation bar, and android:statusBarColor is ignored. The page cannot fix that itself,
   * because the system WebView does not report the bars through env(safe-area-inset-*) (it
   * reports display cutouts at most), so sheet close buttons and headers sat on the line of
   * the clock and the battery, and the keyboard covered the field being typed in (no
   * adjustResize under edge to edge).
   *
   * So the WebView is laid out between the bars, and above the keyboard while it is open, by
   * margins; the window background (the wallet's dark ground) shows behind the bars. The
   * insets are consumed here, so a WebView that does report them cannot pad a second time.
   * Android 14 and below are not edge to edge: the system already keeps the window clear.
   */
  private void keepWebViewClearOfSystemBars() {
    if (android.os.Build.VERSION.SDK_INT < 35 || getBridge() == null) return;
    final android.view.View web = getBridge().getWebView();
    if (web == null) return;
    androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(web, (v, insets) -> {
      androidx.core.graphics.Insets bars = insets.getInsets(
          androidx.core.view.WindowInsetsCompat.Type.systemBars() | androidx.core.view.WindowInsetsCompat.Type.displayCutout());
      androidx.core.graphics.Insets ime = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime());
      android.view.ViewGroup.LayoutParams raw = v.getLayoutParams();
      if (raw instanceof android.view.ViewGroup.MarginLayoutParams) {
        android.view.ViewGroup.MarginLayoutParams lp = (android.view.ViewGroup.MarginLayoutParams) raw;
        int bottom = Math.max(bars.bottom, ime.bottom);
        if (lp.leftMargin != bars.left || lp.topMargin != bars.top || lp.rightMargin != bars.right || lp.bottomMargin != bottom) {
          lp.setMargins(bars.left, bars.top, bars.right, bottom);
          v.setLayoutParams(lp);
        }
      }
      return androidx.core.view.WindowInsetsCompat.CONSUMED;
    });
    androidx.core.view.ViewCompat.requestApplyInsets(web);
  }

  /**
   * Android is running short of memory and is deciding what to kill.
   *
   * What `EngineControl.releaseMemory()` gives back is the engine's page cache AND each
   * wallet's subtree cache: the spend index that the "Preparing to pay" warm-up builds. It is
   * not a cheap re-decode. Rebuilding it folds every leaf since the wallet's base with a
   * Sinsemilla hash (150-260 us each on a server core, slower on a phone), so a wallet with a
   * large span pays seconds to minutes of "Preparing to pay" before Send is fast again.
   *
   * Measured on Android 15 (emulator, 8 Dec): TRIM_MEMORY_BACKGROUND arrives ~120 ms after
   * EVERY switch away from the app. Releasing on it threw the spend index away on every app
   * switch, so every reopen of a wallet holding coins started with "Preparing to pay" again.
   *
   * And releasing buys little: the cache is ~4 bytes per leaf of span, an eighth of the leaf
   * stream it indexes, which stays resident. A kill, by contrast, does not lose it: the index
   * is persisted in the checkpoint and reloads warm. So under routine background reclaim the
   * release is strictly worse than doing nothing.
   *
   * So only a genuine emergency releases: RUNNING_CRITICAL (the app is in use and the system
   * is about to kill it anyway) and COMPLETE (next in line to die, pre-Android 14). Hidden,
   * BACKGROUND, MODERATE, RUNNING_LOW and RUNNING_MODERATE keep it.
   */
  @Override
  public void onTrimMemory(int level) {
    super.onTrimMemory(level);
    boolean release = shouldReleaseCache(level, EngineForegroundService.isRunning());
    long freed = release ? EngineControl.releaseMemory() : 0L;
    java.util.Map<String, Object> f = new java.util.HashMap<>();
    f.put("level", level);
    f.put("released", release);
    f.put("freed_bytes", freed);
    DiagStore.emit("perf", "trim", release ? "warn" : "info", f);
  }

  /**
   * Whether a trim at `level` should cost the engine its caches (the spend index included).
   *
   * Static and pure so it can be unit-tested on the JVM: the trim constants are not ordered by
   * severity (UI_HIDDEN 20 sits above RUNNING_CRITICAL 15), which is how an earlier
   * `level >= ...` test came to treat every app switch as an emergency.
   *
   * `holdingSyncService` no longer changes the answer and is kept so the call site and the
   * diagnostic record stay as they are.
   */
  static boolean shouldReleaseCache(int level, boolean holdingSyncService) {
    // Last warning before the process is killed (delivered before Android 14 only).
    if (level >= TRIM_MEMORY_COMPLETE) return true;
    // The app is in use and the system is out of memory: the alternative is being killed
    // with the user looking at it.
    if (level == TRIM_MEMORY_RUNNING_CRITICAL) return true;
    // Everything else, BACKGROUND included, is routine reclaim: keep the spend index.
    return false;
  }

  @Override
  public void onLowMemory() {
    super.onLowMemory();
    long freed = EngineControl.releaseMemory();
    java.util.Map<String, Object> f = new java.util.HashMap<>();
    f.put("freed_bytes", freed);
    DiagStore.emit("perf", "low_memory", "warn", f);
  }

  @Override
  public void onResume() {
    super.onResume();
    // Back on screen: the phone engine reconnects at once (see EngineControl.resumed).
    EngineControl.resumed();
  }

  @Override
  protected void onNewIntent(Intent intent) {
    Intent normalized = normalizePaymentShare(intent);
    super.onNewIntent(normalized);
    setIntent(normalized);
  }

  /** Turn Android's generic "share text" action into the same deep link the
   * Capacitor App plugin already delivers for QR/payment URI opens. */
  private Intent normalizePaymentShare(Intent intent) {
    if (Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())) {
      String text = intent.getStringExtra(Intent.EXTRA_TEXT);
      if (text != null) text = text.trim();
      if (text != null && (text.startsWith("zkas:") || text.startsWith("firecash:"))) {
        intent.setAction(Intent.ACTION_VIEW);
        intent.setData(Uri.parse(text));
      }
    }
    return intent;
  }
}
