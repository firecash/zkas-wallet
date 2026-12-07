// Fingerprint (and face) unlock, layered on top of the app lock — see applock.ts.
//
// The app lock already seals every wallet's seed with a SECRET (PIN/passphrase) and
// holds it only in memory between unlock and lock. Biometrics change nothing about that
// seal: they are just a second way to release that same secret. A fingerprint proves the
// device owner is present, the OS hands back the stored secret, and `unlock(secret)` runs
// exactly as if it had been typed. The seeds stay sealed under the secret at rest.
//
// The passphrase path is NEVER removed: biometric hardware can be absent, unenrolled, or
// locked out after too many failures, and a wallet must never become unspendable because a
// sensor said no. Everything here degrades to "fall back to typing the secret".
//
// WHERE THE SECRET IS KEPT, and why it moved (December 2026).
//
// It used to be stored with capacitor-native-biometric 4.2.2. On Android that plugin
// encrypts it with a Keystore key created WITHOUT setUserAuthenticationRequired, and its
// fingerprint prompt (`verifyIdentity`) is a separate call from `getCredentials`. The
// prompt was therefore a JavaScript if-statement: anything that called getCredentials got
// the app-lock secret with no fingerprint at all. On iOS the same plugin writes a plain
// keychain item with no biometric access control, the same flaw.
//
// Now, on Android, the secret is kept by BiometricKeyPlugin.java: an AES-GCM Keystore key
// with setUserAuthenticationRequired(true) and no validity window, used only through a
// BiometricPrompt CryptoObject. The Keystore itself refuses to decrypt without a fresh
// fingerprint, and adding a fingerprint invalidates the key.
//
// Existing users: a secret stored the old way (flag "1") is moved on the next unlock. A
// fingerprint unlock reads the old copy, stores it again through the new prompt (the one
// prompt the user sees, and it must succeed), then deletes the old copy. A typed-PIN unlock
// deletes the old copy and offers to link the fingerprint again. Either way the readable
// copy does not survive the next successful unlock.
//
// iOS: no authenticated store exists here yet, so fingerprint/face unlock is not offered
// there (isBiometricAvailable returns false) and any old copy is deleted on unlock. The
// iOS app has never shipped.

import { Capacitor, registerPlugin } from "@capacitor/core";
import { NativeBiometric } from "capacitor-native-biometric";
import { lockWaitMs, unlock, unlockView, verifySecret, viewKeyForBiometric, viewKeyValid, viewPolicyOn } from "./applock";
import { readLocal, removeLocal, writeLocal } from "./lib/safestore";
import i18n from "./i18n";

/** Namespaces the OLD stored secret in capacitor-native-biometric's store. */
const SERVER = "info.zkas.wallet.applock";
/** "2": the app-lock secret, bound through BiometricKey (auth-bound key). "3": the VIEW key
 *  ("Require PIN for payments and keys" is on; see applock.ts), bound the same way. "1": the
 *  old, readable store. */
const FLAG = "biometric_unlock_enabled";
const BOUND = "2";
const VIEW_BOUND = "3";
const LEGACY = "1";

interface BiometricKeyPlugin {
  isAvailable(): Promise<{ isAvailable: boolean; code?: number }>;
  has(): Promise<{ stored: boolean }>;
  store(opts: { secret: string; title: string; subtitle?: string; description?: string; negativeText?: string }): Promise<void>;
  unlock(opts: { title: string; subtitle?: string; description?: string; negativeText?: string }): Promise<{ secret: string }>;
  clear(): Promise<void>;
}

const BioKey = registerPlugin<BiometricKeyPlugin>("BiometricKey");

function onAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

/** Has the user turned fingerprint unlock on (a stored secret should exist)? */
export function isBiometricConfigured(): boolean {
  // readLocal: App.tsx reads this in a useState initialiser, which runs DURING RENDER, so
  // the bare accessor took the app-lock settings row down on a browser with site data
  // blocked.
  const v = readLocal(FLAG);
  return v === BOUND || v === VIEW_BOUND || v === LEGACY;
}

/** Does the fingerprint release the view key (view-only session) rather than the secret? */
export function biometricOpensViewOnly(): boolean {
  return readLocal(FLAG) === VIEW_BOUND;
}

/** Is the secret still in the old store that hands it out without a fingerprint? */
export function legacyBiometricStored(): boolean {
  return readLocal(FLAG) === LEGACY;
}

/** Does this device have usable, enrolled biometric hardware AND an authenticated store? */
export async function isBiometricAvailable(): Promise<boolean> {
  if (!onAndroid()) return false;
  try {
    const r = await BioKey.isAvailable();
    return !!r.isAvailable;
  } catch {
    return false;
  }
}

async function deleteLegacy(): Promise<void> {
  try {
    await NativeBiometric.deleteCredentials({ server: SERVER });
  } catch {
    /* nothing was stored, or no plugin on this platform */
  }
}

/**
 * Delete the old, readable copy of the secret and turn fingerprint unlock off, so the
 * caller can offer to link it again through the authenticated store. Call after the
 * secret was TYPED correctly. No-op unless the old copy is in use.
 */
export async function dropLegacyBiometric(): Promise<boolean> {
  if (!legacyBiometricStored()) return false;
  removeLocal(FLAG);
  await deleteLegacy();
  return true;
}

/**
 * Bind the app-lock secret to this device's biometric.
 *
 * Verifies the secret first (via `unlock`) so a wrong secret can never be stored — a
 * fingerprint that unsealed nothing would be worse than useless. The store itself runs
 * inside a fingerprint prompt (the key cannot encrypt without one), so enabling proves a
 * finger is present now. Returns false when biometrics are unavailable, the secret is
 * wrong, or the prompt is cancelled; the caller keeps the toggle off.
 */
export async function enableBiometricUnlock(secret: string, opts: { viewKey?: string } = {}): Promise<boolean> {
  if (!(await isBiometricAvailable())) return false;
  // With "Require PIN for payments and keys" on, the fingerprint gets the VIEW key, never the
  // secret: a fingerprint must not be able to open a seed. viewKeyForBiometric checks the
  // secret (with the wrong-entry wait) before handing the view key out. A caller that already
  // holds the view key (turning the policy on just returned it) passes it, checked here without
  // any PBKDF2. A secret verified moments ago for the same action is not stretched again either
  // (verifySecret, applock.ts): one PIN check per user action.
  const view = viewPolicyOn();
  // 1. The secret must be correct — never store one that unseals nothing.
  const stored = view
    ? opts.viewKey && (await viewKeyValid(opts.viewKey))
      ? opts.viewKey
      : await viewKeyForBiometric(secret)
    : (await verifySecret(secret))
      ? secret
      : null;
  if (!stored) return false;
  // 2. Encrypt it under the auth-bound key, inside the prompt.
  try {
    await BioKey.store({
      secret: stored,
      // The system prompt shows these words as given: in the app's language, not English.
      title: i18n.t("biometricPrompt.enableTitle"),
      subtitle: i18n.t("biometricPrompt.confirm"),
      description: i18n.t("biometricPrompt.enableBody"),
      negativeText: i18n.t("biometricPrompt.cancel"),
    });
  } catch {
    // No scan, no binding. If a binding existed it may still hold what the policy no longer
    // allows (the secret after the policy went on), so a failed re-link clears it.
    if (view && isBiometricConfigured() && !biometricOpensViewOnly()) await disableBiometricUnlock();
    return false;
  }
  writeLocal(FLAG, view ? VIEW_BOUND : BOUND);
  await deleteLegacy(); // re-linking replaces any old copy
  return true;
}

/** Turn fingerprint unlock off and erase the stored secret (both stores). Safe to call redundantly. */
export async function disableBiometricUnlock(): Promise<void> {
  removeLocal(FLAG);
  if (onAndroid()) {
    try {
      await BioKey.clear();
    } catch {
      /* nothing was stored — fine */
    }
  }
  await deleteLegacy();
}

const unlockPrompt = () => ({
  title: i18n.t("biometricPrompt.unlockTitle"),
  subtitle: i18n.t("biometricPrompt.confirm"),
  description: i18n.t("biometricPrompt.unlockBody"),
  negativeText: i18n.t("biometricPrompt.cancel"),
});

/**
 * Prompt for a fingerprint, retrieve the secret, and unlock.
 *
 * Returns true only when the app is actually unlocked. Any cancel, failure, missing
 * credential or wrong-PIN wait returns false so the lock screen keeps showing the field.
 */
export async function unlockWithBiometric(): Promise<boolean> {
  if (!isBiometricConfigured() || !(await isBiometricAvailable())) return false;
  // A wrong-PIN wait applies to the fingerprint too (unlock() would refuse anyway); do not
  // ask for a finger that cannot open anything yet.
  if (lockWaitMs() > 0) return false;
  const viewOnly = biometricOpensViewOnly();
  // The policy is on but the binding still holds the secret (or the old readable copy): that
  // binding could open the seeds, which the policy forbids. Clear it; the typed PIN opens the
  // app, and the fingerprint can be linked again (to the view key) from Settings.
  if (viewPolicyOn() && !viewOnly) {
    await disableBiometricUnlock();
    return false;
  }
  if (legacyBiometricStored()) return migrateLegacy();
  let secret: string;
  try {
    secret = (await BioKey.unlock(unlockPrompt())).secret;
  } catch (e) {
    // The key is gone (a fingerprint was added or removed) or nothing is stored: the
    // binding is dead, so stop offering it. A cancel or a failed scan keeps it.
    const code = (e as { code?: string })?.code;
    if (code === "invalidated" || code === "none") removeLocal(FLAG);
    return false;
  }
  if (viewOnly) {
    // The view key opens a view-only session; the seeds stay sealed under the PIN.
    if (!secret) return false;
    if (!viewPolicyOn()) {
      // The policy went off without re-linking (it re-links when turned off): this binding
      // opens nothing now. Stop offering it.
      await disableBiometricUnlock();
      return false;
    }
    return unlockView(secret);
  }
  try {
    return !!secret && (await unlock(secret));
  } catch {
    return false; // LockThrottled: a wrong-PIN wait is owed; the lock screen shows it
  }
}

/**
 * The old store hands the secret out without a fingerprint, so it is read here only to
 * be moved: the authenticated store's own prompt is the fingerprint check, and the secret
 * is used only after that prompt succeeds.
 */
async function migrateLegacy(): Promise<boolean> {
  let secret: string | null = null;
  try {
    secret = (await NativeBiometric.getCredentials({ server: SERVER }))?.password || null;
  } catch {
    secret = null;
  }
  if (!secret) {
    await disableBiometricUnlock();
    return false;
  }
  try {
    await BioKey.store({ secret, ...unlockPrompt() });
  } catch {
    return false; // cancelled: nothing changes; a typed PIN removes the old copy
  }
  let ok = false;
  try {
    ok = await unlock(secret);
  } catch {
    ok = false; // a wait began meanwhile: nothing was checked, so nothing is confirmed
  }
  if (!ok) {
    await disableBiometricUnlock();
    return false;
  }
  writeLocal(FLAG, BOUND);
  await deleteLegacy();
  return true;
}
