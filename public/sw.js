/* ZKas app-shell service worker.
 *
 * Only static same-origin UI files are cached. Wallet daemon, chain, explorer,
 * pool and gateway requests are always network-only: replaying a cached balance
 * or invoice in a finance app would be worse than an honest offline error. */
// Cache name carries the build version (stamped by the vite plugin in
// vite.config.ts). A new release => a new cache name => `activate` DELETES the
// previous cache wholesale. Without this the cache was pinned at "…-v2" across
// releases, so a device that cached the broken 1.0.25 bundle kept being served
// its poisoned assets forever (the "__wbindgen_is_object requires a callable"
// reports on "latest version"). Never hardcode a fixed version here again.
const CACHE = "zkas-wallet-shell-__SW_BUILD_VERSION__";
// zkas-mark.png is the boot/loading mark. The inline splash in index.html
// carries its own copy as a data URI (nothing to fetch on first paint); this
// entry is for the React BootLoader, so a reopened wallet with no network still
// shows the brand instead of a broken image.
const SHELL = ["/", "/boot-probe.js", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-512-maskable.png", "/apple-touch-icon.png", "/zkas-mark.png"];
// The app's own code chunks (routes, the wallet screen, English), stamped in at build time by
// vite.config.ts. A screen opened for the first time while offline used to fail with "Importing
// a module script failed": only chunks already opened online were in the cache. Fetched in the
// background at install; one that fails is fetched on use as before. Translations and the big
// engine/signer payloads are left out (they are cached when used).
const PRECACHE = [] /*__SW_PRECACHE__*/;

// Cross-origin isolation for the wallet running in this browser. The engine's multi-threaded
// build (every core for the proof: measured 2.2 s vs 7-8.5 s single-threaded) needs
// SharedArrayBuffer, which a page only gets with COOP/COEP headers.
//
// The SERVER's headers come first. When the site sends COOP/COEP itself (wallet.zkas.info:
// COOP same-origin + COEP require-corp, which Safari and Firefox honour), every response passes
// through with them untouched: this worker never replaces or weakens them. It also remembers the
// last ones a page navigation carried, and stamps them on responses that lack them — this
// worker's cached copies, made before the server sent them — so a cache from before the header
// change cannot keep a visitor unisolated (and on the single-threaded engine) until the next
// release clears it.
//
// Only when the server sends none does the worker add its own, and only once the page has said
// the wallet runs here (a flag in its own cache, so it survives the worker being stopped): COEP
// "credentialless", which still loads cross-origin frames and images without cookies. Only
// Chromium has the iframe attribute that keeps the explorer embed working under it, so the page
// sets the flag only there; a browser that does not know the value ignores it and stays on the
// single-threaded build.
const FLAGS = "zkas-wallet-flags";
const COI_KEY = "/__coi";
const SERVER_COI_KEY = "/__server_coi";
const COEP = "Cross-Origin-Embedder-Policy";
const COOP = "Cross-Origin-Opener-Policy";

async function coiWanted() {
  try {
    return !!(await (await caches.open(FLAGS)).match(COI_KEY));
  } catch {
    return false;
  }
}

/** The COOP/COEP the server last sent on a page, or null when it sent none. */
async function serverCoi() {
  try {
    const r = await (await caches.open(FLAGS)).match(SERVER_COI_KEY);
    if (!r) return null;
    const v = await r.json();
    return v && typeof v.coep === "string" && v.coep ? v : null;
  } catch {
    return null;
  }
}

/** Remember what a page navigation's response from the NETWORK said (or that it said nothing). */
async function rememberServerCoi(response) {
  if (!response || !response.ok || response.type === "opaque" || response.type === "opaqueredirect" || response.type === "error") return;
  const coep = response.headers.get(COEP);
  const coop = response.headers.get(COOP);
  try {
    const c = await caches.open(FLAGS);
    if (coep) await c.put(SERVER_COI_KEY, new Response(JSON.stringify({ coep, coop: coop || "" }), { headers: { "content-type": "application/json" } }));
    else await c.delete(SERVER_COI_KEY);
  } catch {
    /* the next navigation tries again */
  }
}

function stamp(response, coep, coop) {
  if (!response || response.status === 0 || response.type === "opaque" || response.type === "opaqueredirect") return response;
  const headers = new Headers(response.headers);
  // Never over a value the response already carries: that is the server's.
  if (!headers.has(COEP) && coep) headers.set(COEP, coep);
  if (!headers.has(COOP) && coop) headers.set(COOP, coop);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function maybeCoi(response) {
  if (!response || response.headers.has(COEP)) return response; // the server's own: untouched
  const server = await serverCoi();
  if (server) return stamp(response, server.coep, server.coop);
  return (await coiWanted()) ? stamp(response, "credentialless", "same-origin") : response;
}

self.addEventListener("message", (event) => {
  const d = event.data;
  if (!d || d.type !== "coi") return;
  const port = event.ports && event.ports[0];
  event.waitUntil(
    caches
      .open(FLAGS)
      .then((c) => (d.on ? c.put(COI_KEY, new Response("1")) : c.delete(COI_KEY)))
      .then(
        () => port && port.postMessage({ ok: true }),
        () => port && port.postMessage({ ok: false }),
      ),
  );
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL).then(() => Promise.allSettled(PRECACHE.map((u) => cache.add(u)))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE && key !== FLAGS).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

function isPrivateApi(url) {
  return url.pathname.startsWith("/daemon") || url.pathname.startsWith("/chain") || url.pathname.startsWith("/api/") || url.hostname === "api.zkas.info" || url.hostname === "mining-pool.zkas.info";
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || isPrivateApi(url)) return;
  if (event.request.mode === "navigate") {
    // Network first: the page always comes with the server's current headers when it can.
    event.respondWith(fetch(event.request).then(async (response) => {
      // Only a page that loaded: a 502 during a deploy must not become the offline page.
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put("/", copy));
      }
      await rememberServerCoi(response);
      return maybeCoi(response);
    }).catch(() => caches.match("/").then(maybeCoi)));
    return;
  }
  if (!url.pathname.startsWith("/assets/") && !SHELL.includes(url.pathname)) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
    // Cloned NOW, before the response goes on to maybeCoi: stamping it reads its body, and a
    // clone taken later in caches.open().then() threw "body already used", so assets were
    // never cached and the installed app opened to an error offline.
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(event.request, copy));
    }
    return response;
  })).then(maybeCoi));
});

// A payment alert shown through this worker (toast.tsx notifyOs): a tap brings the wallet up.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.focus();
      return self.clients.openWindow ? self.clients.openWindow("./") : undefined;
    }),
  );
});
