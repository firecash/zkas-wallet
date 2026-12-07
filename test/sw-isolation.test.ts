import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

// public/sw.js serves the app cross-origin isolated (COOP/COEP) only after the page said the
// wallet runs in this browser, so the engine can load its multi-threaded build without any
// server header. Run the real worker against fake caches and network.
function load(fetchImpl?: (url: string) => Promise<Response>, R: typeof Response = Response) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const stores = new Map<string, Map<string, Response>>();
  const caches = {
    open: async (n: string) => {
      if (!stores.has(n)) stores.set(n, new Map());
      const m = stores.get(n)!;
      return {
        match: async (k: string | Request) => m.get(typeof k === "string" ? k : new URL(k.url).pathname)?.clone(),
        put: async (k: string | Request, r: Response) => void m.set(typeof k === "string" ? k : new URL(k.url).pathname, r),
        delete: async (k: string) => m.delete(k),
        addAll: async () => undefined,
      };
    },
    match: async (k: string | Request) => {
      for (const m of stores.values()) {
        const r = m.get(typeof k === "string" ? k : new URL(k.url).pathname);
        if (r) return r.clone();
      }
      return undefined;
    },
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
  };
  const self = { addEventListener: (t: string, f: (e: unknown) => void) => (handlers[t] = f), location: { origin: "https://w.test" }, skipWaiting: () => undefined, clients: { claim: () => undefined } };
  const fetch = async (req: { url?: string } | string) =>
    fetchImpl ? fetchImpl(typeof req === "string" ? req : String(req.url)) : new Response("<html>", { headers: { "content-type": "text/html", "content-security-policy": "default-src 'none'" } });
  vm.runInNewContext(readFileSync("public/sw.js", "utf8"), { self, caches, fetch, Response: R, Headers, URL, Promise });
  const nav = async (path = "/") => {
    let out: Promise<Response> | undefined;
    handlers.fetch({ request: { method: "GET", url: `https://w.test${path}`, mode: path === "/" ? "navigate" : "no-cors" }, respondWith: (p: Promise<Response>) => (out = p) });
    return out ? await out : undefined;
  };
  const flag = async (on: boolean) => {
    let done: Promise<unknown> | undefined;
    let ack: unknown;
    handlers.message({ data: { type: "coi", on }, ports: [{ postMessage: (m: unknown) => (ack = m) }], waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    return ack;
  };
  return { nav, flag, handlers, caches, stores };
}

describe("service worker cross-origin isolation", () => {
  it("adds nothing until the page asks", async () => {
    const w = load();
    const r = (await w.nav())!;
    expect(r.headers.get("cross-origin-embedder-policy")).toBeNull();
    expect(r.headers.get("cross-origin-opener-policy")).toBeNull();
  });

  it("isolates pages and assets once asked, keeping every other header", async () => {
    const w = load();
    expect(await w.flag(true)).toEqual({ ok: true });
    const r = (await w.nav())!;
    expect(r.headers.get("cross-origin-embedder-policy")).toBe("credentialless");
    expect(r.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(await r.text()).toBe("<html>");
    const a = (await w.nav("/assets/worker-x.js"))!;
    expect(a.headers.get("cross-origin-embedder-policy")).toBe("credentialless");
  });

  it("turns off again, and the choice survives a new release's cache purge", async () => {
    const w = load();
    await w.flag(true);
    let done: Promise<unknown> | undefined;
    w.handlers.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect((await w.nav())!.headers.get("cross-origin-embedder-policy")).toBe("credentialless");
    await w.flag(false);
    expect((await w.nav())!.headers.get("cross-origin-embedder-policy")).toBeNull();
  });

  it("never touches the wallet service, chain or gateway requests", async () => {
    const w = load();
    await w.flag(true);
    expect(await w.nav("/chain-gateway/tip")).toBeUndefined();
    expect(await w.nav("/api/status")).toBeUndefined();
  });

  // wallet.zkas.info sends COOP same-origin + COEP require-corp itself (Safari and Firefox honour
  // require-corp, not credentialless): the worker must never replace or weaken them.
  const SERVER = { "content-type": "text/html", "cross-origin-embedder-policy": "require-corp", "cross-origin-opener-policy": "same-origin" };

  it("passes the server's own COOP/COEP through untouched, even with the flag on", async () => {
    const w = load(async () => new Response("<html>", { headers: SERVER }));
    await w.flag(true);
    const r = (await w.nav())!;
    expect(r.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(r.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("stamps the server's headers on a cached copy made before the server sent them", async () => {
    let server = false;
    const w = load(async (url) => new Response(url.endsWith(".js") ? "js" : "<html>", { headers: server ? SERVER : { "content-type": "text/html" } }));
    // The old server: the worker caches an asset (and the page) without the headers.
    expect((await w.nav("/assets/worker-x.js"))!.headers.get("cross-origin-embedder-policy")).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    // The server now isolates: the next page navigation says so, and the cached asset follows.
    server = true;
    expect((await w.nav())!.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    const a = (await w.nav("/assets/worker-x.js"))!;
    expect(await a.text()).toBe("js");
    expect(a.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(a.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("serves the offline copy of the page with the server's last headers", async () => {
    let online = true;
    const w = load(async () => {
      if (!online) throw new TypeError("offline");
      return new Response("<html>", { headers: SERVER });
    });
    await w.nav();
    await new Promise((r) => setTimeout(r, 0));
    online = false;
    // A cached copy without the headers (as one stored before the server sent them would be).
    (await w.caches.open([...w.stores.keys()].find((k) => k.startsWith("zkas-wallet-shell"))!)).put("/", new Response("<html>"));
    const r = (await w.nav())!;
    expect(r.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
  });

  it("forgets the server's headers when the server stops sending them", async () => {
    let server = true;
    const w = load(async () => new Response("<html>", { headers: server ? SERVER : { "content-type": "text/html" } }));
    await w.nav();
    server = false;
    expect((await w.nav())!.headers.get("cross-origin-embedder-policy")).toBeNull();
    expect((await w.nav("/assets/worker-x.js"))!.headers.get("cross-origin-embedder-policy")).toBeNull();
  });
});

describe("service worker offline cache (rc34 audit P1-19, P2-42)", () => {
  it("caches an asset even when the response is stamped for isolation", async () => {
    // A browser refuses to clone a response whose body stream another Response has taken
    // (the stamp's `new Response(response.body)`); Node's does not, so that rule is added here.
    class BrowserResponse extends Response {
      clone(): Response {
        if (this.bodyUsed || this.body?.locked) throw new TypeError("Response body is already used");
        return super.clone();
      }
    }
    const w = load(async () => new BrowserResponse("console.log(1)", { headers: { "content-type": "text/javascript" } }), BrowserResponse);
    await w.flag(true);
    // The shell cache opens from disk, later than the stamp has taken the body.
    const open = w.caches.open;
    w.caches.open = async (n: string) => {
      if (n !== "zkas-wallet-flags") await new Promise((r) => setTimeout(r, 5));
      return open(n);
    };
    const a = (await w.nav("/assets/index-x.js"))!;
    expect(await a.text()).toBe("console.log(1)");
    await new Promise((r) => setTimeout(r, 30));
    const cached = [...w.stores.values()].find((m) => m.has("/assets/index-x.js"));
    expect(cached).toBeTruthy();
    expect(await cached!.get("/assets/index-x.js")!.text()).toBe("console.log(1)");
  });

  it("does not keep a failed page as the offline page", async () => {
    let status = 200;
    const w = load(async () => new Response(status === 200 ? "<html>good" : "bad gateway", { status }));
    await w.nav();
    await new Promise((r) => setTimeout(r, 10));
    status = 502;
    await w.nav();
    await new Promise((r) => setTimeout(r, 10));
    const page = [...w.stores.values()].find((m) => m.has("/"))!.get("/")!;
    expect(await page.clone().text()).toBe("<html>good");
  });
});

describe("service worker precache (rc34: a screen first opened offline failed to import its chunk)", () => {
  it("fetches the stamped route chunks at install, and a failing one does not stop the install", async () => {
    const handlers: Record<string, (e: unknown) => void> = {};
    const put = new Map<string, string>();
    const cache = {
      addAll: async () => undefined,
      add: async (u: string) => {
        if (u.includes("missing")) throw new TypeError("404");
        put.set(u, "ok");
      },
    };
    const caches = { open: async () => cache, keys: async () => [], delete: async () => true, match: async () => undefined };
    const self = { addEventListener: (t: string, f: (e: unknown) => void) => (handlers[t] = f), location: { origin: "https://w.test" }, skipWaiting: () => undefined, clients: { claim: () => undefined } };
    const src = readFileSync("public/sw.js", "utf8");
    expect(src).toContain("[] /*__SW_PRECACHE__*/");
    vm.runInNewContext(src.replace("[] /*__SW_PRECACHE__*/", JSON.stringify(["/assets/Explorer-a.js", "/assets/missing-b.js", "/assets/Vote-c.js"])), { self, caches, fetch, Response, Headers, URL, Promise });
    let done: Promise<unknown> | undefined;
    handlers.install({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect([...put.keys()].sort()).toEqual(["/assets/Explorer-a.js", "/assets/Vote-c.js"]);
  });

  it("the build stamps the list: route chunks in, translations and big payloads out", () => {
    const cfg = readFileSync("vite.config.ts", "utf8");
    expect(cfg).toContain('.replace("[] /*__SW_PRECACHE__*/", JSON.stringify(precacheList()))');
    expect(cfg).toMatch(/LOCALE_CHUNK\.test\(n\)/);
  });
});
