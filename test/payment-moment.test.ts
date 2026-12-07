// The payment moment (sound + haptic + animation) plays once per payment: across polls that see
// the same figures again, across the "arriving" ping and the same money turning final, across
// app restarts, and when the page was hidden at the time (held, then played once on return).
// And the sound engine starts where a browser allows it: on activation gestures, not on a
// finger's pointerdown, and a sound asked for while the context is suspended plays when it runs.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const played: string[] = [];
const shown: { kind: string; amount?: string }[] = [];
vi.mock("../src/sounds", () => ({ playSound: (k: string) => played.push(k) }));
vi.mock("../src/fx", () => ({ showFx: (kind: string, amount?: string) => shown.push({ kind, amount }) }));

type PM = typeof import("../src/paymoment");
async function fresh(): Promise<PM> {
  // A new module instance: what an app restart looks like (storage survives, memory does not).
  vi.resetModules();
  return await import("../src/paymoment");
}

function setHidden(h: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  localStorage.clear();
  played.length = 0;
  shown.length = 0;
  setHidden(false);
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const TX = "a".repeat(64);
const TX2 = "b".repeat(64);

describe("sent", () => {
  it("plays once per payment, across polls and restarts", async () => {
    let pm = await fresh();
    expect(pm.announceSent("w1", [TX, TX2])).toBe(true);
    expect(played).toEqual(["sent"]);
    expect(shown).toEqual([{ kind: "sent", amount: undefined }]);
    // The Send screen and the app shell both record the payment: one sound.
    expect(pm.announceSent("w1", [TX, TX2])).toBe(false);
    // Any transaction of it counts as the payment.
    expect(pm.announceSent("w1", [TX2])).toBe(false);
    pm = await fresh();
    expect(pm.announceSent("w1", [TX])).toBe(false);
    expect(played).toEqual(["sent"]);
  });

  it("is per wallet, and a payment with no txid is not announced", async () => {
    const pm = await fresh();
    expect(pm.announceSent("w1", [TX])).toBe(true);
    expect(pm.announceSent("w2", [TX])).toBe(true);
    expect(pm.announceSent("w1", [""])).toBe(false);
    expect(played).toEqual(["sent", "sent"]);
  });
});

describe("received", () => {
  it("arriving pings once; the same figures seen again do not ping again", async () => {
    let pm = await fresh();
    expect(pm.announceArriving("w1", "100.00000000", "12.50000000", 12.5, "12.5")).toBe(true);
    expect(pm.announceArriving("w1", "100.00000000", "12.50000000", 12.5, "12.5")).toBe(false);
    // Restarted while the figures are unchanged.
    pm = await fresh();
    expect(pm.announceArriving("w1", "100.00000000", "12.50000000", 12.5, "12.5")).toBe(false);
    expect(played).toEqual(["received"]);
    expect(shown).toEqual([{ kind: "received", amount: "12.5" }]);
  });

  it("the arriving money turning final does not ping again, even after a restart", async () => {
    let pm = await fresh();
    pm.announceArriving("w1", "100.00000000", "12.50000000", 12.5, "12.5");
    pm = await fresh();
    expect(pm.announceSettled("w1", 12.5, "12.5")).toBe(false);
    expect(played).toEqual(["received"]);
  });

  it("final money nobody saw arriving is announced, with its amount", async () => {
    const pm = await fresh();
    expect(pm.announceSettled("w1", 3.25, "3.25")).toBe(true);
    expect(shown).toEqual([{ kind: "received", amount: "3.25" }]);
  });

  it("only the part no arriving ping covered is announced, without a figure matching neither", async () => {
    const pm = await fresh();
    pm.announceArriving("w1", "100", "12.5", 12.5, "12.5");
    expect(pm.announceSettled("w1", 15.75, "15.75")).toBe(true);
    expect(played).toEqual(["received", "received"]);
    expect(shown[1]).toEqual({ kind: "received", amount: undefined });
    // Two payments seen arriving, landing one at a time: both covered.
    pm.announceArriving("w1", "115.75", "1", 1, "1");
    pm.announceArriving("w1", "115.75", "3", 2, "2");
    expect(pm.announceSettled("w1", 1)).toBe(false);
    expect(pm.announceSettled("w1", 2)).toBe(false);
    expect(played).toHaveLength(4);
  });

  it("an arriving ping covers the final rise for three hours, not for ever", async () => {
    const pm = await fresh();
    const t0 = Date.now();
    pm.announceArriving("w1", "100", "5", 5, "5", t0);
    expect(pm.announceSettled("w1", 5, "5", t0 + pm.COVER_MS + 60_000)).toBe(true);
  });

  it("a second payment of the same amount after the first landed still pings", async () => {
    const pm = await fresh();
    expect(pm.announceArriving("w1", "100", "5", 5)).toBe(true);
    expect(pm.announceSettled("w1", 5)).toBe(false);
    // Balance moved on, so the same 0-conf figure again is a new moment.
    expect(pm.announceArriving("w1", "105", "5", 5)).toBe(true);
    expect(played).toEqual(["received", "received"]);
  });

  it("nothing for a zero or negative rise", async () => {
    const pm = await fresh();
    expect(pm.announceArriving("w1", "1", "0", 0)).toBe(false);
    expect(pm.announceSettled("w1", -1)).toBe(false);
    expect(played).toEqual([]);
  });
});

describe("while the page is hidden", () => {
  it("holds the moment and plays it once, a beat after the page is shown", async () => {
    const pm = await fresh();
    setHidden(true);
    pm.announceArriving("w1", "100", "5", 5, "5");
    pm.announceArriving("w1", "100", "8", 3, "3");
    pm.announceSettled("w1", 0.5, "0.5");
    vi.advanceTimersByTime(5_000);
    expect(played).toEqual([]);
    setHidden(false);
    vi.advanceTimersByTime(1_000);
    // Three arrivals while away: one sound, one chip, no single amount to show.
    expect(played).toEqual(["received"]);
    expect(shown).toEqual([{ kind: "received", amount: undefined }]);
    // Shown again later: nothing left to play.
    setHidden(true);
    setHidden(false);
    vi.advanceTimersByTime(1_000);
    expect(played).toEqual(["received"]);
  });

  it("a payment sent and one received while away each get their moment", async () => {
    const pm = await fresh();
    setHidden(true);
    pm.announceSent("w1", [TX]);
    pm.announceArriving("w1", "100", "5", 5, "5");
    setHidden(false);
    vi.advanceTimersByTime(2_000);
    expect(played).toEqual(["sent", "received"]);
    expect(shown).toEqual([{ kind: "sent", amount: undefined }, { kind: "received", amount: "5" }]);
  });

  it("a held moment is still deduplicated: a restart does not replay it", async () => {
    let pm = await fresh();
    setHidden(true);
    pm.announceSent("w1", [TX]);
    setHidden(false);
    vi.advanceTimersByTime(1_000);
    pm = await fresh();
    expect(pm.announceSent("w1", [TX])).toBe(false);
    expect(played).toEqual(["sent"]);
  });
});

describe("the wallet's record is per wallet and swept with it", () => {
  it("is stored under a per-wallet key the removal sweep knows", async () => {
    const pm = await fresh();
    pm.announceSent("tok9", [TX]);
    expect(localStorage.getItem("pay_moments_tok9")).toContain(`tx:${TX}`);
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(`${process.cwd()}/src/walletstate.ts`, "utf8");
    expect(src).toContain('"pay_moments_"');
  });
});
