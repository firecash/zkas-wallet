import { describe, it, expect } from "vitest";
import { runSync, type EngineLike, type SyncDeps, type BrowserSyncStatus, LOOKAHEAD_DAA, LOOKAHEAD_GRID } from "../src/webengine/sync";

// A browser wallet that is BEHIND used to show nothing of a payment mined meanwhile until its scan
// got there (the margin preview exists only at the tip). Now it looks at the newest blocks above
// its cursor while it catches up, as the phone engine does: pending only, never ingested.
const TIP = 1_010_000;

class Eng implements EngineLike {
  looks: string[] = [];
  cleared = 0;
  held: string | null = null;
  pendingIn = "0";
  constructor(public cursor: number) {}
  low() { return `b${this.cursor}`; }
  scanned() { return BigInt(this.cursor); }
  ingest_segment(): string { throw new Error("no segments expected"); }
  ingest_page() {
    this.cursor = Math.min(this.cursor + 1_000, TIP - 200);
    return JSON.stringify({ ingested: 1000, at_margin: this.cursor >= TIP - 200 });
  }
  tip_frontier() { return JSON.stringify({ block: this.low(), size: this.cursor, leaf: "l", ommers: [] }); }
  checkpoint() { return new Uint8Array([1]); }
  status() { return JSON.stringify({ balance_sompi: "0", notes: 0, pending_in_sompi: this.pendingIn, spendable_sompi: "0" }); }
  set_anchor() { return undefined; }
  lookahead_page(_b: Uint8Array, after: string, tipDaa: bigint) {
    this.looks.push(`${after}@${tipDaa}`);
    if (after === "la") {
      this.pendingIn = "500";
      this.held = "la2";
      return JSON.stringify({ reorged: false, full: true, last: "la2", pending_in_sompi: "500", held: 1000 });
    }
    return JSON.stringify({ reorged: false, full: false, last: "la3", pending_in_sompi: this.pendingIn, held: 1001 });
  }
  lookahead_resume() { return this.held ?? undefined; }
  lookahead_clear() {
    this.cleared++;
    this.held = null;
    this.pendingIn = "0";
  }
}

function deps() {
  const eng = new Eng(TIP - 15_000);
  const asked: string[] = [];
  const seen: BrowserSyncStatus[] = [];
  let synced = 0;
  const d: SyncDeps = {
    fetch: (async (u: string) => {
      const path = u.replace("https://gw", "");
      asked.push(path);
      if (u.endsWith("/tip")) return new Response(JSON.stringify({ virtual_daa_score: TIP }));
      if (u.includes("/tree?block=")) return new Response(JSON.stringify({ block: eng.low(), size: eng.cursor, leaf: "l", ommers: [] }));
      if (u.includes("/tree?below=")) {
        const below = Number(new URL(u).searchParams.get("below"));
        return new Response(JSON.stringify({ block: below === TIP - 1_000 ? "anchor" : "la", daa: below - 1, size: 1, leaf: "l", ommers: [] }));
      }
      if (u.includes("/blocks?after=b")) {
        // The catch-up's own pages: slow enough that the look runs beside them.
        await new Promise((r) => setTimeout(r, 25));
        return new Response(new Uint8Array([1]));
      }
      if (u.includes("/blocks?after=")) return new Response(new Uint8Array([2]));
      if (u.endsWith("/mempool")) return new Response("[]");
      return new Response("{}");
    }) as typeof fetch,
    verifyManifest: (j) => j,
    segmentMatches: () => true,
    create: () => eng,
    restore: () => eng,
    load: async () => new Uint8Array([1]),
    save: async () => true,
    files: ["https://m"],
    gateway: "https://gw",
    birthday: 0,
    onStatus: (s) => {
      seen.push(s);
      if (s.phase === "synced") synced++;
    },
    shouldStop: () => synced >= 2,
    sleep: async () => {},
    lookaheadEveryMs: 10,
  };
  return { d, eng, asked, seen };
}

describe("a browser wallet that is behind", () => {
  it("shows a payment above its cursor as arriving while it catches up, and stops looking at the tip", async () => {
    const t = deps();
    await runSync(t.d);
    // The window starts on the grid below tip - LOOKAHEAD_DAA, above the cursor.
    const grid = Math.floor((TIP - LOOKAHEAD_DAA) / LOOKAHEAD_GRID) * LOOKAHEAD_GRID;
    expect(t.asked).toContain(`/tree?below=${grid}`);
    expect(t.eng.looks[0]).toBe(`la@${TIP}`);
    // A full page goes on to the next one; the next look resumes from the settled block held.
    expect(t.eng.looks).toContain(`la2@${TIP}`);
    // Reported as pending while the wallet was still behind; never as balance or spendable.
    const behind = t.seen.filter((s) => s.phase === "tip" && s.scanned < TIP - 1_000);
    expect(behind.some((s) => s.pendingInSompi === "500")).toBe(true);
    expect(t.seen.every((s) => s.balanceSompi === "0" && (s.spendableSompi ?? "0") === "0")).toBe(true);
  });

  it("ends the look with the sync: no request after runSync returns", async () => {
    const t = deps();
    await runSync(t.d);
    const n = t.asked.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(t.asked.length).toBe(n);
  });

  it("does not look when the engine has no lookahead (an older engine build)", async () => {
    const t = deps();
    const e = t.eng as unknown as Record<string, unknown>;
    e.lookahead_page = undefined;
    e.lookahead_resume = undefined;
    await runSync(t.d);
    const grid = Math.floor((TIP - LOOKAHEAD_DAA) / LOOKAHEAD_GRID) * LOOKAHEAD_GRID;
    expect(t.asked).not.toContain(`/tree?below=${grid}`);
  });
});
