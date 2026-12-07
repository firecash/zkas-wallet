import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { arrivingRowKeys, daemonNoteIsProblem, daemonNoteKind, isSlowNodeNote, NOT_MOVING_MS, ARRIVING_ROW_DAA } from "../src/status";

// 7 Dec, a phone on a slow node: one 30-second page timeout put "Not updating. Your coins are
// safe." on the balance, the next good pass took it away, and it came back again. The wallet was
// catching up the whole time. A note about something walletd is already retrying is not a problem
// until the wallet stops moving.
describe("walletd notes: retrying is not a fault", () => {
  it("reads every retrying note walletd writes as retrying", () => {
    for (const m of [
      "node is slow to answer; retrying",
      "chain reorged below the wallet cursor; retrying",
      "get_shielded_blocks failed: transport error",
      "node is behind the wallet cursor (tip 10 < 20); waiting",
      "the node disagrees with the signed chain files; waiting",
      "wallet cursor no longer usable on the node; rescanning",
      "could not confirm downloaded chain data with the node; resuming from the last checkpoint",
      "this wallet's tree disagreed with the node; rebuilding from the node",
      "scanning…",
    ]) {
      expect(daemonNoteKind(m), m).toBe("retrying");
    }
  });

  it("keeps the faults that need someone to act", () => {
    for (const m of [
      "inconsistent shielded data from the node; sync halted until restart",
      "cursor unusable and this node cannot serve genesis; checkpoint preserved — repoint at an archival node (rebuilding here would lose notes)",
      "inconsistent shielded data from the node (repeated nullifier); sync halted",
      "rpc error: something broke",
    ]) {
      expect(daemonNoteKind(m), m).toBe("fault");
    }
    expect(daemonNoteKind(null)).toBe("none");
    expect(daemonNoteKind("")).toBe("none");
  });

  it("a retrying note becomes a problem only once the wallet has stood still", () => {
    const slow = "node is slow to answer; retrying";
    expect(daemonNoteIsProblem(slow, 0)).toBe(false);
    expect(daemonNoteIsProblem(slow, 30_000)).toBe(false);
    expect(daemonNoteIsProblem(slow, NOT_MOVING_MS - 1)).toBe(false);
    expect(daemonNoteIsProblem(slow, NOT_MOVING_MS)).toBe(true);
    // A fault is a problem at once, and no note is never one.
    expect(daemonNoteIsProblem("inconsistent shielded data from the node; sync halted until restart", 0)).toBe(true);
    expect(daemonNoteIsProblem(null, 10 * NOT_MOVING_MS)).toBe(false);
    expect(isSlowNodeNote(slow)).toBe(true);
    expect(isSlowNodeNote("chain reorged below the wallet cursor; retrying")).toBe(false);
  });

  it("the balance card measures standing still from the scan cursor", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).toContain("const sinceProgress = useSinceChange(status.scanned_blocks);");
    expect(app).toContain("const problem = daemonNoteIsProblem(status.error, sinceProgress);");
  });

  it("three failed polls in three seconds are not yet 'not updating'", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).toMatch(/failedPolls\.current >= 3 && elapsedSince\(firstFailAt\.current\) >= STALL_AFTER_MS\) setPollStalled\(true\)/);
    expect(app).toContain("const STALL_AFTER_MS = 15_000;");
  });
});

describe("the phone engine keeps its node through a normal start", () => {
  // 7 Dec: the engine connected 5 s after starting, and the app had already moved it to the backup
  // node after six polls without one, restarting it there (the slower node).
  it("moves to another public node only after a minute without one", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).toContain("const NODE_DOWN_ROTATE_MS = 60_000;");
    expect(app).toContain("if (elapsedSince(nodeLostSince.current) >= NODE_DOWN_ROTATE_MS) {");
    // And says it cannot reach the network only after 20 s without a node, past a normal connect.
    expect(app).toContain("const NODE_DOWN_HOLD_MS = 20_000;");
    expect(app).toContain(">= NODE_DOWN_HOLD_MS;");
    expect(app).not.toContain("NODE_DOWN_POLLS_BEFORE_ROTATE");
  });
});

describe("arriving money while the wallet catches up", () => {
  it("the status line names arriving money in the catching-up phases", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    const i = app.indexOf('if ((view.phase === "setting-up" || view.phase === "catching-up") && arrivingNow > 0)');
    expect(i).toBeGreaterThan(0);
    // Ahead of the plain catching-up lines, after the warnings.
    expect(i).toBeLessThan(app.indexOf('if (view.phase === "setting-up") return'));
    expect(i).toBeGreaterThan(app.indexOf('if (offline || problem || stalled) return { tone: "warn"'));
  });
});

describe("History marks the received rows that are not spendable yet", () => {
  const tip = 1_000_000;
  const row = (txid: string, kind: string, daaScore: number, amountSompi: number) => ({ txid, kind, daaScore, amountSompi });

  it("marks the newest incoming rows the maturing amount covers", () => {
    const rows = [row("a", "received", tip - 100, 500), row("b", "coinbase", tip - 300, 200), row("c", "received", tip - 900, 100), row("d", "sent", tip - 50, 1000)];
    expect([...arrivingRowKeys(rows, 700, tip)].sort()).toEqual(["a:received", "b:coinbase"]);
  });

  it("marks nothing when nothing is maturing", () => {
    expect(arrivingRowKeys([row("a", "received", tip - 10, 5)], 0, tip).size).toBe(0);
  });

  it("never marks an old row, whatever is maturing", () => {
    expect(arrivingRowKeys([row("a", "received", tip - ARRIVING_ROW_DAA - 1, 5)], 5, tip).size).toBe(0);
  });

  it("stops at the first row the amount cannot cover (the rest matured first)", () => {
    const rows = [row("a", "received", tip - 10, 300), row("b", "received", tip - 20, 300)];
    expect([...arrivingRowKeys(rows, 400, tip)]).toEqual(["a:received"]);
  });
});
