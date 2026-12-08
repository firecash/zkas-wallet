package com.firecash.wallet;

import static android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND;
import static android.content.ComponentCallbacks2.TRIM_MEMORY_COMPLETE;
import static android.content.ComponentCallbacks2.TRIM_MEMORY_MODERATE;
import static android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL;
import static android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW;
import static android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE;
import static android.content.ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * When the app gives the engine's caches back to Android.
 *
 * The release drops the wallet's subtree cache, the spend index the "Preparing to pay"
 * warm-up builds, which costs an O(span) Sinsemilla rebuild. A kill does NOT lose it (it is
 * persisted in the checkpoint), and it is only ~4 bytes per leaf of span. On Android 14+
 * TRIM_MEMORY_BACKGROUND arrives ~120 ms after every app switch (measured on the Android 15
 * emulator, 8 Dec 2026), so releasing there made every reopen of a wallet with coins start
 * with "Preparing to pay". Only a real emergency may release.
 *
 * The constants are not ordered by severity (UI_HIDDEN 20 > RUNNING_CRITICAL 15), so each
 * level is pinned on its own.
 */
public class TrimMemoryPolicyTest {

  @Test
  public void switchingAppsKeepsTheSpendIndex() {
    for (boolean syncing : new boolean[] {false, true}) {
      assertFalse(MainActivity.shouldReleaseCache(TRIM_MEMORY_UI_HIDDEN, syncing));
      // The level that arrives on every app switch on Android 14+.
      assertFalse(MainActivity.shouldReleaseCache(TRIM_MEMORY_BACKGROUND, syncing));
    }
  }

  @Test
  public void routineReclaimKeepsTheSpendIndex() {
    for (boolean syncing : new boolean[] {false, true}) {
      assertFalse(MainActivity.shouldReleaseCache(TRIM_MEMORY_RUNNING_MODERATE, syncing));
      assertFalse(MainActivity.shouldReleaseCache(TRIM_MEMORY_RUNNING_LOW, syncing));
      // A kill reloads the index from the checkpoint; a release rebuilds it from scratch.
      assertFalse(MainActivity.shouldReleaseCache(TRIM_MEMORY_MODERATE, syncing));
    }
  }

  @Test
  public void aRealEmergencyReleases() {
    for (boolean syncing : new boolean[] {false, true}) {
      assertTrue(MainActivity.shouldReleaseCache(TRIM_MEMORY_RUNNING_CRITICAL, syncing));
      assertTrue(MainActivity.shouldReleaseCache(TRIM_MEMORY_COMPLETE, syncing));
    }
  }
}
