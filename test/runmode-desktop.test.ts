// B3 (A2 defect 4): on the desktop, Tor never moves the wallet silently. The engine on this
// computer has no Tor route, so Tor means the ZKas wallet service through its onion: the screen
// asks first (WhereItRuns `torDesktopAsk`), and the switch records the choice so it survives a
// restart. Choosing "On this computer" again drops the remote base and restarts the engine.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setNodeSource = vi.fn(async (mode: string, addr?: string) => {
  localStorage.removeItem("desktop_remote_base");
  return { mode, node_addr: addr ?? "seed.zkas.info:16110", base: "http://127.0.0.1:8501" };
});
const capture = vi.fn(async () => true);

vi.mock("../src/desktop", async (orig) => ({ ...(await orig<typeof import("../src/desktop")>()), isDesktop: () => true, setNodeSource: (m: string, a?: string) => setNodeSource(m, a), desktopConfigCached: () => ({ mode: "remote" }) }));
vi.mock("../src/scanreceipt", async (orig) => ({ ...(await orig<typeof import("../src/scanreceipt")>()), captureScanReceipt: () => capture() }));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return { ...actual, findReachableDaemon: async (raw: string) => raw.replace(/\/$/, ""), loadStatusCache: () => ({ address: "zkas:qdesk" }) };
});

beforeEach(() => {
  localStorage.clear();
  setNodeSource.mockClear();
  capture.mockClear();
});

describe("desktop: where the wallet runs", () => {
  it("On this computer is the engine reading the public node; Tor is the service's onion", async () => {
    const { runMode, switchRunMode } = await import("../src/runmode");
    expect(runMode({ mode: "remote" })).toEqual({ where: "device", tor: false });
    expect(runMode({ mode: "local" })).toEqual({ where: "own", tor: false });
    await switchRunMode({ where: "service", tor: true }, { timeoutMessage: "t" });
    expect(capture).toHaveBeenCalled();
    expect(localStorage.getItem("desktop_remote_base")).toMatch(/\.onion\/daemon$/);
    expect(runMode({ mode: "remote" })).toEqual({ where: "service", tor: true });
    // Back to this computer: the remote base is dropped, the engine restarted on the public node.
    const r = await switchRunMode({ where: "device" }, { timeoutMessage: "t" });
    expect(r.reload).toBe(false);
    expect(setNodeSource).toHaveBeenCalledWith("remote", undefined);
    expect(localStorage.getItem("desktop_remote_base")).toBeNull();
  });

  it("the screen asks before Tor moves a wallet that runs on this computer", () => {
    const src = readFileSync("src/WhereItRuns.tsx", "utf8");
    const i = src.indexOf("const toggleTor = (on: boolean) => {");
    const body = src.slice(i, src.indexOf("\n  };\n", i));
    expect(body).toMatch(/if \(desktop\) \{[\s\S]*if \(on && mode\.where !== "service"\) \{\s*setDesktopTorAsk\(true\);\s*return;/);
    expect(src).toContain('t("whereRuns.torDesktopAsk")');
  });
});
