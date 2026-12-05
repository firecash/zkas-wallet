package com.firecash.wallet;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Fingerprint unlock whose secret can only be read with a real fingerprint.
 *
 * Replaces capacitor-native-biometric for storing the app-lock secret. That plugin
 * (4.2.2) encrypts the stored secret with an Android Keystore key created WITHOUT
 * setUserAuthenticationRequired, and its fingerprint prompt is a separate call the web
 * layer awaits before calling getCredentials. So getCredentials returned the secret to
 * anything that called it, fingerprint or not: the prompt was a JavaScript if-statement.
 *
 * Here the AES-GCM key is created with setUserAuthenticationRequired(true) and no
 * validity window, so the Keystore refuses every encrypt and decrypt with it unless that
 * one Cipher was authorised by a BiometricPrompt. The Cipher is handed to the prompt as
 * its CryptoObject and used only inside onAuthenticationSucceeded. Enrolling a new
 * fingerprint invalidates the key (API 24+), and the stored secret is then dropped: the
 * user types the PIN and links the fingerprint again.
 *
 * The ciphertext lives in this app's private SharedPreferences; without the key it is
 * useless, and the key never leaves the Keystore.
 *
 * Re-linking (store) never touches the working binding until the new one exists: the new key
 * is generated under the OTHER of two aliases, and the prefs switch to it (ciphertext, IV and
 * alias in one commit) only after the prompt succeeded and the encrypt went through. A cancel
 * or a failure deletes the new key and leaves the old binding exactly as it was. (The previous
 * code deleted the key before the prompt, so a cancel left a ciphertext whose key no longer
 * existed: every later unlock prompted and then failed.)
 *
 * Strong biometrics only (androidx.biometric 1.1.0): availability is
 * canAuthenticate(BIOMETRIC_STRONG) and the prompt allows only BIOMETRIC_STRONG. A key with
 * setUserAuthenticationRequired and no validity window can only be unlocked by a Class 3
 * (strong) biometric anyway; asking 1.0.1's no-argument check, which also accepts weak
 * sensors such as most face unlock, reported "available" on face-only phones whose prompt
 * could then never release the key, and the fingerprint option silently stopped working.
 */
@CapacitorPlugin(name = "BiometricKey")
public class BiometricKeyPlugin extends Plugin {
    private static final String KEY_ALIAS = "zkas_applock_biometric_v1";
    /** The second alias store() alternates to, so a new key never replaces the working one
     *  before it has been used once. Which alias is current is in the prefs ("alias"); absent
     *  means KEY_ALIAS (every binding written before the alternation existed). */
    private static final String KEY_ALIAS_B = "zkas_applock_biometric_v1b";
    private static final int STRONG = BiometricManager.Authenticators.BIOMETRIC_STRONG;
    private static final String PREFS = "zkas_biometric_key";
    private static final String TRANSFORM = "AES/GCM/NoPadding";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Biometric hardware present, enrolled, and usable for a CryptoObject prompt. */
    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        int r = BiometricManager.from(getContext()).canAuthenticate(STRONG);
        ret.put("isAvailable", r == BiometricManager.BIOMETRIC_SUCCESS);
        ret.put("code", r);
        call.resolve(ret);
    }

    /** Whether a secret is stored (says nothing about whether it can still be decrypted). */
    @PluginMethod
    public void has(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("stored", prefs().contains("ct") && prefs().contains("iv"));
        call.resolve(ret);
    }

    /** Encrypt `secret` under a fresh auth-bound key, inside a fingerprint prompt. */
    @PluginMethod
    public void store(final PluginCall call) {
        final String secret = call.getString("secret", "");
        if (secret == null || secret.isEmpty()) {
            call.reject("no secret", "bad-input");
            return;
        }
        final String oldAlias = activeAlias();
        final String newAlias = KEY_ALIAS.equals(oldAlias) ? KEY_ALIAS_B : KEY_ALIAS;
        final Cipher cipher;
        try {
            deleteKey(newAlias); // a leftover from an interrupted earlier attempt, never the live one
            SecretKey key = createKey(newAlias);
            cipher = Cipher.getInstance(TRANSFORM);
            cipher.init(Cipher.ENCRYPT_MODE, key);
        } catch (Exception e) {
            deleteKey(newAlias);
            call.reject("could not create the key: " + e.getClass().getSimpleName(), "keystore");
            return;
        }
        prompt(call, cipher, new Done() {
            @Override
            public void run(Cipher c) throws Exception {
                byte[] ct = c.doFinal(secret.getBytes(StandardCharsets.UTF_8));
                byte[] iv = c.getIV();
                // One commit switches ciphertext, IV and alias together; only then does the old
                // key go.
                boolean ok = prefs().edit()
                    .putString("ct", Base64.encodeToString(ct, Base64.NO_WRAP))
                    .putString("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
                    .putString("alias", newAlias)
                    .commit();
                if (!ok) throw new IllegalStateException("prefs not written");
                deleteKey(oldAlias);
                call.resolve();
            }
        }, new Runnable() {
            @Override
            public void run() {
                // Cancelled or failed: the new key is dropped, the old binding still works.
                deleteKey(newAlias);
            }
        });
    }

    /** Ask for a fingerprint and return the stored secret, decrypted with the auth-bound key. */
    @PluginMethod
    public void unlock(final PluginCall call) {
        String ctB64 = prefs().getString("ct", null);
        String ivB64 = prefs().getString("iv", null);
        if (ctB64 == null || ivB64 == null) {
            call.reject("nothing stored", "none");
            return;
        }
        final byte[] ct;
        final Cipher cipher;
        try {
            ct = Base64.decode(ctB64, Base64.NO_WRAP);
            byte[] iv = Base64.decode(ivB64, Base64.NO_WRAP);
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            SecretKey key = (SecretKey) ks.getKey(activeAlias(), null);
            if (key == null) throw new KeyPermanentlyInvalidatedException();
            cipher = Cipher.getInstance(TRANSFORM);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        } catch (KeyPermanentlyInvalidatedException e) {
            // A fingerprint was added or removed (or the lock screen was turned off): the
            // key is gone for good, so is the secret behind it.
            clearAll();
            call.reject("fingerprint set changed", "invalidated");
            return;
        } catch (Exception e) {
            call.reject("could not open the key: " + e.getClass().getSimpleName(), "keystore");
            return;
        }
        prompt(call, cipher, new Done() {
            @Override
            public void run(Cipher c) throws Exception {
                byte[] pt;
                try {
                    pt = c.doFinal(ct);
                } catch (AEADBadTagException e) {
                    // The key opens but the stored ciphertext does not match it (a binding left
                    // half-written by an older build, or a key replaced underneath it). It can
                    // never open again: drop it, so the next unlock asks for the PIN instead of
                    // prompting for a fingerprint that cannot succeed.
                    clearAll();
                    call.reject("stored secret does not match the key", "invalidated");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("secret", new String(pt, StandardCharsets.UTF_8));
                call.resolve(ret);
            }
        }, null);
    }

    /** Forget the stored secret and the key. Safe to call when nothing is stored. */
    @PluginMethod
    public void clear(PluginCall call) {
        clearAll();
        call.resolve();
    }

    private interface Done {
        void run(Cipher c) throws Exception;
    }

    /** Runs the prompt; `onFail` (may be null) runs once when it ends in anything but success. */
    private void prompt(final PluginCall call, final Cipher cipher, final Done done, final Runnable onFail) {
        final String title = call.getString("title", "ZKas");
        final String subtitle = call.getString("subtitle", "");
        final String description = call.getString("description", "");
        final String negative = call.getString("negativeText", "Cancel");
        final FragmentActivity activity = getActivity();
        if (activity == null) {
            if (onFail != null) onFail.run();
            call.reject("no activity", "unavailable");
            return;
        }
        // A prompt can report an error after a success on some devices; settle the call once.
        final AtomicBoolean settled = new AtomicBoolean(false);
        activity.runOnUiThread(() -> {
            BiometricPrompt bp = new BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                    if (!settled.compareAndSet(false, true)) return;
                    BiometricPrompt.CryptoObject co = result.getCryptoObject();
                    Cipher c = co == null ? null : co.getCipher();
                    if (c == null) {
                        if (onFail != null) onFail.run();
                        call.reject("the prompt returned no key", "keystore");
                        return;
                    }
                    try {
                        done.run(c);
                    } catch (Exception e) {
                        if (onFail != null) onFail.run();
                        call.reject("decryption failed: " + e.getClass().getSimpleName(), "keystore");
                    }
                }

                @Override
                public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                    if (!settled.compareAndSet(false, true)) return;
                    if (onFail != null) onFail.run();
                    call.reject(errString.toString(), String.valueOf(errorCode));
                }
                // onAuthenticationFailed: one finger not recognised; the prompt stays up.
            });
            BiometricPrompt.PromptInfo.Builder b = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setAllowedAuthenticators(STRONG)
                .setNegativeButtonText(negative);
            if (!subtitle.isEmpty()) b.setSubtitle(subtitle);
            if (!description.isEmpty()) b.setDescription(description);
            bp.authenticate(b.build(), new BiometricPrompt.CryptoObject(cipher));
        });
    }

    /** The alias of the current binding's key. */
    private String activeAlias() {
        String a = prefs().getString("alias", KEY_ALIAS);
        return KEY_ALIAS_B.equals(a) ? KEY_ALIAS_B : KEY_ALIAS;
    }

    private SecretKey createKey(String alias) throws Exception {
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            // THE line the old plugin lacked: no use of this key without a fresh biometric.
            .setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) spec.setInvalidatedByBiometricEnrollment(true);
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(spec.build());
        return kg.generateKey();
    }

    private void deleteKey(String alias) {
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(alias)) ks.deleteEntry(alias);
        } catch (Exception ignored) {
            // nothing to delete
        }
    }

    private void clearAll() {
        prefs().edit().clear().commit();
        deleteKey(KEY_ALIAS);
        deleteKey(KEY_ALIAS_B);
    }
}
