// Startup: first visit (welcome), returning cold cache, returning warm. CPU x NET matrix.
const { OUT, launch, ctl, OBS, ORIGIN } = require("./lib"); const { traceStart, traceStop, summarize } = require("./trace"); const fs = require("fs");
const MARK = () => { const M = window.__marks = {}; const t0 = performance.now(); const tick = () => { const now = Math.round(performance.now());
  if (!M.root && document.querySelector("#root > *")) M.root = now;
  if (!M.welcome && /Create a wallet|Create a new wallet|Create new wallet/i.test(document.body ? document.body.innerText : "")) M.welcome = now;
  if (!M.home && document.querySelector(".qa-send")) M.home = now;
  if (!M.balance && document.body && /125,000/.test(document.body.innerText)) M.balance = now;
  if (!M.fiat && document.body && /\$254/.test(document.body.innerText)) M.fiat = now;
  if (!M.history && document.body && /Invoice 200/.test(document.body.innerText)) M.history = now;
  if (!M.splashGone && document.body && (M.root) && !document.querySelector(".boot")) M.splashGone = now;
  if (!M.css) { const l = document.querySelector("link[data-app-css]"); if (l && l.media !== "print") M.css = now; }
  if (performance.now() - t0 < 120000) requestAnimationFrame(tick); }; requestAnimationFrame(tick); };
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
async function run(scn, cpu, net, wantTrace) {
  await ctl("has=" + (scn === "first" ? "false" : "true") + "&mode=ok&rows=7");
  const L = await launch({ profile: scn === "first" ? null : undefined }); const { page, cdp } = L;
  if (scn === "cold") { await cdp.send("Network.enable"); await cdp.send("Network.clearBrowserCache"); await cdp.send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "cache_storage,service_workers" }); }
  if (scn === "warm") { await page.goto(ORIGIN + "/", { waitUntil: "load" }); await page.waitForTimeout(6000); await page.goto("about:blank"); }
  await page.addInitScript(OBS); await page.addInitScript(MARK);
  const net2 = { reqs: 0, bytes: 0, byType: {}, list: [] }; const rq = new Map();
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (e) => rq.set(e.requestId, { url: e.request.url, type: e.type, t: e.timestamp }));
  cdp.on("Network.responseReceived", (e) => { const r = rq.get(e.requestId); if (r) { r.sw = e.response.fromServiceWorker; r.cache = e.response.fromDiskCache || e.response.fromPrefetchCache; r.status = e.response.status; } });
  cdp.on("Network.loadingFinished", (e) => { const r = rq.get(e.requestId); if (!r) return; r.bytes = e.encodedDataLength; r.end = e.timestamp; net2.reqs++; net2.bytes += e.encodedDataLength; net2.byType[r.type] = (net2.byType[r.type] || 0) + e.encodedDataLength; });
  await L.throttle(cpu, net);
  if (wantTrace) await traceStart(cdp);
  const t0 = Date.now();
  await page.goto(ORIGIN + "/", { waitUntil: "commit" });
  const key = scn === "first" ? "welcome" : "history";
  await page.waitForFunction((k) => window.__marks && window.__marks[k] && window.__marks.splashGone, key, { timeout: 110000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const m = await page.evaluate(() => ({ marks: window.__marks, paints: window.__perf.paints, lt: window.__perf.lt, cls: window.__perf.cls, nav: (() => { const n = performance.getEntriesByType("navigation")[0]; return { ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) }; })() }));
  let tr = null; if (wantTrace) { const ev = await traceStop(cdp); tr = summarize(ev); fs.writeFileSync(`${OUT}/trace-start-${scn}-${cpu}-${net}.json`, JSON.stringify(ev)); }
  const fcp = (m.paints.find((p) => p[0] === "first-contentful-paint") || [])[1]; const lcp = m.paints.filter((p) => p[0] === "lcp").pop();
  const usable = m.marks[key]; const lt = m.lt.filter((x) => x[0] < (usable || 1e9) + 500);
  const tbt = lt.reduce((s, x) => s + Math.max(0, x[1] - 50), 0);
  const reqs = [...rq.values()].filter((r) => r.bytes != null).map((r) => ({ u: r.url.replace(ORIGIN, "").slice(0, 70), type: r.type, kb: +(r.bytes / 1024).toFixed(1), cache: r.cache ? 1 : 0, sw: r.sw ? 1 : 0 }));
  await L.close();
  return { scn, cpu, net, fcp, lcp: lcp && lcp[1], lcpEl: lcp && lcp[2], root: m.marks.root, css: m.marks.css, splashGone: m.marks.splashGone, welcome: m.marks.welcome, home: m.marks.home, balance: m.marks.balance, fiat: m.marks.fiat, history: m.marks.history, tbt, ltMax: Math.max(0, ...lt.map((x) => x[1])), cls: +m.cls.reduce((s, x) => s + x.v, 0).toFixed(4), clsSrc: m.cls.map((c) => c.t + ":" + c.v + ":" + c.src.join("/")).slice(0, 8), kb: Math.round(net2.bytes / 1024), reqs: net2.reqs, byType: Object.fromEntries(Object.entries(net2.byType).map(([k, v]) => [k, Math.round(v / 1024)])), trace: tr, reqList: reqs, errors: L.errors.slice(0, 5) };
}
(async () => {
  const tag = process.argv[2] || "base"; const N = +(process.env.N || 3); const out = [];
  const matrix = (process.env.MATRIX || "first:4:slow4g,first:6:fast3g,first:4:none,cold:4:slow4g,warm:4:slow4g,warm:6:fast3g,warm:4:none,warm:1:none").split(",").map((x) => x.split(":"));
  for (const [scn, cpu, net] of matrix) { const rs = []; for (let i = 0; i < N; i++) rs.push(await run(scn, +cpu, net, i === 0 && process.env.TRACE));
    const agg = { scn, cpu: +cpu, net }; for (const k of ["fcp", "lcp", "root", "css", "splashGone", "welcome", "home", "balance", "fiat", "history", "tbt", "ltMax", "cls", "kb", "reqs"]) agg[k] = med(rs.map((r) => r[k]));
    agg.byType = rs[0].byType; agg.trace = rs[0].trace; agg.clsSrc = rs[0].clsSrc; agg.errors = rs[0].errors; agg.reqList = rs[0].reqList; out.push(agg);
    const { reqList, ...show } = agg; console.log(JSON.stringify(show)); }
  fs.writeFileSync(`${OUT}/startup-${tag}.json`, JSON.stringify(out, null, 1));
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
