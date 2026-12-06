// The decrypt reveal: the one flourish the wallet has.
//
// After an accepted PIN, and when the eye opens the amounts, the balance does not simply
// appear: its digits cycle through other digits and settle left to right into the real
// figure. A position that has not settled never shows its real digit, so nothing can be read
// off a frame captured mid-way. Separators and the unit hold still.
import { useEffect, useRef, useState } from "react";
import { motionAllowed } from "./motion";

let pending = false;

/** The lock screen accepted the secret: the next balance on screen opens with the reveal. */
export function markReveal(): void {
  pending = true;
}

export function takeReveal(): boolean {
  const was = pending;
  pending = false;
  return was;
}

const TOTAL_MS = 480; // --t-decrypt
const STEP_MS = 40;

/** A scrambled copy of `text` with the first `settled` digit positions real. */
export function scrambled(text: string, settled: number, random: () => number = Math.random): string {
  let seen = 0;
  let out = "";
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") {
      out += seen < settled ? ch : String(Math.floor(random() * 10));
      seen += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * `text` as it should be painted now. Runs the reveal whenever `runKey` changes to a new
 * non-zero value; otherwise returns the text unchanged. Off under reduced motion.
 */
export function useDecrypt(text: string, runKey: number, enabled = true): string {
  const [shown, setShown] = useState<string | null>(null);
  const last = useRef(0);
  const latest = useRef(text);
  latest.current = text;
  useEffect(() => {
    if (!runKey || runKey === last.current) return;
    last.current = runKey;
    if (!enabled || !motionAllowed()) return;
    const digits = (latest.current.match(/\d/g) ?? []).length;
    if (!digits) return;
    const started = performance.now();
    setShown(scrambled(latest.current, 0));
    const timer = window.setInterval(() => {
      const p = Math.min(1, (performance.now() - started) / TOTAL_MS);
      if (p >= 1) {
        window.clearInterval(timer);
        setShown(null);
        return;
      }
      setShown(scrambled(latest.current, Math.floor(p * digits)));
    }, STEP_MS);
    return () => {
      window.clearInterval(timer);
      setShown(null);
    };
  }, [runKey, enabled]);
  return shown ?? text;
}
