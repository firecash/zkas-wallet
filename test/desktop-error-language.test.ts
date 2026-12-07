import { readFileSync } from "node:fs";
import { describe, it, expect, afterAll } from "vitest";
import { applyLanguage } from "../src/i18n";
import { failureText, serverText } from "../src/lib/failure";
import { fmtDuration, fmtRate, fmtCount } from "../src/lib/syncrate";

// The desktop shell (src-tauri/src/lib.rs) answers in English, and its screens showed those
// answers raw in every language. They are said in the person's language where they cross into
// the app; an English message nobody recognised gets a translated headline with the words after.

// Every plain `Err("…".into())` the shell returns.
const LITERALS = [...readFileSync("src-tauri/src/lib.rs", "utf8").matchAll(/Err\("([^"]+)"\.into\(\)\)/g)].map((m) => m[1]);

// A sample of the formatted ones, as they arrive.
const FORMATTED = [
  "cannot reach the wallet service at https://example.org/daemon: connection refused",
  "cannot reach the Tor wallet service. Start Tor (or Tor Browser) on this computer and try again — tried 127.0.0.1:9050 and 127.0.0.1:9150. Last error: refused",
  "cannot reach embedded wallet engine on port 8443: connection refused",
  "cannot start the wallet engine: cannot bind 127.0.0.1:8443: in use",
  "node address must be host:port, e.g. 127.0.0.1:16110 (got \"x\")",
  "node at 127.0.0.1:16110 is still syncing. The wallet remains on its previous source so its balance cannot become partial.",
  "cannot connect to node RPC at 127.0.0.1:16110: refused",
  "node RPC at 127.0.0.1:16110 did not answer within 20s",
  "another node is already using 127.0.0.1:16110; stop it or choose Existing node",
  "port 8080 is already in use (refused). Something is already serving the chain API there — most likely a copy of the explorer that is still running. Stop it, or restart the app, and try again.",
  "cannot write backup: disk full",
  "cannot open /home/x/a.json: denied",
  "the price feed returned an error: 502",
  "cannot reach explorer: timeout",
  "invalid kaspa payout address: bad checksum",
  "node at 1.2.3.4:16110 holds shielded history only from DAA 900; it is still filling it in from peers — watch the node log for \"shielded history: … % … left\" and retry when it says VERIFIED; or keep the wallet on the public node",
];

describe("desktop shell errors are said in the user's language", () => {
  afterAll(async () => {
    await applyLanguage("en");
  });
  it("recognises every plain error the shell returns", async () => {
    await applyLanguage("de");
    expect(LITERALS.length).toBeGreaterThan(30);
    const missed = [...LITERALS, ...FORMATTED].filter((raw) => serverText(raw) === null);
    expect(missed).toEqual([]);
  });
  it("says them in German and Russian, naming the screens' own choices", async () => {
    await applyLanguage("de");
    expect(failureText("wrong passphrase")).toBe("Falsches Passwort.");
    expect(failureText("another node is already using 127.0.0.1:16110; stop it or choose Existing node")).toContain("Bestehende Node");
    await applyLanguage("ru");
    expect(failureText(new Error("cannot reach the wallet service at https://x: refused"))).toMatch(/сервисом кошелька/);
  });
  it("keeps the meaning of a change that was rolled back", async () => {
    await applyLanguage("de");
    const t = failureText("node RPC at 127.0.0.1:16110 timed out; wallet connection was not changed; restored the previous wallet connection");
    expect(t).toContain("Die Node ist nicht erreichbar");
    expect(t).toContain("wiederhergestellt");
  });
  it("puts a translated headline before English nobody recognised, and leaves English alone in English", async () => {
    await applyLanguage("de");
    expect(failureText("the frobnicator could not be found")).toBe("Das hat nicht geklappt. Details: the frobnicator could not be found");
    // A message already in German passes through.
    expect(failureText("Bitte erneut versuchen")).toBe("Bitte erneut versuchen");
    await applyLanguage("en");
    expect(failureText("the frobnicator could not be found")).toBe("the frobnicator could not be found");
    expect(failureText("wrong passphrase")).toBe("Wrong passphrase.");
  });
  it("writes sync figures and durations in the app's language", async () => {
    await applyLanguage("ru");
    expect(fmtDuration(750)).toBe("12 мин 30 с");
    expect(fmtRate(312.4)).toBe("312 блоков/с");
    expect(fmtCount(1234567)).toMatch(/^1\s234\s567$/);
    await applyLanguage("ar");
    expect(fmtCount(1234567)).toBe("1,234,567");
    await applyLanguage("en");
    expect(fmtDuration(45)).toBe("45 s");
  });
});
