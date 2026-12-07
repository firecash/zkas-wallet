package com.firecash.wallet;

import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.SoundPool;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashSet;
import java.util.Set;

/**
 * The payment sounds, played natively (src/sounds.ts asks; this decides whether and how).
 *
 * In the WebView, Web Audio plays on the MEDIA stream: inaudible with media volume down (a separate
 * slider from ringer and notifications, and down on most phones most of the time), and audible
 * through silent mode. Here the sounds play as what they are, a notification event:
 *
 *  - on the notification stream, at the notification volume, like the app's own payment
 *    notification (SyncWorker) and every other app's alert;
 *  - not at all while the phone is on silent or vibrate, or Do Not Disturb holds alerts back;
 *  - without taking audio focus, so music playing elsewhere is not paused or ducked.
 *
 * The two sounds are res/raw/zkas_sent.wav and res/raw/zkas_coin.wav (the received one, shared
 * with the payment notification's channel), rendered from the same synthesis the web app plays
 * (scripts/render-sounds.mjs). SoundPool decodes them once, so a play starts in a few ms.
 */
@CapacitorPlugin(name = "PaySound")
public class PaySoundPlugin extends Plugin {
    private static final String TAG = "ZkasSound";

    private SoundPool pool;
    private int sentId;
    private int receivedId;
    private final Set<Integer> ready = new HashSet<>();
    /** A play asked for before its sample finished loading (only ever the first one). */
    private int waiting = 0;

    @Override
    public void load() {
        AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        pool = new SoundPool.Builder().setMaxStreams(2).setAudioAttributes(attrs).build();
        pool.setOnLoadCompleteListener((p, id, status) -> {
            if (status != 0) return;
            synchronized (ready) {
                ready.add(id);
                if (waiting == id) {
                    waiting = 0;
                    p.play(id, 1f, 1f, 1, 0, 1f);
                }
            }
        });
        Context ctx = getContext();
        sentId = pool.load(ctx, R.raw.zkas_sent, 1);
        receivedId = pool.load(ctx, R.raw.zkas_coin, 1);
    }

    /** Why the phone wants quiet now, or null when a sound may play. */
    static String quietReason(int ringerMode, int interruptionFilter, int notificationVolume) {
        if (ringerMode == AudioManager.RINGER_MODE_SILENT) return "silent";
        if (ringerMode == AudioManager.RINGER_MODE_VIBRATE) return "vibrate";
        // ALL (1) is "no Do Not Disturb"; UNKNOWN (0) is a device that cannot say.
        if (interruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL) return "dnd";
        if (notificationVolume <= 0) return "volume";
        return null;
    }

    @PluginMethod
    public void play(PluginCall call) {
        String kind = call.getString("kind", "");
        int id = "sent".equals(kind) ? sentId : "received".equals(kind) ? receivedId : 0;
        JSObject res = new JSObject();
        if (id == 0 || pool == null) {
            call.reject("unknown sound");
            return;
        }
        Context ctx = getContext();
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        int ringer = am != null ? am.getRingerMode() : AudioManager.RINGER_MODE_NORMAL;
        int filter = nm != null ? nm.getCurrentInterruptionFilter() : NotificationManager.INTERRUPTION_FILTER_ALL;
        int volume = am != null ? am.getStreamVolume(AudioManager.STREAM_NOTIFICATION) : 1;
        String quiet = quietReason(ringer, filter, volume);
        if (quiet != null) {
            Log.i(TAG, "quiet " + kind + " (" + quiet + ")");
            res.put("played", false);
            res.put("reason", quiet);
            call.resolve(res);
            return;
        }
        synchronized (ready) {
            if (ready.contains(id)) pool.play(id, 1f, 1f, 1, 0, 1f);
            else waiting = id;
        }
        Log.i(TAG, "play " + kind + " (notification volume " + volume + ")");
        res.put("played", true);
        call.resolve(res);
    }

    @Override
    protected void handleOnDestroy() {
        if (pool != null) {
            pool.release();
            pool = null;
        }
    }
}
