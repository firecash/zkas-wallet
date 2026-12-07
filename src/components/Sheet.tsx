// The one surface Send, Receive, a payment's details and the PIN prompt open in.
//
// On a phone it is a sheet that rises from the bottom edge over a flat scrim (in 320 ms,
// out 220 ms). From 640 px it is a centred panel that fades. On a desktop-width wallet home
// (1100 px and up) it is not a dialog at all: it renders in the workspace column in place of
// History, with no scrim, and the balance column stays in view.
//
// Closing: the close button, the scrim, Escape and Android Back all go through one path, and
// that path asks `canClose` first, so a sheet holding a payment in flight stays open. The
// sheet stays mounted for the length of its exit so the motion can finish.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { screenPortal } from "../lib/screenPortal";
import { useTranslation } from "react-i18next";
import { ChevronLeft, X } from "lucide-react";
import { useBackClose } from "../lib/backclose";
import { motionAllowed } from "../lib/motion";

/// Where a desktop-width wallet home lets a sheet render in place of History.
export const WORKSPACE_HOST_ID = "ws-host";
const WIDE_QUERY = "(min-width: 1100px)";
const EXIT_MS = 220; // --t-exit
const PANEL_EXIT_MS = 100;

type Phase = "open" | "closing" | "closed";
type Mode = "sheet" | "panel";

let scrollLocks = 0;
function lockScroll(): () => void {
  if (typeof document === "undefined") return () => {};
  if (scrollLocks++ === 0) document.documentElement.classList.add("sheet-open");
  return () => {
    if (--scrollLocks === 0) document.documentElement.classList.remove("sheet-open");
  };
}

function workspaceHost(): HTMLElement | null {
  if (typeof document === "undefined" || typeof matchMedia !== "function") return null;
  if (!matchMedia(WIDE_QUERY).matches) return null;
  const host = document.getElementById(WORKSPACE_HOST_ID);
  // A host that is not laid out (the wallet home is not the screen in view) cannot show a panel,
  // and a panel behind an open dialog's scrim could not be reached.
  if (!host || host.offsetParent === null) return null;
  if (document.querySelector('[data-sp="on"] > .modalwrap')) return null;
  return host;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Sheet({
  open = true,
  onClose,
  canClose,
  label,
  labelledBy,
  className = "",
  size = "content",
  top = false,
  closeButton = true,
  workspace = true,
  children,
}: {
  /** False plays the exit, then unmounts. Omit it when the parent mounts the sheet only while open. */
  open?: boolean;
  onClose: () => void;
  /** Asked before every close; false keeps the sheet open (a payment is being sent). */
  canClose?: () => boolean;
  label?: string;
  labelledBy?: string;
  className?: string;
  /** "full": the whole height on a phone. "content": as tall as its content, 90% at most. */
  size?: "full" | "content";
  /** Above confirm dialogs (the PIN prompt can be asked for from inside one). */
  top?: boolean;
  closeButton?: boolean;
  /** May render in the desktop workspace column. */
  workspace?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>(open ? "open" : "closed");
  const phaseRef = useRef<Phase>(phase);
  const [target, setTarget] = useState<{ el: HTMLElement; mode: Mode } | null>(null);
  const timer = useRef(0);
  const [asked, setAsked] = useState(0);
  const openRef = useRef(open);
  openRef.current = open;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const canCloseRef = useRef(canClose);
  canCloseRef.current = canClose;
  const box = useRef<HTMLDivElement | null>(null);
  // What the sheet showed last, so a parent that clears its content on close does not empty
  // the sheet while it is still leaving.
  const shown = useRef<ReactNode>(children);
  if (open) shown.current = children;

  const go = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  const startExit = useCallback(
    (then?: () => void) => {
      if (phaseRef.current !== "open") return;
      const done = () => {
        go("closed");
        then?.();
        // Checked after the render this causes: a parent that declined keeps the sheet.
        if (then) setAsked((n) => n + 1);
      };
      if (!motionAllowed()) {
        done();
        return;
      }
      go("closing");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(done, modeRef.current === "panel" ? PANEL_EXIT_MS : EXIT_MS);
    },
    [go],
  );

  const modeRef = useRef<Mode>("sheet");
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // The parent was asked to close and did not (its own guard said no): the sheet is still
  // wanted, so it comes back.
  useEffect(() => {
    if (asked && openRef.current && phaseRef.current === "closed") go("open");
  }, [asked, go]);

  // The parent opens and closes it.
  useEffect(() => {
    if (open) {
      window.clearTimeout(timer.current);
      go("open");
    } else {
      startExit();
    }
  }, [open, go, startExit]);

  // Where it renders is decided once per opening, so a window resize never remounts a form.
  const visible = phase !== "closed";
  useLayoutEffect(() => {
    if (!visible) {
      setTarget(null);
      return;
    }
    const host = workspace ? workspaceHost() : null;
    const next: { el: HTMLElement; mode: Mode } = host ? { el: host, mode: "panel" } : { el: document.body, mode: "sheet" };
    modeRef.current = next.mode;
    setTarget(next);
  }, [visible, workspace]);

  const requestClose = useCallback(() => {
    if (canCloseRef.current && !canCloseRef.current()) return;
    startExit(() => onCloseRef.current());
  }, [startExit]);

  useBackClose(visible, requestClose);

  const mode = target?.mode;
  // A sheet is modal: the page behind does not scroll, focus moves in and stays in, and goes
  // back where it was. A workspace panel is part of the page: focus moves to it, nothing more.
  useEffect(() => {
    if (!mode || !visible) return;
    const el = box.current;
    const before = document.activeElement as HTMLElement | null;
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    if (mode === "panel") {
      // The list it replaces may have been scrolled; the panel starts at the top of the column.
      const r = target?.el.getBoundingClientRect();
      if (r && r.top < 0) target?.el.scrollIntoView({ block: "start" });
      return () => { if (before && document.contains(before)) before.focus?.({ preventScroll: true }); };
    }
    const unlock = lockScroll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !el) return;
      // Only the top sheet holds the focus.
      const wraps = document.querySelectorAll(".action-sheet-wrap");
      if (wraps[wraps.length - 1] !== el.parentElement) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (!el.contains(at)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (at === first || at === el)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      unlock();
      document.removeEventListener("keydown", onKey);
      if (before && document.contains(before)) before.focus?.({ preventScroll: true });
    };
  }, [mode, visible, target]);

  if (!visible || !target) return null;
  const closing = phase === "closing";
  const content = <div className="action-sheet-body">{open ? children : shown.current}</div>;

  if (target.mode === "panel") {
    return screenPortal(
      <div
        ref={box}
        className={`action-sheet is-panel${closing ? " closing" : ""}${className ? " " + className : ""}`}
        role="region"
        aria-label={label}
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {closeButton && (
          <button type="button" className="action-sheet-close sheet-back" data-sheet-close onClick={requestClose}>
            <ChevronLeft className="dir-icon" size={18} aria-hidden="true" />
            {t("history.title")}
          </button>
        )}
        {content}
      </div>,
      target.el,
    );
  }
  return screenPortal(
    <div className={`action-sheet-wrap${top ? " top" : ""}${closing ? " closing" : ""}${className ? " " + className : ""}`}>
      <div className="sheet-scrim" onClick={requestClose} aria-hidden="true" />
      <div
        ref={box}
        className={`action-sheet${size === "full" ? " full" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {closeButton && (
          <button type="button" className="action-sheet-close" data-sheet-close onClick={requestClose} aria-label={t("app.close")} title={t("app.close")}>
            <X size={20} aria-hidden="true" />
          </button>
        )}
        {content}
      </div>
    </div>,
    target.el,
  );
}
