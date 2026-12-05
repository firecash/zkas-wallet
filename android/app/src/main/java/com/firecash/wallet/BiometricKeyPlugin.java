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
 */
@CapacitorPlugin(name = "BiometricKey")
public class BiometricKeyPlugin extends Plugin {
    private static final String KEY_ALIAS = "zkas_applock_biometric_v1";
    private static final String PREFS = "zkas_biometric_key";
    private static final String TRANSFORM = "AES/GCM/NoPadding";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Biometric hardware present, enrolled, and usable for a CryptoObject prompt. */
    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        int r = BiometricManager.from(getContext()).canAuthenticate();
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
        final Cipher cipher;
        try {
            deleteKey();
            SecretKey key = createKey();
            cipher = Cipher.getInstance(TRANSFORM);
            cipher.init(Cipher.ENCRYPT_MODE, key);
        } catch (Exception e) {
            call.reject("could not create the key: " + e.getClass().getSimpleName(), "keystore");
            return;
        }
        prompt(call, cipher, new Done() {
            @Override
            public void run(Cipher c) throws Exception {
                byte[] ct = c.doFinal(secret.getBytes(StandardCharsets.UTF_8));
                byte[] iv = c.getIV();
                prefs().edit()
                    .putString("ct", Base64.encodeToString(ct, Base64.NO_WRAP))
                    .putString("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
                    .commit();
                call.resolve();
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
            SecretKey key = (SecretKey) ks.getKey(KEY_ALIAS, null);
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
                byte[] pt = c.doFinal(ct);
                JSObject ret = new JSObject();
                ret.put("secret", new String(pt, StandardCharsets.UTF_8));
                call.resolve(ret);
            }
        });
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

    private void prompt(final PluginCall call, final Cipher cipher, final Done done) {
        final String title = call.getString("title", "ZKas");
        final String subtitle = call.getString("subtitle", "");
        final String description = call.getString("description", "");
        final String negative = call.getString("negativeText", "Cancel");
        final FragmentActivity activity = getActivity();
        if (activity == null) {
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
                        call.reject("the prompt returned no key", "keystore");
                        return;
                    }
                    try {
                        done.run(c);
                    } catch (Exception e) {
                        call.reject("decryption failed: " + e.getClass().getSimpleName(), "keystore");
                    }
                }

                @Override
                public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                    if (!settled.compareAndSet(false, true)) return;
                    call.reject(errString.toString(), String.valueOf(errorCode));
                }
                // onAuthenticationFailed: one finger not recognised; the prompt stays up.
            });
            BiometricPrompt.PromptInfo.Builder b = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setNegativeButtonText(negative);
            if (!subtitle.isEmpty()) b.setSubtitle(subtitle);
            if (!description.isEmpty()) b.setDescription(description);
            bp.authenticate(b.build(), new BiometricPrompt.CryptoObject(cipher));
        });
    }

    private SecretKey createKey() throws Exception {
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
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

    private void deleteKey() {
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {
            // nothing to delete
        }
    }

    private void clearAll() {
        prefs().edit().clear().commit();
        deleteKey();
    }
}
