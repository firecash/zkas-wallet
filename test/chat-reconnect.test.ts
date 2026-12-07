import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// "Try again" (and a wake or network change) calls connect() on a client whose socket may still be
// open, or whose backoff timer is still pending. Each call used to open ANOTHER socket and leave
// the old one running: the relay kept seeing the IP after chat was closed, frames arrived twice,
// and the old socket's onclose nulled the new one, so posting said "offline" while a socket was
// open.

class FakeSocket {
  static all: FakeSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    // Browsers fire close asynchronously.
    setTimeout(() => this.onclose?.(), 0);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

beforeEach(() => {
  FakeSocket.all = [];
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("chat client reconnect", () => {
  it("Try again closes the socket it replaces, and the old one's close does not touch the new one", async () => {
    const { ChatClient } = await import("../src/chatclient");
    const states: string[] = [];
    const events: string[] = [];
    const c = new ChatClient("zkas-global", (e) => events.push(e.id), (s) => states.push(s));
    c.connect();
    FakeSocket.all[0].open();
    c.connect();
    expect(FakeSocket.all).toHaveLength(2);
    expect(FakeSocket.all[0].closed).toBe(true);
    FakeSocket.all[1].open();
    await vi.advanceTimersByTimeAsync(5);
    // The old socket's close came after the new one opened: still live, nothing scheduled.
    expect(c.live).toBe(true);
    expect(states.at(-1)).toBe("live");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(2);
    // A frame still arriving on the old socket is not delivered a second time.
    const ev = { id: "e1", pubkey: "p", kind: 1, created_at: 1, tags: [], content: "x", sig: "" };
    FakeSocket.all[0].onmessage?.({ data: JSON.stringify(["EVENT", "room", ev]) });
    FakeSocket.all[1].onmessage?.({ data: JSON.stringify(["EVENT", "room", ev]) });
    expect(events).toEqual(["e1"]);
    c.close();
  });

  it("a pending backoff timer is cancelled by connect(), so it cannot open a second socket later", async () => {
    const { ChatClient } = await import("../src/chatclient");
    const c = new ChatClient("zkas-global", () => {}, () => {});
    c.connect();
    // The relay drops the socket: a retry is scheduled.
    FakeSocket.all[0].readyState = 3;
    FakeSocket.all[0].onclose?.();
    c.connect();
    expect(FakeSocket.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(2);
    c.close();
  });

  it("close() leaves no socket and no timer behind", async () => {
    const { ChatClient } = await import("../src/chatclient");
    const c = new ChatClient("zkas-global", () => {}, () => {});
    c.connect();
    FakeSocket.all[0].open();
    c.close();
    expect(FakeSocket.all[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("reconnect() skips the wait after a wake but leaves a live socket alone", async () => {
    const { ChatClient } = await import("../src/chatclient");
    const c = new ChatClient("zkas-global", () => {}, () => {});
    c.connect();
    FakeSocket.all[0].open();
    c.reconnect();
    expect(FakeSocket.all).toHaveLength(1);
    FakeSocket.all[0].readyState = 3;
    FakeSocket.all[0].onclose?.();
    // Backoff pending (1 s or more); the device comes back online and asks now.
    c.reconnect();
    expect(FakeSocket.all).toHaveLength(2);
    c.close();
  });
});
