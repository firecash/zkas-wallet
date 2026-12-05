// The visible half of the wrong-secret throttle (see `unlock()` in applock.ts).
//
// The wait is enforced in `unlock()` itself; this only shows it. Every screen
// that takes the app-lock PIN or passphrase uses the same hook and notice, so
// the countdown reads the same everywhere and a screen that has not rendered it
// yet still cannot be used to guess faster.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { lockWaitMs } from "./applock";

/** "0:45", "4:00", "1:00:00": digits and colons read the same in every language. */
export function formatWait(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Milliseconds until the next try is allowed, re-read every second while a wait is owed.
 *  `bump` re-reads at once (pass a counter that changes after each attempt). */
export function useLockWait(bump: unknown = 0): number {
  const [wait, setWait] = useState(() => lockWaitMs());
  useEffect(() => {
    setWait(lockWaitMs());
    const id = setInterval(() => setWait(lockWaitMs()), 1000);
    return () => clearInterval(id);
  }, [bump]);
  return wait;
}

/** "Too many wrong tries. Try again in 0:45." Renders nothing when no wait is owed. */
export function LockWaitNotice({ waitMs }: { waitMs: number }) {
  const { t } = useTranslation();
  if (waitMs <= 0) return null;
  return (
    <div className="msg warn">
      {t("lockWait.tryAgainIn", { time: formatWait(waitMs) })}
    </div>
  );
}
