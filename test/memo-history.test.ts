import { afterEach, describe, expect, it, vi } from "vitest";

// Memos in History, on every mode: the device's own record of a send fills the chain row the
// engine could not complete; a stranger's memo is cleaned before it is shown and cannot become
// a spreadsheet formula; and the send / receive sounds can be switched off.

import { historyCsv } from "../src/App";
import { withDeviceDetails } from "../src/history";
import { safeText } from "../src/lib/safetext";
import { playSound, setSoundsOn, soundsOn, SOUNDS } from "../src/sounds";
import { animationsOn, setAnimationsOn, showFx } from "../src/fx";
import type { ChainHistoryRow } from "../src/api";

const row = (over: Partial<ChainHistoryRow> = {}): ChainHistoryRow => ({
  kind: "sent",
  txid: "aa",
  daaScore: 10,
  timestamp: 1_000,
  amountSompi: 50_000_000,
  amountZkas: 0.5,
  feeSompi: 1_000,
  recipient: null,
  memo: null,
  ...over,
});

describe("a sent row completed from this device's record", () => {
  it("names the recipient and memo the engine could not read (a private send)", () => {
    const r = withDeviceDetails(row(), { to: "zkas:bob", memo: "rent march" }, safeText);
    expect(r.recipient).toBe("zkas:bob");
    expect(r.memo).toBe("rent march");
  });

  it("never overrides what the chain says", () => {
    const r = withDeviceDetails(row({ recipient: "zkas:carol", memo: "from chain" }), { to: "zkas:bob", memo: "typed" }, safeText);
    expect([r.recipient, r.memo]).toEqual(["zkas:carol", "from chain"]);
  });

  it("leaves a consolidation alone", () => {
    const merge = row({ amountSompi: 0, amountZkas: 0 });
    expect(withDeviceDetails(merge, { to: "zkas:me" }, safeText).recipient).toBeNull();
  });

  it("touches only sent rows", () => {
    const recv = row({ kind: "received" });
    expect(withDeviceDetails(recv, { to: "zkas:bob", memo: "x" }, safeText)).toEqual(recv);
  });

  it("cleans a stranger's memo: no bidi override, no invisible characters", () => {
    const evil = "pay‮txe.exe​ invoice";
    const r = withDeviceDetails(row({ kind: "received", memo: evil }), undefined, safeText);
    expect(r.memo).not.toMatch(/[‮​]/);
    expect(r.memo).toContain("invoice");
  });
});

describe("history export", () => {
  it("cannot be turned into a spreadsheet formula by a memo", () => {
    const csv = historyCsv([row({ kind: "received", memo: "=HYPERLINK(\"http://x\")" }), row({ txid: "bb", memo: "+1+1" }), row({ txid: "cc", memo: "@SUM(A1)" }), row({ txid: "dd", memo: "-2" })]);
    for (const line of csv.split("\n").slice(1)) {
      const memoCell = line.split(",")[6];
      expect(memoCell.startsWith("\"'")).toBe(true);
    }
    expect(historyCsv([row({ memo: "plain text" })])).toContain("\"plain text\"");
  });
});

describe("sound effects", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("are on unless switched off, and the switch sticks", () => {
    expect(soundsOn()).toBe(true);
    setSoundsOn(false);
    expect(soundsOn()).toBe(false);
    setSoundsOn(true);
    expect(soundsOn()).toBe(true);
  });

  it("never throw without Web Audio", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(() => playSound("sent")).not.toThrow();
  });

  it("play one tone per note, and nothing when off", () => {
    const started: number[] = [];
    class FakeContext {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = () => Promise.resolve();
      createOscillator() {
        return { type: "", frequency: { value: 0 }, connect: () => undefined, start: (t: number) => started.push(t), stop: () => undefined };
      }
      createGain() {
        return { gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: () => undefined };
      }
    }
    vi.stubGlobal("AudioContext", FakeContext);
    setSoundsOn(false);
    playSound("received");
    expect(started).toHaveLength(0);
    setSoundsOn(true);
    playSound("received");
    // One oscillator per partial of every strike.
    expect(started).toHaveLength(SOUNDS.received.reduce((n, st) => n + st.partials.length, 0));
  });
});

describe("payment animations", () => {
  afterEach(() => localStorage.clear());

  it("are on unless switched off, and show nothing when off", () => {
    const seen: string[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<{ kind: string }>).detail.kind);
    window.addEventListener("zkas-fx", on);
    expect(animationsOn()).toBe(true);
    showFx("sent", "1");
    setAnimationsOn(false);
    showFx("received", "2");
    window.removeEventListener("zkas-fx", on);
    expect(seen).toEqual(["sent"]);
  });

  it("make the balance card glow on arrival", () => {
    const card = document.createElement("div");
    card.className = "card balance";
    document.body.appendChild(card);
    showFx("received", "5");
    expect(card.classList.contains("fx-in")).toBe(true);
    card.remove();
  });
});
