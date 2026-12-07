import { describe, it, expect, vi } from "vitest";
import { runSync, type EngineLike, type SyncDeps, type Segment } from "../src/webengine/sync";

// The browser sync loop's decisions, with a fake engine and fake network: mirror failover (R2
// refusing a browser origin until its CORS rule exists), a corrupted segment, a reorg near the
// tip, and the node check. The real engine and services are exercised by the CDN smoke test.

const seg = (index: number, from: number, to: number): Segment => ({
  index,
  file: `seg-${index}.zks`,
  sha256: `sha${index}`,
  bytes: 3,
  blocks: 1,
  from: { block: `b${from}`, daa: from, size: from, leaf: "l", ommers: [] },
  to: { block: `b${to}`, daa: to, size: to, leaf: "l", ommers: [] },
});
const MANIFEST = { segments: [seg(1, 0, 100), seg(2, 100, 200)] };

class FakeEngine implements EngineLike {
  constructor(public cursor: number, public pagesLeft = 2, public reorgOnce = false) {}
  low() { return `b${this.cursor}`; }
  scanned() { return BigInt(this.cursor); }
  ingest_segment(_b: Uint8Array, index: bigint, from: string, to: string) {
    if (JSON.parse(to).daa !== MANIFEST.segments.find((x) => BigInt(x.index) === index)!.to.daa) throw new Error("wrong segment end");
    const s = MANIFEST.segments.find((x) => BigInt(x.index) === index)!;
    if (from !== this.low() && this.cursor !== s.from.daa) throw new Error("this segment does not continue the wallet's cursor");
    this.cursor = s.to.daa;
    return JSON.stringify({ ingested: 1 });
  }
  ingest_page() {
    if (this.reorgOnce) { this.reorgOnce = false; throw new Error("reorged: the cursor is no longer on the selected chain"); }
    if (this.pagesLeft > 0) { this.pagesLeft--; this.cursor += 10; }
    return JSON.stringify({ ingested: 1, at_margin: this.pagesLeft === 0 });
  }
  tip_frontier() { return JSON.stringify({ block: this.low(), size: this.cursor, leaf: "l", ommers: [] }); }
  checkpoint() { return new Uint8Array([this.cursor]); }
  status() { return JSON.stringify({ balance_sompi: "5", notes: 1 }); }
}

function deps(over: Partial<SyncDeps> & { treeSize?: (cursor: number) => number; failR2?: boolean; badSegment?: boolean } = {}) {
  const calls: string[] = [];
  let store: Uint8Array | null = null;
  let eng: FakeEngine | null = null;
  const statuses: string[] = [];
  let synced = 0;
  const d: SyncDeps = {
    fetch: (async (u: string) => {
      calls.push(u);
      if (over.failR2 && u.startsWith("https://r2")) throw new TypeError("Failed to fetch (CORS)");
      if (u.endsWith("/manifest-v2.json")) return new Response(JSON.stringify(MANIFEST));
      if (u.endsWith("/tip")) return new Response(JSON.stringify({ virtual_daa_score: 999 }));
      if (u.includes("/tree?block=")) {
        const c = Number(u.split("block=b")[1]);
        return new Response(JSON.stringify({ block: `b${c}`, size: over.treeSize ? over.treeSize(c) : c, leaf: "l", ommers: [] }));
      }
      return new Response(new Uint8Array([1, 2, 3]));
    }) as typeof fetch,
    verifyManifest: (j) => j,
    segmentMatches: () => !over.badSegment,
    create: () => (eng = new FakeEngine(0)),
    restore: (b) => (eng = new FakeEngine(b[0], 1)),
    load: async () => store,
    save: async (b) => { store = b; return true; },
    files: ["https://r2", "https://zkas"],
    gateway: "https://gw",
    birthday: 5,
    onStatus: (s) => { statuses.push(s.phase); if (s.phase === "synced") synced++; },
    shouldStop: () => synced >= 1,
    sleep: async () => {},
    ...over,
  };
  return { d, calls, statuses, get eng() { return eng; }, get store() { return store; } };
}

describe("light chain files", () => {
  // The light form of segment k names segment k's file; segment 2 pays the wallet.
  const LIGHT = {
    segments: MANIFEST.segments.map((s) => ({ index: s.index, file: `lgt-${s.index}.zkl`, sha256: `l${s.index}`, bytes: 2, blocks: s.blocks, segment_sha256: s.sha256, from_block: s.from.block, to_block: s.to.block })),
  };
  class LightEngine extends FakeEngine {
    light: number[] = [];
    full: number[] = [];
    ingest_light_segment(b: Uint8Array, index: bigint, from: string, to: string) {
      if (index === 2n) return JSON.stringify({ needs_full: true });
      this.light.push(Number(index));
      return super.ingest_segment(b, index, from, to);
    }
    ingest_segment(b: Uint8Array, index: bigint, from: string, to: string) {
      this.full.push(Number(index));
      return super.ingest_segment(b, index, from, to);
    }
  }
  const withLight = (over: Partial<SyncDeps> = {}) => {
    const t = deps({ create: () => (made = new LightEngine(0)), verifyLightManifest: (j) => j, ...over });
    let made: LightEngine | null = null;
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => (u.endsWith("/light-v1.json") ? (t.calls.push(u), new Response(JSON.stringify(LIGHT))) : fetch0(u))) as typeof fetch;
    return { t, eng: () => made! };
  };

  it("reads light files, and a segment that concerns the wallet whole", async () => {
    const { t, eng } = withLight();
    await runSync(t.d);
    expect(eng().light).toEqual([1]);
    expect(eng().full).toEqual([2]);
    expect(t.calls.some((u) => u.endsWith("/lgt-1.zkl"))).toBe(true);
    expect(t.calls.some((u) => u.endsWith("/seg-1.zks"))).toBe(false);
    expect(t.calls.some((u) => u.endsWith("/seg-2.zks"))).toBe(true);
    expect(eng().cursor).toBe(220);
    expect(t.statuses.at(-1)).toBe("synced");
  });

  it("skips a segment by its probe when nothing in it is for the wallet", async () => {
    const PROBED = { segments: LIGHT.segments.map((l) => ({ ...l, probe_file: `prb-${l.index}.zkp`, probe_sha256: `p${l.index}`, probe_bytes: 1 })) };
    class ProbeEngine extends LightEngine {
      probed: number[] = [];
      roots = 0;
      set_slice_roots() { this.roots = 3; return 3; }
      ingest_probe_segment(_b: Uint8Array, index: bigint) {
        this.probed.push(Number(index));
        if (index === 1n) {
          this.cursor = MANIFEST.segments[0].to.daa;
          return JSON.stringify({ jumped: true });
        }
        return JSON.stringify({ needs_light: true });
      }
    }
    let made: ProbeEngine | null = null;
    const t = deps({ create: () => (made = new ProbeEngine(0)), verifyLightManifest: (j) => j });
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      if (u.endsWith("/light-v1.json")) return (t.calls.push(u), new Response(JSON.stringify(PROBED)));
      if (u.endsWith("/slices-v1.json")) return (t.calls.push(u), new Response("{}"));
      return fetch0(u);
    }) as typeof fetch;
    await runSync(t.d);
    expect(made!.roots).toBe(3);
    expect(made!.probed).toEqual([1, 2]);
    expect(made!.light).toEqual([]);
    expect(made!.full).toEqual([2]);
    expect(t.calls.some((u) => u.endsWith("/prb-1.zkp"))).toBe(true);
    expect(t.calls.some((u) => u.endsWith("/lgt-1.zkl") || u.endsWith("/seg-1.zks"))).toBe(false);
    expect(t.calls.some((u) => u.endsWith("/lgt-2.zkl"))).toBe(true);
    expect(made!.cursor).toBe(220);
  });

  it("goes straight to the light file of a segment that ends past the published slice roots", async () => {
    // The engine never jumps a segment whose end is past roots x 2^slice_level ("past the
    // published slice roots"): its probe could only answer needs_light, after a download and a
    // check, and the light file then followed in turn. 3 roots at level 6 cover 192 leaves:
    // segment 1 (ends at 100) is probed, segment 2 (ends at 200) is not.
    const PROBED = { segments: LIGHT.segments.map((l) => ({ ...l, probe_file: `prb-${l.index}.zkp`, probe_sha256: `p${l.index}`, probe_bytes: 1 })) };
    class ProbeEngine extends LightEngine {
      probed: number[] = [];
      set_slice_roots() { return 3; }
      ingest_probe_segment(_b: Uint8Array, index: bigint) {
        this.probed.push(Number(index));
        if (index === 1n) {
          this.cursor = MANIFEST.segments[0].to.daa;
          return JSON.stringify({ jumped: true });
        }
        return JSON.stringify({ needs_light: true });
      }
    }
    let made: ProbeEngine | null = null;
    const phases: [string, Record<string, unknown>][] = [];
    const t = deps({ create: () => (made = new ProbeEngine(0)), verifyLightManifest: (j) => j, onPhase: (ev, f) => phases.push([ev, f]) });
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      if (u.endsWith("/light-v1.json")) return (t.calls.push(u), new Response(JSON.stringify(PROBED)));
      if (u.endsWith("/slices-v1.json")) return (t.calls.push(u), new Response(JSON.stringify({ slice_level: 6 })));
      return fetch0(u);
    }) as typeof fetch;
    await runSync(t.d);
    expect(made!.probed).toEqual([1]);
    expect(t.calls.some((u) => u.endsWith("/prb-1.zkp"))).toBe(true);
    expect(t.calls.some((u) => u.endsWith("/prb-2.zkp"))).toBe(false);
    expect(t.calls.some((u) => u.endsWith("/lgt-2.zkl"))).toBe(true);
    expect(made!.full).toEqual([2]);
    expect(made!.cursor).toBe(220);
    // The probe's own time is logged (it was a constant 0), and the skipped one is marked.
    const segPhases = phases.filter(([ev]) => ev === "segment").map(([, f]) => f);
    expect(typeof segPhases[0].ingest_ms).toBe("number");
    expect(segPhases[0].probe).toBe(true);
    expect(segPhases[1].past_slices).toBe(true);
  });

  it("probes every segment when the slices manifest states no level", async () => {
    const PROBED = { segments: LIGHT.segments.map((l) => ({ ...l, probe_file: `prb-${l.index}.zkp`, probe_sha256: `p${l.index}`, probe_bytes: 1 })) };
    class ProbeEngine extends LightEngine {
      probed: number[] = [];
      set_slice_roots() { return 1; }
      ingest_probe_segment(_b: Uint8Array, index: bigint) {
        this.probed.push(Number(index));
        return JSON.stringify({ needs_light: true });
      }
    }
    let made: ProbeEngine | null = null;
    const t = deps({ create: () => (made = new ProbeEngine(0)), verifyLightManifest: (j) => j });
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      if (u.endsWith("/light-v1.json")) return (t.calls.push(u), new Response(JSON.stringify(PROBED)));
      if (u.endsWith("/slices-v1.json")) return (t.calls.push(u), new Response("{}"));
      return fetch0(u);
    }) as typeof fetch;
    await runSync(t.d);
    expect(made!.probed).toEqual([1, 2]);
  });

  it("falls back to full segments when no light manifest verifies", async () => {
    const { t, eng } = withLight({ verifyLightManifest: () => { throw new Error("not signed"); } });
    await runSync(t.d);
    expect(eng().light).toEqual([]);
    expect(eng().full).toEqual([1, 2]);
    expect(t.calls.some((u) => u.endsWith(".zkl"))).toBe(false);
  });

  it("falls back to the full segment when the light file does not match its entry", async () => {
    const { t, eng } = withLight({ segmentMatches: (_b, sha) => !sha.startsWith("l") });
    await runSync(t.d);
    expect(eng().full).toEqual([1, 2]);
    expect(eng().light).toEqual([]);
  });
});

describe("browser sync loop", () => {
  it("syncs files then the gateway, checks the tree, and saves", async () => {
    const t = deps();
    await runSync(t.d);
    expect(t.eng!.cursor).toBe(220);
    expect(t.statuses).toContain("files");
    expect(t.statuses.at(-1)).toBe("synced");
    expect(t.calls.some((u) => u.includes("/tree?block=b220"))).toBe(true);
    expect(t.store![0]).toBe(220);
  });

  it("following the tip once synced never reports not-synced for a page at the margin", async () => {
    // Each new block page reported "tip" (not synced, not spend-ready) before "synced": the
    // status flickered and Send greyed out every few seconds.
    let rounds = 0;
    const t = deps({ shouldStop: () => rounds >= 3, onStatus: (st) => { t.statuses.push(st.phase); if (st.phase === "synced") rounds++; } });
    await runSync(t.d);
    const first = t.statuses.indexOf("synced");
    expect(first).toBeGreaterThan(0);
    expect(t.statuses.slice(0, first)).toContain("tip");
    expect(t.statuses.slice(first)).not.toContain("tip");
    expect(t.statuses.filter((x) => x === "synced").length).toBe(3);
  });

  it("downloads the next gateway page while this one is ingested", async () => {
    // Pages used to be fetched and ingested in turn, the network idle during each ingest.
    const order: string[] = [];
    const t = deps({ create: () => new FakeEngine(0, 4) });
    const fetch0 = t.d.fetch;
    let lastAfter = "";
    t.d.fetch = (async (u: string) => {
      if (u.includes("/blocks?after=")) {
        lastAfter = u.split("after=")[1].split("&")[0];
        order.push(`fetch ${lastAfter}`);
      }
      return fetch0(u);
    }) as typeof fetch;
    // The fake page "ends" where the fake engine will stop after ingesting it (+10 blocks).
    t.d.pageCursor = () => JSON.stringify({ last: `b${Number(lastAfter.slice(1)) + 10}`, count: 1000, reorged: false });
    const eng = { ingest: FakeEngine.prototype.ingest_page };
    FakeEngine.prototype.ingest_page = function (this: FakeEngine) {
      order.push(`ingest ${this.low()}`);
      return eng.ingest.call(this);
    };
    try {
      await runSync(t.d);
    } finally {
      FakeEngine.prototype.ingest_page = eng.ingest;
    }
    // The page after b200 was asked for before b200's page was ingested, and so on.
    expect(order.indexOf("fetch b210")).toBeLessThan(order.indexOf("ingest b200"));
    expect(order.indexOf("fetch b220")).toBeLessThan(order.indexOf("ingest b210"));
    // Every cursor fetched once: the read-ahead page was used, not fetched again.
    const fetches = order.filter((x) => x.startsWith("fetch"));
    expect(new Set(fetches).size).toBe(fetches.length);
  });

  it("never uses a read-ahead page when the engine stopped short of its end", async () => {
    const t = deps({ create: () => new FakeEngine(0, 3) });
    const asked: string[] = [];
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      if (u.includes("/blocks?after=")) asked.push(u.split("after=")[1].split("&")[0]);
      return fetch0(u);
    }) as typeof fetch;
    // Claims every page ends 500 blocks on: the engine (+10 per page) never stops there.
    t.d.pageCursor = () => JSON.stringify({ last: "b999999", count: 1000, reorged: false });
    await runSync(t.d);
    // Each ingest resumed from the engine's real cursor (b200, b210, b220), never from b999999.
    expect(asked.filter((a) => a !== "b999999")).toEqual(expect.arrayContaining(["b200", "b210", "b220"]));
    expect(t.statuses.at(-1)).toBe("synced");
  });

  it("says synced as soon as the tree is checked, not after the save, tip, anchor and mempool", async () => {
    // Every save takes a moment. Before, "synced" came only after the tip save had finished (one
    // step after another); now it goes out while that save is still running.
    const t = deps();
    const events: string[] = [];
    t.d.onStatus = (st) => {
      t.statuses.push(st.phase);
      events.push(st.phase);
    };
    t.d.save = async () => {
      events.push("save-start");
      await new Promise((r) => setTimeout(r, 30));
      events.push("save-done");
      return true;
    };
    let synced = 0;
    const orig = t.d.onStatus;
    t.d.onStatus = (st) => {
      orig(st);
      if (st.phase === "synced") synced++;
    };
    t.d.shouldStop = () => synced >= 2;
    await runSync(t.d);
    const first = events.indexOf("synced");
    // This fixture holds no note, so nothing of its own changes while it catches up: the only
    // save before "synced" is the one at the files' end (it used to save after every other
    // segment as well, which wrote the whole leaf stream again each time). The tip save
    // used to finish before "synced" too; now it starts right after it.
    expect(events.slice(0, first).filter((e) => e === "save-done").length).toBe(1);
    expect(events[first + 1]).toBe("save-start");
  });

  it("reports a chain file's download progress while nothing can be ingested yet", async () => {
    const t = deps();
    const seen: (number | undefined)[] = [];
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      if (u.includes("seg-1.zks")) {
        // Arrives in three parts over ~2 s.
        const body = new ReadableStream<Uint8Array>({
          async start(c) {
            for (const part of [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])]) {
              await new Promise((r) => setTimeout(r, 700));
              c.enqueue(part);
            }
            c.close();
          },
        });
        return new Response(body);
      }
      return fetch0(u);
    }) as typeof fetch;
    const on = t.d.onStatus;
    t.d.onStatus = (st) => {
      on(st);
      if (st.downloadTotal) seen.push(st.downloadDone);
    };
    await runSync(t.d);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.some((x) => (x ?? 0) > 0)).toBe(true);
    expect(t.eng!.cursor).toBe(220);
  });

  it("asks for the anchor and the mempool at the same time", async () => {
    // Through a proxy each request is a round trip; one after the other cost ~1 s a round.
    const t = deps();
    const fetch0 = t.d.fetch;
    let inFlight = 0;
    let overlap = 0;
    t.d.fetch = (async (u: string) => {
      if (u.endsWith("/tip")) return new Response(JSON.stringify({ virtual_daa_score: 50_000 }));
      if (u.includes("/tree?below=") || u.endsWith("/mempool")) {
        inFlight++;
        overlap = Math.max(overlap, inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        return new Response(u.endsWith("/mempool") ? "[]" : JSON.stringify({ block: "b1", size: 1, leaf: "l", ommers: [] }));
      }
      return fetch0(u);
    }) as typeof fetch;
    await runSync(t.d);
    expect(overlap).toBe(2);
  });

  it("saves during a long gateway catch-up, not only at the tip", async () => {
    // 5 gateway pages at 20 s each: a reload part-way must resume near there, not at the files' end.
    const t = deps({ create: () => new FakeEngine(0, 5) });
    const saved: number[] = [];
    const save0 = t.d.save;
    t.d.save = async (b) => { saved.push(b[0]); return save0(b); };
    let now = 1_000_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => (now += 20_000));
    try {
      await runSync(t.d);
    } finally {
      spy.mockRestore();
    }
    const mid = saved.filter((c) => c > 200 && c < 250);
    expect(mid.length).toBeGreaterThanOrEqual(3);
    expect(saved.at(-1)).toBe(250);
  });

  it("falls back from a mirror the browser cannot read, and asks it only once", async () => {
    const t = deps({ failR2: true });
    await runSync(t.d);
    expect(t.eng!.cursor).toBe(220);
    expect(t.calls.filter((u) => u.startsWith("https://r2")).length).toBe(1);
    expect(t.calls.filter((u) => u.startsWith("https://zkas/seg-")).length).toBe(2);
  });

  it("refuses a segment that does not match the manifest", async () => {
    const t = deps({ badSegment: true });
    await expect(runSync(t.d)).rejects.toThrow(/does not match the manifest|no chain-file mirror/);
  });

  it("refuses to keep a tree that differs from the node", async () => {
    const t = deps({ treeSize: (c) => c + 1 });
    await expect(runSync(t.d)).rejects.toThrow(/tree differs/);
    expect(t.statuses.at(-1)).toBe("error");
  });

  it("a reloaded page reports the saved position before any network request", async () => {
    const t = deps();
    const order: string[] = [];
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      order.push("fetch");
      return fetch0(u as never);
    }) as typeof fetch;
    t.d.load = async () => new Uint8Array([150]);
    const onStatus0 = t.d.onStatus;
    t.d.onStatus = (st) => {
      order.push(`status:${st.scanned}`);
      onStatus0(st);
    };
    await runSync(t.d);
    expect(order[0]).toBe("status:150");
  });

  it("goes back to the last checkpoint on a reorg and carries on", async () => {
    const t = deps();
    t.d.create = () => {
      const e = new FakeEngine(0, 2, true);
      // reachable from the outer helper for the assertions below
      (t as unknown as { _e: FakeEngine })._e = e;
      return e;
    };
    await runSync(t.d);
    expect(t.statuses.at(-1)).toBe("synced");
  });

  it("saves during the files phase every 15 s, not only every 20 segments", async () => {
    // A tab iOS suspends or kills part-way through the chain files resumed up to 20 segments back.
    const t = deps();
    const saved: number[] = [];
    const save0 = t.d.save;
    t.d.save = async (b) => { saved.push(b[0]); return save0(b); };
    let now = 1_000_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => (now += 16_000));
    try {
      await runSync(t.d);
    } finally {
      spy.mockRestore();
    }
    // After segment 1 (cursor 100): the wallet's own state did not change, so only the clock saved it.
    expect(saved).toContain(100);
  });

  it("does not save on the clock while segments come quickly", async () => {
    const t = deps();
    const saved: number[] = [];
    const save0 = t.d.save;
    t.d.save = async (b) => { saved.push(b[0]); return save0(b); };
    await runSync(t.d);
    expect(saved).not.toContain(100);
  });

  it("saves now when asked, at the engine's current boundary", async () => {
    const t = deps({ create: () => new FakeEngine(0, 3) });
    let saveNow: (() => Promise<{ ok: boolean; scanned: number } | null>) | null = null;
    t.d.onSaveNow = (fn) => (saveNow = fn);
    const asked: ({ ok: boolean; scanned: number } | null)[] = [];
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      // The page is hidden while the next gateway page downloads.
      if (u.includes("/blocks?after=b200")) asked.push(await saveNow!());
      return fetch0(u as never);
    }) as typeof fetch;
    await runSync(t.d);
    expect(asked).toEqual([{ ok: true, scanned: 200 }]);
  });

  it("never saves the engine while a reorg is being undone", async () => {
    const t = deps();
    let saveNow: (() => Promise<{ ok: boolean; scanned: number } | null>) | null = null;
    t.d.onSaveNow = (fn) => (saveNow = fn);
    t.d.create = () => new FakeEngine(0, 2, true);
    const during: unknown[] = [];
    const load0 = t.d.load;
    let loads = 0;
    t.d.load = async () => {
      // The first load is the resume at start; the next is the reorg's way back.
      if (loads++ > 0) during.push(await saveNow!());
      return load0();
    };
    await runSync(t.d);
    expect(during).toEqual([null]);
    expect(t.statuses.at(-1)).toBe("synced");
  });

  it("waits for a save asked from outside before its next engine call", async () => {
    // The write takes several turns of the worker's event loop; an ingest between them held it
    // for seconds each (13 s in WebKit), longer than iOS leaves a hidden tab.
    const order: string[] = [];
    class Logged extends FakeEngine {
      ingest_page() { order.push("ingest"); return super.ingest_page(); }
    }
    const t = deps({ create: () => new Logged(0, 3) });
    let saveNow: (() => Promise<{ ok: boolean; scanned: number } | null>) | null = null;
    t.d.onSaveNow = (fn) => (saveNow = fn);
    const save0 = t.d.save;
    let slow = false;
    t.d.save = async (b) => {
      if (slow) {
        slow = false;
        await new Promise((r) => setTimeout(r, 30));
        order.push("saved");
      }
      return save0(b);
    };
    const fetch0 = t.d.fetch;
    t.d.fetch = (async (u: string) => {
      if (u.includes("/blocks?after=b200")) {
        slow = true;
        void saveNow!();
      }
      return fetch0(u as never);
    }) as typeof fetch;
    await runSync(t.d);
    expect(order.slice(0, 2)).toEqual(["saved", "ingest"]);
  });
});

describe("where a browser wallet starts (owner ledger: start check < not <=)", () => {
  it("a wallet born exactly on a segment boundary starts in the segment before it", async () => {
    let startFrom = "";
    const t = deps({ birthday: 100, create: (fr: string) => { startFrom = fr; return new FakeEngine(0); } });
    await runSync(t.d).catch(() => undefined);
    expect(JSON.parse(startFrom).daa).toBe(0);
  });

  it("a wallet born inside a segment starts at that segment", async () => {
    let startFrom = "";
    const t = deps({ birthday: 150, create: (fr: string) => { startFrom = fr; return new FakeEngine(100); } });
    await runSync(t.d).catch(() => undefined);
    expect(JSON.parse(startFrom).daa).toBe(100);
  });
});
