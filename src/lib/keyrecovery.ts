// Finding a wallet key that was OVERWRITTEN, in this phone's own storage history.
//
// rc32-rc34's "Add account" wrote the new account's key into the ACTIVE wallet's slot
// (deviceseed.ts `persistSeedFor`). When the active wallet was an account of the phone's recovery
// phrase, the start-up heal (`healKeySlots`) derives its key again. When it was NOT (a 64-hex key,
// a separately imported phrase, a wallet restored from a backup of either), the only copy of its
// key on the phone was the one overwritten, and the heal has nothing to derive it from.
//
// On Android that copy is often still on the phone: the WebView keeps localStorage in LevelDB,
// which appends each new value and drops the old one only at a compaction (ldbscan.ts). This reads
// the app's OWN LevelDB files (LocalStoreHistoryPlugin, read-only), takes every string shaped like
// a key (64-hex, a 12..24-word phrase) and every sealed entry of every older lock record (opened
// with this session's lock secret), and keeps only a candidate that DERIVES the address of a wallet
// that has no key here. A wrong candidate can therefore never be filed. The match is filed under
// that wallet's own token (`persistSeedFor`: sealed when the lock is on, never over another key).
//
// Candidates are secrets. They are never logged, shown or sent anywhere, the file bytes are zeroed
// after the scan, and every reference is dropped when the search returns.

import { registerPlugin } from "@capacitor/core";
import { listWallets, type WalletRef } from "../wallets";
import { scanLevelDb, type LdbCandidates } from "./ldbscan";
import { deviceCanSign, keyForWallet, persistSeedFor, bindResolvedKey, seedOf } from "./deviceseed";
import { isLockEnabled, seedsHeld, viewOnlySession, openWithSessionSecret, allUnlockedSeeds } from "../applock";
import type { Sealed } from "../backup";

interface LocalStoreHistoryPlugin {
  readFiles(): Promise<{ files: { name: string; b64: string }[] }>;
}
const Native = registerPlugin<LocalStoreHistoryPlugin>("LocalStoreHistory");

export type StoreFile = { name: string; bytes: Uint8Array };
/** Reads the storage files; null where there is nothing to read (not Android, or it failed). */
export type StoreReader = () => Promise<StoreFile[] | null>;

function onAndroid(): boolean {
  const cap = (globalThis as { Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean } }).Capacitor;
  try {
    return !!cap?.isNativePlatform?.() && cap?.getPlatform?.() === "android";
  } catch {
    return false;
  }
}

/** The Android reader: the app's own WebView localStorage files. */
export const nativeStoreReader: StoreReader = async () => {
  if (!onAndroid()) return null;
  try {
    const { files } = await Native.readFiles();
    return files.map((f) => {
      const bin = atob(f.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { name: f.name, bytes };
    });
  } catch {
    return null;
  }
};

/** Is a phone search possible here at all (the button is offered only where it is). */
export function phoneSearchAvailable(): boolean {
  return onAndroid();
}

export interface RecoveryReport {
  /** "locked": the seeds are not open (lock, view-only session); "unsupported": no files to read. */
  outcome: "recovered" | "none" | "nothing-missing" | "locked" | "unsupported";
  /** Tokens of the wallets whose key was found and filed. */
  recovered: string[];
  /** Wallets still without a key after the search. */
  stillMissing: number;
}

function isViewOnlyWallet(token: string): boolean {
  try {
    return !!localStorage.getItem(`watch_fvk_${token}`) && !seedOf(token);
  } catch {
    return false;
  }
}

/// Wallets that hold no key anywhere on this device (every slot, stray, unlocked seed and account
/// of the phone's phrase were looked at by `deviceCanSign`). View-only wallets are not missing a key.
export async function keylessWallets(): Promise<WalletRef[]> {
  const out: WalletRef[] = [];
  for (const w of listWallets()) {
    if (!w.address || isViewOnlyWallet(w.token)) continue;
    if ((await deviceCanSign(w.address)) === false) out.push(w);
  }
  return out;
}

const MAX_HEX = 4000;
const MAX_PHRASES = 200;
const MAX_SALTS = 6;

/// Test `secrets` against each wallet in `missing`; file every match. Returns the tokens filed.
async function fileMatches(secrets: Iterable<string>, missing: WalletRef[]): Promise<string[]> {
  const filed: string[] = [];
  for (const secret of secrets) {
    if (!missing.length) break;
    for (const w of [...missing]) {
      let r: { keyHex: string; account: number | null } | null = null;
      try {
        r = await keyForWallet(secret, w.address!);
      } catch {
        r = null; // not a usable secret
      }
      if (!r) continue;
      // Stored under ITS token; with a lock on it is sealed (persistSeedFor's flagged fallback only
      // when sealing fails, which the next unlock re-seals: losing it again is the worse outcome).
      if (await persistSeedFor(r.keyHex, w.token)) {
        await bindResolvedKey(w.token, secret, r).catch(() => undefined);
        filed.push(w.token);
        missing.splice(missing.indexOf(w), 1);
      }
    }
  }
  return filed;
}

async function openSealed(sealed: LdbCandidates["sealed"]): Promise<string[]> {
  const out: string[] = [];
  const salts = new Set<string>();
  for (const s of sealed) {
    if (s.kdf) continue;
    if (!salts.has(s.saltB64)) {
      if (salts.size >= MAX_SALTS) continue; // one PBKDF2 per salt: bounded
      salts.add(s.saltB64);
    }
    const v = await openWithSessionSecret({ saltB64: s.saltB64, ivB64: s.ivB64, ciphertextB64: s.ciphertextB64 } satisfies Sealed);
    if (v) out.push(v.trim());
  }
  return out;
}

function ordered(c: LdbCandidates, held: Set<string>): { hex: string[]; phrases: string[] } {
  const hex: string[] = [];
  const phrases: string[] = [];
  for (const s of c.secrets) {
    if (held.has(s)) continue;
    if (/^[0-9a-f]{64}$/.test(s)) {
      if (hex.length < MAX_HEX) hex.push(s);
    } else if (phrases.length < MAX_PHRASES) phrases.push(s);
  }
  return { hex, phrases };
}

let running: Promise<RecoveryReport> | null = null;

/**
 * Search this phone's storage history for the keys of wallets that have none. Safe to call
 * repeatedly (one search at a time); does nothing when every wallet has its key.
 */
export function searchPhoneForLostKeys(read: StoreReader = nativeStoreReader): Promise<RecoveryReport> {
  if (running) return running;
  running = (async (): Promise<RecoveryReport> => {
    if (viewOnlySession() || (isLockEnabled() && !seedsHeld())) return { outcome: "locked", recovered: [], stillMissing: 0 };
    const missing = await keylessWallets();
    if (!missing.length) return { outcome: "nothing-missing", recovered: [], stillMissing: 0 };
    const files = await read();
    if (!files) return { outcome: "unsupported", recovered: [], stillMissing: missing.length };
    const recovered: string[] = [];
    try {
      // Keys already held are tested by the heal; skip them here.
      const held = new Set<string>();
      for (const v of Object.values(allUnlockedSeeds() ?? {})) held.add(v.trim());
      // Pass 1: the values written under secret keys (seed slots, strays, phrase, lock records).
      const first = scanLevelDb(files);
      const p1 = ordered(first, held);
      recovered.push(...(await fileMatches([...p1.phrases, ...p1.hex], missing)));
      if (missing.length && isLockEnabled()) recovered.push(...(await fileMatches(await openSealed(first.sealed), missing)));
      // Pass 2: every value and the raw bytes, for records whose framing did not survive.
      if (missing.length) {
        const deep = scanLevelDb(files, { deep: true });
        const tried = new Set([...p1.hex, ...p1.phrases]);
        const p2 = ordered(deep, new Set([...held, ...tried]));
        recovered.push(...(await fileMatches([...p2.phrases, ...p2.hex], missing)));
        if (missing.length && isLockEnabled()) {
          const known = new Set(first.sealed.map((s) => s.ciphertextB64));
          recovered.push(...(await fileMatches(await openSealed(deep.sealed.filter((s) => !known.has(s.ciphertextB64))), missing)));
        }
      }
    } finally {
      for (const f of files) f.bytes.fill(0);
      files.length = 0;
    }
    return { outcome: recovered.length ? "recovered" : "none", recovered, stillMissing: missing.length };
  })().finally(() => {
    running = null;
  });
  return running;
}
