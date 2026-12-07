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
import { eraseWalletFiles } from "./erasedevice";
import { readLocal, removeLocal, writeLocal } from "./lib/safestore";
import { motionAllowed } from "./lib/motion";
import { errorFeedback } from "./haptics";
import { Check, Delete, Fingerprint } from "lucide-react";
import { markReveal } from "./lib/reveal";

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
    if (!active || !motionAllowed()) {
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
  // "PIN" is written in capitals in every sentence.
  const secretWord = kind === "pin" ? t("appLockScreen.pin") : t("appLockScreen.passphraseLower");
  // A touch device types the PIN on the pad drawn here; with a keyboard it is typed in a field.
  const usePad = kind === "pin" && typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const [shake, setShake] = useState(false);
  const padOff = busy || opened || wait > 0;
  const press = (d: string) => {
    setError("");
    setSecret((s) => (s.length >= 32 ? s : s + d));
  };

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
          // The balance opens with the decrypt reveal once the wallet is on screen.
          markReveal();
          // Let the line finish resolving before the wallet appears. The seal is
          // already open at this point, so this is the end of real work being
          // shown, not a delay invented to look busy. Skipped entirely when the
          // device asks for reduced motion.
          if (!motionAllowed()) {
            onUnlocked();
          } else {
            setOpened(true);
            setTimeout(onUnlocked, 520);
          }
        }
      } else {
        // No "3 tries left": after the free tries a wait applies (see
        // `unlock`), never a wipe, and the countdown appears on its own.
        errorFeedback();
        setShake(true);
        setSecret("");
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
      <form className={"lockform" + (shake ? " refuse" : "")} onSubmit={submit} onAnimationEnd={() => setShake(false)}>
        <h1 className="sr-only">{t("appLockScreen.title")}</h1>
        {kind === "pin" && (
          /* Six outlined dots; each digit fills one, and a longer PIN adds its own. The length
             of the PIN is never stored, so nothing submits by itself. */
          <div className={"pin-dots" + (busy ? " working" : "")} aria-hidden="true">
            {Array.from({ length: Math.max(6, secret.length) }, (_, i) => (
              <span key={i} className={"pin-dot" + (i < secret.length ? " on" : "")} />
            ))}
          </div>
        )}
        {/* With a keyboard the secret is typed in a field; on a touch device the pad below
            is the input, and no field is drawn (it would only raise the system keyboard). */}
        {!usePad && (
          <>
            <label htmlFor="lock-secret" className="lock-label">{label}</label>
            <input
              id="lock-secret"
              className="lock-field"
              type="password"
              inputMode={kind === "pin" ? "numeric" : "text"}
              autoComplete="off"
              value={secret}
              autoFocus
              aria-invalid={error && wait <= 0 ? true : undefined}
              aria-describedby="lock-message"
              onChange={(e) => setSecret(e.target.value)}
              placeholder={kind === "pin" ? t("appLockScreen.yourPin") : t("appLockScreen.yourPassphrase")}
            />
          </>
        )}
        <div id="lock-message" className="lock-message" role="alert">
          {error && wait <= 0 ? error : null}
          <LockWaitNotice waitMs={wait} />
        </div>
        {usePad ? (
          <div className="pin-pad" role="group" aria-label={label}>
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
              <button key={d} type="button" className="pin-key" data-key={d} disabled={padOff} onClick={() => press(d)}>
                {d}
              </button>
            ))}
            <button type="button" className="pin-key icon" data-key="del" data-haptic="select" disabled={padOff || !secret} aria-label={t("appLockScreen.deleteDigit")} onClick={() => setSecret((s) => s.slice(0, -1))}>
              <Delete size={24} aria-hidden="true" />
            </button>
            <button type="button" className="pin-key" data-key="0" disabled={padOff} onClick={() => press("0")}>
              0
            </button>
            <button type="submit" className={"pin-key icon ok" + (secret.length >= 6 ? " ready" : "")} data-key="ok" disabled={padOff || secret.length < 6} aria-label={t("appLockScreen.unlock")}>
              <Check size={26} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button className="btn" type="submit" disabled={busy || !secret || wait > 0}>
            {busy ? t("appLockScreen.unlocking") : t("appLockScreen.unlock")}
          </button>
        )}
        {bioReady && (
          <button type="button" className="linkbtn lock-bio" onClick={tryBiometric} disabled={busy || wait > 0}>
            <Fingerprint size={20} aria-hidden="true" />
            {t("appLockScreen.useFingerprint")}
          </button>
        )}
        {!askWipe ? (
          <button type="button" className="linkbtn lock-forgot" onClick={() => setAskWipe(true)}>
            {t("appLockScreen.forgotLink", { secret: secretWord })}
          </button>
        ) : (
          <div className="lock-forgot-panel">
            <p className="muted small">{t("appLockScreen.forgotten", { secret: secretWord })}</p>
            <div className="msg warn">
              <Trans i18nKey="appLockScreen.wipeWarning" components={{ b: <b /> }} />
              <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn small"
                  onClick={async () => {
                    // The engines' wallet files, the chat data and the browser engine's scan,
                    // first, while the tokens that name them are still on record.
                    await eraseWalletFiles();
                    for (const w of listWallets()) wipeWalletState(w.token);
                    wipeWalletState(null);
                    removeLocal("app_lock_v2");
                    removeLocal("app_lock_v2_attempts");
                    for (const k of ["device_mnemonic", "mnemonic_unsealed", "wallets_v1", "account_high_water"]) removeLocal(k);
                    await disableBiometricUnlock().catch(() => undefined);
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
          </div>
        )}
      </form>
    </div>
  );
}
