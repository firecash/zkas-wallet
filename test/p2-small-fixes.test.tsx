// rc34 audit P2-24 (typed-PIN field unnamed for screen readers) and P2-33 (a QR data URL cached
// for every address ever shown, never pruned).
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

afterEach(cleanup);

describe("small fixes", () => {
  it("the typed-PIN field is named by its label", async () => {
    localStorage.clear();
    const { TypedLockGate } = await import("../src/TypedLockGate");
    render(<TypedLockGate intro="" onVerified={() => {}} />);
    expect(screen.getByLabelText(/Your app lock (PIN|passphrase)/)).toBeTruthy();
  });

  it("keeps one cached address QR", async () => {
    localStorage.clear();
    const { cacheQr } = await import("../src/App");
    cacheQr("zkas:a", "data:a");
    cacheQr("zkas:b", "data:b");
    cacheQr("zkas:b", "data:b2");
    const qr = Object.keys({ ...localStorage }).filter((k) => k.startsWith("qr_"));
    expect(qr).toEqual(["qr_zkas:b"]);
    expect(localStorage.getItem("qr_zkas:b")).toBe("data:b2");
  });
});
