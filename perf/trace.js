// CDP tracing helpers: main-thread time by event name, and top self-time per URL function.
async function traceStart(cdp, extra = []) { await cdp.send("Tracing.start", { transferMode: "ReturnAsStream", traceConfig: { includedCategories: ["devtools.timeline", "v8", "disabled-by-default-devtools.timeline", "loading", "blink.user_timing", "disabled-by-default-devtools.timeline.frame", "cc", "benchmark", ...extra], excludedCategories: ["*"] } }); }
async function traceStop(cdp) {
  const done = new Promise((res) => cdp.once("Tracing.tracingComplete", res)); await cdp.send("Tracing.end"); const { stream } = await done; let s = "";
  for (;;) { const r = await cdp.send("IO.read", { handle: stream, size: 1 << 20 }); s += r.data; if (r.eof) break; } await cdp.send("IO.close", { handle: stream });
  const j = JSON.parse(s); return j.traceEvents || j;
}
function mainThread(ev) { // renderer main thread = thread with most "RunTask"/FunctionCall in a renderer having CrRendererMain name
  const names = ev.filter((e) => e.name === "thread_name" && e.args && e.args.name === "CrRendererMain"); const cnt = new Map();
  for (const e of ev) if (e.name === "EvaluateScript" || e.name === "FunctionCall" || e.name === "Layout") { const k = e.pid + ":" + e.tid; cnt.set(k, (cnt.get(k) || 0) + 1); }
  let best = null, bn = -1; for (const n of names) { const k = n.pid + ":" + n.tid; if ((cnt.get(k) || 0) > bn) { bn = cnt.get(k) || 0; best = n; } } return best;
}
// Self-time by event name on the main thread between ts range (ms, relative to first event unless abs).
function summarize(ev, from, to) {
  const mt = mainThread(ev); if (!mt) return {}; const X = ev.filter((e) => e.ph === "X" && e.pid === mt.pid && e.tid === mt.tid && e.dur !== undefined && (from === undefined || e.ts >= from) && (to === undefined || e.ts <= to)).sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const self = {}; const stack = []; const add = (e, d) => { self[e.name] = (self[e.name] || 0) + d; };
  for (const e of X) { while (stack.length && stack[stack.length - 1].end <= e.ts) stack.pop(); if (stack.length) stack[stack.length - 1].child += e.dur; const o = { e, end: e.ts + e.dur, child: 0 }; stack.push(o); o.fin = () => add(e, Math.max(0, e.dur - o.child)); e.__o = o; }
  for (const e of X) e.__o.fin();
  const G = { script: ["EvaluateScript", "FunctionCall", "v8.compile", "V8.CompileCode", "v8.run", "RunMicrotasks", "TimerFire", "EventDispatch", "FireAnimationFrame", "v8.callFunction", "V8.GC_", "MinorGC", "MajorGC", "v8.parseOnBackground", "V8.DeserializeContext", "v8.compileModule", "v8.evaluateModule", "XHRReadyStateChange", "FireIdleCallback", "ProfileCall", "v8.produceCache", "BlinkGC.AtomicPhase"], style: ["UpdateLayoutTree", "RecalculateStyles", "ParseAuthorStyleSheet", "ScheduleStyleRecalculation"], layout: ["Layout", "UpdateLayout", "IntersectionObserverController::computeIntersections", "LocalFrameView::RunIntersectionObserverSteps"], paint: ["Paint", "PrePaint", "UpdateLayerTree", "Layerize", "Commit", "CompositeLayers", "PaintImage", "Decode Image", "RasterTask", "ImageDecodeTask"], parseHtml: ["ParseHTML"] };
  const out = { script: 0, style: 0, layout: 0, paint: 0, parseHtml: 0, other: 0 }; const top = {};
  for (const [n, us] of Object.entries(self)) { let g = "other"; for (const [k, l] of Object.entries(G)) if (l.some((x) => n === x || n.startsWith(x))) { g = k; break; } if (/GC/.test(n)) g = "script"; out[g] += us / 1000; top[n] = us / 1000; }
  for (const k in out) out[k] = Math.round(out[k]);
  out.total = out.script + out.style + out.layout + out.paint + out.parseHtml + out.other;
  out.top = Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, v]) => n + "=" + Math.round(v));
  return out;
}
// Frames: count DrawFrame / dropped via "DroppedFrame" or PipelineReporter states
function frames(ev, from, to) {
  const pr = ev.filter((e) => e.name === "PipelineReporter" && (e.ph === "b" || e.ph === "e") && (from === undefined || e.ts >= from) && (to === undefined || e.ts <= to));
  let presented = 0, dropped = 0, partial = 0; const seen = new Map();
  for (const e of pr) { if (e.ph === "b") seen.set(e.id2 ? e.id2.local : e.id, e); else { const st = e.args && (e.args.termination_status || (e.args.chrome_frame_reporter && e.args.chrome_frame_reporter.state)); } }
  for (const e of pr) if (e.ph === "b") { const cr = e.args && e.args.chrome_frame_reporter; if (!cr) continue; if (cr.state === "STATE_DROPPED") { if (cr.affects_smoothness) dropped++; } else if (cr.state === "STATE_PRESENTED_PARTIAL") partial++; else if (cr.state === "STATE_PRESENTED_ALL") presented++; }
  return { presented, partial, dropped };
}
module.exports = { traceStart, traceStop, summarize, frames, mainThread };
