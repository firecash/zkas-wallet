// The unlock screen for a device whose seed is sealed behind a PIN/passphrase.
//
// Deliberately the whole screen with nothing behind it: while locked, the app
// holds no spending key at all (see applock.ts), so there is nothing to show and
// nothing to be tricked into revealing.

import { useEffect, useRef, useState } from "react";
import { bgSyncForget } from "./bgsync";
import { LanguageButton } from "./LanguagePicker";
import { useTranslation, Trans } from "react-i18next";
import { LockThrottled, lockKind, unlock } from "./applock";
import { LockWaitNotice, useLockWait } from "./LockWait";
import { useSecureScreen } from "./screenprivacy";
import { disableBiometricUnlock, dropLegacyBiometric, enableBiometricUnlock, isBiometricAvailable, isBiometricConfigured, unlockWithBiometric } from "./biometric";
import { listWallets } from "./wallets";
import { wipeWalletState } from "./walletstate";
import { readLocal, removeLocal, writeLocal } from "./lib/safestore";

/** The status line under the mark, which actually decrypts.
 *
 *  Unlocking really is a decryption — the seed is sealed and Argon2 has to run,
 *  which takes a few hundred milliseconds of genuine work. The screen used to
 *  spend that silently on a disabled button reading "Unlocking…". Churning hex
 *  that resolves into the words says what is happening and costs one rAF loop.
 *
 *  `resolve` flips it from "never settles" (work in flight) to "settle now"
 *  (done), so the animation is bound to the real work rather than to a timer
 *  pretending to be it. Reduced motion gets the words with no churn at all. */
export function DecryptLine({ text, active, resolve }: { text: string; active: boolean; resolve: boolean }) {
  const [out, setOut] = useState(text);
  useEffect(() => {
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!active || still || document.body.classList.contains("reduced-effects")) {
      setOut(text);
      return;
    }
    const CHARS = "0123456789abcdef";
    let settled = 0;
    let last = 0;
    let raf = 0;
    const tick = (now: number) => {
      if (now - last > 45) {
        last = now;
        // While the work is in flight nothing settles; once it is done the
        // resolved prefix walks across and the real words are left behind.
        if (resolve) settled += 1;
        setOut(
          text
            .split("")
            .map((c, i) => (c === " " || i < settled ? c : CHARS[(Math.random() * 16) | 0]))
            .join(""),
        );
      }
      if (!resolve || settled <= text.length) raf = requestAnimationFrame(tick);
      else setOut(text);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, active, resolve]);
  return <span className="lock-status-text mono">{active ? out : text}</span>;
}

export function AppLockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  /** Set the moment the secret is accepted, so the line resolves on the real
   *  event rather than on a guess about how long Argon2 takes. */
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState("");
  // Forgotten-secret escape hatch: a guarded erase-and-restore flow. Without it
  // the lock screen was a hard dead end — the promised "restore from your seed"
  // path sat behind the very screen blocking the app.
  const [askWipe, setAskWipe] = useState(false);
  // Whether to offer the fingerprint button (configured AND hardware present).
  const [bioReady, setBioReady] = useState(false);
  // Hardware is present but the user has not turned fingerprint on yet — drives the
  // one-tap "enable it now?" nudge shown to existing users right after they type the PIN.
  const [bioOfferable, setBioOfferable] = useState(false);
  // Showing that nudge (the app is already unlocked underneath — this just gates entry
  // for one screen while we ask). Holds the just-verified secret to bind without re-entry.
  const [showOffer, setShowOffer] = useState(false);
  const verifiedSecret = useRef<string | null>(null);
  // Re-read the wrong-secret wait after every attempt (the hook ticks on its own while one is owed).
  const [tries, setTries] = useState(0);
  const wait = useLockWait(tries);
  // The PIN is typed here: no screen recording of it (Android FLAG_SECURE).
  useSecureScreen(true);
  const kind = lockKind();
  const label = kind === "pin" ? t("appLockScreen.pin") : t("appLockScreen.passphrase");
  // The in-sentence form ("pin" / "passphrase"): a separate catalogue entry rather
  // than label.toLowerCase(), which is not how every language derives it.
  const secretWord = kind === "pin" ? t("appLockScreen.pinLower") : t("appLockScreen.passphraseLower");

  const tryBiometric = async () => {
    setError("");
    setBusy(true);
    try {
      if (await unlockWithBiometric()) {
        onUnlocked();
      }
      // A cancel or failure is silent: the passphrase field is right there.
    } finally {
      setBusy(false);
      setTries((n) => n + 1);
    }
  };

  // On mount, figure out which biometric affordance applies:
  //   - configured + available -> auto-prompt once, and show the "Use fingerprint" button;
  //   - available but NOT configured -> arm the post-unlock enable nudge (unless dismissed).
  const autoPrompted = useRef(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!(await isBiometricAvailable())) return;
      if (!alive) return;
      if (isBiometricConfigured()) {
        setBioReady(true);
        if (!autoPrompted.current) {
          autoPrompted.current = true;
          void tryBiometric();
        }
      } else if (readLocal("bio_offer_dismissed") !== "1") {
        setBioOfferable(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (await unlock(secret)) {
        // A fingerprint secret still in the old store (readable without a fingerprint,
        // see biometric.ts) is deleted now, and the link is offered again through the
        // authenticated store, the same one-tap offer as below.
        const relink = (await dropLegacyBiometric()) && (await isBiometricAvailable());
        // Existing user, fingerprint-capable but not set up: offer it in one tap using
        // the secret they JUST proved, so upgrading costs no Settings trip and no
        // re-typing. Otherwise go straight in.
        if (bioOfferable || relink) {
          verifiedSecret.current = secret;
          setSecret("");
          setShowOffer(true);
        } else {
          setSecret("");
          // Let the line finish resolving before the wallet appears. The seal is
          // already open at this point, so this is the end of real work being
          // shown, not a delay invented to look busy. Skipped entirely when the
          // device asks for reduced motion.
          const still =
            (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) ||
            document.body.classList.contains("reduced-effects");
          if (still) {
            onUnlocked();
          } else {
            setOpened(true);
            setTimeout(onUnlocked, 520);
          }
        }
      } else {
        // No "3 tries left": after the free tries a wait applies (see
        // `unlock`), never a wipe, and the countdown appears on its own.
        setError(t("appLockScreen.wrongSecret", { secret: secretWord }));
      }
    } catch (e) {
      // A wait is owed; `unlock` checked nothing. The countdown below says how long.
      if (!(e instanceof LockThrottled)) throw e;
    } finally {
      setBusy(false);
      setTries((n) => n + 1);
    }
  };

  const acceptOffer = async () => {
    setBusy(true);
    try {
      // Binds with a live fingerprint scan (see enableBiometricUnlock). If the scan is
      // cancelled it simply enters without enabling — the PIN unlock already succeeded.
      await enableBiometricUnlock(verifiedSecret.current ?? "");
    } finally {
      verifiedSecret.current = null;
      setBusy(false);
      onUnlocked();
    }
  };

  const declineOffer = () => {
    // Respect "not now" — don't nag on every open. Settings can still enable it later.
    writeLocal("bio_offer_dismissed", "1");
    verifiedSecret.current = null;
    onUnlocked();
  };

  if (showOffer) {
    return (
      <div className="lockwrap">
      <LanguageButton compact />
        <div className="card lockcard">
          <h2 style={{ marginTop: 0 }}>{t("appLockScreen.offerTitle")}</h2>
          <p className="muted small">
            {t("appLockScreen.offerBody", { secret: secretWord })}
          </p>
          <button className="btn" onClick={acceptOffer} disabled={busy}>
            {busy ? t("appLockScreen.settingUp") : t("appLockScreen.enableFingerprint")}
          </button>
          <button type="button" className="btn ghost" style={{ marginTop: 8 }} onClick={declineOffer} disabled={busy}>
            {t("appLockScreen.notNow")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="lockwrap">
      <LanguageButton compact />
      {/* The same mark as the boot splash, the route loader and the first-open
          card, so opening a locked wallet is the same sequence as opening an
          unlocked one rather than a bare form on a black screen. */}
      <div className={`lock-brand${busy || opened ? " working" : ""}${opened ? " opened" : ""}`}>
        <div className="bl-logo" aria-hidden="true">
          <img src="./zkas-mark.png" width={76} height={76} alt="" />
        </div>
        <div className="lock-status" role="status" aria-live="polite">
          {opened ? (
            <DecryptLine text={t("appLockScreen.decrypted")} active resolve />
          ) : busy ? (
            <DecryptLine text={t("appLockScreen.decrypting")} active resolve={false} />
          ) : (
            <span className="lock-status-text sealed">{t("appLockScreen.sealed")}</span>
          )}
        </div>
      </div>
      <form className="card lockcard" onSubmit={submit}>
        <h2 style={{ marginTop: 0 }}>{t("appLockScreen.title")}</h2>
        <p className="muted small">
          {t("appLockScreen.intro", { secret: secretWord })}
        </p>
        <label>{label}</label>
        <input
          type="password"
          inputMode={kind === "pin" ? "numeric" : "text"}
          value={secret}
          autoFocus
          onChange={(e) => setSecret(e.target.value)}
          placeholder={kind === "pin" ? t("appLockScreen.yourPin") : t("appLockScreen.yourPassphrase")}
        />
        {error && wait <= 0 && <div className="msg err">{error}</div>}
        <LockWaitNotice waitMs={wait} />
        <button className="btn" type="submit" disabled={busy || !secret || wait > 0}>
          {busy ? t("appLockScreen.unlocking") : t("appLockScreen.unlock")}
        </button>
        {bioReady && (
          <button type="button" className="btn ghost" style={{ marginTop: 8 }} onClick={tryBiometric} disabled={busy || wait > 0}>
            {t("appLockScreen.useFingerprint")}
          </button>
        )}
        <p className="muted small" style={{ marginTop: 12 }}>
          {t("appLockScreen.forgotten", { secret: secretWord })}
        </p>
        {!askWipe ? (
          <button type="button" className="linkbtn" style={{ marginTop: 6 }} onClick={() => setAskWipe(true)}>
            {t("appLockScreen.forgotLink", { secret: secretWord })}
          </button>
        ) : (
          <div className="msg warn" style={{ marginTop: 10 }}>
            <Trans i18nKey="appLockScreen.wipeWarning" components={{ b: <b /> }} />
            <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn small"
                onClick={async () => {
                  for (const w of listWallets()) wipeWalletState(w.token);
                  wipeWalletState(null);
                  // The sealed record is unrecoverable without the secret — that is
                  // the point of the lock — so the way out is erasing it too.
                  // removeLocal, not the bare accessor: safestore holds what a blocked
                  // store refused, and a raw remove leaves that copy — so a key the user
                  // just erased would still answer reads for the rest of the session.
                  removeLocal("app_lock_v2");
                  removeLocal("app_lock_v2_attempts");
                  // The master phrase, its plaintext-fallback flag, the wallet
                  // registry and the account counter are device-wide, not per
                  // wallet, so the per-wallet sweep above leaves them behind —
                  // and "erase this device" that keeps the recovery phrase is not
                  // an erase.
                  for (const k of ["device_mnemonic", "mnemonic_unsealed", "wallets_v1", "account_high_water"]) removeLocal(k);
                  // The fingerprint binding too. Without this the flag survived
                  // an erase while the secret it unlocks no longer opens
                  // anything: Settings went on advertising "Fingerprint", every
                  // open fired a scan prompt, the scan succeeded, and the app
                  // stayed locked with no explanation — and the erased PIN sat
                  // in the OS credential store indefinitely. The normal
                  // "turn the lock off" path already does this.
                  await disableBiometricUnlock().catch(() => undefined);
                  // And the native background worker, which none of the above can reach: it
                  // holds the wallet token, the daemon bearer and the last known balance in
                  // its own SharedPreferences, with `enabled` still set. Left alone it goes on
                  // asking the daemon about a wallet this device has just erased and can put a
                  // payment on the lock screen afterwards. Awaited BEFORE the reload — the
                  // reload would reconfigure and blank most of it, but an erase must not
                  // depend on the app coming back up to finish.
                  await bgSyncForget().catch(() => undefined);
                  location.reload();
                }}
              >
                {t("appLockScreen.eraseDevice")}
              </button>
              <button type="button" className="btn ghost small" onClick={() => setAskWipe(false)}>
                {t("appLockScreen.cancel")}
              </button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
