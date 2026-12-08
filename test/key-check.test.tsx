// The "Key check" under the no-key message (src/lib/keycheck.ts, KeylessHelp.tsx) and the
// keyless screen itself. The panel is made to be screenshotted and sent to support, so it must
// never carry a secret: this fails if any secret on the device, or ANY 8 consecutive characters
// of one (or two consecutive words of a phrase), reaches the report or the rendered page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const SEPARATE = "zoo zone zero youth young yellow year yard wrong write wrist wrap";
const acct = (n: number) => String(n).padStart(2, "0").repeat(32);
const addrOfKey = (k: string) => `zkas:addr-${k.trim().slice(0, 8).replace(/\s/g, "_")}`;
const addrOfAccount = (phrase: string, n: number) => addrOfKey(phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`);

vi.mock("../src/signer", () => ({
  addressFromSeed: async (seed: string) => addrOfKey(seed),
  accountAddress: async (phrase: string, _net: string, n: number) => addrOfAccount(phrase, n),
  accountSeedHex: async (phrase: string, n: number) => (phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`.padEnd(64, "0")),
  isValidMnemonic: async (s: string) => s.split(" ").length === 12,
  fvkHex: async (s: string) => "f".repeat(192) + s.slice(0, 4),
}));

// Realistic secrets, so substrings are distinctive (the stand-in signer's addresses use only the
// first 8 characters of a key, which the check below allows for those prefixes alone).
const HEX_W1 = "9f3c27e1b8a64d05c2e7f19a3b6d8e40f1a2b3c4d5e6f708192a3b4c5d6e7f80";
const STRAY = "0a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0fedcba987654321";
const T1 = "11111111111111111111111111111111";
const T2 = "22222222222222222222222222222222";
const T3 = "33333333333333333333333333333333";
const T4 = "44444444444444444444444444444444";

function device() {
  localStorage.setItem("wallet_token", T1);
  localStorage.setItem("device_mnemonic", PHRASE);
  localStorage.setItem(`device_seed_${T2}`, acct(0));
  localStorage.setItem(`device_seed_${T3}`, SEPARATE);
  localStorage.setItem(`device_seed_stray_${T1}_1796725528204`, STRAY);
  localStorage.setItem(`wallet_account_${T2}`, "0");
  localStorage.setItem(`watch_fvk_${T4}`, "e".repeat(192));
  localStorage.setItem(
    "wallets_v1",
    JSON.stringify([
      { token: T1, label: "Wallet 1", address: addrOfKey(HEX_W1) },
      { token: T2, label: "Wallet 2", address: addrOfKey(acct(0)) },
      { token: T3, label: "Wallet 3", address: addrOfAccount(SEPARATE, 0) },
      { token: T4, label: "Wallet 4", address: "zkas:viewonly000" },
    ]),
  );
  localStorage.setItem(`status_cache_${T1}`, JSON.stringify({ has_wallet: true, address: addrOfKey(HEX_W1) }));
}

/** Every fragment of a secret that must never appear: 8-char windows of keys, word pairs of phrases. */
function fragments(): string[] {
  const out: string[] = [];
  for (const k of [HEX_W1, STRAY, acct(0), "e".repeat(192)]) for (let i = 8; i + 8 <= k.length; i++) out.push(k.slice(i, i + 8));
  for (const p of [PHRASE, SEPARATE]) {
    const w = p.split(" ");
    for (let i = 0; i + 1 < w.length; i++) out.push(`${w[i]} ${w[i + 1]}`);
  }
  return [...new Set(out)];
}
// Windows from position 8 on: the stand-in addresses are `zkas:addr-<first 8 chars>`, public
// by construction here (a real address shares nothing with its key).

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});
afterEach(cleanup);

describe("key check", () => {
  it("states and counts only: no secret, and no 8 characters of one, in the report", async () => {
    device();
    const { keyCheck } = await import("../src/lib/keycheck");
    const r = await keyCheck();
    const text = JSON.stringify(r);
    for (const f of fragments()) expect(text.includes(f), f).toBe(false);
    const row = (l: string) => r.rows.find((x) => x.label === l)!;
    expect(r).toMatchObject({ lock: "off", phrase: "present", strays: 1 });
    expect(row("Wallet 1")).toMatchObject({ active: true, origin: "unknown", slot: "empty", phrase: "other", straysOwning: 0 });
    expect(row("Wallet 2")).toMatchObject({ origin: "account", account: 0, slot: "own", phrase: "derives", phraseAccount: 0 });
    expect(row("Wallet 3")).toMatchObject({ origin: "separate-phrase", slot: "own", phrase: "other" });
    expect(row("Wallet 4")).toMatchObject({ origin: "view-only", slot: "empty" });
  });

  it("a slot holding another wallet's key, and a stray that matches, are named as such", async () => {
    device();
    localStorage.setItem(`device_seed_${T1}`, acct(0));
    localStorage.setItem(`device_seed_stray_${T1}_1796725528299`, HEX_W1);
    const { keyCheck } = await import("../src/lib/keycheck");
    const r = await keyCheck();
    const w1 = r.rows.find((x) => x.label === "Wallet 1")!;
    expect(w1).toMatchObject({ slot: "other-wallet", straysOwning: 1 });
    for (const f of fragments()) expect(JSON.stringify(r).includes(f), f).toBe(false);
  });

  it("the rendered keyless screen offers every way back and leaks nothing", async () => {
    device();
    const { KeylessHelp } = await import("../src/KeylessHelp");
    render(<KeylessHelp backupRestore={() => <div>backup form</div>} onKeyBack={() => undefined} />);
    expect(await screen.findByText(/Enter the recovery phrase or the 64-character key/)).toBeTruthy();
    expect(screen.getByText(/Restore from a backup file/)).toBeTruthy();
    // Not Android here: the phone search is not offered.
    expect(screen.queryByText(/Search this phone/)).toBeNull();
    fireEvent.click(await screen.findByText("Key check"));
    await screen.findByText(/separate-phrase/);
    const html = document.body.innerHTML;
    for (const f of fragments()) expect(html.includes(f), f).toBe(false);
  });

  it("entering the wallet's own key files it under the wallet; a wrong one changes nothing", async () => {
    device();
    const { KeylessHelp } = await import("../src/KeylessHelp");
    const back = vi.fn();
    render(<KeylessHelp backupRestore={() => null} onKeyBack={back} />);
    fireEvent.click(await screen.findByText(/Enter the recovery phrase/));
    const ta = document.querySelector("textarea")!;
    fireEvent.change(ta, { target: { value: STRAY } });
    fireEvent.click(screen.getByText("Use this key"));
    await screen.findByText(/does not belong to this wallet/);
    expect(localStorage.getItem(`device_seed_${T1}`)).toBeNull();
    fireEvent.change(ta, { target: { value: ` ${HEX_W1} ` } });
    fireEvent.click(screen.getByText("Use this key"));
    await vi.waitFor(() => expect(back).toHaveBeenCalled());
    expect(localStorage.getItem(`device_seed_${T1}`)).toBe(HEX_W1);
  });
});
