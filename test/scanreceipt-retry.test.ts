import { beforeEach, describe, expect, it, vi } from "vitest";

// 7 Dec: after a move the phone registered the wallet from genesis and read the whole chain
// again (518 MB of chain files) although a finished scan was carried. A wallet registered from
// genesis scans at full speed at once, walletd refuses a receipt when the wallet moved while it
// checked it ("advanced while the receipt was being checked; retry"), and the app dropped the
// stash, its only copy, on that first refusal.
const importMock = vi.fn();
vi.mock("../src/api", () => ({
  api: { scanReceiptImport: (r: string) => importMock(r), scanReceiptExport: vi.fn() },
  getBase: () => "http://engine",
}));
vi.mock("../src/webengine", () => ({ browserModeChosen: () => false }));

const KEY = "zkas_scan_receipt_v1";
const stash = (extra: Record<string, unknown> = {}) =>
  localStorage.setItem(KEY, JSON.stringify({ address: "zkas:me", receipt: "ab", scannedDaa: 100, at: Date.now(), from: "http://hosted", ...extra }));
const err = (httpStatus: number, message: string, walletdError = true) => Object.assign(new Error(message), { httpStatus, walletdError });

async function fresh() {
  vi.resetModules();
  return import("../src/scanreceipt");
}

describe("a carried scan survives a refusal that can pass", () => {
  beforeEach(() => {
    localStorage.clear();
    importMock.mockReset();
  });

  it("keeps the stash when the wallet moved while walletd checked it, and adopts on the next try", async () => {
    stash();
    const m = await fresh();
    importMock.mockRejectedValueOnce(err(409, "the wallet advanced while the receipt was being checked; retry"));
    expect(await m.adoptScanReceipt("zkas:me")).toBe(false);
    expect(m.haveScanReceipt("zkas:me")).toBe(true);
    // Not again within the retry gap (the poll asks every second).
    expect(await m.adoptScanReceipt("zkas:me")).toBe(false);
    expect(importMock).toHaveBeenCalledTimes(1);
    vi.useFakeTimers({ now: Date.now() + 11_000 });
    importMock.mockResolvedValueOnce({ adopted: true, notes: 3, scannedDaa: 100 });
    expect(await m.adoptScanReceipt("zkas:me")).toBe(true);
    expect(m.haveScanReceipt("zkas:me")).toBe(false);
    vi.useRealTimers();
  });

  it("keeps the stash while a payment from the wallet is still settling", async () => {
    stash();
    const m = await fresh();
    importMock.mockRejectedValueOnce(err(409, "a payment from this wallet is still settling; adopt the receipt once it is confirmed"));
    expect(await m.adoptScanReceipt("zkas:me")).toBe(false);
    expect(m.haveScanReceipt("zkas:me")).toBe(true);
  });

  it("keeps it on no answer and on a node that cannot place it yet", async () => {
    for (const e of [Object.assign(new Error("t"), { timedOut: true }), err(502, "node unreachable; a receipt cannot be placed without it"), err(404, "no wallet loaded")]) {
      localStorage.clear();
      stash();
      const m = await fresh();
      importMock.mockRejectedValueOnce(e);
      await m.adoptScanReceipt("zkas:me");
      expect(m.haveScanReceipt("zkas:me")).toBe(true);
    }
  });

  it("drops it when the refusal is final", async () => {
    for (const e of [
      err(400, "this receipt's commitment tree does not match the chain at the block it resumes from"),
      err(409, "this wallet has already scanned to DAA 200; the receipt only reaches 100"),
      err(404, "Not Found", false),
    ]) {
      localStorage.clear();
      stash();
      const m = await fresh();
      importMock.mockRejectedValueOnce(e);
      await m.adoptScanReceipt("zkas:me");
      expect(m.haveScanReceipt("zkas:me")).toBe(false);
    }
  });

  it("gives up after a bounded number of tries", async () => {
    stash({ tries: 11 });
    const m = await fresh();
    importMock.mockRejectedValueOnce(err(409, "the wallet advanced while the receipt was being checked; retry"));
    await m.adoptScanReceipt("zkas:me");
    expect(m.haveScanReceipt("zkas:me")).toBe(false);
  });

  it("asks one import at a time", async () => {
    stash();
    const m = await fresh();
    let done!: (v: unknown) => void;
    importMock.mockReturnValueOnce(new Promise((r) => (done = r)));
    const a = m.adoptScanReceipt("zkas:me");
    const b = m.adoptScanReceipt("zkas:me");
    done({ adopted: true });
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    expect(importMock).toHaveBeenCalledTimes(1);
  });
});
