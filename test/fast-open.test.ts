import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import "../src/i18n";
import { walletStatus } from "../src/status";

// Create, open and browser-mode timing fixes (5 Dec): the pieces that are pure enough to pin.

const base = { online: true, synced: true, scannedBlocks: 1000, chainLen: 1000, warming: false, haveConfirmedBalance: true, etaSeconds: null };

describe("a new wallet with nothing in it is ready to receive, not finishing up", () => {
  it("synced, no coins, daemon not yet able to spend: Ready to receive", () => {
    const v = walletStatus({ ...base, spendReady: false, holdsCoins: false });
    expect(v.label).toBe("Ready to receive");
    expect(v.phase).toBe("ready");
    expect(v.tone).toBe("ok");
    // Still cannot pay: the Send screen explains, nothing claims otherwise.
    expect(v.canSpend).toBe(false);
    expect(v.balanceIsFinal).toBe(true);
  });

  it("the same wallet WITH coins keeps the honest Finishing up", () => {
    const v = walletStatus({ ...base, spendReady: false, holdsCoins: true });
    expect(v.label).toBe("Finishing up");
    expect(v.phase).toBe("almost-ready");
    expect(v.canSpend).toBe(false);
  });

  it("unknown holdings (absent) never claim ready-to-receive", () => {
    expect(walletStatus({ ...base, spendReady: false }).label).toBe("Finishing up");
  });

  it("does not hide catching up, opening or offline behind it", () => {
    expect(walletStatus({ ...base, synced: false, scannedBlocks: 500, spendReady: false, holdsCoins: false }).label).not.toBe("Ready to receive");
    expect(walletStatus({ ...base, synced: false, scannedBlocks: 0, loading: true, spendReady: false, holdsCoins: false }).phase).toBe("opening");
    expect(walletStatus({ ...base, online: false, spendReady: false, holdsCoins: false }).phase).toBe("offline");
  });

  it("a wallet that can spend is plainly Ready whatever it holds", () => {
    const v = walletStatus({ ...base, spendReady: true, holdsCoins: false });
    expect(v.label).toBe("Ready");
    expect(v.canSpend).toBe(true);
  });
});

describe("browser mode keeps a catching-up sync alive, and only then", () => {
  it("catching up: starting, chain files, and the tip before the first synced", async () => {
    const { catchingUp } = await import("../src/webengine");
    expect(catchingUp({ phase: "starting", scanned: 0, tip: 0 }, false)).toBe(true);
    expect(catchingUp({ phase: "files", scanned: 10, tip: 5000 }, false)).toBe(true);
    expect(catchingUp({ phase: "tip", scanned: 4990, tip: 5000 }, false)).toBe(true);
    expect(catchingUp({ phase: "synced", scanned: 5000, tip: 5000 }, false)).toBe(false);
    expect(catchingUp({ phase: "error", scanned: 5000, tip: 5000 }, false)).toBe(false);
    expect(catchingUp(null, false)).toBe(false);
  });

  it("following the tip after synced is not catching up (no screen held on every block)", async () => {
    const { catchingUp, CATCHUP_GAP_BLOCKS } = await import("../src/webengine");
    expect(catchingUp({ phase: "tip", scanned: 4990, tip: 5000 }, true)).toBe(false);
    // ...but a laptop waking hours later is.
    expect(catchingUp({ phase: "tip", scanned: 1000, tip: 1000 + CATCHUP_GAP_BLOCKS + 1 }, true)).toBe(true);
  });

  it("holds a shared Web Lock while catching up and lets it go once synced", async () => {
    const requests: { name: string; mode?: string; release: Promise<unknown> }[] = [];
    const locks = {
      request: vi.fn((name: string, opts: { mode?: string }, cb: () => Promise<unknown>) => {
        const release = cb();
        requests.push({ name, mode: opts.mode, release });
        return release;
      }),
    };
    const wakeRelease = vi.fn(async () => undefined);
    const wakeLock = { request: vi.fn(async () => ({ released: false, release: wakeRelease })) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    Object.defineProperty(navigator, "wakeLock", { value: wakeLock, configurable: true });
    // The engine's worker, replaced: the page only needs its messages.
    const posted: unknown[] = [];
    class FakeWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      postMessage(m: unknown) {
        posted.push(m);
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", FakeWorker);
    vi.resetModules();
    vi.doMock("../src/signer", async (orig) => ({ ...(await orig<typeof import("../src/signer")>()), fvkHex: async () => "ab".repeat(96) }));
    vi.doMock("../src/webengine/store", () => ({ walletIdFor: async () => "id", deleteCheckpoint: async () => undefined }));
    const eng = await import("../src/webengine");
    let w: FakeWorker | null = null;
    const Orig = FakeWorker;
    vi.stubGlobal(
      "Worker",
      class extends Orig {
        constructor() {
          super();
          w = this;
        }
      },
    );
    await eng.startBrowserEngine("11".repeat(32), 1, () => undefined);
    expect(locks.request).toHaveBeenCalledTimes(1);
    expect(requests[0].name).toBe("zkas-browser-sync");
    expect(requests[0].mode).toBe("shared");
    expect(wakeLock.request).toHaveBeenCalledWith("screen");
    const send = (phase: string, scanned: number, tip: number) =>
      w!.onmessage!({ data: { type: "status", status: { phase, scanned, tip, birthday: 1, balanceSompi: "0", notes: 0 } } } as MessageEvent);
    send("files", 10, 5000);
    expect(locks.request, "one lock for the whole catch-up").toHaveBeenCalledTimes(1);
    let released = false;
    void requests[0].release.then(() => (released = true));
    send("synced", 5000, 5000);
    await Promise.resolve();
    await Promise.resolve();
    expect(released).toBe(true);
    expect(wakeRelease).toHaveBeenCalled();
    // Following the tip afterwards takes no new lock.
    send("tip", 4995, 5001);
    send("synced", 5001, 5001);
    expect(locks.request).toHaveBeenCalledTimes(1);
    eng.stopBrowserEngine();
    vi.unstubAllGlobals();
    vi.doUnmock("../src/signer");
    vi.doUnmock("../src/webengine/store");
  });
});

describe("the first status is started at boot and adopted once", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(() => vi.restoreAllMocks());

  it("adopted by the first poll while fresh, for the same wallet and service", async () => {
    const api = await import("../src/api");
    const s = vi.spyOn(api.api, "status").mockResolvedValue({ has_wallet: false, daa_score: 77 } as never);
    api.prefetchStatus();
    expect(s).toHaveBeenCalledTimes(1);
    const p = api.takePrefetchedStatus();
    expect(p).not.toBeNull();
    expect((await p!).daa_score).toBe(77);
    expect(api.takePrefetchedStatus(), "once only").toBeNull();
  });

  it("not adopted when stale, or when the wallet or service changed", async () => {
    const api = await import("../src/api");
    vi.spyOn(api.api, "status").mockResolvedValue({ has_wallet: false } as never);
    api.prefetchStatus();
    expect(api.takePrefetchedStatus(Date.now() + api.BOOT_STATUS_FRESH_MS + 1)).toBeNull();
    api.prefetchStatus();
    localStorage.setItem("wallet_token", "ff".repeat(16));
    expect(api.takePrefetchedStatus()).toBeNull();
    api.prefetchStatus();
    localStorage.setItem("walletd_base", "https://elsewhere.example/daemon");
    expect(api.takePrefetchedStatus()).toBeNull();
  });

  it("mints the token before the request, so the answer is about the token the poll will check", async () => {
    const api = await import("../src/api");
    vi.spyOn(api.api, "status").mockResolvedValue({ has_wallet: false } as never);
    expect(localStorage.getItem("wallet_token")).toBeNull();
    api.prefetchStatus();
    expect(localStorage.getItem("wallet_token")).toMatch(/^[0-9a-f]{32}$/);
    expect(api.takePrefetchedStatus()).not.toBeNull();
  });
});

describe("a new wallet's birthday reuses a fresh poll", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it("recentDaaScore: the tip a live answer reported, only while fresh", async () => {
    const api = await import("../src/api");
    expect(api.recentDaaScore(5_000)).toBeNull();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ has_wallet: false, address: null, network: "mainnet", daa_score: 123456, synced: false, scanned_blocks: 0, chain_len: 0, balance_sompi: "0", balance_fc: "0", note_count: 0, updated_unix: 0, error: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await api.api.status();
    expect(api.recentDaaScore(5_000)).toBe(123456);
    expect(api.recentDaaScore(5_000, Date.now() + 5_001)).toBeNull();
    // Another service: not its tip.
    localStorage.setItem("walletd_base", "https://elsewhere.example/daemon");
    expect(api.recentDaaScore(5_000)).toBeNull();
    fetchSpy.mockRestore();
  });
});
