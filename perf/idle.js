// Idle cost: main-thread CPU %, timers, requests, storage writes, over DUR s on a screen. CPU=4.
const { OUT, launch, ctl, srvlog, OBS, ORIGIN } = require("./lib"); const fs = require("fs");
const CPU = +(process.env.CPU || 4), DUR = +(process.env.DUR || 60), tag = process.argv[2] || "base";
const INST = () => { const C = window.__io = { ls: {}, lsBytes: 0, idb: 0, timers: 0, raf: 0, fetch: 0, msg: 0 };
  const si = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { const kk = String(k).replace(/[0-9a-f]{16,}|zkas:[a-z0-9]+/g, "*").slice(0, 40); C.ls[kk] = (C.ls[kk] || 0) + 1; C.lsBytes += String(v).length; return si.apply(this, arguments); };
  const sI = window.setInterval; window.setInterval = function (f, t) { return sI.call(window, function () { C.timers++; return f.apply(this, arguments); }, t); };
  const sT = window.setTimeout; window.setTimeout = function (f, t) { return sT.call(window, function () { C.timers++; return typeof f === "function" ? f.apply(this, arguments) : undefined; }, t); };
  const rA = window.requestAnimationFrame; window.requestAnimationFrame = function (f) { return rA.call(window, function () { C.raf++; return f.apply(this, arguments); }); };
  try { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { C.idb++; return put.apply(this, arguments); }; } catch (e) {} };
(async () => {
  const out = [];
  for (const [name, mode, hash, prep] of [["home, synced", "ok", "/", null], ["home, syncing (status changes every poll)", "sync", "/", null], ["Settings", "ok", "/settings", null], ["Explore (live frame)", "ok", "/explore", null], ["Explore, scrolled past the live frame", "ok", "/explore", "scroll"], ["Services", "ok", "/services", null], ["Vote (30 polls)", "ok", "/vote", "polls=30"], ["home, synced, Send sheet open", "ok", "/", "send"]]) {
    if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) continue;
    await ctl(`has=true&mode=${mode}&rows=50&polls=0`); if (prep && prep !== "send" && prep !== "scroll") await ctl(prep);
    const L = await launch(); const { page: p, cdp } = L; await p.addInitScript(INST); await cdp.send("Performance.enable");
    await p.goto(ORIGIN + "/#" + hash, { waitUntil: "load" }); await p.waitForTimeout(6000);
    if (prep === "scroll") { await p.evaluate(() => scrollTo(0, 5000)); await p.waitForTimeout(1500); }
    if (prep === "send") { await p.locator(".qa-send").tap(); await p.waitForTimeout(1000); }
    await L.throttle(CPU, "none"); await p.waitForTimeout(3000);
    const pm = async () => { const m = (await cdp.send("Performance.getMetrics")).metrics; const g = (n) => m.find((x) => x.name === n).value; return { task: g("TaskDuration"), script: g("ScriptDuration"), layout: g("LayoutDuration"), style: g("RecalcStyleDuration"), ts: g("Timestamp"), lc: g("LayoutCount"), sc: g("RecalcStyleCount") }; };
    await srvlog(); const io0 = await p.evaluate(() => JSON.parse(JSON.stringify(window.__io))); const a = await pm();
    await p.waitForTimeout(DUR * 1000);
    const b = await pm(); const io1 = await p.evaluate(() => JSON.parse(JSON.stringify(window.__io))); const reqs = await srvlog();
    const wall = b.ts - a.ts; const ls = {}; for (const k in io1.ls) { const d = io1.ls[k] - (io0.ls[k] || 0); if (d) ls[k] = d; }
    const rq = {}; for (const r of reqs) { const k = r[2].replace(/[0-9a-f]{20,}/g, "*"); rq[k] = (rq[k] || 0) + 1; }
    const o = { name, cpu: CPU, cpuPct: +((b.task - a.task) / wall * 100).toFixed(1), scriptPct: +((b.script - a.script) / wall * 100).toFixed(1), stylePct: +((b.style - a.style) / wall * 100).toFixed(2), layoutPct: +((b.layout - a.layout) / wall * 100).toFixed(2), layoutsPerMin: Math.round((b.lc - a.lc) / wall * 60), styleRecalcsPerMin: Math.round((b.sc - a.sc) / wall * 60), timersPerMin: Math.round((io1.timers - io0.timers) / wall * 60), rafPerMin: Math.round((io1.raf - io0.raf) / wall * 60), lsWritesPerMin: Math.round(Object.values(ls).reduce((s, x) => s + x, 0) / wall * 60), lsKBPerMin: Math.round((io1.lsBytes - io0.lsBytes) / 1024 / wall * 60), ls, reqPerMin: Math.round(reqs.length / wall * 60), rq };
    out.push(o); console.log(JSON.stringify(o)); await L.close();
  }
  await ctl("polls=0&mode=ok");
  fs.writeFileSync(`${OUT}/idle-${tag}-cpu${CPU}.json`, JSON.stringify(out, null, 1));
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
