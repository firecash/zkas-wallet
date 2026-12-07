// Where the payment sounds start (src/sounds.ts):
// - a context that is not running is started by an ACTIVATION gesture (pointerup, touchend,
//   click, key), not by a finger's pointerdown, which Chrome and Safari do not count;
// - a sound asked for while the context is suspended plays once it runs (within a few
//   seconds), and not at all after that;
// - the Android app plays through the native player, and Web Audio only when it is missing;
// - nothing at all with the switch off.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nativePlays: string[] = [];
let nativeAvailable = false;
let nativeAnswer: () => Promise<unknown> = () => Promise.resolve({ played: true });
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => (nativeAvailable ? "android" : "web"), isPluginAvailable: () => nativeAvailable, isNativePlatform: () => nativeAvailable },
  registerPlugin: () => ({ play: ({ kind }: { kind: string }) => (nativePlays.push(kind), nativeAnswer()) }),
}));

let started: number[];
let resumes: number;
let made: FakeContext[];
class FakeContext {
  state: "suspended" | "running" | "interrupted" = "suspended";
  currentTime = 0;
  sampleRate = 48000;
  destination = {};
  private listeners: (() => void)[] = [];
  /// What resume() does: start, or stay put (no activation).
  static allow = false;
  constructor() {
    made.push(this);
  }
  addEventListener(_: string, f: () => void) {
    this.listeners.push(f);
  }
  set(state: FakeContext["state"]) {
    this.state = state;
    this.listeners.forEach((f) => f());
  }
  resume() {
    resumes++;
    if (FakeContext.allow) this.set("running");
    return Promise.resolve();
  }
  createOscillator() {
    return { type: "", frequency: { value: 0 }, connect: () => undefined, start: (t: number) => started.push(t), stop: () => undefined };
  }
  createGain() {
    return { gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: () => undefined };
  }
}

type S = typeof import("../src/sounds");
async function fresh(): Promise<S> {
  vi.resetModules();
  return await import("../src/sounds");
}
const oscillators = (s: S, kind: "sent" | "received") => s.SOUNDS[kind].reduce((n, st) => n + st.partials.length, 0);

beforeEach(() => {
  localStorage.clear();
  started = [];
  resumes = 0;
  made = [];
  FakeContext.allow = false;
  nativeAvailable = false;
  nativePlays.length = 0;
  nativeAnswer = () => Promise.resolve({ played: true });
  vi.stubGlobal("AudioContext", FakeContext);
});
afterEach(() => vi.unstubAllGlobals());

describe("unlocking", () => {
  it("a finger's pointerdown does not count; touchend / click / pointerup / key do", async () => {
    const s = await fresh();
    const stop = s.unlockAudio();
    document.dispatchEvent(new Event("pointerdown"));
    expect(resumes).toBe(0);
    for (const g of ["touchend", "click", "pointerup", "keydown"]) {
      const before = resumes;
      document.dispatchEvent(new Event(g));
      expect(resumes, g).toBe(before + 1);
    }
    // Once running, gestures stop touching it.
    FakeContext.allow = true;
    document.dispatchEvent(new Event("click"));
    const n = resumes;
    document.dispatchEvent(new Event("click"));
    expect(resumes).toBe(n);
    stop();
  });

  it("an interrupted context (iOS after a call) is armed again and restarted by the next tap", async () => {
    const s = await fresh();
    const stop = s.unlockAudio();
    FakeContext.allow = true;
    document.dispatchEvent(new Event("touchend"));
    expect(made[0].state).toBe("running");
    made[0].set("interrupted");
    const n = resumes;
    document.dispatchEvent(new Event("touchend"));
    expect(resumes).toBe(n + 1);
    expect(made[0].state).toBe("running");
    stop();
  });
});

describe("playing", () => {
  it("plays at once on a running context", async () => {
    const s = await fresh();
    FakeContext.allow = true;
    s.playSound("received");
    await Promise.resolve();
    expect(started).toHaveLength(oscillators(s, "received"));
  });

  it("a sound asked for while suspended plays when the context starts, once", async () => {
    const s = await fresh();
    s.unlockAudio();
    s.playSound("sent");
    expect(started).toHaveLength(0);
    FakeContext.allow = true;
    document.dispatchEvent(new Event("touchend"));
    await Promise.resolve();
    expect(started).toHaveLength(oscillators(s, "sent"));
    made[0].set("suspended");
    made[0].set("running");
    expect(started).toHaveLength(oscillators(s, "sent"));
  });

  it("a sound that could not start within a few seconds is dropped, not played late", async () => {
    vi.useFakeTimers();
    const s = await fresh();
    s.unlockAudio();
    s.playSound("received");
    vi.advanceTimersByTime(9_000);
    FakeContext.allow = true;
    document.dispatchEvent(new Event("click"));
    expect(started).toHaveLength(0);
    vi.useRealTimers();
  });

  it("nothing with the switch off", async () => {
    const s = await fresh();
    s.setSoundsOn(false);
    FakeContext.allow = true;
    s.playSound("sent");
    expect(made).toHaveLength(0);
    expect(started).toHaveLength(0);
  });
});

describe("the Android app", () => {
  it("plays through the native player, not Web Audio", async () => {
    nativeAvailable = true;
    const s = await fresh();
    s.unlockAudio();
    s.playSound("received");
    await Promise.resolve();
    expect(nativePlays).toEqual(["received"]);
    expect(made).toHaveLength(0);
  });

  it("a phone on silent stays silent: the native answer is final", async () => {
    nativeAvailable = true;
    nativeAnswer = () => Promise.resolve({ played: false, reason: "silent" });
    const s = await fresh();
    s.playSound("sent");
    await new Promise((r) => setTimeout(r, 0));
    expect(made).toHaveLength(0);
  });

  it("a shell without the native player falls back to Web Audio", async () => {
    nativeAvailable = true;
    nativeAnswer = () => Promise.reject(new Error("not implemented"));
    FakeContext.allow = true;
    const s = await fresh();
    s.playSound("sent");
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toHaveLength(oscillators(s, "sent"));
  });
});
