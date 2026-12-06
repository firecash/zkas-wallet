// A4 F32 / A1 2.5c: the payment PIN is asked AFTER Review, inside the Send sheet, on a step that
// names the amount and the recipient being approved. The policy itself (protect, the ticket, the
// allowance, one PIN check) is unchanged and covered by pin-policy.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const app = readFileSync("src/App.tsx", "utf8");
const fn = (name: string) => {
  const i = app.indexOf(`const ${name} = async (`);
  expect(i).toBeGreaterThan(0);
  return app.slice(i, app.indexOf("\n  };\n", i));
};

describe("PIN after Review", () => {
  it("Review opens the Review screen without asking for the PIN", () => {
    const review = fn("review");
    expect(review).not.toMatch(/protect\(|pinWillBeAsked\(/);
    expect(review).toContain("setConfirming(true)");
  });

  it("Send on Review asks the PIN on its own step when the policy wants it, else takes the lease and sends", () => {
    const approve = fn("approve");
    expect(approve).toMatch(/if \(sendInFlight\.current\) return;/);
    expect(approve).toMatch(/pinWillBeAsked\("send", amountSompi\)[\s\S]*setPinStep\(/);
    expect(approve).toMatch(/reviewLease\.current = await protect\("send", \{ amountSompi \}\)/);
    expect(approve.indexOf("protect(")).toBeLessThan(approve.indexOf("doSend("));
    expect(app).toContain("onClick={() => void approve(fragmented, reservedHit)}");
    expect(app).not.toContain("onClick={() => void doSend(fragmented, reservedHit)}");
  });

  it("the PIN step names the payment, uses the typed-PIN gate, and Cancel returns to Review", () => {
    const i = app.indexOf("if (confirming && pinStep) {");
    expect(i).toBeGreaterThan(0);
    const view = app.slice(i, app.indexOf("\n  }\n", i));
    expect(view).toContain('t("pinPolicy.ask.send")');
    expect(view).toContain("sumLine(amt, to.trim())");
    expect(view).toMatch(/<TypedLockGate[^>]*onVerified=\{\(\) => void pinApproved\(\)\}[^>]*onCancel=\{\(\) => setPinStep\(null\)\}/);
    // The fingerprint sentence only where a fingerprint is enrolled.
    expect(view).toContain('isBiometricConfigured() ? t("pinPolicy.explain") : ""');
    // The PIN's ticket becomes the payment's lease, then the payment runs.
    const ok = fn("pinApproved");
    expect(ok.indexOf('protect("send"')).toBeLessThan(ok.indexOf("reviewLease.current = lease"));
    expect(ok.indexOf("reviewLease.current = lease")).toBeLessThan(ok.indexOf("doSend("));
  });
});
