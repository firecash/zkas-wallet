// What an arriving payment looks like: one ring on the balance, and a chip that rises from it
// with the amount ("Payment received" when amounts are sealed). The count-up carries the
// number. A sent payment has no overlay here: the send screen shows its own result.
// Purely decoration: the toast and the history row carry the information, so the layer is
// aria-hidden and never takes a tap.
//
// On by default; Settings turns it off (`fx_animations` = "0"). Someone who asked their system
// for reduced motion, or a device the app runs in reduced-effects mode, gets only the ring as a
// still colour flash.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { balancesHidden } from "./hidebal";
import { motionAllowed } from "./lib/motion";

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

/// Show the effect for a payment. Safe to call from anywhere; a no-op when switched off.
export function showFx(kind: FxKind, amount?: string): void {
  if (!animationsOn() || typeof window === "undefined") return;
  // The ring shows on arrival in every mode, reduced motion included: there it is a still
  // colour flash, not movement.
  if (kind === "received") {
    for (const el of Array.from(document.querySelectorAll(".card.balance"))) {
      el.classList.remove("fx-in");
      void (el as HTMLElement).offsetWidth;
      el.classList.add("fx-in");
      window.setTimeout(() => el.classList.remove("fx-in"), 700);
    }
  }
  if (!motionAllowed()) return;
  window.dispatchEvent(new CustomEvent<FxDetail>(EVENT, { detail: { kind, amount } }));
}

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
      timer = window.setTimeout(() => setShown(null), 1400);
    };
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.clearTimeout(timer);
    };
  }, []);
  if (!shown || shown.kind !== "received") return null;
  const amount = shown.amount && !balancesHidden() ? shown.amount : "";
  return (
    <div className="fx-layer" aria-hidden="true" key={shown.id} style={{ ["--fx-top" as string]: `${shown.top}px` }}>
      <div className="fx-plus"><span>{amount ? `+ ${amount} ZKAS` : t("fx.received")}</span></div>
    </div>
  );
}
