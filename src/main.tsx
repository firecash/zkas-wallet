// FIRST, before anything reads storage: a browser that blocks site data throws
// from the accessor itself, and one unguarded read anywhere took the whole
// wallet down with an unrecoverable error screen.
import "./lib/storage-shim";
import { browserBirthday, browserModeChosen, browserRegisterAddress, browserRegistered, browserRescanFrom, setBrowserWalletResolver, shouldReloadForIsolation, syncCrossOriginIsolation } from "./webengine";
import { resolveDeviceSeed, knownBirthday, findOrphanedSeed, setDeviceSeed } from "./lib/deviceseed";
import { addressFromSeed, fvkHex } from "./signer";
import { sessionView, viewOnlySession } from "./applock";
import { installPinPolicy } from "./pinpolicy";
import { PinPromptHost } from "./PinPrompt";

// "Require PIN for payments and keys": the view keys a fingerprint session works from are
// derived here, with the signer, whenever a typed PIN opens the seeds (see applock.ts).
// The address in the WALLET'S network (its last status), not always mainnet: a testnet wallet's
// view-only session showed a mainnet address for it, and Receive handed that out.
installPinPolicy(async (seed, token) => ({
  fvk: await fvkHex(seed),
  address: await addressFromSeed(seed, cachedNetworkOf(token) === "testnet" ? "testnet" : "mainnet"),
}));

// "Run in this browser": how the in-page engine finds the active wallet — the same seed the send
// screen resolves, its address derived here (once per seed: this runs on every status poll), and
// the EARLIEST birthday recorded for it, so neither record can make the scan skip history.
const addressBySeed = new Map<string, string>();
setBrowserWalletResolver(async () => {
  let seedHex: string;
  // A view-only session (fingerprint, "Require PIN for payments and keys") syncs from the
  // viewing key it holds; the seed stays sealed. "fvk:" marks a viewing key for the engine.
  const view = viewOnlySession() ? sessionView() : null;
  if (view) {
    seedHex = `fvk:${view.fvk}`;
    addressBySeed.set(seedHex, view.address);
  } else try {
    seedHex = await resolveDeviceSeed();
  } catch {
    // View-only with no viewing key for this wallet yet: nothing to sync until the PIN opens it.
    if (viewOnlySession()) return null;
    // A seed filed under another token (the browser-mode token bug above, or a stale token) is
    // found by the address this browser last showed and moved to the current token — the same
    // repair the hosted path runs. Otherwise there is no wallet here yet: the welcome screen.
    const addr = loadStatusCache()?.address;
    const orphan = addr ? await findOrphanedSeed(addr).catch(() => null) : null;
    if (!orphan) return null;
    setDeviceSeed(orphan);
    seedHex = orphan;
  }
  let address = addressBySeed.get(seedHex);
  if (!address) {
    address = await addressFromSeed(seedHex, "mainnet");
    addressBySeed.set(seedHex, address);
  }
  // Not registered here yet (mid-create, or an existing wallet just switched to this mode): no
  // wallet for now, as a service reports one it was never told about. The app then registers it
  // (its own create step, or its re-register of a known wallet with the known birthday).
  //
  // ...except a wallet this browser already knows: the address it showed last (the status cache,
  // this token's) with a birthday on record. That is an existing wallet switched to this mode, and
  // answering "no wallet" for it only made the app wait out its missing-wallet tolerance (~10 s of
  // polls, measured 5 Dec) before re-registering it with that same birthday. A create never
  // matches: its address is not in the cache until it has been registered and shown.
  if (!browserRegistered(address)) {
    const kb = loadStatusCache()?.address === address ? knownBirthday(address) : 0;
    if (!(kb > 0)) return null;
    browserRegisterAddress(address, kb);
  }
  const rescan = browserRescanFrom(address);
  if (rescan !== null) return { seedHex, address, birthday: rescan };
  const known = [knownBirthday(address), browserBirthday(address)].filter((b) => b > 0);
  return { seedHex, address, birthday: known.length ? Math.min(...known) : 0 };
});
// SECOND: the diagnostic log, so the boot sequence below is on the record. Local only;
// everything it keeps is redacted (src/diag/redact.ts). See src/diag/instrument.ts.
import { error as diagError, event as diagEvent, installDiagnostics, markFirstRender, span as diagSpan, useScreenLog } from "./diag";
import { templatePath } from "./diag/redact";
// Installs a write-through copy of the few values whose loss costs money, and restores
// any the system has evicted. iOS only; see securestore.ts for why localStorage alone is
// not a safe home for a seed there.
import { installMirror, mirrorAvailable, mirrorBackfill, mirrorRestore, redactKeyName } from "./securestore";
import { Component, Fragment, lazy, StrictMode, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from "react-router-dom";
import { KeptScreens } from "./keptScreens";
import { attachAppLifecycle } from "./lifecycle";
import { routeMotion, routeRendered, withRouteTransition } from "./lib/viewtransition";
import { useTranslation } from "react-i18next";
import { Blocks, HardDrive, LayoutGrid, Pickaxe, Server, Settings, WalletCards } from "lucide-react";
import { LockScreen } from "./LockScreen";
import { AppLockScreen } from "./AppLockScreen";
import { installAutoLock, isLockEnabled, isUnlocked, lock } from "./applock";
import { ToastHost } from "./toast";
import { applyStoredTheme } from "./theme";
// Importing the instance also initialises i18next with the merged English catalogue and
// applies the stored/browser language before the first render. The instance itself is
// for the class-based Boundary and the pre-React boot guard, which cannot use hooks.
import i18n, { englishReady, languageReady } from "./i18n";
import { initDesktop, isDesktop, syncTrayLabels, vaultStatus } from "./desktop";
import { FirstRunNode, needsNodeChoice, markNodeChoiceMade } from "./FirstRunNode";
import { FirstRunConnect } from "./FirstRunConnect";
import { WhatsNew, shouldShowWhatsNew } from "./WhatsNew";
import { WalletRoute } from "./WalletRoute";
import { useHashRouterSync } from "./hashsync";
import { versionLine, versionTag } from "./version";
import { crashReport } from "./lib/crashreport";
import { takePendingViewKey, type PendingWatch } from "./lib/watchadopt";
import { ConfirmWatch } from "./ConfirmWatch";
import { BootLoader } from "./components/BootLoader";
import { listWallets } from "./wallets";
import { cachedNetworkOf, isNative, loadStatusCache, prefetchStatus, setBase } from "./api";
import { embeddedChainFilesUrl, embeddedChosen, ensureEmbedded, setEmbeddedFastSync } from "./embedded";
import { bgSyncReconfigure } from "./bgsync";
import { internalRouteFromLink, queuePaymentLink } from "./paymentlinks";
import "./styles.css";
import "./styles.boot.css";
import { readLocal } from "./lib/safestore";
import { installStaleChunkRecovery, reloadWhenSafe, trackTyping } from "./lib/safereload";
import { sendInProgress } from "./lib/sendjob";

// Every tool page used to ship in the first JavaScript download, including QR,
// explorer, service-directory and mining code a user may never open. Load a
// route when it is selected so the wallet itself reaches first paint sooner.

const NodeRunner = lazy(() => import("./pages/NodeRunner").then((module) => ({ default: module.NodeRunner })));
const Mining = lazy(() => import("./pages/Mining").then((module) => ({ default: module.Mining })));
const Explorer = lazy(() => import("./pages/Explorer").then((module) => ({ default: module.Explorer })));
const Services = lazy(() => import("./pages/Services").then((module) => ({ default: module.Services })));
const Vote = lazy(() => import("./pages/Vote").then((module) => ({ default: module.Vote })));
const SelfHost = lazy(() => import("./pages/SelfHost").then((module) => ({ default: module.SelfHost })));
const Diagnostics = lazy(() => import("./pages/Diagnostics").then((module) => ({ default: module.Diagnostics })));

// On desktop the wallet is gated behind a passphrase: the embedded daemon does
// not run (and the seed cannot be decrypted) until the user unlocks. So the boot
// order is — ask the shell whether this device is locked, show the lock screen if
// it is, and only mount the wallet once the daemon is up. In the browser there is
// no vault and this resolves straight to the app.
function Root({ locked, askNode, whatsNew, pendingWatch }: { locked: boolean; askNode: boolean; whatsNew: boolean; pendingWatch: PendingWatch | null }) {
  const { t } = useTranslation();
  const [unlocked, setUnlocked] = useState(!locked);
  const [watchAsk, setWatchAsk] = useState(pendingWatch);
  const [nodeChosen, setNodeChosen] = useState(!askNode);
  const [showWhatsNew, setShowWhatsNew] = useState(whatsNew);
  // Settings > About > What's new opens the same card on demand.
  useEffect(() => {
    const open = () => setShowWhatsNew(true);
    window.addEventListener("zkas:whats-new", open);
    return () => window.removeEventListener("zkas:whats-new", open);
  }, []);
  // The app lock (PIN/passphrase over the on-device seed) is independent of the
  // desktop vault: it guards the key this device holds, on every platform, and
  // is what mobile uses. Re-locks itself after time in the background.
  const [appUnlocked, setAppUnlocked] = useState(!isLockEnabled() || isUnlocked());
  useEffect(() => {
    installAutoLock(() => setAppUnlocked(false));
    // Turning the lock on in ANOTHER TAB has to lock this one too.
    //
    // `appUnlocked` is seeded once at mount, so a tab opened before the lock existed
    // held `true` for the rest of its life and the gate below never engaged, however
    // many times it re-rendered. That tab kept its in-memory seeds and could still
    // spend. The auto-lock only re-locks after time in the BACKGROUND, so a tab left
    // visible stayed open indefinitely — and somebody who has just set a PIN has every
    // reason to believe they locked the wallet, not one of its windows.
    //
    // `lock()` drops the in-memory seeds; it cannot break a payment already in flight,
    // which holds what it needs in its own closure. The sealed copies are untouched, so
    // the PIN opens it again.
    const onLockElsewhere = (e: StorageEvent) => {
      if (e.key !== "app_lock_v2" || !e.newValue) return;
      lock();
      setAppUnlocked(false);
    };
    window.addEventListener("storage", onLockElsewhere);
    // Settings > Security > Lock now: the same lock, from this page.
    const onLockNow = () => {
      lock();
      setAppUnlocked(false);
    };
    window.addEventListener("zkas:lock-now", onLockNow);
    return () => {
      window.removeEventListener("storage", onLockElsewhere);
      window.removeEventListener("zkas:lock-now", onLockNow);
    };
  }, []);
  if (isLockEnabled() && !appUnlocked) return <AppLockScreen onUnlocked={() => setAppUnlocked(true)} />;
  if (!unlocked) return <LockScreen onUnlocked={() => setUnlocked(true)} />;
  // Asked after unlock: the connection choice changes what the wallet talks to,
  // and there is no point configuring one for a wallet still locked. Desktop
  // picks a NODE for its embedded daemon (FirstRunNode); mobile/web pick the
  // wallet SERVICE (FirstRunConnect) — and crucially contact nothing until then.
  if (!nodeChosen)
    return isDesktop()
      ? <FirstRunNode onDone={() => setNodeChosen(true)} />
      : <FirstRunConnect onDone={() => setNodeChosen(true)} />;
  // Asked after the lock and the service choice: adopting registers the key with
  // whichever wallet service this device uses, so that has to be settled first.
  if (watchAsk) return <ConfirmWatch pending={watchAsk} onDone={() => setWatchAsk(null)} />;

  return (
    <>
      <PinPromptHost />
      {showWhatsNew && (
        <WhatsNew
          onClose={() => setShowWhatsNew(false)}
          onDisableFastSync={async () => {
            // Through ensureEmbedded, not by writing the setting first: it persists the choice
            // only once the engine has restarted with it, and compares against what the engine
            // was started with. Not on the phone engine: just remember it for when it is.
            if (!embeddedChosen()) {
              setEmbeddedFastSync(false);
              return;
            }
            const url = await ensureEmbedded(undefined, undefined, true, { on: false, url: embeddedChainFilesUrl() });
            setBase(url);
            void bgSyncReconfigure();
          }}
        />
      )}
      <HashRouter>
      <Suspense fallback={<BootLoader label={t("mainRoot.opening")} />}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<WalletRoute />} />
            {/* Settings is a wallet tab, but the mobile nav needs a real location
                so the bar can highlight it and Back behaves. */}
            <Route path="/settings" element={<WalletRoute />} />
            <Route path="/node" element={<NodeRunner />} />
            <Route path="/mine" element={<Mining />} />
            <Route path="/explore" element={<Explorer />} />
            <Route path="/explore/:kind/:id" element={<Explorer />} />
            <Route path="/services" element={<Services />} />
            <Route path="/vote" element={<Vote />} />
            {/* Pay moved into the wallet's own sections. The route stays so
                existing links, shortcuts and bookmarks land on it rather than
                nowhere. */}
            <Route path="/tools" element={<Navigate to="/settings?p=tools" replace />} />
            <Route path="/self-host" element={<SelfHost />} />
            <Route path="/diagnostics" element={<Diagnostics />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      </HashRouter>
    </>
  );
}

/// The mark on the current page's tab: one element that slides between the items (transform
/// only), on the top edge of the bottom bar, under the tablet bar, on the leading edge of the rail.
function NavMark({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const mark = ref.current;
    const row = mark?.parentElement;
    if (!mark || !row) return;
    let placed = false;
    const place = () => {
      const active = row.querySelector<HTMLElement>("button.active");
      if (!active) {
        mark.style.opacity = "0";
        return;
      }
      // The first placement does not travel: the mark appears where the page is.
      if (!placed) mark.style.transition = "none";
      mark.style.width = `${active.offsetWidth}px`;
      mark.style.height = `${active.offsetHeight}px`;
      mark.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
      mark.style.opacity = "1";
      if (!placed) {
        void mark.offsetWidth;
        mark.style.transition = "";
        placed = true;
      }
    };
    place();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { placed = false; place(); }) : null;
    ro?.observe(row);
    return () => ro?.disconnect();
  }, [path]);
  return <span ref={ref} className="nav-mark" aria-hidden="true" />;
}

function AppShell() {
  const { t } = useTranslation();
  const routerNavigate = useNavigate();
  const location = useLocation();
  // Every in-app route change goes through here: a tab change cross-fades, a detail page
  // pushes and pops (lib/viewtransition.ts). Engines without View Transitions switch at once.
  const navigate = useCallback(
    (path: string) => {
      const here = window.location.hash.replace(/^#/, "").split("?")[0] || "/";
      if (path.split("?")[0] === here) {
        routerNavigate(path);
        return;
      }
      withRouteTransition(routeMotion(here, path.split("?")[0]), () => routerNavigate(path));
    },
    [routerNavigate],
  );
  useLayoutEffect(() => routeRendered(), [location.pathname, location.search]);
  const desktop = isDesktop();
  const android = isNative() && (globalThis as { Capacitor?: { getPlatform?: () => string } }).Capacitor?.getPlatform?.() === "android";
  // Mining is a desktop activity: the app supervises a node and a stratum bridge
  // there. On a phone it was a tab nobody could use, taking a quarter of the bar
  // from Settings — which every user needs. The mobile bar is therefore
  // Wallet · Explore · Services · Settings.
  // Four items on every platform, in the owner's order (24 Aug): Wallet, Explore, Services,
  // Settings. The desktop app adds a second group after a divider: Node, Mine, Host (A2 3.1). It was
  // headed "THIS COMPUTER", which read as where the wallet runs (owner, 9 Dec); that is the
  // chip on the wallet screen, a button that switches it.
  // Ctrl+1..7 follow this order.
  const pages = useMemo(() => [
    { path: "/", label: t("mainNav.wallet"), icon: WalletCards },
    { path: "/explore", label: t("mainNav.explore"), icon: Blocks },
    { path: "/services", label: t("mainNav.services"), icon: LayoutGrid },
    { path: "/settings", label: t("mainNav.settings"), icon: Settings },
    ...(desktop
      ? [
          { path: "/node", label: t("mainNav.node"), icon: Server, group: true },
          { path: "/mine", label: t("mainNav.mine"), icon: Pickaxe },
          { path: "/self-host", label: t("mainNav.host"), icon: HardDrive },
        ]
      : []),
  ] as { path: string; label: string; icon: typeof WalletCards; group?: boolean }[], [android, desktop, t]);
  useHashRouterSync();
  // Every top-level route is a screen in the diagnostic log. The wallet's own routes ("/" and
  // "/settings") are logged by the wallet, per tab, so they are not double-counted here.
  const routeScreen = location.pathname === "/" || location.pathname === "/settings" ? null : templatePath(location.pathname).replace(/^\//, "") || "root";
  useScreenLog(routeScreen);
  // Reset scroll on every top-level route change (Wallet ↔ Explore ↔ Services ↔
  // Settings…) — a new screen otherwise keeps the previous one's scroll offset.
  useEffect(() => { try { window.scrollTo(0, 0); } catch { /* SSR */ } }, [location.pathname, location.search]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const index = Number(event.key) - 1;
      if (Number.isInteger(index) && index >= 0 && index < pages.length) {
        event.preventDefault();
        navigate(pages[index].path);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, pages]);
  return (
    <div className={`app-shell${desktop ? " desktop-shell" : ""}`}>
      <nav className="app-switcher" aria-label={t("mainNav.mainAria")}>
        <div className="app-nav-bar">
          <button className="app-wordmark" onClick={() => navigate("/")} aria-label={t("mainNav.homeAria")}>
            <span>Z</span>Kas{/* i18n-ignore: logo wordmark */}
          </button>
          {/* Desktop has the room, so the version lives in the chrome where it is
              always visible — no digging through Settings to answer "what are you
              running?". The full line, including the build stamp, is the tooltip.
              Phones do not get this: the bar is four tabs and a thumb. */}
          {desktop && (
            <span className="version-badge" title={versionLine()} aria-label={versionLine()}>
              {versionTag()}
            </span>
          )}
          <div className="app-page-links">
            <NavMark path={location.pathname} />
            {pages.map((page, index) => {
              const active = location.pathname === page.path || (page.path === "/explore" && location.pathname.startsWith("/explore/"));
              const Icon = page.icon;
              return <Fragment key={page.path}>{page.group && <span className="app-nav-group" role="presentation" />}<button data-diag={`nav-${page.path.replace(/^\//, "") || "wallet"}`} title={desktop ? t("mainNav.tabShortcut", { label: page.label, n: index + 1 }) : page.label} aria-current={active ? "page" : undefined} className={active ? "active" : ""} onClick={() => navigate(page.path)}><Icon aria-hidden="true" size={18} strokeWidth={1.8} /><span className="app-nav-label">{page.label}</span></button></Fragment>;
            })}
          </div>
        </div>
      </nav>
      <div className="app-shell-content"><KeptScreens /></div>
    </div>
  );
}

// A render error anywhere in the tree would otherwise unmount EVERYTHING —
// the user sees a blank window over their money and calls it a crash. Catch it,
// say what happened, and offer the one action that usually clears transient
// state: reload. The wallet itself (seed, settings) is in storage, not in React.
class Boundary extends Component<{ children: ReactNode }, { err: Error | null; componentStack: string | null; copied: boolean }> {
  state = { err: null as Error | null, componentStack: null as string | null, copied: false };
  static getDerivedStateFromError(err: Error) {
    return { err };
  }
  componentDidCatch(err: Error, info: { componentStack?: string | null }) {
    diagError("err", "render", err, { component_stack: info.componentStack ?? undefined });
    console.error("wallet UI crashed:", err, info.componentStack);
    this.setState({ componentStack: info.componentStack ?? null });
  }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="lockwrap">
        <div className="card lockcard">
          <h2 style={{ marginTop: 0 }}>{i18n.t("errorBoundary.title")}</h2>
          <p className="muted small">
            {i18n.t("errorBoundary.body")}
          </p>
          <p className="muted small mono" style={{ wordBreak: "break-all" }}>
            {String(this.state.err)}
          </p>
          <details className="crash-details">
            <summary className="muted small">{i18n.t("daemonError.details")}</summary>
            <pre className="mono small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", maxHeight: 240, overflow: "auto", textAlign: "start" }}>
              {crashReport(this.state.err, this.state.componentStack, versionLine())}
            </pre>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                const text = crashReport(this.state.err!, this.state.componentStack, versionLine());
                void navigator.clipboard?.writeText(text).then(() => this.setState({ copied: true })).catch(() => undefined);
              }}
            >
              {this.state.copied ? i18n.t("serviceLogs.copied") : i18n.t("serviceLogs.copy")}
            </button>
          </details>
          <button className="btn" onClick={() => location.reload()}>
            {i18n.t("errorBoundary.reload")}
          </button>
        </div>
      </div>
    );
  }
}

// Hand the screen over from the inline splash in index.html to React.
//
// The splash is a sibling of #root, not its content, so React mounts UNDERNEATH
// it: the app gets to lay out and paint while the splash still covers it, and
// only then does the splash cross-fade away. That is what removes the old flash
// — previously React replaced #root's children, so the splash was cut mid-frame
// and the app's first, still-settling paint was the first thing anyone saw.
//
// Waiting is driven by #root actually having children rather than by a timer:
// createRoot().render() schedules the mount, it does not perform it. The frame
// cap is a backstop so a render that never commits cannot leave a wallet stuck
// behind an opaque overlay — better a bare app than no app.
// The app stylesheet ships as media="print" + onload so it does not block the
// first paint (see deferAppCss in vite.config.ts). Promote it from here too: if a
// Content-Security-Policy ever blocks the inline handler, this is what applies
// the stylesheet. By the time this module runs the file is normally already
// fetched, so the flip costs nothing.
function promoteAppCss(): HTMLLinkElement[] {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[data-app-css]')];
  for (const l of links) if (l.media !== "all") l.media = "all";
  return links;
}

// True once every app stylesheet has actually been applied. `sheet` stays null
// until the browser has parsed the file, which is exactly the condition that
// would otherwise let the splash fade onto unstyled content.
function appCssReady(links: HTMLLinkElement[]): boolean {
  return links.every((l) => l.sheet !== null);
}

function revealApp() {
  const splash = document.getElementById("boot-splash");
  if (!splash) return;
  // In dev there is no such link at all (Vite injects CSS through JS), so this
  // is an empty list and the check below passes immediately.
  const cssLinks = promoteAppCss();
  const remove = () => splash.remove();
  const fade = () => {
    splash.classList.add("boot-done");
    splash.addEventListener("transitionend", remove, { once: true });
    // prefers-reduced-motion disables the transition, so transitionend never
    // fires; and a backgrounded tab may not fire it either.
    setTimeout(remove, 600);
  };
  let frames = 0;
  const waitForMount = () => {
    const root = document.getElementById("root");
    const mounted = (root && root.childElementCount > 0) && appCssReady(cssLinks);
    if (mounted || frames++ > 180) {
      // Guarded for the same reason, and it matters more here: this sits between "the app
      // has mounted" and the call that REMOVES the splash. A throw on this line leaves the
      // splash covering a working wallet for ever, with no error and no way out.
      try {
        markFirstRender();
      } catch {
        /* a timing measurement must never cost the user the screen */
      }
      // One more frame so the app's first paint lands before the fade starts.
      requestAnimationFrame(fade);
      return;
    }
    requestAnimationFrame(waitForMount);
  };
  requestAnimationFrame(waitForMount);
}

// Every module main.tsx imports has loaded and run: from here on boot().catch and the React error
// screen report failures, and public/boot-probe.js (which reports a module that could not load or
// run before this point) stands down.
(window as Window & { __zkasMainStarted?: boolean }).__zkasMainStarted = true;

async function boot() {
  // Before anything can show text (the lock screen, a boot error): one small local chunk.
  await englishReady;
  // Not awaited: the native sink needs an IPC round trip, and boot must not wait on the
  // log. Events recorded before it answers are queued and written once it does.
  //
  // Guarded on BOTH paths, because `void` only discards the promise — it does not catch a
  // SYNCHRONOUS throw, and a throw here rejects boot(), which replaces the splash with the
  // "could not start" screen. The diagnostic log is an observer: it must never be able to
  // stop the wallet starting. Nothing downstream depends on it having installed.
  try {
    void installDiagnostics().catch(() => undefined);
  } catch {
    /* the log is optional; the wallet is not */
  }
  let locked = false;
  if (isDesktop()) {
    try {
      const v = await vaultStatus();
      // Only an ENCRYPTED seed file needs unlocking. A cleartext wallet is
      // already usable (the app nags to encrypt it from Settings rather than
      // locking anyone out of their money), and a watch-only wallet has no seed
      // here at all — demanding a passphrase for it would protect nothing while
      // making the app look broken.
      locked = v.state === "encrypted" && !v.unlocked;
      // Settings → "Set a passphrase" on a cleartext wallet asks for the setup
      // screen even though the wallet is perfectly usable as-is.
      if (sessionStorage.getItem("vault_setup") === "1") {
        sessionStorage.removeItem("vault_setup");
        locked = true;
      }
    } catch {
      locked = false; // never strand the user behind a broken probe
    }
  }
  // The daemon's port/token must be installed BEFORE the app mounts (api.ts reads
  // them at call time). Unlocking installs them too, so this is for the already-
  // unlocked / browser paths.
  // Retry once, and never swallow the reason. When this failed silently the SPA
  // mounted with no daemon address at all and every call fell back to a port the
  // engine may not even be on, surfacing as a raw transport error with nothing
  // to act on.
  if (!locked) {
    const desktopBoot = isDesktop() ? diagSpan("app", "desktop_bootstrap") : null;
    try {
      await initDesktop();
      desktopBoot?.end({ outcome: "ok" });
    } catch (first) {
      try {
        await initDesktop();
      } catch (second) {
        const reason = (second as Error)?.message || String(second) || String(first);
        desktopBoot?.end({ outcome: "failed" }, { lvl: "error" });
        console.error("desktop bootstrap failed:", reason);
        try { localStorage.setItem("desktop_boot_error", reason); } catch { /* best effort */ }
      }
    }
  }

  // On-device engine: if the user chose "Run on this phone", start it now and
  // point the app at its fresh loopback port BEFORE anything polls a server —
  // the whole point is that no viewing key ever leaves the device. The port is
  // new on each launch, so this must run every boot, not just first-run. Falls
  // back to whatever base was set if it cannot start, so the wallet is never
  // bricked by an engine hiccup.
  if (embeddedChosen()) {
    try {
      // BOUNDED. This await gates the entire UI: nothing renders until it settles,
      // and `Native.start` blocks until the engine binds its port — which a dead
      // SOCKS proxy (Tor on, Orbot gone) or a hanging gRPC dial can stall
      // indefinitely. The result was a splash animating forever with no text and no
      // controls, whose only remedy is force-stop, and whose next step for a normal
      // person is "Clear app data" — which deletes the seed, because the seed lives
      // in this WebView's localStorage. That is the one path here that loses money.
      //
      // Twenty seconds is far longer than binding a loopback port takes and far
      // shorter than a person's patience with a frozen app. Nothing is lost by
      // giving up: App.tsx starts the engine again on mount and adopts the port
      // whenever it does arrive, so this await is an optimisation, not the mechanism.
      //
      // The engine promise is held in a variable and given its own handler, because
      // `Promise.race` does NOT cancel the loser: when the timeout wins, `ensureEmbedded`
      // keeps running — which is deliberate, App.tsx adopts the port whenever it arrives —
      // and if it then REJECTS, that rejection has nobody listening. An unhandled rejection
      // is noise rather than a failure here, but it is noise in the one place this app has
      // no console: a user's phone at boot, where it lands in whatever crash reporting the
      // build has and looks like the engine failure it is not.
      //
      // Attaching `.catch` does not hide it from the race — that still awaits this very
      // promise and still sees the rejection inside 20s. It only marks the late case handled.
      const engineStart = diagSpan("engine", "start_at_boot");
      const engine = ensureEmbedded();
      void engine.then(() => engineStart.end({ outcome: "ok" }), (e) => engineStart.end({ outcome: "failed", err: (e as Error)?.name }, { lvl: "error" }));
      void engine.catch(() => undefined);
      const url = await Promise.race([
        engine,
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error("on-device engine did not bind a port within 20s")), 20_000),
        ),
      ]);
      setBase(url);
    } catch (e) {
      diagEvent("engine", "boot_wait_gave_up", { msg: (e as Error)?.message }, { lvl: "warn" });
      console.error("on-device engine did not start:", (e as Error)?.message ?? e);
    }
  }

  // A view-key link turns this browser into a read-only window on a wallet. Do
  // it before the first-run gate: the link IS the user's choice of service, and
  // asking them to pick one first would be asking a question they already
  // answered by opening the link.
  // A viewing key in the URL is HELD, not acted on: the user is asked first.
  // See `takePendingViewKey`. Nothing is contacted until they say yes.
  let pendingWatch: PendingWatch | null = null;
  try {
    pendingWatch = takePendingViewKey();
  } catch (e) {
    console.error("could not read the view key from the link:", (e as Error)?.message ?? e);
  }

  // First-run connection gate. It matters where the app bundle is LOCAL and its
  // first act would otherwise be to contact a server: native mobile (privacy-
  // first service chooser) and desktop (its existing node chooser). Plain web is
  // excluded — the host already served the page, so gating the walletd poll adds
  // friction without adding privacy.
  //
  // Fresh installs only. A device that has already used the wallet has a wallet,
  // a token or a cached status — it effectively chose its server long ago, so an
  // upgrade must not drop it onto a setup screen. Settle the choice silently so
  // the gate never reappears for them, and so no poll is deferred for a returning
  // user who already consented by using the app.
  //
  // Guarded: with site storage blocked (Safari "Block all cookies", Chrome "Don't
  // allow sites to save data") the localStorage accessor itself throws, and this
  // was the first unguarded read on the boot path — the splash then stayed up
  // forever. Treat a throw as no history; the boot().catch below explains.
  let hasWalletHistory = false;
  try {
    hasWalletHistory =
      listWallets().length > 0 || !!loadStatusCache() || !!readLocal("wallet_token");
    if (hasWalletHistory && needsNodeChoice()) markNodeChoiceMade();
  } catch {
    /* storage unavailable — a fresh-install boot, at best */
  }
  const askNode = needsNodeChoice() && (isDesktop() || isNative());
  // Existing users skip first-run, so announce the new connection/privacy/theme
  // features once via a "what's new" popup instead.
  const whatsNew = shouldShowWhatsNew(hasWalletHistory);

  // Dark unless the user chose Light or Match device: the stored choice is kept as made.
  applyStoredTheme();
  // Renderers that composite blur/backdrop-filter without the GPU get a lighter
  // skin: WebKitGTK (the Linux desktop app) is software-rendered on most setups,
  // and a low-core phone spends that budget better on scrolling. Everything stays
  // legible — only the decorative layers go.
  try {
    const ua = navigator.userAgent;
    const webkitGtk = /\bWebKitGTK\b/i.test(ua) || (/AppleWebKit/.test(ua) && !/Chrome|Safari\/\d|Edg/.test(ua));
    const weakDevice = (navigator.hardwareConcurrency ?? 8) <= 4 && /Android/i.test(ua);
    if (webkitGtk || weakDevice) document.body.classList.add("reduced-effects");
  } catch {
    /* never block boot on a UA probe */
  }

  // QR images are cached per address and were only ever swept when a wallet was
  // removed — addresses of long-gone wallets accumulated forever. Keep entries
  // for addresses this device still knows (registry + cached status); the rest
  // are regenerated on demand.
  try {
    const known = new Set(listWallets().map((w) => w.address).filter((a): a is string => !!a));
    const cached = loadStatusCache();
    if (cached?.address) known.add(cached.address);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith("qr_") && !known.has(k.slice(3))) localStorage.removeItem(k);
    }
  } catch {
    /* best-effort housekeeping — a cache miss is regenerated anyway */
  }

  // Ask the browser not to evict our storage. Safari deletes a site's
  // localStorage after 7 days without a visit — and for an on-device wallet
  // that storage holds the SEED. Best-effort; browsers may ignore it, which is
  // why the backup nag exists.
  try {
    void navigator.storage?.persist?.();
  } catch {
    /* older engines have no storage manager */
  }

  // On iOS the call above does nothing — WKWebView does not implement persistent
  // storage — and its own comment is right that the seed is what is at stake. So before
  // anything reads wallet state, put back whatever the system evicted, then make sure
  // the mirror holds what this device has. Restoring BEFORE the first read is the whole
  // point: a wallet list read from an emptied localStorage looks like a fresh install,
  // and the user is offered onboarding for a wallet that still holds coins.
  if (mirrorAvailable()) {
    try {
      const restored = await mirrorRestore();
      if (restored.length) {
        // Names redacted: each per-wallet key ends in the wallet TOKEN, which authenticates
        // every request to the hosted daemon. See redactKeyName.
        const kinds = [...new Set(restored.map(redactKeyName))].join(", ");
        console.warn(`[securestore] restored ${restored.length} evicted key(s) from the keychain:`, kinds);
      }
      installMirror();
      await mirrorBackfill();
    } catch {
      /* the app continues on localStorage alone, exactly as before */
    }
  }

  // Start the first status request NOW, in parallel with the wallet screen's chunk, instead of
  // after it has loaded and mounted (see prefetchStatus). Only where that first poll would run at
  // once anyway: a web page on a wallet service, nothing to ask first, nothing locked. Desktop,
  // the phone's own engine and browser mode start their own engines; a first-run chooser must
  // contact nothing; a locked app does not poll until it is opened.
  try {
    if (!isDesktop() && !isNative() && !embeddedChosen() && !browserModeChosen() && !askNode && !locked && !pendingWatch && !isLockEnabled()) {
      prefetchStatus();
    }
  } catch {
    /* the app's own first poll asks instead */
  }

  // The device language's catalogue is one small local chunk; the splash is still up.
  // English first, uncapped: it is the text of every screen and every language's fallback.
  await englishReady;
  await Promise.race([languageReady, new Promise((resolve) => setTimeout(resolve, 1500))]);
  syncTrayLabels();
  // Checkpoint on the way out, the browser engine's save, another tab's wallet switch and the
  // hosted keep-alive, whichever screen is shown (see lifecycle.ts).
  attachAppLifecycle();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ToastHost>
        <Boundary>
          <Root locked={locked} askNode={askNode} whatsNew={whatsNew} pendingWatch={pendingWatch} />
        </Boundary>
      </ToastHost>
    </StrictMode>,
  );
  revealApp();

  // Desktop: the WebView has no new-window handler, so an `<a target="_blank">`
  // opened nothing at all (Mining.tsx documented the symptom). Route those
  // clicks — and only those — to the system browser through the opener plugin
  // the shell registers (src-tauri: tauri-plugin-opener + `opener:default`).
  // Loaded on demand so the web/mobile bundles never pull the Tauri module in.
  if (isDesktop()) {
    document.addEventListener("click", (ev) => {
      if (ev.defaultPrevented || ev.button !== 0) return;
      const a = (ev.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement) || a.target !== "_blank") return;
      const href = a.href;
      if (!/^(https?|mailto):/i.test(href)) return;
      ev.preventDefault();
      void import("@tauri-apps/plugin-opener")
        .then(({ openUrl }) => openUrl(href))
        .catch((e) => console.error("could not open the link in the system browser:", (e as Error)?.message ?? e));
    });
  }

  const openLink = (url: string) => {
    const route = internalRouteFromLink(url);
    if (route) {
      location.hash = `#${route}`;
      return;
    }
    if (queuePaymentLink(url)) location.hash = "#/";
  };
  const webPayment = new URLSearchParams(location.search).get("payment");
  if (webPayment) {
    openLink(webPayment);
    history.replaceState(null, "", `${location.pathname}${location.hash}`);
  }
  if ((globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
    void import("@capacitor/app").then(async ({ App: CapacitorApp }) => {
      const launch = await CapacitorApp.getLaunchUrl();
      if (launch?.url) openLink(launch.url);
      await CapacitorApp.addListener("appUrlOpen", ({ url }) => openLink(url));
      // Hardware/gesture Back. @capacitor/app's default only walks WebView history
      // and does NOTHING at the root, so the app could never be left with Back and
      // state-only overlays (QR scanner, dialogs) could not be dismissed. An open
      // overlay claims the press by calling preventDefault() on "zkas:back";
      // otherwise Back walks the router history and, at the root, minimizes.
      await CapacitorApp.addListener("backButton", ({ canGoBack }) => {
        const claimed = !window.dispatchEvent(new CustomEvent("zkas:back", { cancelable: true }));
        if (claimed) return;
        if (canGoBack) history.back();
        else void CapacitorApp.minimizeApp();
      });
    }).catch(() => {});
  }
  // Installable web app with an OFFLINE UI shell. The service worker explicitly
  // excludes every wallet/chain API, so offline never means showing cached money.
  // Native bundles ship their assets with the application and already have a
  // native background worker. A browser service worker inside Capacitor can
  // retain an obsolete frontend after an app update, so only enable the PWA
  // cache in an actual web browser.
  // A chunk of an older deploy that is gone: reload once, whatever the service worker is doing.
  installStaleChunkRecovery({ reload: () => location.reload(), busy: sendInProgress });
  if (!isDesktop() && !isNative() && "serviceWorker" in navigator && location.protocol === "https:") {
    // Rescue a device pinned to a stale cache. When an UPDATED worker takes
    // control (its cache name now carries the new version, so it purged the old
    // one on activate), reload ONCE to drop any poisoned chunks the dead page
    // was holding — this is what unsticks the "__wbindgen_is_object requires a
    // callable" reports after a bad release. Guarded so a first-ever install
    // (no prior controller) never triggers a reload. Not on the spot: a reload then wiped a
    // half-typed PIN on the lock screen, so it waits for a moment that loses nothing
    // (lib/safereload.ts: nothing typed on screen, no send going out, and while the lock is
    // open in this page, until the page is hidden or a stale chunk fails to load).
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    trackTyping();
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController && !reloaded) {
        reloaded = true;
        reloadWhenSafe({ reload: () => location.reload(), busy: sendInProgress, lockOpen: () => isLockEnabled() && isUnlocked() });
      }
    });
    void navigator.serviceWorker.register("/sw.js").catch(() => {});
    // The wallet runs in this browser: have the worker serve the app cross-origin isolated,
    // so the engine loads its multi-threaded build (proofs ~3.7x faster). The first time,
    // reload once the worker has the choice, before the engine starts.
    const wantCoi = browserModeChosen();
    void syncCrossOriginIsolation(wantCoi).then((ok) => {
      if (ok && wantCoi && shouldReloadForIsolation()) location.reload();
    });
  }
}

// A rejected boot() used to leave the index.html splash animating forever with
// nothing to read — the same "white screen" the old-engine guard there exists
// to prevent. The usual cause is site storage being blocked, which makes the
// first localStorage access throw; say so in plain text, the way that guard does.
boot().catch((err: unknown) => {
  console.error("wallet boot failed:", err);
  const el = document.querySelector(".boot:not(.boot-done)");
  // Gone, or already handing over to a mounted app: React's own Boundary owns
  // the screen now, and painting an error over a working wallet would be worse.
  if (!el) return;
  const box = document.createElement("div");
  box.style.cssText = "max-width:420px;padding:24px;text-align:center;color:var(--boot-ink,#eefaf6);";
  const mark = document.createElement("div");
  mark.style.cssText = "font-size:24px;font-weight:700;margin-bottom:12px;";
  mark.textContent = "ZKas";
  const what = document.createElement("p");
  what.style.cssText = "color:var(--boot-body,#a6bab2);line-height:1.5;";
  what.textContent = i18n.t("bootGuard.couldNotStart", { host: location.hostname || i18n.t("bootGuard.thisSite") });
  const why = document.createElement("p");
  why.style.cssText = "color:#7a7a8c;line-height:1.5;font-size:12px;word-break:break-all;";
  why.textContent = String((err as Error)?.message ?? err);
  // The same technical details and Copy as the React error screen (exact error, stack, version,
  // platform), so a start failure on an engine we never tested arrives with where it happened.
  const report = crashReport(err instanceof Error ? err : new Error(String(err)), null, versionLine());
  const details = document.createElement("details");
  details.style.cssText = "text-align:start;margin-top:8px;";
  const summary = document.createElement("summary");
  summary.style.cssText = "color:var(--boot-body,#a6bab2);font-size:13px;cursor:pointer;";
  summary.textContent = i18n.t("daemonError.details");
  const pre = document.createElement("pre");
  pre.style.cssText = "white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto;font-size:11px;color:var(--boot-body,#a6bab2);";
  pre.textContent = report;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "btn ghost small";
  copy.textContent = i18n.t("serviceLogs.copy");
  copy.onclick = () => {
    void navigator.clipboard?.writeText(report).then(() => (copy.textContent = i18n.t("serviceLogs.copied"))).catch(() => undefined);
  };
  details.append(summary, pre, copy);
  box.append(mark, what, why, details);
  el.replaceChildren(box);
});
