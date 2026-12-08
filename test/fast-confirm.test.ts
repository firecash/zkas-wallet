import { beforeEach, describe, expect, it, vi } from "vitest";

// Owner, 9 Dec: "I sent a tx and it took 7 s while the status was Confirming on the network". The
// payment was in a block within ~1 s; the status poll asked once a second through an index ~2 s
// behind. watchConfirmations asks every 500 ms, the chain API and walletd's own record at once.
const chainTx = vi.fn();
const requestStatus = vi.fn();
vi.mock("../src/api", () => ({ chainTx: (id: string) => chainTx(id), api: { requestStatus: (id: string) => requestStatus(id) } }));

const TX = "a".repeat(64);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  chainTx.mockReset();
  requestStatus.mockReset();
});

async function setup() {
  const { recordSend } = await import("../src/localtx");
  recordSend({ txid: TX, to: "zkas:x", amountFc: 1, feeFc: 0.01, spentFc: 1.01, preFc: 5, ts: Date.now(), rid: "rid-1" });
  return import("../src/lib/fastconfirm");
}

describe("a payment reads Confirmed as soon as the chain has it", () => {
  it("walletd's own 'landed' answers before the index does", async () => {
    const m = await setup();
    chainTx.mockResolvedValue(null); // the index has not caught up
    requestStatus.mockResolvedValueOnce({ state: "sent", transactions: [{ txid: TX, state: "pending" }] });
    requestStatus.mockResolvedValue({ state: "sent", transactions: [{ txid: TX, state: "landed", depth: 1 }] });
    const seen: number[] = [];
    m.watchConfirmations([{ txid: TX, rid: "rid-1" }], (list) => seen.push(list[0].confs ?? 0));
    await vi.advanceTimersByTimeAsync(0);
    expect(m.confirmedNow(TX)).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(m.confirmedNow(TX)).toBe(true);
    expect(seen).toEqual([1]);
    // Done: no more lookups.
    const calls = chainTx.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(chainTx.mock.calls.length).toBe(calls);
  });

  it("the chain API answers for a wallet with no service record (browser mode)", async () => {
    const m = await setup();
    requestStatus.mockRejectedValue(new Error("no walletd"));
    chainTx.mockResolvedValueOnce(null).mockResolvedValue({ confirmations: 2 });
    m.watchConfirmations([{ txid: TX }], () => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(m.confirmedNow(TX)).toBe(true);
    expect(requestStatus).not.toHaveBeenCalled(); // no request id, nothing to ask
  });

  it("asks every 500 ms and gives up after 45 s, leaving the status poll to carry on", async () => {
    const m = await setup();
    chainTx.mockResolvedValue(null);
    requestStatus.mockResolvedValue({ state: "sent", transactions: [{ txid: TX, state: "pending" }] });
    m.watchConfirmations([{ txid: TX, rid: "rid-1" }], () => undefined);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(chainTx.mock.calls.length).toBeGreaterThanOrEqual(4);
    await vi.advanceTimersByTimeAsync(50_000);
    const calls = chainTx.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(chainTx.mock.calls.length).toBe(calls);
    expect(m.confirmedNow(TX)).toBe(false);
  });
});
