package com.firecash.wallet

import android.app.ActivityManager
import android.content.Context

/**
 * Java-callable control of the embedded zkas-walletd engine (the UniFFI functions
 * return Kotlin `UShort`, which is awkward to call from Java — this exposes plain
 * `Int`). Used by [SyncWorker] so background sync works with the on-device engine:
 * the engine lives in the app process, so when the app is not running the worker
 * must start it, let it catch up, and stop it again.
 */
object EngineControl {
    /** Port of the running engine, or 0 if it is not running. */
    @JvmStatic
    fun port(): Int = try {
        uniffi.zkas_walletd_mobile.port().toInt()
    } catch (e: Throwable) {
        0
    }

    /** Start the engine (idempotent — returns the existing port if already running). 0 on failure. */
    @JvmStatic
    fun startEngine(node: String, walletDir: String, socks: String?): Int = try {
        uniffi.zkas_walletd_mobile.start(node, walletDir, null, socks).toInt()
    } catch (e: Throwable) {
        0
    }

    private const val EARLY_KEY = "engine_early_start"
    private const val EARLY_NODE_KEY = "engine_node"
    private const val EARLY_SOCKS_KEY = "engine_socks"

    /**
     * Remember what the app last started the engine with, so the next launch can start it
     * from [earlyStart] before the WebView has run any JavaScript. Called after every
     * successful start from the app.
     */
    @JvmStatic
    fun rememberStart(ctx: Context, node: String, socks: String?) {
        ctx.getSharedPreferences(BackgroundSyncPlugin.PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(EARLY_KEY, true)
            .putString(EARLY_NODE_KEY, node)
            .putString(EARLY_SOCKS_KEY, socks ?: "")
            .apply()
    }

    /** Phone mode was left or the device erased: the next launch must not start the engine. */
    @JvmStatic
    fun forgetStart(ctx: Context) {
        ctx.getSharedPreferences(BackgroundSyncPlugin.PREFS, Context.MODE_PRIVATE).edit()
            .remove(EARLY_KEY).remove(EARLY_NODE_KEY).remove(EARLY_SOCKS_KEY)
            .apply()
    }

    /**
     * Start the on-device engine at process start, in parallel with the WebView.
     *
     * The app started it from JavaScript, i.e. only after the WebView had loaded and run the
     * boot script, and the boot waits for that start before it draws the wallet. Measured on a
     * cold open (Android 15 emulator, 8 Dec): the start call reached native code ~1.8 s after
     * the boot script asked for it (the first engine call loads the 30 MB library through JNA),
     * and the wallet's first frame waited for it. Started here, the library load, the engine's
     * own start-up and its node connection overlap the WebView's start instead of following it.
     *
     * Same node, Tor proxy and Fast sync settings the app last started it with, so the app's
     * own start finds it running and adopts it (`ensureEmbedded` compares against what was
     * last started). Idempotent: `start` returns the running engine's port.
     */
    @JvmStatic
    fun earlyStart(ctx: Context) {
        val prefs = ctx.getSharedPreferences(BackgroundSyncPlugin.PREFS, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(EARLY_KEY, false)) return
        val node = prefs.getString(EARLY_NODE_KEY, "") ?: ""
        if (node.isEmpty()) return
        val socks = (prefs.getString(EARLY_SOCKS_KEY, "") ?: "").ifEmpty { null }
        val app = ctx.applicationContext
        Thread({
            val t0 = android.os.SystemClock.elapsedRealtime()
            reportMemoryBudget(app)
            applyFastSync(app)
            val dir = java.io.File(app.filesDir, "wallets").apply { mkdirs() }.absolutePath
            val port = startEngine(node, dir, socks)
            DiagStore.emit("engine", "early_start", if (port == 0) "warn" else "info", mapOf(
                "ms" to (android.os.SystemClock.elapsedRealtime() - t0),
                "ok" to (port != 0),
            ))
        }, "engine-early-start").start()
    }

    private const val FAST_SYNC_KEY = "fast_sync"
    private const val CHAIN_FILES_URL_KEY = "chain_files_url"

    /** Remember the app's "Fast sync" choice where the background worker can read it. */
    @JvmStatic
    fun storeFastSync(ctx: Context, on: Boolean) {
        ctx.getSharedPreferences(BackgroundSyncPlugin.PREFS, Context.MODE_PRIVATE).edit().putBoolean(FAST_SYNC_KEY, on).apply()
    }

    /** Remember the Fast sync address ("" = the public default). */
    @JvmStatic
    fun storeChainFilesUrl(ctx: Context, url: String) {
        ctx.getSharedPreferences(BackgroundSyncPlugin.PREFS, Context.MODE_PRIVATE).edit().putString(CHAIN_FILES_URL_KEY, url).apply()
    }

    /**
     * Hand the stored "Fast sync" choice to the engine. Called before EVERY start — the app's
     * and the background worker's — so a sync the app did not start cannot use the published
     * chain files after the user switched them off. Default on, as the app's own default.
     */
    @JvmStatic
    fun applyFastSync(ctx: Context) {
        val prefs = ctx.getSharedPreferences(BackgroundSyncPlugin.PREFS, Context.MODE_PRIVATE)
        val on = prefs.getBoolean(FAST_SYNC_KEY, true)
        try { uniffi.zkas_walletd_mobile.setFastSync(on) } catch (_: Throwable) {}
        try { uniffi.zkas_walletd_mobile.setChainFilesUrl(prefs.getString(CHAIN_FILES_URL_KEY, "") ?: "") } catch (_: Throwable) {}
    }

    /**
     * Tell the engine how much memory this app is allowed.
     *
     * It sized its resident-wallet cache from /proc/meminfo MemAvailable, which on Android
     * describes the DEVICE, not this app. The limit that actually gets a process killed is
     * the per-app heap class, often a few hundred MB on a phone with gigabytes free — so
     * the engine was budgeting against memory it was never allowed to use. Only the
     * framework knows the real number, so it has to come from here.
     */
    @JvmStatic
    fun reportMemoryBudget(ctx: Context) {
        try {
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            // largeHeap is declared in the manifest for the engine, so the large class is
            // the ceiling that applies; fall back to the standard one if it reads 0.
            val mb = if (am.largeMemoryClass > 0) am.largeMemoryClass else am.memoryClass
            if (mb > 0) uniffi.zkas_walletd_mobile.setMemoryBudgetMb(mb.toUInt())
        } catch (_: Throwable) {
            // Unknown budget: the engine keeps its own conservative phone default.
        }
    }

    /**
     * Drop everything the engine can rebuild, and return how many bytes went.
     *
     * That is the page cache AND each wallet's subtree cache (the spend index), which is NOT
     * cheap to rebuild: an O(span) Sinsemilla fold, seen by the user as "Preparing to pay".
     * So [MainActivity.shouldReleaseCache] calls this only in a real memory emergency.
     * Nothing persisted is touched. Non-blocking on the Rust side, so it is safe to call on
     * the main thread from a system callback.
     */
    @JvmStatic
    fun releaseMemory(): Long = try {
        uniffi.zkas_walletd_mobile.releaseMemory().toLong()
    } catch (e: Throwable) {
        0L
    }

    /**
     * The app is back on screen: the engine reconnects to its node at once instead of finding its
     * connections dead (Android closes them ~6 s after the app leaves the screen) through three
     * failed health probes (walletd-mobile `resumed()`, 9 Dec). Safe with no engine running, and
     * cheap (it only flags the engine), but kept off the main thread like every engine call here.
     */
    @JvmStatic
    fun resumed() {
        Thread {
            try {
                uniffi.zkas_walletd_mobile.resumed()
            } catch (e: Throwable) {
                // An engine library without resumed(): the engine notices the freeze by itself.
            }
        }.start()
    }

    /**
     * Stop the engine, and the notification that says it is running.
     *
     * The `ctx` overload exists because stopping only the engine left
     * EngineForegroundService up: a permanent "Syncing your wallet on this
     * phone…" over a dead engine, which is both a lie and a process Android is
     * being asked to keep alive for nothing. EmbeddedEnginePlugin.stop() took
     * both down; SyncWorker's path called this one and took only the engine.
     */
    @JvmStatic
    @JvmOverloads
    fun stopEngine(ctx: Context? = null) {
        try {
            uniffi.zkas_walletd_mobile.stop()
        } catch (e: Throwable) {
        }
        if (ctx != null) EngineForegroundService.stop(ctx)
    }
}
