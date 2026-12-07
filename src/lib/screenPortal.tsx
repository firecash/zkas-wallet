// A portal that leaves with the screen it belongs to.
//
// Wallet, Explore and Services stay mounted once visited, hidden in a React <Activity>
// (keptScreens.tsx). Activity hides its own DOM, not what its children portal into <body>, so a
// sheet or dialog open on the wallet stayed on top of Explore after "View on explorer" and took
// every tap there. Activity does run layout-effect cleanups when it hides a tree (and the setups
// when it shows it again), in the same commit, so a wrapper switches itself off there.
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

function ScreenGate({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.dataset.sp = "on";
    return () => {
      el.dataset.sp = "off";
    };
  }, []);
  // "off" until the layout effect runs: a tree rendered while hidden never shows its overlay.
  return (
    <div ref={ref} className="screen-portal" data-sp="off">
      {children}
    </div>
  );
}

/// createPortal for anything a kept screen puts over the page (sheets, dialogs, pickers).
export function screenPortal(children: ReactNode, target: Element | DocumentFragment) {
  return createPortal(<ScreenGate>{children}</ScreenGate>, target);
}
