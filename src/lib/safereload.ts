// A reload that never throws away what the user is typing.
//
// The service worker of a new release takes control a few seconds after boot, and main.tsx
// reloads once then, to drop chunks the old page may still be holding. Done at once, that
// reload wiped a half-typed PIN on the lock screen (seen in the rc32 -> new upgrade test), and
// would do the same to a half-filled Send form. So the reload waits for a safe moment:
//   - nothing the user typed is still on screen (a field they typed into still holds text);
//   - no payment is being sent;
//   - and, while the app lock is OPEN in this page, the page is hidden: reloading an unlocked
//     page asks for the PIN again, which is worse than waiting until the user leaves.
// Whatever the state, a chunk that failed to load (Vite's `vite:preloadError`, which is what a
// stale page runs into) or the page going hidden reloads at once: those moments cost nothing.
//
// "Typed" means a real `input` event from the user, not a field the app pre-filled, so a
// Settings screen with a pre-filled number does not hold the reload forever.

const typed = new Set<HTMLInputElement | HTMLTextAreaElement>();
let tracking = false;

const IGNORED_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "hidden", "image"]);

function onInput(ev: Event): void {
  const el = ev.target;
  if (el instanceof HTMLTextAreaElement) typed.add(el);
  else if (el instanceof HTMLInputElement && !IGNORED_TYPES.has(el.type)) typed.add(el);
}

/** Start remembering which fields the user typed into. Idempotent. */
export function trackTyping(doc: Document = document): void {
  if (tracking) return;
  tracking = true;
  doc.addEventListener("input", onInput, { capture: true, passive: true });
}

/** Is text the user typed still on screen? Fields that left the page or were emptied no longer count. */
export function typedContentOnScreen(): boolean {
  for (const el of [...typed]) {
    if (!el.isConnected || el.value === "") typed.delete(el);
  }
  return typed.size > 0;
}

export interface SafeReloadDeps {
  reload: () => void;
  /** A payment is being sent (lib/sendjob). */
  busy: () => boolean;
  /** The app lock is on and open in this page. */
  lockOpen: () => boolean;
  /** How often to look again, ms. */
  pollMs?: number;
}

/** True when reloading now would lose nothing. Pure over its inputs, for tests. */
export function safeToReloadNow(s: { hidden: boolean; typed: boolean; busy: boolean; lockOpen: boolean }): boolean {
  if (s.busy) return false;
  if (s.hidden) return true;
  return !s.typed && !s.lockOpen;
}

/** Reload at the next safe moment (see the notes above); returns a cancel function. */
export function reloadWhenSafe(deps: SafeReloadDeps, win: Window = window, doc: Document = document): () => void {
  trackTyping(doc);
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    cleanup();
    deps.reload();
  };
  const check = () => {
    if (done) return;
    if (safeToReloadNow({ hidden: doc.visibilityState === "hidden", typed: typedContentOnScreen(), busy: deps.busy(), lockOpen: deps.lockOpen() })) fire();
  };
  const onPreloadError = () => {
    if (!deps.busy()) fire();
  };
  doc.addEventListener("visibilitychange", check);
  win.addEventListener("vite:preloadError", onPreloadError);
  const timer = win.setInterval(check, deps.pollMs ?? 1000);
  function cleanup() {
    doc.removeEventListener("visibilitychange", check);
    win.removeEventListener("vite:preloadError", onPreloadError);
    win.clearInterval(timer);
  }
  check();
  return () => {
    done = true;
    cleanup();
  };
}

const STALE_RELOAD_KEY = "zkas_stale_chunk_reload_at";

/**
 * A page older than a deploy that removed its chunks fails to import the next one it needs. The
 * recovery above was armed only once a NEW service worker took control, so a tab with no new
 * worker yet hit the global error screen with a raw "Failed to fetch dynamically imported
 * module" (rc34 audit P2-41). This listens always, and reloads once (not again within a minute,
 * so a chunk that is really missing cannot loop the page), never while a payment is going out.
 */
export function installStaleChunkRecovery(deps: { reload: () => void; busy: () => boolean; now?: () => number }, win: Window = window): () => void {
  const onPreloadError = (ev: Event) => {
    // A chunk that arrived but cannot be PARSED or RUN on this engine (old WebKit: a SyntaxError)
    // is not a stale deploy: a reload fetches the same file and fails the same way, and swallowing
    // the error here hid it from the crash screen. Let it reach the error screen with its details.
    const payload = (ev as Event & { payload?: unknown }).payload as { name?: string } | undefined;
    if (payload?.name === "SyntaxError") return;
    if (deps.busy()) return;
    const now = (deps.now ?? Date.now)();
    let last = 0;
    try {
      last = Number(win.sessionStorage.getItem(STALE_RELOAD_KEY) ?? 0);
    } catch {
      /* no session storage: reload anyway, once per page */
    }
    if (now - last < 60_000) return;
    try {
      win.sessionStorage.setItem(STALE_RELOAD_KEY, String(now));
    } catch {
      /* ignore */
    }
    ev.preventDefault();
    deps.reload();
  };
  win.addEventListener("vite:preloadError", onPreloadError);
  return () => win.removeEventListener("vite:preloadError", onPreloadError);
}
