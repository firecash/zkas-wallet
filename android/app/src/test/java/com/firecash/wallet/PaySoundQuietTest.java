package com.firecash.wallet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import android.app.NotificationManager;
import android.media.AudioManager;
import org.junit.Test;

/** When the payment sounds stay quiet (PaySoundPlugin.quietReason). Constants are compile-time ints. */
public class PaySoundQuietTest {
    private static final int NORMAL = AudioManager.RINGER_MODE_NORMAL;
    private static final int ALL = NotificationManager.INTERRUPTION_FILTER_ALL;

    @Test
    public void playsOnANormalPhone() {
        assertNull(PaySoundPlugin.quietReason(NORMAL, ALL, 5));
        // A device that cannot say whether Do Not Disturb is on is not held quiet by it.
        assertNull(PaySoundPlugin.quietReason(NORMAL, NotificationManager.INTERRUPTION_FILTER_UNKNOWN, 5));
    }

    @Test
    public void silentAndVibrateAreQuiet() {
        assertEquals("silent", PaySoundPlugin.quietReason(AudioManager.RINGER_MODE_SILENT, ALL, 5));
        assertEquals("vibrate", PaySoundPlugin.quietReason(AudioManager.RINGER_MODE_VIBRATE, ALL, 5));
    }

    @Test
    public void doNotDisturbIsQuiet() {
        assertEquals("dnd", PaySoundPlugin.quietReason(NORMAL, NotificationManager.INTERRUPTION_FILTER_PRIORITY, 5));
        assertEquals("dnd", PaySoundPlugin.quietReason(NORMAL, NotificationManager.INTERRUPTION_FILTER_NONE, 5));
        assertEquals("dnd", PaySoundPlugin.quietReason(NORMAL, NotificationManager.INTERRUPTION_FILTER_ALARMS, 5));
    }

    @Test
    public void notificationVolumeAtZeroIsQuiet() {
        assertEquals("volume", PaySoundPlugin.quietReason(NORMAL, ALL, 0));
    }
}
