// The route outlet of the app shell, with the tab screens kept mounted while another is shown.
import { Activity, useRef, type ReactNode } from "react";
import { UNSAFE_LocationContext as LocationContext, useLocation, useNavigationType, useOutlet } from "react-router-dom";

/// Which kept screen a path belongs to: the three tab screens a user goes back and forth between.
/// Settings is the wallet's own tab, so "/" and "/settings" are one screen.
export function keptScreen(pathname: string): string | null {
  if (pathname === "/" || pathname === "/settings") return "wallet";
  if (pathname === "/explore" || pathname.startsWith("/explore/")) return "explore";
  if (pathname === "/services") return "services";
  return null;
}

type KeptEntry = { element: ReactNode; ctx: { location: ReturnType<typeof useLocation>; navigationType: ReturnType<typeof useNavigationType> } };

/// The route outlet, with every tab screen visited so far kept mounted (A3 item 10).
///
/// Coming back to the wallet from Explore used to mount the whole wallet again (240 ms of
/// script at 4x before the first row). A visited screen now stays in the tree inside a hidden
/// <Activity>: React keeps its state and DOM, hides it (display: none, so it is out of the tab
/// order and the accessibility tree) and runs the cleanup of every effect, so its timers,
/// polls and subscriptions stop while it is not shown; they start again when it is shown.
/// A hidden screen reads the location it was last shown at, not the current one, so the
/// wallet does not react to "/explore" as if it were its own route.
export function KeptScreens() {
  const outlet = useOutlet();
  const location = useLocation();
  const navigationType = useNavigationType();
  const key = keptScreen(location.pathname);
  const kept = useRef(new Map<string, KeptEntry>());
  if (key) {
    const prev = kept.current.get(key);
    if (!prev || prev.element !== outlet || prev.ctx.location !== location) kept.current.set(key, { element: outlet, ctx: { location, navigationType } });
  }
  return (
    <>
      {[...kept.current].map(([k, entry]) => (
        <Activity key={k} mode={k === key ? "visible" : "hidden"}>
          <LocationContext.Provider value={entry.ctx}>{entry.element}</LocationContext.Provider>
        </Activity>
      ))}
      {key ? null : outlet}
    </>
  );
}
