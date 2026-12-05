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

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LockThrottled, isLockEnabled, lockKind, unlock } from "./applock";
import { LockWaitNotice, useLockWait } from "./LockWait";

/** Does this device have an app lock whose typed secret should gate exports? */
export function typedGateRequired(): boolean {
  return isLockEnabled();
}

/** The PIN/passphrase field. Calls `onVerified` once the typed secret opens the seal. */
export function TypedLockGate({ intro, onVerified, onCancel }: { intro: string; onVerified: () => void; onCancel?: () => void }) {
  const { t } = useTranslation();
  const pin = lockKind() === "pin";
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [tries, setTries] = useState(0);
  const wait = useLockWait(tries);

  const submit = async () => {
    if (busy || !secret || wait > 0) return;
    setErr("");
    setBusy(true);
    try {
      if (await unlock(secret)) {
        setSecret("");
        onVerified();
      } else {
        setErr(pin ? t("typedLockGate.wrongPin") : t("typedLockGate.wrongPassphrase"));
      }
    } catch (e) {
      // LockThrottled: nothing was checked, and the countdown says how long.
      if (!(e instanceof LockThrottled)) setErr(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
      setTries((n) => n + 1);
    }
  };

  return (
    <div className="stack">
      <p className="muted small" style={{ marginTop: 0 }}>{intro}</p>
      <label>{pin ? t("typedLockGate.enterPin") : t("typedLockGate.enterPassphrase")}</label>
      <input
        type="password"
        inputMode={pin ? "numeric" : "text"}
        autoComplete="off"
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
