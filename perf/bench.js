// B4 interaction bench (Chromium, CDP CPU throttle). Built on the A3 harness (lib.js).
// Usage: PORT=8443 CPU=4 ROWS=50 SEC=home,history,review,explore,qr node bench.js <tag>
const { OUT, launch, ctl, OBS, ORIGIN } = require("./lib"); const fs = require("fs");
const CPU = +(process.env.CPU || 4), ROWS = +(process.env.ROWS || 50), tag = process.argv[2] || "base";
const SEC = (process.env.SEC || "home,history,review,explore,qr").split(",");
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
(async () => {
  await ctl(`has=true&mode=ok&rows=${ROWS}&polls=0`);
  const L = await launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }); const { page: p, cdp } = L;
  await L.ctx.grantPermissions(["clipboard-read", "clipboard-write", "camera"], { origin: ORIGIN }).catch(() => {});
  await p.addInitScript(OBS); await cdp.send("Performance.enable");
  await p.goto(ORIGIN + "/", { waitUntil: "load" }); await p.waitForSelector(".qa-send", { timeout: 30000 }); await p.waitForTimeout(4000);
  await L.throttle(CPU, "none");
  const res = [];
  const pm = async () => { const m = (await cdp.send("Performance.getMetrics")).metrics; const g = (n) => m.find((x) => x.name === n).value; return { task: g("TaskDuration"), nodes: g("Nodes"), heap: g("JSHeapUsedSize") }; };
  async function one(name, act, settle = 900) {
    await p.evaluate(() => { const P = window.__perf; P.lt.length = 0; P.ev.length = 0; P.cls.length = 0; P.frames.length = 0; P.rec = true; });
    const a = await pm(); const t0 = Date.now(); await act(); const actMs = Date.now() - t0; await p.waitForTimeout(settle); const b = await pm();
    const dom = await p.evaluate(() => document.querySelectorAll("*").length);
    const r = await p.evaluate(() => { const P = window.__perf; P.rec = false; return { lt: P.lt.slice(), ev: P.ev.slice(), cls: P.cls.slice(), frames: P.frames.slice() }; });
    const byId = new Map(); for (const e of r.ev) { if (!/pointer|click|key|input|touch|mouse|change/.test(e.n)) continue; const k = e.id || e.n + e.s; const o = byId.get(k) || { d: 0 }; if (e.d > o.d) o.d = e.d; byId.set(k, o); }
    const ints = [...byId.values()].map((o) => o.d);
    return { name, inp: Math.max(0, ...ints), ltMax: Math.max(0, ...r.lt.map((x) => x[1])), ltTotal: r.lt.reduce((s, x) => s + x[1], 0), dropped: r.frames.reduce((s, f) => s + Math.max(0, Math.round(f / 16.7) - 1), 0), cls: +r.cls.reduce((s, x) => s + x.v, 0).toFixed(4), task: Math.round((b.task - a.task) * 1000), nodes: b.nodes, dom, actMs };
  }
  async function rep(name, n, act, undo, settle) {
    const rs = [];
    for (let i = 0; i < n; i++) { try { rs.push(await one(name, act, settle)); } catch (e) { console.log("FAIL", name, String(e).slice(0, 160)); break; } if (undo) { try { await undo(); } catch (e) { console.log("UNDOFAIL", name, String(e).slice(0, 100)); } await p.waitForTimeout(500); } }
    if (!rs.length) return; const o = { name, n: rs.length, first: rs[0].inp }; for (const k of ["inp", "ltMax", "ltTotal", "dropped", "cls", "task", "nodes", "dom", "actMs"]) o[k] = med(rs.map((r) => r[k]));
    res.push(o); console.log([o.name.padEnd(44), "inp", o.inp, "first", o.first, "ltMax", o.ltMax, "ltTot", o.ltTotal, "drop", o.dropped, "task", o.task, "cls", o.cls, "dom", o.dom, "act", o.actMs].join(" "));
  }
  const tap = (sel) => () => (typeof sel === "string" ? p.locator(sel).first() : sel).tap({ timeout: 8000 });
  const esc = async () => { await p.keyboard.press("Escape"); };
  const scroll = (dist) => async () => { await cdp.send("Input.synthesizeScrollGesture", { x: 195, y: 500, yDistance: -dist, speed: 2400, gestureSourceType: "touch" }); };
  const toHistory = async () => { await p.evaluate(() => document.querySelector(".history-heading")?.scrollIntoView()); await p.waitForTimeout(500); };

  if (SEC.includes("home")) {
    await rep("hide-balance toggle", 4, tap(".balance-eye"));
    await toHistory();
    await rep("open transaction", 3, tap(".txrow"), esc);
    await p.locator(".txrow").first().tap(); await p.waitForTimeout(800);
    await rep("close transaction", 1, esc);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(400);
  }
  if (SEC.includes("review")) {
    await p.locator(".qa-send").tap(); await p.waitForTimeout(900);
    await p.locator(".action-sheet input.mono").first().fill("zkas:p8kpjunj8r2wdeg6hc29v7duy89gz9zz44u08m9v2qhqqhucl0g9a0cfgc88eedf8n89fdquhl37njx");
    await p.locator(".action-sheet input.send-amount").tap(); await p.keyboard.type("12.5", { delay: 120 }); await p.waitForTimeout(700);
    await rep("Send: Review (first of session)", 1, tap(p.getByRole("button", { name: "Review", exact: true })), null, 2500);
    await p.screenshot({ path: `${OUT}/b-${tag}-review.png` });
    await esc(); await p.waitForTimeout(700);
    if (await p.getByRole("button", { name: "Review", exact: true }).count()) {
      await rep("Send: Review (again)", 1, tap(p.getByRole("button", { name: "Review", exact: true })), null, 2000);
    }
    await p.locator(".action-sheet-close").first().tap().catch(() => {}); await p.waitForTimeout(600);
    if (await p.locator(".action-sheet").count()) { await esc(); await p.waitForTimeout(500); }
    if (await p.locator(".action-sheet").count()) { await p.locator(".action-sheet-close").first().tap().catch(() => {}); await p.waitForTimeout(500); }
  }
  if (SEC.includes("history")) {
    await toHistory();
    await rep("History: fling scroll 4000px", 1, scroll(4000), null, 500);
    await toHistory();
    const sa = p.getByText(/Show all/).first();
    if (ROWS > 50 && (await sa.count())) {
      await sa.scrollIntoViewIfNeeded().catch(() => {});
      await rep(`History(${ROWS}): Show all`, 1, tap(sa), null, ROWS > 1000 ? 15000 : 4000);
      console.log("rows in DOM", await p.locator(".txrow").count());
      await toHistory();
      await rep(`History(${ROWS}): fling scroll 12000px`, 1, scroll(12000), null, 1200);
      console.log("rows in DOM after scroll", await p.locator(".txrow").count());
      await toHistory();
      await rep(`History(${ROWS}): open transaction`, 2, tap(".txrow"), esc, 2000);
      await rep(`History(${ROWS}): hide-balance toggle`, 2, async () => { await p.evaluate(() => document.querySelector(".balance-eye").scrollIntoView({ block: "center" })); await p.locator(".balance-eye").tap(); }, null, ROWS > 1000 ? 6000 : 2000);
      await toHistory();
      await p.locator(".history-search-open").tap().catch(() => {}); await p.waitForTimeout(500);
      await rep(`History(${ROWS}): search, 7 keys`, 1, async () => { await p.locator(".history-search input").tap(); await p.keyboard.type("invoice", { delay: 140 }); }, null, ROWS > 1000 ? 6000 : 2500);
      await p.locator(".history-search input").fill(""); await p.waitForTimeout(1500);
      await p.locator(".history-search-close").tap().catch(() => {}); await p.waitForTimeout(500);
      await rep(`History(${ROWS}): filter Sent`, 1, async () => { await p.locator(".history-filter-open").tap(); await p.waitForTimeout(400); await p.locator(".filter-opt").nth(2).tap(); }, async () => { await p.locator(".history-filter-open").tap(); await p.waitForTimeout(400); await p.locator(".filter-opt").nth(0).tap(); }, ROWS > 1000 ? 6000 : 2000);
      await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(600);
    }
  }
  if (SEC.includes("explore")) {
    await rep("tab → Explore", 1, tap('[data-diag="nav-explore"]'), null, 2500);
    await rep("Explore: idle 3 s (live frame)", 1, async () => {}, null, 3000);
    await rep("tab → Wallet (from Explore)", 1, tap('[data-diag="nav-wallet"]'), null, 1500);
    for (let i = 0; i < 2; i++) {
      await p.locator('[data-diag="nav-explore"]').tap(); await p.waitForTimeout(2500);
      await rep("tab → Wallet (from Explore, again)", 1, tap('[data-diag="nav-wallet"]'), null, 1500);
    }
  }
  if (SEC.includes("qr")) {
    await p.locator(".qa-send").tap(); await p.waitForTimeout(800);
    await rep("Send: open QR scanner", 1, tap(p.getByRole("button", { name: "Scan QR" })), null, 2500);
    const busy0 = await pm(); const w0 = Date.now();
    await rep("QR scanner running 5 s", 1, async () => {}, null, 5000);
    const busy1 = await pm(); const busyPct = +(((busy1.task - busy0.task) * 1000) / (Date.now() - w0) * 100).toFixed(1);
    console.log("QR busy %", busyPct); res.push({ name: "QR scanner running: main thread busy %", busyPct });
    await p.screenshot({ path: `${OUT}/b-${tag}-scan.png` });
    await esc(); await p.waitForTimeout(600);
    const live = await p.evaluate(() => [...document.querySelectorAll("video")].filter((v) => v.srcObject).length);
    console.log("videos with a stream after close", live);
  }
  console.log("ERRORS", JSON.stringify(L.errors.slice(0, 8)));
  fs.writeFileSync(`${OUT}/bench-${tag}-cpu${CPU}-rows${ROWS}-${SEC.join("+")}.json`, JSON.stringify(res, null, 1));
  await L.close();
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
