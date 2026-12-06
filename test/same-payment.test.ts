import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// L1: a remembered request id is kept 24 h, so a deliberate repeat payment (same figure, same
// address) within a day was treated as a retry and walletd's "already sent" for the EARLIER
// transaction was accepted. Now the id is reused without asking only while the payment is plainly
// the same one; an older one is a question for the user.

const TO = "zkas:qexample";
const MIN = 60_000;

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});
afterEach(() => vi.useRealTimers());

async function load() {
  const nc = await import("../src/noncustodial");
  const sj = await import("../src/lib/sendjob");
  return { nc, sj };
}

describe("is this the same payment as before?", () => {
  it("nothing remembered: a new payment", async () => {
    const { nc } = await load();
    const intent = nc.paymentIntent(TO, 1.5, undefined, "", false);
    expect(nc.retryStanding(intent)).toEqual({ kind: "none" });
    expect(nc.requestIdFor(intent).retry).toBe(false);
  });

  it("an unknown outcome a few minutes ago is retried without asking", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const { nc } = await load();
    const intent = nc.paymentIntent(TO, 1.5, undefined, "", false);
    nc.rememberUnknownSubmit(intent, "rid-1");
    vi.setSystemTime(Date.now() + 10 * MIN);
    expect(nc.retryStanding(intent)).toEqual({ kind: "retry", rid: "rid-1" });
    expect(nc.requestIdFor(intent)).toEqual({ rid: "rid-1", retry: true });
  });

  it("a fresh Send marker that names the id keeps it a retry even after the window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const { nc, sj } = await load();
    const intent = nc.paymentIntent(TO, 1.5, undefined, "", false);
    nc.rememberUnknownSubmit(intent, "rid-1");
    vi.setSystemTime(Date.now() + 40 * MIN);
    localStorage.setItem("zkas_send_marker", JSON.stringify({ token: "tokA", to: TO, amountFc: 1.5, at: Date.now() - MIN, rid: "rid-1" }));
    expect(sj.loadSendMarker()?.rid).toBe("rid-1");
    expect(nc.retryStanding(intent).kind).toBe("retry");
  });

  it("an older one (outside the window, no marker naming it) asks; Same reuses the id", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T08:00:00Z"));
    const { nc } = await load();
    const intent = nc.paymentIntent(TO, 1.5, undefined, "", false);
    nc.rememberUnknownSubmit(intent, "rid-1");
    const at = Date.now();
    vi.setSystemTime(at + 3 * 3600_000);
    expect(nc.retryStanding(intent)).toEqual({ kind: "ask", rid: "rid-1", at });
    nc.answerSamePayment(intent, true);
    expect(nc.retryStanding(intent)).toEqual({ kind: "retry", rid: "rid-1" });
    expect(nc.requestIdFor(intent)).toEqual({ rid: "rid-1", retry: true });
  });

  it("New forgets the old id: the payment goes out under a new one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T08:00:00Z"));
    const { nc } = await load();
    const intent = nc.paymentIntent(TO, 1.5, undefined, "", false);
    nc.rememberUnknownSubmit(intent, "rid-1");
    vi.setSystemTime(Date.now() + 3 * 3600_000);
    nc.answerSamePayment(intent, false);
    expect(nc.retryStanding(intent)).toEqual({ kind: "none" });
    const next = nc.requestIdFor(intent);
    expect(next.retry).toBe(false);
    expect(next.rid).not.toBe("rid-1");
  });

  it("a marker for ANOTHER payment does not make an old id a retry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T08:00:00Z"));
    const { nc } = await load();
    const intent = nc.paymentIntent(TO, 1.5, undefined, "", false);
    nc.rememberUnknownSubmit(intent, "rid-1");
    vi.setSystemTime(Date.now() + 3 * 3600_000);
    localStorage.setItem("zkas_send_marker", JSON.stringify({ token: "tokA", to: "zkas:qother", amountFc: 2, at: Date.now(), rid: "rid-9" }));
    expect(nc.retryStanding(intent).kind).toBe("ask");
  });

  it("the Send screen asks at Review, before the Confirm screen; the PIN comes after Review", async () => {
    const { readFileSync } = await import("node:fs");
    const app = readFileSync("src/App.tsx", "utf8");
    const i = app.indexOf("const review = async (sameAnswered = false)");
    expect(i).toBeGreaterThan(0);
    const end = app.indexOf("const approve = async (", i);
    expect(end).toBeGreaterThan(i);
    const body = app.slice(i, end);
    expect(body.indexOf("retryStanding(intent)")).toBeGreaterThan(0);
    expect(body.indexOf("retryStanding(intent)")).toBeLessThan(body.indexOf("setConfirming(true)"));
    // B3 (A4 F32): no PIN at Review. Send on the Review screen asks it, on a step naming the payment.
    expect(body).not.toContain('protect("send"');
    expect(app.slice(end, end + 1200)).toContain('protect("send"');
    expect(app).toContain("answerSamePayment(sameAsk.intent, true)");
    expect(app).toContain("answerSamePayment(sameAsk.intent, false)");
  });
});
