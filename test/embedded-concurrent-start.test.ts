// P1-7 (rc34 audit): two ensureEmbedded calls in flight at once. Call A (mount) has started the
// engine on node X; call B (a node change) asks for node Y while the engine still reports "not
// running". B used to await A's start and then record Y, Tor and fast-sync as what the engine
// runs, while it dialled X until the next restart (owner log 7 Dec: two starts 5 s apart on
// two nodes). B now waits for A and restarts with its own settings.
import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({
  running: false,
  port: 0,
  node: "",
  starts: [] as string[],
  stops: 0,
  pending: [] as Array<() => void>,
}));

vi.mock("@capacitor/core", async (orig) => ({
  ...(await orig<typeof import("@capacitor/core")>()),
  registerPlugin: () => ({
    status: async () => ({ running: engine.running, port: engine.port }),
    start: (o: { nodeAddr: string }) =>
      new Promise<{ port: number }>((resolve) => {
        engine.starts.push(o.nodeAddr);
        engine.pending.push(() => {
          engine.running = true;
          engine.port = 40000 + engine.starts.length;
          engine.node = o.nodeAddr;
          resolve({ port: engine.port });
        });
      }),
    stop: async () => {
      engine.stops++;
      engine.running = false;
      engine.port = 0;
    },
    setDebugLogs: async () => undefined,
  }),
}));

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  engine.running = false; engine.port = 0; engine.node = ""; engine.starts = []; engine.stops = 0; engine.pending = [];
});
// After the import: the real @capacitor/core installs its own web `Capacitor` global.
async function load() {
  const m = await import("../src/embedded");
  (globalThis as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "android" };
  return m;
}

describe("two engine starts at once", () => {
  it("a second start for another node restarts the engine on that node instead of adopting the first", async () => {
    const { ensureEmbedded, embeddedNode } = await load();
    const a = ensureEmbedded("10.0.0.1:16110");
    await flush();
    expect(engine.starts).toEqual(["10.0.0.1:16110"]);
    const b = ensureEmbedded("10.0.0.2:16110");
    await flush();
    engine.pending.shift()!(); // A's start binds its port
    await a;
    await flush();
    // B restarted the engine on its own node.
    expect(engine.stops).toBe(1);
    expect(engine.starts).toEqual(["10.0.0.1:16110", "10.0.0.2:16110"]);
    engine.pending.shift()!();
    const url = await b;
    expect(engine.node).toBe("10.0.0.2:16110");
    expect(url).toBe(`http://127.0.0.1:${engine.port}`);
    expect(embeddedNode()).toBe("10.0.0.2:16110");
  });

  it("two starts for the same settings share one start", async () => {
    const { ensureEmbedded } = await load();
    const a = ensureEmbedded("10.0.0.3:16110");
    const b = ensureEmbedded("10.0.0.3:16110");
    await flush();
    engine.pending.shift()!();
    expect(await a).toBe(await b);
    expect(engine.starts).toEqual(["10.0.0.3:16110"]);
    expect(engine.stops).toBe(0);
  });
});
