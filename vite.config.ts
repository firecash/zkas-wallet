import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { versionDefines } from "./buildinfo";

// Stamp the app version into the copied service worker so every release gets a
// fresh cache name (see public/sw.js). publicDir files are copied verbatim, so
// the placeholder is replaced here after the bundle is written.
/// The code chunks the service worker fetches at install, so a screen first opened offline still
/// loads (public/sw.js PRECACHE): every .js/.css under dist/assets except the translations (one is
/// used, and it is cached on use) and payloads over 400 KB (engine and signer WASM, base64 or not).
const LOCALE_CHUNK = /^(ar|bn|de|es|fa|fr|hi|id|it|ja|ko|ms|nl|pl|pt-BR|ru|sw|th|tr|uk|ur|vi|zh-CN|zh-TW)-[\w-]+\.js$/;
function precacheList(): string[] {
  const dir = new URL("./dist/assets/", import.meta.url);
  try {
    return readdirSync(dir)
      .filter((n) => /\.(js|css)$/.test(n) && !LOCALE_CHUNK.test(n) && statSync(new URL(n, dir)).size <= 400_000)
      .sort()
      .map((n) => `/assets/${n}`);
  } catch {
    return [];
  }
}

function stampServiceWorker() {
  const version = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version as string;
  return {
    name: "stamp-sw-version",
    closeBundle() {
      const swPath = new URL("./dist/sw.js", import.meta.url);
      try {
        const src = readFileSync(swPath, "utf8");
        writeFileSync(swPath, src.replace(/__SW_BUILD_VERSION__/g, version).replace("[] /*__SW_PRECACHE__*/", JSON.stringify(precacheList())));
      } catch {
        /* no sw.js in this build target — nothing to stamp */
      }
    },
  };
}

// Vite emits the app stylesheet as a plain <link rel="stylesheet"> in <head>.
// That link is render-blocking: on a cold load nothing paints at all — not even
// the inline boot splash sitting right below it in the same document — until
// ~20 KB gz of CSS has crossed the network. Measured on the production build at
// 6x CPU on slow 4G, serving the identical page with that one link removed moves
// FCP from 656ms to 344ms on phone and 644ms to 456ms on desktop. It is the
// single largest remaining item in the cold-load budget.
//
// `media="print"` makes the browser fetch the file at normal priority WITHOUT
// blocking the first paint; `promoteAppCss()` in main.tsx flips it to all media.
//
// The usual form of this trick carries an inline `onload` handler so the promotion
// happens without JS. We cannot use it: wallet.zkas.info serves
// `script-src 'self' 'wasm-unsafe-eval' 'sha256-...'` with no `unsafe-inline`, so
// the browser refuses the attribute and logs a CSP violation on every single load.
// (The one inline script in index.html is allowed by that exact hash — which is
// also why its contents must not be edited without re-issuing the header.)
// The file is downloaded in parallel either way, so what the JS promotion costs
// is only the flip, not the fetch. This is deliberately not a dynamic import() from main.tsx: that would
// also unblock paint, but it would queue the CSS BEHIND the ~157 KB gz JS
// bundle, trading ~300ms of first paint for about a second of time-to-usable.
// Here the CSS still downloads in parallel with the JS.
//
// Nothing flashes unstyled, because the boot splash is inline-styled, covers the
// viewport, and main.tsx does not fade it until the sheet is actually applied.
// <noscript> keeps the page styled with JS off, and main.tsx re-promotes the
// link itself in case a future Content-Security-Policy blocks inline handlers.
function deferAppCss() {
  return {
    name: "defer-app-css",
    apply: "build" as const,
    transformIndexHtml(html: string) {
      return html.replace(
        /<link rel="stylesheet"([^>]*?)href="([^"]+)"([^>]*)>/g,
        (_m, pre: string, href: string, post: string) =>
          `<link rel="stylesheet" data-app-css${pre}href="${href}"${post} media="print">` +
          `<noscript><link rel="stylesheet"${pre}href="${href}"${post}></noscript>`,
      );
    },
  };
}

// The wallet screen (App) is a lazy chunk, so the browser only learned it existed after the
// entry bundle had downloaded and run: one more round trip, in series, before the welcome
// screen (measured on the live site, 5 Dec: App requested ~90 ms after the entry finished,
// over a link where a request costs ~0.4-0.6 s). A modulepreload hint lets it download in
// parallel with the entry. Only the App chunk and the chunks it imports statically; the
// route pages stay lazy.
function preloadAppChunk(): Plugin {
  return {
    name: "preload-app-chunk",
    apply: "build",
    enforce: "post",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) return html;
        const chunks = Object.values(bundle).flatMap((c) => (c.type === "chunk" ? [c] : []));
        // By the module it carries: the chunk has no facade (other chunks import from it too).
        const app = chunks.find((c) => Object.keys(c.modules).some((id) => /[\\/]src[\\/]App\.tsx$/.test(id)));
        if (!app) return html;
        const entry = chunks.find((c) => c.isEntry);
        const inEntry = new Set([entry?.fileName, ...(entry?.imports ?? [])]);
        const files = [app.fileName, ...(app.imports ?? [])].filter((f) => !inEntry.has(f));
        const links = files.map((f) => `<link rel="modulepreload" crossorigin href="./${f}">`).join("\n    ");
        return html.replace("</head>", `    ${links}\n  </head>`);
      },
    },
  };
}

// The release in index.html, for the start-failure screen of public/boot-probe.js: it runs before
// any bundle code (when a module cannot load, nothing else can say which build failed).
function stampHtmlVersion(): Plugin {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
  const built = new Date().toISOString().slice(0, 16).replace("T", " ");
  return {
    name: "stamp-html-version",
    transformIndexHtml(html: string) {
      return html.replace(/%ZKAS_VERSION%/g, `${pkg.version} (built ${built} UTC)`);
    },
  };
}

// Static SPA. It talks to the user's LOCAL firecash-walletd (default
// http://127.0.0.1:8501), so the keys never touch this page's origin.
export default defineConfig({
  plugins: [react(), stampHtmlVersion(), deferAppCss(), preloadAppChunk(), stampServiceWorker()],
  define: versionDefines(),
  base: "./",
  build: { outDir: "dist" },
  // The browser engine's thread pool (wasm-bindgen-rayon) starts nested MODULE workers;
  // the default "iife" worker format cannot bundle those.
  worker: { format: "es" },
});
