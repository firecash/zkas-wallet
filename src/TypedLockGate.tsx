// "Type your PIN to continue" for actions that hand a secret off the device.
//
// Showing the recovery phrase already asked for the app-lock PIN or passphrase.
// Exporting the encrypted backup and showing the viewing key did not: with the
// app open (and a fingerprint is enough to open it) anyone holding the phone
// could export the whole wallet to a password of their own choosing, or read
// every amount it will ever receive. These now ask for the same TYPED secret.
//
// Typed on purpose. A fingerprint proves somebody's finger is on the phone
// once, at opening; handing the wallet away is the moment to prove they know the
// secret. Nothing here offers a fingerprint button.
//
// The check is `unlock()` itself, so it is the same seal the lock screen opens
// and it carries the same wrong-entry wait.

import { useId, useState } from "react";
import { failureText } from "./lib/failure";
import { useTranslation } from "react-i18next";
import { LockThrottled, isLockEnabled, lockKind, unlock } from "./applock";
import { LockWaitNotice, useLockWait } from "./LockWait";
import { errorFeedback } from "./haptics";

/** Does this device have an app lock whose typed secret should gate exports? */
export function typedGateRequired(): boolean {
  return isLockEnabled();
}

/** The PIN/passphrase field. Calls `onVerified` once the typed secret opens the seal. */
export function TypedLockGate({ intro, onVerified, onCancel, autoFocus, busyRef }: { intro: string; onVerified: (secret: string) => void; onCancel?: () => void; autoFocus?: boolean; /** True while the typed secret is being checked, for a host that must not close meanwhile. */ busyRef?: { current: boolean } }) {
  const { t } = useTranslation();
  const pin = lockKind() === "pin";
  // The label names the field for a screen reader (rc34 audit P2-24).
  const fieldId = useId();
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [tries, setTries] = useState(0);
  const wait = useLockWait(tries);

  const submit = async () => {
    if (busy || !secret || wait > 0) return;
    setErr("");
    setBusy(true);
    if (busyRef) busyRef.current = true;
    try {
      // `ticket`: this PIN was typed for the action behind the gate. With "Require PIN for
      // payments and keys" on, the seeds stay open for that action only (pinpolicy.ts).
      if (await unlock(secret, { ticket: true })) {
        const typed = secret;
        setSecret("");
        onVerified(typed);
      } else {
        errorFeedback();
        setErr(pin ? t("typedLockGate.wrongPin") : t("typedLockGate.wrongPassphrase"));
      }
    } catch (e) {
      // LockThrottled: nothing was checked, and the countdown says how long.
      if (!(e instanceof LockThrottled)) setErr(failureText(e));
    } finally {
      if (busyRef) busyRef.current = false;
      setBusy(false);
      setTries((n) => n + 1);
    }
  };

  return (
    <div className="stack">
      {intro && <p className="muted small" style={{ marginTop: 0 }}>{intro}</p>}
      <label htmlFor={fieldId}>{pin ? t("typedLockGate.enterPin") : t("typedLockGate.enterPassphrase")}</label>
      <input
        id={fieldId}
        type="password"
        inputMode={pin ? "numeric" : "text"}
        autoComplete="off"
        autoFocus={autoFocus}
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void submit()}
      />
      {err && wait <= 0 && <div className="msg err">{err}</div>}
      <LockWaitNotice waitMs={wait} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn" disabled={busy || !secret || wait > 0} onClick={() => void submit()}>
          {busy ? <span className="spin" /> : t("typedLockGate.continue")}
        </button>
        {onCancel && (
          <button className="btn ghost" disabled={busy} onClick={onCancel}>
            {t("typedLockGate.cancel")}
          </button>
        )}
      </div>
    </div>
  );
}
