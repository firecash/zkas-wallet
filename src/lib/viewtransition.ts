// Route changes as View Transitions, where the engine has them.
//
// "tab": Wallet / Explore / Services / Settings. The page cross-fades (old out in 100 ms, new in
//        within 160 ms); the navigation bar is its own layer and does not animate.
// "push" / "pop": into a detail page and back out of it. On phones the new page slides in over
//        the old one, and leaves the same way.
//
// Without `document.startViewTransition` (WebKitGTK, older WebViews), or with motion reduced,
// the change is instant. The router renders after `run` returns, so the transition waits for
// `routeRendered()` (called by the shell when the new location has painted), with a short cap
// so a render that never comes cannot hold the screen.

import { motionAllowed } from "./motion";

export type RouteMotion = "tab" | "push" | "pop";

let settle: (() => void) | null = null;

/// The shell calls this from a layout effect on every location change.
export function routeRendered(): void {
  settle?.();
}

type VT = { finished: Promise<void> };

export function withRouteTransition(kind: RouteMotion, run: () => void): void {
  const doc = typeof document !== "undefined" ? (document as Document & { startViewTransition?: (cb: () => Promise<void> | void) => VT }) : null;
  if (!doc || typeof doc.startViewTransition !== "function" || !motionAllowed() || settle) {
    run();
    return;
  }
  const root = doc.documentElement;
  let ran = false;
  const once = () => {
    if (ran) return;
    ran = true;
    run();
  };
  try {
    root.setAttribute("data-vt", kind);
    const vt = doc.startViewTransition(
      () =>
        new Promise<void>((resolve) => {
          const cap = window.setTimeout(done, 250);
          function done() {
            window.clearTimeout(cap);
            settle = null;
            resolve();
          }
          settle = done;
          once();
        }),
    );
    const clear = () => root.removeAttribute("data-vt");
    vt.finished.then(clear, clear);
  } catch {
    settle = null;
    root.removeAttribute("data-vt");
    once();
  }
}

/// Which motion a change of path is: deeper is a push, shallower a pop, anything else a tab.
export function routeMotion(from: string, to: string): RouteMotion {
  const depth = (p: string) => p.split("/").filter(Boolean).length;
  const a = depth(from);
  const b = depth(to);
  if (b > a && b > 1) return "push";
  if (b < a && a > 1) return "pop";
  return "tab";
}
