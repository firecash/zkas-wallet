import { describe, it, expect, afterAll } from "vitest";
import { applyLanguage } from "../src/i18n";
import { serverText } from "../src/lib/failure";

// The browser engine and the vote code throw English. These four reached the screen as English
// in every language (the i18n sweep, 7 Dec): a vote that timed out or was cut off, an engine that
// stopped answering, and a wallet service asking a vote fee above the cap. A slow or cut-off VOTE
// was also told it was a PAYMENT by the payment wording that matched first.
const RAW = {
  slowBrowser: "The vote took too long to prepare in this browser.",
  slowDevice: "The vote took too long to prepare on this device.",
  stopped: "The wallet in this browser was stopped or switched before the vote was finished.",
  stoppedBare: "The wallet in this browser was stopped",
  notRunning: "the wallet in this browser is not running",
  noAnswer: "the wallet in this browser did not answer",
  fee: "the wallet service asked for a larger fee than this wallet signs for a vote; nothing was signed",
};

describe("engine and vote errors are said in the user's language", () => {
  afterAll(async () => {
    await applyLanguage("en");
  });
  it("names a vote, not a payment, in English", async () => {
    await applyLanguage("en");
    expect(serverText(RAW.slowBrowser)).toMatch(/^The vote took too long/);
    expect(serverText(RAW.slowDevice)).toMatch(/^The vote took too long/);
    expect(serverText(RAW.stopped)).toMatch(/before the vote was finished/);
    expect(serverText(RAW.stoppedBare)).toMatch(/before the vote was finished/);
    expect(serverText(RAW.notRunning)).toMatch(/not answering/);
    expect(serverText(RAW.noAnswer)).toMatch(/not answering/);
    expect(serverText(RAW.fee)).toMatch(/higher fee than a vote may cost/);
    // The payment's own wording still wins for a payment.
    expect(serverText("The payment took too long to prepare in this browser. Check History before trying again.")).toMatch(/payment/);
  });
  it("is not English in Russian or Japanese", async () => {
    for (const lang of ["ru", "ja"]) {
      await applyLanguage(lang);
      for (const raw of Object.values(RAW)) {
        const said = serverText(raw);
        expect(said).toBeTruthy();
        expect(said).not.toMatch(/[A-Za-z]{4,}/);
      }
    }
  });
});
