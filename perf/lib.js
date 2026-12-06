const { chromium } = require(process.env.PW || "playwright-core");
const fs = require("fs"), path = require("path"), cp = require("child_process"), https = require("https");
// Results, the browser profile and screenshots. Override with PERF_OUT.
const OUT = process.env.PERF_OUT || path.join(__dirname, "..", "perf-out"); fs.mkdirSync(OUT, { recursive: true });
const EXE = process.env.CHROME || undefined;
const PORT = +(process.env.PORT || 8443);
const ORIGIN = "https://wallet.zkas.info";
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const NET = { // Lighthouse/DevTools profiles
  slow4g: { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 },
  fast3g: { offline: false, latency: 562.5, downloadThroughput: 1.6e6 / 8 * 0.9, uploadThroughput: 750e3 / 8 * 0.9 },
  fast4g: { offline: false, latency: 40, downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8 },
  none: null,
};
function ctl(q) { return new Promise((res, rej) => https.get({ host: "127.0.0.1", port: PORT, path: "/__ctl?" + q, rejectUnauthorized: false, headers: { host: "wallet.zkas.info" } }, (r) => { let b = ""; r.on("data", (c) => b += c); r.on("end", () => res(JSON.parse(b))); }).on("error", rej)); }
function srvlog() { return new Promise((res, rej) => https.get({ host: "127.0.0.1", port: PORT, path: "/__log", rejectUnauthorized: false, headers: { host: "wallet.zkas.info" } }, (r) => { let b = ""; r.on("data", (c) => b += c); r.on("end", () => res(JSON.parse(b))); }).on("error", rej)); }
async function launch(opts = {}) {
  const base = opts.profile === undefined ? path.join(OUT, "profile-base") : opts.profile;
  const dir = opts.dir || fs.mkdtempSync(path.join(OUT, "tmp-prof-"));
  if (base && !opts.dir) { fs.rmSync(dir, { recursive: true, force: true }); cp.execSync(`cp -a ${base} ${dir}`); }
  const ctx = await chromium.launchPersistentContext(dir, {
    executablePath: EXE, headless: opts.headless !== false,
    args: [`--host-resolver-rules=MAP * 127.0.0.1:${PORT}`, "--ignore-certificate-errors", "--disable-background-networking", "--no-first-run", "--enable-precise-memory-info", ...(opts.args || [])],
    ignoreHTTPSErrors: true, viewport: { width: opts.w || 390, height: opts.h || 844 }, deviceScaleFactor: opts.dpr || 3, isMobile: true, hasTouch: true, userAgent: UA,
    locale: "en-US", colorScheme: "dark", reducedMotion: opts.reducedMotion || "no-preference", serviceWorkers: opts.sw === false || process.env.SW === "0" ? "block" : "allow",
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const errors = []; page.on("pageerror", (e) => errors.push(String(e).slice(0, 200))); page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 200)); });
  const throttle = async (cpu, net) => { await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu || 1 }); await cdp.send("Network.enable"); await cdp.send("Network.emulateNetworkConditions", NET[net || "none"] || { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); };
  const close = async () => { await ctx.close(); if (!opts.keep) fs.rmSync(dir, { recursive: true, force: true }); };
  return { ctx, page, cdp, dir, errors, throttle, close };
}
// In-page observers: long tasks, event timing, layout shifts, rAF frame gaps.
const OBS = () => {
  if (window.__perf) return; const P = window.__perf = { lt: [], ev: [], cls: [], frames: [], paints: [], rec: false };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true }); } catch (e) {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.ev.push({ n: e.name, s: Math.round(e.startTime), d: Math.round(e.duration), ps: Math.round(e.processingStart - e.startTime), pe: Math.round(e.processingEnd - e.processingStart), id: e.interactionId }); }).observe({ type: "event", durationThreshold: 16, buffered: true }); } catch (e) {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) P.cls.push({ t: Math.round(e.startTime), v: +e.value.toFixed(4), src: (e.sources || []).slice(0, 3).map((s) => { const n = s.node; return n && n.nodeType === 1 ? n.tagName + "." + String(n.className).split(" ")[0] : n ? "#text:" + (n.parentElement ? n.parentElement.className : "") : "?"; }) }); }).observe({ type: "layout-shift", buffered: true }); } catch (e) {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.paints.push([e.name || e.entryType, Math.round(e.startTime)]); }).observe({ type: "paint", buffered: true }); } catch (e) {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.paints.push(["lcp", Math.round(e.startTime), e.element ? e.element.tagName + "." + String(e.element.className).split(" ")[0] : ""]); }).observe({ type: "largest-contentful-paint", buffered: true }); } catch (e) {}
  let last = 0; const loop = (t) => { if (P.rec) { if (last) P.frames.push(+(t - last).toFixed(1)); last = t; } else last = 0; requestAnimationFrame(loop); }; requestAnimationFrame(loop);
};
// Measure one interaction: act() performs it; returns latency to next paint from event timing + long tasks + frame gaps in a window.
async function measure(page, name, act, settle = 900) {
  await page.evaluate(() => { const P = window.__perf; P.lt.length = 0; P.ev.length = 0; P.cls.length = 0; P.frames.length = 0; P.rec = true; P.t0 = performance.now(); });
  await act();
  await page.waitForTimeout(settle);
  const r = await page.evaluate(() => { const P = window.__perf; P.rec = false; return { lt: P.lt.slice(), ev: P.ev.slice(), cls: P.cls.slice(), frames: P.frames.slice(), dur: performance.now() - P.t0 }; });
  const evs = r.ev.filter((e) => e.id || /pointer|click|key|input|touch|mouse/.test(e.n));
  const inp = evs.reduce((m, e) => Math.max(m, e.d), 0);
  const worst = evs.sort((a, b) => b.d - a.d)[0];
  const dropped = r.frames.reduce((s, f) => s + Math.max(0, Math.round(f / 16.7) - 1), 0);
  const out = { name, inp, proc: worst ? worst.pe : 0, delay: worst ? worst.ps : 0, ltTotal: r.lt.reduce((s, x) => s + x[1], 0), ltMax: r.lt.reduce((m, x) => Math.max(m, x[1]), 0), ltN: r.lt.length, maxFrame: Math.round(Math.max(0, ...r.frames)), dropped, frames: r.frames.length, cls: +r.cls.reduce((s, x) => s + x.v, 0).toFixed(4), clsSrc: r.cls.flatMap((c) => c.src).slice(0, 4) };
  return out;
}
module.exports = { OUT, launch, ctl, srvlog, OBS, measure, NET, ORIGIN, EXE, UA };
