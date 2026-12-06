// The A3 speed budget (wallet-ux-final/A3-speed.md §9), checked against the harness results in
// PERF_OUT (default ../perf-out). Exits 1 when any measured line is over. Lines with no result
// file are listed as "not measured", never as passing.
//   node perf/budget.mjs <tag> [dist]     e.g. node perf/budget.mjs b4 dist
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.PERF_OUT || join(here, "..", "perf-out");
const tag = process.argv[2] || "b4";
const dist = process.argv[3];
const rows = [];
const line = (metric, budget, value, over) => rows.push({ metric, budget, value: value ?? "not measured", status: value == null ? "n/a" : over ? "OVER" : "ok" });
const json = (f) => (existsSync(join(OUT, f)) ? JSON.parse(readFileSync(join(OUT, f), "utf8")) : null);
const files = existsSync(OUT) ? readdirSync(OUT) : [];

for (const cpu of [4, 6]) {
  const limit = cpu === 4 ? 100 : 150;
  const bench = files.filter((f) => f.startsWith(`bench-${tag}-cpu${cpu}-`) && f.endsWith(".json")).flatMap((f) => json(f));
  const taps = bench.filter((r) => r && r.inp !== undefined && !/idle|running|scroll/i.test(r.name));
  if (!taps.length) { line(`INP, every interaction, ${cpu}x`, `${limit} ms`, null); continue; }
  const worst = taps.reduce((m, r) => (r.inp > m.inp ? r : m));
  line(`INP, every interaction, ${cpu}x (worst: ${worst.name})`, `${limit} ms`, worst.inp, worst.inp > limit);
  if (cpu === 4) {
    const lt = taps.reduce((m, r) => (r.ltMax > m.ltMax ? r : m));
    line(`Longest task after any tap, 4x (worst: ${lt.name})`, "100 ms", lt.ltMax, lt.ltMax > 100);
    const all = bench.find((r) => /History\(5000\): Show all/.test(r.name));
    line("Show all, 5,000 rows, 4x: main-thread work", "1,000 ms", all?.task, all && all.task > 1000);
    line("Show all, 5,000 rows: DOM nodes", "3,000", all?.dom, all && all.dom > 3000);
    const qr = bench.find((r) => r.busyPct !== undefined);
    line("QR scanner running, main thread busy, 4x", "25 %", qr?.busyPct, qr && qr.busyPct > 25);
  }
}
const idle = json(`idle-${tag}-cpu4.json`);
const home = idle?.find((r) => /^home, synced$/.test(r.name));
line("Main thread busy, home up to date, 4x", "1 %", home?.cpuPct, home && home.cpuPct > 1);
const still = idle?.filter((r) => !/syncing/.test(r.name)) ?? [];
const worstIdle = still.length ? still.reduce((m, r) => (r.cpuPct > m.cpuPct ? r : m)) : null;
line(`Main thread busy, any screen not animating for the user, 4x${worstIdle ? ` (worst: ${worstIdle.name})` : ""}`, "5 %", worstIdle?.cpuPct, worstIdle && worstIdle.cpuPct > 5);
const writes = still.length ? Math.max(...still.map((r) => r.lsWritesPerMin)) : null;
line("localStorage writes a minute, idle", "5", writes, writes !== null && writes > 5);
const st = json(`startup-${tag}.json`);
const warm = st?.find((r) => r.scn === "warm" && r.cpu === 4 && r.net === "none");
line("Warm start to home, 4x, no network limit", "900 ms", warm?.home, warm && warm.home > 900);
line("Blocking time during a warm start, 4x", "250 ms", warm?.tbt, warm && warm.tbt > 250);
const first = st?.find((r) => r.scn === "first" && r.cpu === 4 && r.net === "slow4g");
line("First visit to welcome, 4x Slow 4G", "3,000 ms", first?.welcome, first && first.welcome > 3000);
const cls = st ? Math.max(...st.map((r) => r.cls ?? 0)) : null;
line("Startup layout shift", "0.01", cls, cls !== null && cls > 0.01);
const mem = json(`memory-${tag}.json`);
const c5 = mem?.find((r) => r.label === "after 5 nav cycles");
const last = mem?.filter((r) => /nav cycles/.test(r.label)).pop();
const grow = c5 && last ? +(last.heapMB - c5.heapMB).toFixed(2) : null;
line("Heap growth, cycle 5 to the last cycle", "2 MB", grow, grow !== null && grow > 2);
if (dist) {
  const assets = join(dist, "assets");
  const gz = (re) => { const f = readdirSync(assets).filter((n) => re.test(n)).map((n) => gzipSync(readFileSync(join(assets, n))).length).sort((a, b) => b - a)[0]; return f ? Math.round(f / 1024) : null; };
  const entry = gz(/^index-.*\.js$/);
  line("Entry chunk, gzip (KB)", "190", entry, entry > 190);
  const app = gz(/^App-.*\.js$/);
  line("App chunk, gzip (KB)", "80", app, app > 80);
  const css = gz(/^index-.*\.css$/);
  line("Stylesheet, gzip (KB)", "30", css, css > 30);
}
const w = Math.max(...rows.map((r) => r.metric.length));
for (const r of rows) console.log(`${r.status.padEnd(5)} ${r.metric.padEnd(w)}  ${String(r.value).padStart(8)}  (budget ${r.budget})`);
process.exit(rows.some((r) => r.status === "OVER") ? 1 : 0);
