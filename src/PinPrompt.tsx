// The shared "Type your PIN" prompt of "Require PIN for payments and keys" (pinpolicy.ts).
//
// One host, mounted once beside the wallet. Any protected action that needs the seeds while the
// session is view-only (opened with a fingerprint, or after the grace period) asks through
// `protect()`, and this shows the typed-PIN field over whatever screen asked. It is a modal over
// the screen, never the lock screen: the screen underneath (a Send form, a payment in flight)
// stays mounted, so nothing it holds is lost while the PIN is typed.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { installPinPrompter, type ProtectedAction } from "./pinpolicy";
import { TypedLockGate } from "./TypedLockGate";
import { useSecureScreen } from "./screenprivacy";

export function PinPromptHost() {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<ProtectedAction | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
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

  if (!ask) return null;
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
  return createPortal(
    <div className="modalwrap pin-prompt" role="dialog" aria-modal="true" aria-labelledby="pin-prompt-title">
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 id="pin-prompt-title" style={{ marginTop: 0 }}>{title(ask)}</h2>
        <TypedLockGate intro={t("pinPolicy.explain")} autoFocus onVerified={() => finish(true)} onCancel={() => finish(false)} />
      </div>
    </div>,
    document.body,
  );
}
