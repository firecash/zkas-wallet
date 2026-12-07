// B3 (A2 3.2, C1-C2): one model of where the wallet runs, one switch.
//
// A table over every (from, to, Tor) pair on the web and on Android: the keys each switch writes,
// that the scan is ALWAYS asked of the service being left (it used to be skipped going from the
// ZKas service to an own server, and leaving the browser), and that a failed start puts back
// every key it changed. `runMode()` reads the stored keys and writes nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.fn(async (_address?: string | null) => true);
const reach = vi.fn(async (raw: string, _token?: string, _ms?: number) => {
  if (raw.includes("down")) throw new Error("refused");
  return raw.includes(".onion") ? raw.replace(/\/$/, "") : raw.startsWith("http") ? raw.replace(/\/$/, "") : `https://${raw}`;
});
const ensure = vi.fn(async (_node?: string, tor?: boolean) => {
  if (failEngine) throw new Error("engine did not start");
  try {
    if (tor) localStorage.setItem("wallet_embedded_tor", "1");
    else localStorage.removeItem("wallet_embedded_tor");
  } catch {
    /* jsdom always has storage */
  }
  return "http://127.0.0.1:18990";
});
const stop = vi.fn(async () => undefined);
let failEngine = false;

vi.mock("../src/scanreceipt", async (orig) => ({ ...(await orig<typeof import("../src/scanreceipt")>()), captureScanReceipt: (a?: string | null) => capture(a) }));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return { ...actual, findReachableDaemon: (r: string, t?: string, m?: number) => reach(r, t, m), loadStatusCache: () => ({ address: "zkas:qtest" }) };
});
vi.mock("../src/embedded", async (orig) => {
  const actual = await orig<typeof import("../src/embedded")>();
  return { ...actual, ensureEmbedded: (n?: string, t?: boolean) => ensure(n, t), stopEmbedded: () => stop() };
});
vi.mock("../src/bgsync", async (orig) => ({ ...(await orig<typeof import("../src/bgsync")>()), bgSyncReconfigure: async () => undefined, markBackgroundPromptPending: () => undefined }));

const ONION = "http://plqu6zzg5u6lkofv76m3pnnxzbaus6pgs4thced4wejdroi7z7exd6qd.onion/daemon";

function android(on: boolean) {
  const g = globalThis as { Capacitor?: unknown };
  if (on) g.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android" };
  else delete g.Capacitor;
}

type Start = "service" | "tor" | "own" | "device";
function setStart(start: Start, phone: boolean) {
  localStorage.clear();
  localStorage.setItem("wallet_token", "tok");
  if (start === "tor") localStorage.setItem("walletd_base", ONION);
  if (start === "own") {
    localStorage.setItem("walletd_base", "https://wallet.example.com");
    localStorage.setItem("walletd_bearer", "secret");
  }
  if (start === "device") {
    if (phone) {
      localStorage.setItem("wallet_service_embedded", "1");
      localStorage.setItem("walletd_base", "http://127.0.0.1:18990");
    } else localStorage.setItem("wallet_browser_engine", "1");
  }
}

beforeEach(() => {
  capture.mockClear();
  reach.mockClear();
  ensure.mockClear();
  stop.mockClear();
  failEngine = false;
  sessionStorage.clear();
});

describe("runMode reads where the wallet runs from the stored keys", () => {
  it.each([
    ["service", false, { where: "service", tor: false }],
    ["tor", false, { where: "service", tor: true }],
    ["own", false, { where: "own", tor: false }],
    ["device", false, { where: "device", tor: false }],
    ["device", true, { where: "device", tor: false }],
  ] as const)("%s (phone %s)", async (start, phone, want) => {
    android(phone);
    setStart(start, phone);
    const before = JSON.stringify({ ...localStorage });
    const { runMode } = await import("../src/runmode");
    expect(runMode(null)).toEqual(want);
    expect(JSON.stringify({ ...localStorage })).toBe(before);
    android(false);
  });
});

const TARGETS = [
  { name: "device", target: { where: "device" as const } },
  { name: "device+tor", target: { where: "device" as const, tor: true } },
  { name: "service", target: { where: "service" as const, tor: false } },
  { name: "service+tor", target: { where: "service" as const, tor: true } },
  { name: "own", target: { where: "own" as const, address: "https://mine.example.org", bearer: "tkn", name: "mine" } },
];

describe("switchRunMode: every pair carries the scan and writes the target's keys", () => {
  for (const phone of [false, true]) {
    for (const start of ["service", "tor", "own", "device"] as Start[]) {
      for (const { name, target } of TARGETS) {
        if (!phone && name === "device+tor") continue; // the web has no Tor switch
        it(`${phone ? "android" : "web"}: ${start} -> ${name}`, async () => {
          android(phone);
          setStart(start, phone);
          const { switchRunMode, runMode, movingState } = await import("../src/runmode");
          const r = await switchRunMode(target, { timeoutMessage: "timeout" });
          // The scan is asked of the service being left, whatever it is.
          expect(capture).toHaveBeenCalledWith("zkas:qtest");
          expect(r.reload).toBe(true);
          const m = runMode(null);
          if (name.startsWith("device")) {
            expect(m.where).toBe("device");
            if (phone) {
              expect(localStorage.getItem("wallet_service_embedded")).toBe("1");
              expect(localStorage.getItem("walletd_base")).toBe("http://127.0.0.1:18990");
              expect(m.tor).toBe(name === "device+tor");
            } else expect(localStorage.getItem("wallet_browser_engine")).toBe("1");
          } else if (name === "service") {
            expect(m).toEqual({ where: "service", tor: false });
            expect(localStorage.getItem("walletd_base")).toBeNull();
            expect(localStorage.getItem("walletd_bearer")).toBeNull();
            expect(localStorage.getItem("wallet_service_embedded")).toBeNull();
            expect(localStorage.getItem("wallet_browser_engine")).toBeNull();
          } else if (name === "service+tor") {
            expect(m).toEqual({ where: "service", tor: true });
            expect(localStorage.getItem("walletd_base")).toBe(ONION);
          } else {
            expect(m).toEqual({ where: "own", tor: false });
            expect(localStorage.getItem("walletd_base")).toBe("https://mine.example.org");
            expect(localStorage.getItem("walletd_bearer")).toBe("tkn");
            expect(localStorage.getItem("wallet_service_embedded")).toBeNull();
            expect(localStorage.getItem("wallet_browser_engine")).toBeNull();
          }
          // "Moving your wallet" is left for the screen after the reload.
          expect(movingState()?.to).toBe(target.where);
          android(false);
        });
      }
    }
  }
});

describe("a failed start changes nothing", () => {
  it("own server that does not answer: every key back, the wallet still where it was", async () => {
    for (const phone of [false, true]) {
      for (const start of ["service", "tor", "device"] as Start[]) {
        android(phone);
        setStart(start, phone);
        if (start === "device" && phone) localStorage.setItem("wallet_embedded_tor", "1");
        const before = { ...localStorage };
        const { switchRunMode, SwitchFailed, movingState } = await import("../src/runmode");
        await expect(switchRunMode({ where: "own", address: "https://down.example.org" }, { timeoutMessage: "timeout" })).rejects.toBeInstanceOf(SwitchFailed);
        expect({ ...localStorage }).toEqual(before);
        expect(movingState()).toBeNull();
        android(false);
      }
    }
  });

  it("the phone engine that does not start: the ZKas service keys are put back", async () => {
    android(true);
    setStart("tor", true);
    const before = { ...localStorage };
    failEngine = true;
    const { switchRunMode } = await import("../src/runmode");
    await expect(switchRunMode({ where: "device" }, { timeoutMessage: "timeout" })).rejects.toThrow("engine did not start");
    expect({ ...localStorage }).toEqual(before);
    android(false);
  });

  it("a phone engine that fails or times out on the way in is stopped, not left starting (rc34 P2-40)", async () => {
    android(true);
    setStart("service", true);
    failEngine = true;
    stop.mockClear();
    const { switchRunMode } = await import("../src/runmode");
    await expect(switchRunMode({ where: "device" }, { timeoutMessage: "timeout" })).rejects.toThrow("engine did not start");
    expect(stop).toHaveBeenCalled();
    failEngine = false;
    android(false);
  });

  it("Tor that cannot be reached says so (the Tor help), and changes nothing", async () => {
    android(true);
    setStart("service", true);
    reach.mockImplementationOnce(async () => {
      throw new Error("no tor");
    });
    const before = { ...localStorage };
    const { switchRunMode } = await import("../src/runmode");
    await expect(switchRunMode({ where: "service", tor: true }, { timeoutMessage: "timeout" })).rejects.toMatchObject({ needTor: true });
    expect({ ...localStorage }).toEqual(before);
    android(false);
  });
});

describe("first run sends nothing before Continue, and carries nothing", () => {
  it("the ZKas service at first run makes no request at all", async () => {
    android(true);
    localStorage.clear();
    const { switchRunMode } = await import("../src/runmode");
    const r = await switchRunMode({ where: "service", tor: false }, { timeoutMessage: "t", firstRun: true });
    expect(r.reload).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(reach).not.toHaveBeenCalled();
    android(false);
  });
});
