// The A3 speed budget (wallet-ux-final/A3-speed.md §9) as far as it can be held in unit tests:
// how much renders, how many rows are mounted, how often the slow work runs. The timing lines
// (INP, long tasks, idle CPU) are measured by perf/ against a production build.
import { Profiler, useState } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryList, HISTORY_WINDOW, type HistoryFormat, type HistoryListRow } from "../src/HistoryList";
import type { LocalTx } from "../src/localtx";
import { MASK, setBalancesHidden } from "../src/hidebal";

const FMT: HistoryFormat = {
  confBadge: () => "",
  fmtClock: (ms) => new Date(ms).toISOString().slice(11, 16),
  dayLabel: (d) => (d === null ? "undated" : new Date(d).toISOString().slice(0, 10)),
  localTxToRow: (tx: LocalTx) => ({ kind: "sent", txid: tx.txid, daaScore: 0, timestamp: tx.ts, amountSompi: 0, amountZkas: tx.amountFc, feeSompi: 0 }) as never,
};
const LOOKUPS = { name: (_a: string | null | undefined, f: string) => f, label: () => "" };

function rows(n: number): HistoryListRow[] {
  const now = Date.now();
  return Array.from({ length: n }, (_, i) => ({
    t: "chain" as const,
    ts: now - i * 3_700_000,
    daaScore: 1_000_000 - i,
    row: { kind: i % 3 === 1 ? "sent" : "received", txid: i.toString(16).padStart(64, "0"), daaScore: 1_000_000 - i, timestamp: now - i * 3_700_000, amountSompi: 1e8, amountZkas: 1, feeSompi: 0 } as never,
  }));
}

/** A History stand-in: its own state (the open payment) changes, the list's props do not. */
function Host({ list, limit, hide = false, onRender, fmt = FMT }: { list: HistoryListRow[]; limit: number; hide?: boolean; onRender: () => void; fmt?: HistoryFormat }) {
  const [, setDetail] = useState<unknown>(null);
  (globalThis as { __openDetail?: (v: unknown) => void }).__openDetail = setDetail;
  return (
    <div className="txlist">
      <Profiler id="rows" onRender={onRender}>
        <HistoryList rows={list} limit={limit} resetKey="all|" foldVotes hide={hide} price={null} justSent={null} lookups={LOOKUPS} fmt={fmt} onOpen={setDetail} />
      </Profiler>
    </div>
  );
}

describe("History rows (A3 budget: Show all with 5,000 rows under 3,000 DOM nodes)", () => {
  let observed: Element[] = [];
  beforeEach(() => {
    observed = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
        observe(el: Element) {
          observed.push(el);
          (this as unknown as { el: Element }).el = el;
        }
        disconnect() {}
        fire() {
          this.cb([{ isIntersecting: true }]);
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("mounts one window of rows for Show all, not all 5,000", () => {
    const { container } = render(<Host list={rows(5000)} limit={Infinity} onRender={() => {}} />);
    expect(container.querySelectorAll(".txrow").length).toBe(HISTORY_WINDOW);
    expect(container.querySelectorAll("*").length).toBeLessThan(3000);
    expect(observed.length).toBe(1);
  });

  it("shows the first page only when Show all is off", () => {
    const { container } = render(<Host list={rows(500)} limit={50} onRender={() => {}} />);
    expect(container.querySelectorAll(".txrow").length).toBe(50);
  });

  it("does not render the rows again when the parent's own state changes (opening a payment)", () => {
    // Every chain row asks for its time once per render: that counts row renders.
    let rowRenders = 0;
    const fmt: HistoryFormat = { ...FMT, fmtClock: (ms) => (rowRenders++, FMT.fmtClock(ms)) };
    const list = rows(500);
    const { container, rerender } = render(<Host list={list} limit={50} onRender={() => {}} fmt={fmt} />);
    expect(rowRenders).toBe(50);
    act(() => (globalThis as { __openDetail?: (v: unknown) => void }).__openDetail?.({ txid: "x" }));
    expect(rowRenders).toBe(50);
    // The eye masks every row's amount without rendering the rows: only their amount, who, memo
    // and label parts follow it (A3: 152 ms for the eye with 50 rows at 4x, 2,848 ms at 5,000).
    act(() => setBalancesHidden(true));
    rerender(<Host list={list} limit={50} hide onRender={() => {}} fmt={fmt} />);
    expect(rowRenders).toBe(50);
    expect(container.querySelectorAll(".txrow-amt")[0].textContent).toBe(MASK);
    expect(container.textContent).not.toContain("+ 1");
    act(() => setBalancesHidden(false));
    expect(container.querySelectorAll(".txrow-amt")[0].textContent).not.toBe(MASK);
  });

  it("keeps row keys when a new row arrives on top, so the list is not remounted", () => {
    const list = rows(60);
    const { container, rerender } = render(<Host list={list.slice(1)} limit={50} onRender={() => {}} />);
    const second = container.querySelectorAll(".txrow")[0];
    rerender(<Host list={list} limit={50} onRender={() => {}} />);
    // The row that was first is now second, and is the same DOM node.
    expect(container.querySelectorAll(".txrow")[1]).toBe(second);
  });
});

describe("history without IntersectionObserver", () => {
  it("shows every row rather than stopping at the first window", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { container } = render(<Host list={rows(250)} limit={Infinity} onRender={() => {}} />);
    expect(container.querySelectorAll(".txrow").length).toBe(250);
    vi.unstubAllGlobals();
  });
});

describe("idle storage writes (A3 budget: 5 a minute)", () => {
  it("does not rewrite an unchanged balance baseline", async () => {
    const { saveBaseline } = await import("../src/receipts");
    saveBaseline(77);
    const spy = vi.spyOn(Storage.prototype, "setItem");
    for (let i = 0; i < 60; i++) saveBaseline(77);
    expect(spy).not.toHaveBeenCalled();
    saveBaseline(78);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe("Review: which account of a phrase owns the address", () => {
  it("derives once per session, not on every Review", async () => {
    vi.resetModules();
    const accountAddress = vi.fn(async (_m: string, _n: string, i: number) => `zkas:acct${i}`);
    vi.doMock("../src/signer", () => ({ accountAddress, addressFromSeed: vi.fn(), accountSeedHex: vi.fn() }));
    const { phraseAccountFor } = await import("../src/lib/deviceseed");
    const phrase = "abandon ".repeat(11) + "about";
    expect(await phraseAccountFor(phrase, "zkas:acct3")).toBe(3);
    expect(accountAddress).toHaveBeenCalledTimes(4);
    expect(await phraseAccountFor(phrase, "zkas:acct3")).toBe(3);
    expect(accountAddress).toHaveBeenCalledTimes(4);
    // A phrase that owns nothing: twenty derivations once, then none.
    expect(await phraseAccountFor(phrase, "zkas:someoneelse")).toBe(null);
    expect(accountAddress).toHaveBeenCalledTimes(24);
    expect(await phraseAccountFor(phrase, "zkas:someoneelse")).toBe(null);
    expect(accountAddress).toHaveBeenCalledTimes(24);
    vi.doUnmock("../src/signer");
  });
});

describe("QR scanner (A3 budget: 25 % of the main thread)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("looks at most 8 times a second, answers once, and stops", async () => {
    vi.useFakeTimers();
    let looks = 0;
    let answer: string | null = null;
    vi.stubGlobal(
      "BarcodeDetector",
      Object.assign(
        class {
          async detect() {
            looks++;
            return answer ? [{ rawValue: answer }] : [];
          }
        },
        { getSupportedFormats: async () => ["qr_code"] },
      ),
    );
    const { startQrDecode } = await import("../src/lib/qrscan");
    const video = document.createElement("video");
    Object.defineProperty(video, "readyState", { value: 4 });
    const onCode = vi.fn();
    const stop = startQrDecode(video, onCode);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(looks).toBeGreaterThan(8);
    expect(looks).toBeLessThanOrEqual(17);
    answer = "zkas:found";
    await vi.advanceTimersByTimeAsync(300);
    expect(onCode).toHaveBeenCalledTimes(1);
    expect(onCode).toHaveBeenCalledWith("zkas:found");
    const after = looks;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(looks).toBe(after);
    stop();
  });
});
