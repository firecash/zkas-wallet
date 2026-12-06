// Memory: IDLE_MIN minutes idle at home, then CYCLES navigation cycles. Samples after forced GC.
const { OUT, launch, ctl, ORIGIN } = require("./lib"); const fs = require("fs");
const IDLE = +(process.env.IDLE_MIN || 10), CYC = +(process.env.CYCLES || 30), tag = process.argv[2] || "base";
(async () => { await ctl("has=true&mode=ok&rows=50&polls=0"); const L = await launch(); const { page: p, cdp } = L; await cdp.send("Performance.enable"); await cdp.send("HeapProfiler.enable");
  await p.goto(ORIGIN + "/", { waitUntil: "load" }); await p.waitForSelector(".qa-send"); await p.waitForTimeout(5000); const out = [];
  const sample = async (label) => { await cdp.send("HeapProfiler.collectGarbage"); await p.waitForTimeout(300); await cdp.send("HeapProfiler.collectGarbage"); const m = (await cdp.send("Performance.getMetrics")).metrics; const g = (n) => m.find((x) => x.name === n).value; const o = { label, heapMB: +(g("JSHeapUsedSize") / 1048576).toFixed(2), nodes: g("Nodes"), listeners: g("JSEventListeners"), docs: g("Documents"), frames: g("Frames") }; out.push(o); console.log(JSON.stringify(o)); };
  await sample("start"); for (let i = 1; i <= IDLE; i++) { await p.waitForTimeout(60000); await sample("idle " + i + " min"); }
  const T = async (sel, w = 500) => { await p.locator(sel).first().tap({ timeout: 8000 }).catch((e) => console.log("miss", sel)); await p.waitForTimeout(w); };
  for (let c = 1; c <= CYC; c++) { await T('[data-diag="nav-explore"]', 1500); await T('[data-diag="nav-services"]', 600); await T('[data-diag="nav-settings"]', 600); await T('[data-diag="nav-wallet"]', 800);
    await T(".qa-send", 600); await T(".action-sheet-close", 400); await T(".qa-receive", 600); await T(".action-sheet-close", 400); await T(".txrow", 600); await p.keyboard.press("Escape"); await p.waitForTimeout(400); await T(".balance-eye", 200); await T(".balance-eye", 200);
    if (c % 5 === 0) await sample("after " + c + " nav cycles"); }
  await p.waitForTimeout(5000); await sample("settled");
  fs.writeFileSync(`${OUT}/memory-${tag}.json`, JSON.stringify(out, null, 1)); await L.close(); })().catch((e) => { console.error("FATAL", e); process.exit(1); });
