// P1-8 (rc34 audit): Android Chrome and an iPhone home-screen web app have no page-level
// Notification constructor; `new Notification()` throws "Illegal constructor" and the empty
// catch hid it. Alerts now go through the service worker's showNotification.
import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyOs } from "../src/toast";

const g = globalThis as unknown as { Notification?: unknown };
const realSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");

function mobileChrome(reg: { showNotification: (t: string, o: NotificationOptions) => Promise<void> } | undefined) {
  g.Notification = Object.assign(
    function Illegal() {
      throw new TypeError("Failed to construct 'Notification': Illegal constructor.");
    },
    { permission: "granted" },
  );
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => reg } });
}

afterEach(() => {
  delete g.Notification;
  if (realSw) Object.defineProperty(navigator, "serviceWorker", realSw);
  else delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
});

describe("payment alerts", () => {
  it("are shown through the service worker where the constructor is illegal", async () => {
    const show = vi.fn(async () => undefined);
    mobileChrome({ showNotification: show });
    notifyOs("Payment received", "+1 ZKAS");
    await new Promise((r) => setTimeout(r, 0));
    expect(show).toHaveBeenCalledWith("Payment received", expect.objectContaining({ body: "+1 ZKAS" }));
  });

  it("fall back to the constructor where no worker is registered (desktop browsers)", async () => {
    const made: string[] = [];
    g.Notification = Object.assign(function N(this: unknown, t: string) { made.push(t); }, { permission: "granted" });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => undefined } });
    notifyOs("Payment received", "+1 ZKAS");
    await new Promise((r) => setTimeout(r, 0));
    expect(made).toEqual(["Payment received"]);
  });

  it("say nothing without permission", async () => {
    const show = vi.fn(async () => undefined);
    mobileChrome({ showNotification: show });
    (g.Notification as { permission: string }).permission = "default";
    notifyOs("x", "y");
    await new Promise((r) => setTimeout(r, 0));
    expect(show).not.toHaveBeenCalled();
  });
});
