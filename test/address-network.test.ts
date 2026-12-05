import { describe, expect, it } from "vitest";
import { addressNetwork, recipientOk, walletNetworkName } from "../src/lib/utils";

// looksLikeAddress accepts every network's prefix, and nothing compared it with the wallet's:
// a zkastest: address in a mainnet wallet passed every check and was paid.
const BODY = "pxqyg2wne2q87knpg2z046azzvr6rfrlues72te646kx2ws0vmskk4q8ntweayy6ps6c9vg97fphz7y";

describe("an address's network", () => {
  it("reads the prefix", () => {
    expect(addressNetwork(`zkas:${BODY}`)).toBe("mainnet");
    expect(addressNetwork(`zkastest:${BODY}`)).toBe("testnet");
    expect(addressNetwork(`zkasdev:${BODY}`)).toBe("devnet");
    expect(addressNetwork(`zkassim:${BODY}`)).toBe("simnet");
    expect(addressNetwork(`firecashtest:${BODY}`)).toBe("testnet");
    expect(addressNetwork(`kaspa:${BODY}`)).toBeNull();
  });

  it("reduces the daemon's network name to the address family", () => {
    expect(walletNetworkName("mainnet")).toBe("mainnet");
    expect(walletNetworkName("testnet-10")).toBe("testnet");
    expect(walletNetworkName(undefined)).toBe("mainnet");
  });

  it("a recipient must be of the wallet's own network", () => {
    expect(recipientOk(`zkas:${BODY}`, "mainnet")).toBe(true);
    for (const p of ["zkastest", "zkasdev", "zkassim"]) expect(recipientOk(`${p}:${BODY}`, "mainnet"), p).toBe(false);
    expect(recipientOk(`zkastest:${BODY}`, "testnet")).toBe(true);
    expect(recipientOk(`zkas:${BODY}`, "testnet")).toBe(false);
  });
});
