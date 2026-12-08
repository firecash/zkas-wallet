// "Key check": what this phone holds for each wallet, as STATES and COUNTS only.
//
// Shown under the "no spending key" message so an owner can screenshot exactly what the phone
// holds (December 2026: a wallet showed its balance and "This device holds no spending key" after
// the Add account overwrite, and nobody could tell from outside which case it was). Nothing here
// ever returns a secret or any part of one: every field is an enum, a number, a boolean, the
// wallet's own label, or a short prefix of its PUBLIC address. test/key-check.test.ts fails if a
// secret, or any 8 characters of one, reaches the output.

import { listWallets, activeToken } from "../wallets";
import { accountOf, masterMnemonic } from "../accounts";
import { isLockEnabled, seedsHeld, viewOnlySession, hasSealedSeed, hasSealedMnemonic, allUnlockedSeeds } from "../applock";
import { seedOf, secretOwnsAddress, phraseAccountFor, isPhraseSecret, type HealReport } from "./deviceseed";

export type Origin = "account" | "separate-phrase" | "hex" | "view-only" | "unknown";
export type SlotState = "empty" | "own" | "other-wallet" | "unknown-key" | "sealed-unopened";
export type PhraseState = "none" | "sealed" | "derives" | "other";

export interface KeyCheckRow {
  label: string;
  active: boolean;
  /** First characters of the PUBLIC address, so two rows can be told apart. */
  address: string;
  origin: Origin;
  /** The account label this wallet carries (account N of the phone's phrase), or null. */
  account: number | null;
  /** The phone's recovery phrase, as seen from this wallet. */
  phrase: PhraseState;
  /** Which account of the phone's phrase derives this address, when it does. */
  phraseAccount: number | null;
  slot: SlotState;
  /** The slot's key is sealed under the app lock (rather than stored in the clear). */
  sealed: boolean;
  /** Parked (stray) keys that derive this wallet's address. */
  straysOwning: number;
}

export interface KeyCheck {
  lock: "off" | "open" | "locked" | "view-only";
  phrase: "none" | "present" | "sealed";
  strays: number;
  rows: KeyCheckRow[];
  heal: string;
  search: string;
}

let lastHeal = "not run";
let lastSearch = "not run";
/** Record the last key-slot heal, as counts only (App.tsx calls this). */
export function noteHeal(r: HealReport | null): void {
  lastHeal = r ? `${r.complete ? "complete" : "stopped"}, ${r.refiled.length} refiled, ${r.reRegister.length} registered again` : "skipped";
}
/** Record the last phone search, as an outcome and counts only. */
export function noteSearch(outcome: string, recovered: number, stillMissing: number): void {
  lastSearch = `${outcome}, ${recovered} found, ${stillMissing} still missing`;
}

function strayValues(): { token: string; value: string }[] {
  const out: { token: string; value: string }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith("device_seed_stray_")) continue;
      const v = localStorage.getItem(k);
      if (v) out.push({ token: k.slice("device_seed_".length), value: v });
    }
  } catch {
    /* storage blocked */
  }
  for (const [t, v] of Object.entries(allUnlockedSeeds() ?? {})) if (t.startsWith("stray_") && !out.some((o) => o.token === t)) out.push({ token: t, value: v });
  return out;
}

function sealedStrayCount(): number {
  try {
    const raw = localStorage.getItem("app_lock_v2");
    if (!raw) return 0;
    return Object.keys((JSON.parse(raw) as { wallets?: Record<string, unknown> }).wallets ?? {}).filter((t) => t.startsWith("stray_")).length;
  } catch {
    return 0;
  }
}

function watchOnly(token: string): boolean {
  try {
    return !!localStorage.getItem(`watch_fvk_${token}`);
  } catch {
    return false;
  }
}

export async function keyCheck(): Promise<KeyCheck> {
  const lock: KeyCheck["lock"] = viewOnlySession() ? "view-only" : !isLockEnabled() ? "off" : seedsHeld() ? "open" : "locked";
  const master = masterMnemonic();
  const phrase: KeyCheck["phrase"] = master ? "present" : hasSealedMnemonic() ? "sealed" : "none";
  const strays = strayValues();
  const wallets = listWallets();
  const active = activeToken();
  const rows: KeyCheckRow[] = [];
  for (const w of wallets) {
    const address = w.address ?? "";
    const account = accountOf(w.token);
    const key = seedOf(w.token).trim();
    let slot: SlotState = "empty";
    if (key) {
      if (address && (await secretOwnsAddress(key, address)) === true) slot = "own";
      else {
        let other = false;
        for (const o of wallets) if (o.token !== w.token && o.address && (await secretOwnsAddress(key, o.address)) === true) other = true;
        slot = other ? "other-wallet" : "unknown-key";
      }
    } else if (hasSealedSeed(w.token)) slot = "sealed-unopened";
    let phraseState: PhraseState = phrase === "present" ? "other" : phrase;
    let phraseAccount: number | null = null;
    if (master && address) {
      phraseAccount = await phraseAccountFor(master, address).catch(() => null);
      if (phraseAccount !== null) phraseState = "derives";
    }
    let straysOwning = 0;
    if (address) for (const s of strays) if ((await secretOwnsAddress(s.value, address)) === true) straysOwning++;
    let origin: Origin = "unknown";
    if (watchOnly(w.token) && slot !== "own") origin = "view-only";
    else if (account !== null || phraseAccount !== null) origin = "account";
    else if (slot === "own") origin = isPhraseSecret(key) ? "separate-phrase" : "hex";
    rows.push({
      label: w.label,
      active: w.token === active,
      address: address ? address.slice(0, 14) : "",
      origin,
      account,
      phrase: phraseState,
      phraseAccount,
      slot,
      sealed: isLockEnabled() && hasSealedSeed(w.token),
      straysOwning,
    });
  }
  return { lock, phrase, strays: strays.length + (lock === "locked" || lock === "view-only" ? sealedStrayCount() : 0), rows, heal: lastHeal, search: lastSearch };
}
