// The shared "Type your PIN" prompt of "Require PIN for payments and keys" (pinpolicy.ts).
//
// One host, mounted once beside the wallet. Any protected action that needs the seeds while the
// session is view-only (opened with a fingerprint, or after the grace period) asks through
// `protect()`, and this shows the typed-PIN field over whatever screen asked. It is a modal over
// the screen, never the lock screen: the screen underneath (a Send form, a payment in flight)
// stays mounted, so nothing it holds is lost while the PIN is typed.

import { useEffect, useRef, useState } from "react";
import { Sheet } from "./components/Sheet";
import { useTranslation } from "react-i18next";
import { installPinPrompter, type ProtectedAction } from "./pinpolicy";
import { TypedLockGate } from "./TypedLockGate";
import { isBiometricConfigured } from "./biometric";
import { useSecureScreen } from "./screenprivacy";

export function PinPromptHost() {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<ProtectedAction | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  // Kept while the sheet leaves, so its title does not blank during the exit.
  const lastAsk = useRef<ProtectedAction | null>(null);
  // While the typed PIN is being checked the sheet stays (Cancel is off then too).
  const checking = useRef(false);
  useSecureScreen(ask !== null);

  useEffect(() => {
    installPinPrompter(
      (action) =>
        new Promise<boolean>((resolve) => {
          resolver.current = resolve;
          setAsk(action);
        }),
    );
    return () => {
      installPinPrompter(null);
      resolver.current?.(false);
      resolver.current = null;
    };
  }, []);

  if (ask) lastAsk.current = ask;
  const shownAsk = ask ?? lastAsk.current;
  if (!shownAsk) return null;
  // Spelled out (not a computed key) so the i18n audit sees every title used.
  const title = (a: ProtectedAction): string => {
    switch (a) {
      case "send":
      case "batch":
        return t("pinPolicy.ask.send");
      case "consolidate":
        return t("pinPolicy.ask.consolidate");
      case "sign":
        return t("pinPolicy.ask.sign");
      case "vote":
        return t("pinPolicy.ask.vote");
      case "reveal":
      case "backup":
      case "viewKey":
        return t("pinPolicy.ask.keys");
      default:
        return t("pinPolicy.ask.other");
    }
  };
  const finish = (ok: boolean) => {
    const r = resolver.current;
    resolver.current = null;
    setAsk(null);
    r?.(ok);
  };
  // In the shared sheet: over the screen that asked on a phone, in the workspace column on a
  // desktop-width wallet home. The scrim, Escape and Back cancel, exactly as Cancel does.
  return (
    <Sheet open={ask !== null} onClose={() => finish(false)} canClose={() => !checking.current} className="pin-prompt" labelledBy="pin-prompt-title" top closeButton={false}>
      <h2 id="pin-prompt-title" className="sheet-title" style={{ marginTop: 0 }}>{title(shownAsk)}</h2>
      {ask !== null && <TypedLockGate intro={ask === "vote" ? t("pinPolicy.explainVote") : isBiometricConfigured() ? t("pinPolicy.explain") : ""} autoFocus busyRef={checking} onVerified={() => finish(true)} onCancel={() => finish(false)} />}
    </Sheet>
  );
}
