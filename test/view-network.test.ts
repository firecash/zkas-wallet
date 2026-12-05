import { describe, expect, it, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

// L7: the view-only session's address deriver hardcoded mainnet, so a testnet wallet's
// fingerprint session showed (and Receive handed out) a mainnet address for it.

beforeEach(() => localStorage.clear());

describe("view-only address in the wallet's network", () => {
  it("cachedNetworkOf reads the wallet's last status, per token", async () => {
    const { cachedNetworkOf } = await import("../src/api");
    localStorage.setItem("status_cache_tokT", JSON.stringify({ network: "testnet" }));
    localStorage.setItem("status_cache_tokM", JSON.stringify({ network: "mainnet" }));
    expect(cachedNetworkOf("tokT")).toBe("testnet");
    expect(cachedNetworkOf("tokM")).toBe("mainnet");
    expect(cachedNetworkOf("none")).toBe("mainnet");
    localStorage.setItem("status_cache_bad", "{nope");
    expect(cachedNetworkOf("bad")).toBe("mainnet");
  });

  it("the deriver is told which wallet it derives for, and main.tsx uses that wallet's network", async () => {
    const src = readFileSync("src/applock.ts", "utf8");
    expect(src).toContain("view = await viewDeriver(seed, token);");
    const main = readFileSync("src/main.tsx", "utf8");
    const i = main.indexOf("installPinPolicy(");
    const call = main.slice(i, i + 300);
    expect(call).toContain("cachedNetworkOf(token)");
    expect(call).not.toContain('addressFromSeed(seed, "mainnet")');
  });
});
