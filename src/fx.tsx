// What a payment looks like when it happens: a short animation over the wallet as a payment
// leaves ("Sent", an arrow flying off) and as one arrives (the balance glows, "+amount" rises
// from it, a small burst of coins). Purely decoration: the toast and the history row carry the
// information, so the layer is aria-hidden and never takes a tap.
//
// On by default; Settings > Appearance turns it off (`fx_animations` = "0"). Someone who asked
// their system for reduced motion, or a device the app runs in reduced-effects mode, gets only
// the balance glow. With balances hidden no amount is ever shown.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { balancesHidden } from "./hidebal";

const KEY = "fx_animations";
const EVENT = "zkas-fx";

export type FxKind = "sent" | "received";
interface FxDetail {
  kind: FxKind;
  /** Display amount in ZKAS (already trimmed), when known. */
  amount?: string;
}

export function animationsOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function setAnimationsOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "0");
  } catch {
    /* private mode: the default stands */
  }
}

function calm(): boolean {
  return (
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) ||
    (typeof document !== "undefined" && document.body.classList.contains("reduced-effects"))
  );
}

/// Show the effect for a payment. Safe to call from anywhere; a no-op when switched off.
export function showFx(kind: FxKind, amount?: string): void {
  if (!animationsOn() || typeof window === "undefined") return;
  // The balance card glows on arrival in every mode, reduced motion included: it is a colour
  // change, not movement.
  if (kind === "received") {
    for (const el of Array.from(document.querySelectorAll(".card.balance"))) {
      el.classList.remove("fx-in");
      void (el as HTMLElement).offsetWidth;
      el.classList.add("fx-in");
      window.setTimeout(() => el.classList.remove("fx-in"), 1800);
    }
  }
  if (calm()) return;
  window.dispatchEvent(new CustomEvent<FxDetail>(EVENT, { detail: { kind, amount } }));
}

const COINS = 12;

interface Shown extends FxDetail {
  id: number;
  top: number;
}

/// The overlay. Mount once, near the root.
export function FxLayer() {
  const { t } = useTranslation();
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => {
    let timer = 0;
    const on = (e: Event) => {
      const d = (e as CustomEvent<FxDetail>).detail;
      // Rise from the balance when it is on screen, else from the upper third.
      const card = document.querySelector(".card.balance")?.getBoundingClientRect();
      const top = card && card.bottom > 0 && card.top < window.innerHeight ? card.top + card.height / 2 : window.innerHeight / 3;
      window.clearTimeout(timer);
      setShown({ ...d, id: Date.now(), top });
      timer = window.setTimeout(() => setShown(null), 1900);
    };
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.clearTimeout(timer);
    };
  }, []);
  if (!shown) return null;
  const amount = shown.amount && !balancesHidden() ? shown.amount : "";
  if (shown.kind === "sent") {
    return (
      <div className="fx-layer" aria-hidden="true" key={shown.id}>
        <div className="fx-sent">
          <span className="fx-sent-arrow">➜</span>
          <span className="fx-sent-text">{t("fx.sent")}</span>
          {amount && <span className="fx-sent-amt">−{amount} ZKAS</span>}
        </div>
      </div>
    );
  }
  return (
    <div className="fx-layer" aria-hidden="true" key={shown.id} style={{ ["--fx-top" as string]: `${shown.top}px` }}>
      <div className="fx-burst">
        {Array.from({ length: COINS }, (_, i) => (
          <span key={i} className="fx-coin" style={{ ["--a" as string]: `${(360 / COINS) * i + (i % 2 ? 9 : -9)}deg`, ["--d" as string]: `${70 + (i % 3) * 26}px` }} />
        ))}
      </div>
      <div className="fx-plus">{amount ? `+${amount} ZKAS` : t("fx.received")}</div>
    </div>
  );
}
