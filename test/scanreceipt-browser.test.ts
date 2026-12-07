import { beforeEach, describe, expect, it, vi } from "vitest";

// Moving a wallet out of "Run in this browser" rescanned from genesis on the far side (187 s,
// 518.6 MB of chain files on 7 Dec): the browser engine could adopt a receipt but not write one.
// It writes walletd's format now. Browser mode leaves the base at the ZKas service, so the stash
// must not be read as that service's own receipt when the wallet moves there.
const exportMock = vi.fn();
const importMock = vi.fn();
let browser = true;
vi.mock("../src/api", () => ({
  api: { scanReceiptImport: (r: string) => importMock(r), scanReceiptExport: () => exportMock() },
  getBase: () => "https://wallet.zkas.info/daemon",
}));
vi.mock("../src/webengine", () => ({ browserModeChosen: () => browser }));

async function fresh() {
  vi.resetModules();
  return import("../src/scanreceipt");
}

describe("a scan carried out of the browser", () => {
  beforeEach(() => {
    localStorage.clear();
    exportMock.mockReset();
    importMock.mockReset();
    browser = true;
  });

  it("is stashed as the browser's and handed to the ZKas service it moves to", async () => {
    const m = await fresh();
    exportMock.mockResolvedValueOnce({ receipt: "5a4b", bytes: 2, notes: 0, scannedDaa: 11_584_776, anchorLeaves: 9, lowBlock: "ab".repeat(32) });
    expect(await m.captureScanReceipt("zkas:me")).toBe(true);
    const st = JSON.parse(localStorage.getItem("zkas_scan_receipt_v1")!);
    expect(st.from).toBe(m.BROWSER_FROM);
    expect(st.lowBlock).toBe("ab".repeat(32));
    // Still in browser mode: the engine here does not adopt through the service route.
    expect(await m.adoptScanReceipt("zkas:me")).toBe(false);
    // Moved: the service (same base the browser mode left in place) takes it.
    browser = false;
    importMock.mockResolvedValueOnce({ adopted: true, notes: 0, scannedDaa: 11_584_776 });
    expect(await m.adoptScanReceipt("zkas:me")).toBe(true);
    expect(importMock).toHaveBeenCalledWith("5a4b");
  });

  it("is not stashed when the engine refuses (coins too far behind): the move goes on without it", async () => {
    const m = await fresh();
    exportMock.mockRejectedValueOnce(new Error("the coins' witnesses are 9000000 leaves behind; too far to climb for a receipt"));
    expect(await m.captureScanReceipt("zkas:me")).toBe(false);
    expect(m.haveScanReceipt("zkas:me")).toBe(false);
  });

  it("a service's own receipt still names the service", async () => {
    browser = false;
    const m = await fresh();
    exportMock.mockResolvedValueOnce({ receipt: "5a4b", bytes: 2, notes: 0, scannedDaa: 5, anchorLeaves: 1 });
    await m.captureScanReceipt("zkas:me");
    expect(JSON.parse(localStorage.getItem("zkas_scan_receipt_v1")!).from).toBe("https://wallet.zkas.info/daemon");
  });
});
