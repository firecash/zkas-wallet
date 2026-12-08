// App lock: one passphrase that opens the app and encrypts every wallet's key.
//
// The wallet is non-custodial — each wallet's seed lives in this device's
// storage — so a lock that merely hid the UI would leave those seeds readable to
// anyone holding the device's data. This seals them (PBKDF2-SHA256 600k →
// AES-256-GCM) and keeps cleartext only in memory, between unlock and lock.
//
// DEVICE-WIDE, not per wallet. An earlier version kept a separate lock per
// wallet, which meant a locked wallet sat beside unlocked ones and the app
// opened without a passphrase as long as you switched to another wallet first —
// so "App lock" locked a wallet, not the app, which is not what the words say or
// what anyone would assume. One passphrase now gates the app and seals every
// wallet's seed under the same secret.
//
// Consequences, stated plainly because they are the point:
//   - locked, this device holds nothing that can spend ANY of its wallets;
//   - a wrong passphrase fails on the GCM tag: no partial unlock;
//   - nothing stores the passphrase, so there is nothing to reset. A backup file
//     or seed phrase is the way back in, and the UI says so before you set one.
//
// Biometrics fit on top unchanged: a fingerprint would release this passphrase
// from the OS keystore, and the seeds would still be sealed with it at rest.

import { freeStrayName } from "./lib/strayname";
import {
  deriveEntryKey,
  deriveRecordKey,
  newEntrySaltB64,
  recordSalt,
  sealWithEntryKey,
  unsealWithEntryKey,
  unsealWithRecordKey,
  sealWithRecordKey,
  unseal,
  type Sealed,
} from "./backup";
import { readLocal } from "./lib/safestore";
import { elapsedSince } from "./lib/elapsed";
import { sendInProgress } from "./lib/sendjob";

const LOCK_KEY = "app_lock_v2";
/** Legacy per-wallet records, migrated on unlock. */
const LEGACY_PREFIX = "app_lock_v1_";

// ---------------------------------------------------------------------------
// On-disk format: what this release reads and what it writes (December 2026).
//
// rc32 and every release before it read `app_lock_v2` entry by entry with `unseal` (PBKDF2 600k
// over the PIN with the entry's own salt, then AES-GCM) and treat an entry that does not open as
// a wrong PIN. A development build of this release re-sealed records into the record-key form
// (`kdf: "hkdf1"`, one PBKDF2 per record); rc32 cannot open that form, so going back to rc32, or
// an rc32 tab left open during the upgrade, said "wrong PIN" to the right PIN and offered only
// "erase this device".
//
// So THIS release:
//   - READS both forms: per-entry entries with their own PBKDF2, "hkdf1" entries with the record
//     key (records already migrated by development builds keep opening);
//   - WRITES only the per-entry form, which rc32 reads, and never re-seals an existing entry;
//   - keeps one PBKDF2 per unlock where the per-entry form allows it: the form does not require
//     a distinct salt per entry, so everything this release seals shares ONE salt (the record
//     written by `enableLock`, and new wallets added later reuse the salt of an entry that
//     already opened). One PBKDF2 then opens them all. A record written by rc32 has a distinct
//     salt per entry and still costs one PBKDF2 per entry; those run concurrently (WebCrypto
//     runs PBKDF2 off the main thread; Chromium in parallel, WebKit may serialise them). That
//     cost is accepted for this release rather than rewriting a record rc32 must still read.
//   - stores the PIN-policy record in its own key (`app_lock_view_v1`), which rc32 never reads,
//     never sweeps (no per-wallet prefix matches it) and never mirrors. If rc32 turns the lock
//     off or sets a new PIN, the view record no longer opens and this release drops it on the
//     next typed unlock (`openViewAfterTypedUnlock`), which turns the policy off cleanly.
//
// PLAN FOR THE NEXT RELEASE (the format switch):
//   1. Ship it only once this release is the oldest one users can roll back to.
//   2. On a successful unlock, re-seal every per-entry entry into the "hkdf1" form under one
//      record key (`kdfSaltB64`) in ONE write, and set `version: 3` on the record.
//   3. Keep reading the per-entry form (records written by this release and by rc32 still exist).
//   4. This release already opens "hkdf1" entries and ignores the version number, so a rollback
//      from the next release to this one keeps working; a rollback to rc32 or older will not,
//      which is why step 1 matters. A record with version > 3 should be refused with "update
//      the app", not read as a wrong PIN.
// ---------------------------------------------------------------------------

interface LockRecord {
  /** 2 for every record this release writes. A record marked 3 (the next release's form) is read
   *  the same way: the entries say how they were sealed. */
  version: 2 | 3;
  /** "pin" | "passphrase" — only affects what the UI asks for. */
  kind: "pin" | "passphrase";
  /** wallet token → that wallet's sealed seed. */
  wallets: Record<string, Sealed>;
  /** The device master recovery phrase (ZIP-32), sealed under the same secret.
   * Derives EVERY account, so it must be sealed exactly like a per-wallet seed;
   * leaving it in plaintext (its original home, `device_mnemonic`) let a locked
   * device still yield every account's spend key. Optional: absent on records
   * written before this field existed and on devices with no phrase. */
  mnemonic?: Sealed;
  /** Salt of the RECORD key, present only on records a development build migrated to the
   * "hkdf1" form (see the format notes above). Read, never created by this release. */
  kdfSaltB64?: string;
}

/** Unsealed seeds by token, in memory only — never written back to storage. */
let unlocked: Record<string, string> | null = null;
/** The master recovery phrase, in memory only for this session (null while
 * locked). Mirrors `unlocked`: sealed at rest, cleartext only between unlock
 * and lock. `accounts.ts` reads it through `unlockedMnemonic()`. */
let sessionMnemonic: string | null = null;
/** Where the phrase lives in the clear when there is no lock. Kept in sync with
 * `accounts.ts`'s own `MASTER_KEY`. */
const MNEMONIC_KEY = "device_mnemonic";
const MNEMONIC_UNSEALED_FLAG = "mnemonic_unsealed";
/**
 * The passphrase for this session, in memory only.
 *
 * Held because a wallet can be CREATED while the device is unlocked, and sealing
 * its seed requires the secret. Without it `sealNewSeed` could only keep the key
 * in RAM — so the wallet worked until reload and then had no key at all, which
 * is the fund-loss this lock exists to avoid causing. Cleared by `lock()`, and
 * never written anywhere.
 */
let sessionSecret: string | null = null;
/** Stretched keys for this session, so sealing a new entry costs no second PBKDF2. In memory
 *  only; cleared with the secret.
 *   - `entry`: per-entry-form keys by salt (PBKDF2 of `secret` with that salt);
 *   - `sealSalt`: the salt new entries are sealed with (shared, see the format notes);
 *   - `record`: the "hkdf1" record key, only for records a development build migrated. */
let sessionKey: { secret: string; entry: Map<string, CryptoKey>; sealSalt: string | null; record: { saltB64: string; key: CryptoKey } | null } | null = null;

function keysFor(secret: string): NonNullable<typeof sessionKey> {
  if (!sessionKey || sessionKey.secret !== secret) sessionKey = { secret, entry: new Map(), sealSalt: null, record: null };
  return sessionKey;
}

/** The per-entry-form key for `saltB64` under `secret`; one PBKDF2 per salt per session. */
async function entryKeyFor(secret: string, saltB64: string): Promise<CryptoKey> {
  const ks = keysFor(secret);
  const hit = ks.entry.get(saltB64);
  if (hit) return hit;
  const key = await deriveEntryKey(secret, saltB64);
  ks.entry.set(saltB64, key);
  return key;
}

/** The salt new entries share: the session's, else the most used per-entry salt in `rec`, else a
 *  fresh one. Reusing a salt whose key this session already derived makes the seal free. */
function sealSaltFor(rec: LockRecord | null, secret: string): string {
  const ks = keysFor(secret);
  if (ks.sealSalt) return ks.sealSalt;
  const counts = new Map<string, number>();
  for (const e of [...Object.values(rec?.wallets ?? {}), ...(rec?.mnemonic ? [rec.mnemonic] : [])]) {
    if (!e.kdf && ks.entry.has(e.saltB64)) counts.set(e.saltB64, (counts.get(e.saltB64) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [salt, n] of counts) if (best === null || n > (counts.get(best) ?? 0)) best = salt;
  ks.sealSalt = best ?? newEntrySaltB64();
  return ks.sealSalt;
}

/** The "hkdf1" record key of `rec` (development-build records only), or null when it has none. */
async function recordKeyFor(rec: LockRecord, secret: string): Promise<CryptoKey | null> {
  if (!rec.kdfSaltB64) return null;
  const ks = keysFor(secret);
  if (ks.record && ks.record.saltB64 === rec.kdfSaltB64) return ks.record.key;
  const key = await deriveRecordKey(secret, recordSalt(rec.kdfSaltB64));
  ks.record = { saltB64: rec.kdfSaltB64, key };
  return key;
}

/** Seal one entry of `rec` (a seed, the phrase or the view key) under `secret`, in the per-entry
 *  form every release reads, with the shared salt. */
async function sealEntry(rec: LockRecord | null, secret: string, plaintext: string): Promise<Sealed> {
  const salt = sealSaltFor(rec, secret);
  return sealWithEntryKey(plaintext, await entryKeyFor(secret, salt), salt);
}

/** Open one entry in either form. */
async function openEntry(sealed: Sealed, rec: LockRecord, secret: string): Promise<string | null> {
  try {
    if (sealed.kdf === "hkdf1") {
      const rk = await recordKeyFor(rec, secret);
      return rk ? await unsealWithRecordKey(sealed, rk) : null;
    }
    if (sealed.kdf) return null; // a form this release does not know
    return await unsealWithEntryKey(sealed, await entryKeyFor(secret, sealed.saltB64));
  } catch {
    return null;
  }
}

function record(): LockRecord | null {
  try {
    const raw = localStorage.getItem(LOCK_KEY);
    return raw ? (JSON.parse(raw) as LockRecord) : null;
  } catch {
    return null;
  }
}

/// Deliberately UNGUARDED, and it must stay that way.
///
/// This persists the lock record, which is where a sealed seed lives. Swallowing a failure
/// here would let `sealNewSeed` return true for a seal that was never stored, and its
/// callers take "true" to mean the key is safe and skip writing the plaintext fallback —
/// so a quiet catch converts a loud failure into silent KEY LOSS.
///
/// Throwing is therefore correct, and the callers are responsible for it: `setDeviceSeed`
/// and `setMasterMnemonic` both `.catch(fallback)`, treating a rejection exactly as they
/// treat a resolved false. They did NOT until October 2026 — the rejection went unhandled,
/// the fallback never ran, and a storage-full device ended up with a key neither sealed nor
/// stored. See the comment on setDeviceSeed for what that cost.
function write(rec: LockRecord): void {
  localStorage.setItem(LOCK_KEY, JSON.stringify(rec));
}

function activeToken(): string {
  return readLocal("wallet_token") || "default";
}

/** Every wallet seed currently sitting in the clear, by token. */
function plaintextSeeds(): Record<string, string> {
  const out: Record<string, string> = {};
  // The ENUMERATION is guarded, not just the read: `localStorage.length` and `.key(i)`
  // throw on a browser with site data blocked exactly as `getItem` does, so wrapping the
  // inner read alone would protect nothing. Nothing in the clear to find is the right
  // answer there — such a browser is storing no seeds to begin with.
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith("device_seed_")) {
        const v = localStorage.getItem(k);
        if (v) out[k.slice("device_seed_".length)] = v;
      }
    }
  } catch {
    /* storage unavailable: there are no cleartext seeds here to seal */
  }
  return out;
}

/** Is this device locked behind a passphrase? */
export function isLockEnabled(): boolean {
  const rec = record();
  // An empty record is not a lock: it has nothing to verify a secret against, so
  // demanding one can only ever accept a wrong answer (see `dropIfEmpty`).
  const real = rec !== null && (Object.keys(rec.wallets).length > 0 || !!rec.mnemonic);
  return real || Object.keys(legacyRecords()).length > 0;
}

/// isLockEnabled for the once-a-second idle check: answered again only when the lock record or
/// the number of stored keys (a legacy record removed or added) has changed.
let lockEnabledMemo: { key: string; on: boolean } | null = null;
function lockEnabledNow(): boolean {
  let key: string;
  try {
    key = `${localStorage.length}|${localStorage.getItem(LOCK_KEY) ?? ""}`;
  } catch {
    return isLockEnabled();
  }
  if (lockEnabledMemo?.key !== key) lockEnabledMemo = { key, on: isLockEnabled() };
  return lockEnabledMemo.on;
}

function legacyRecords(): Record<string, Sealed & { kind?: "pin" | "passphrase" }> {
  const out: Record<string, Sealed & { kind?: "pin" | "passphrase" }> = {};
  // Guarded around the whole enumeration, and this one decided whether the app STARTS.
  // `isLockEnabled()` calls it, and main.tsx reads that in a useState initialiser — which
  // runs during render — so on a browser with site data blocked `localStorage.length` threw
  // before React had mounted anything and the wallet never appeared at all. The inner try
  // below only ever covered the JSON.parse of one record.
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(LEGACY_PREFIX)) {
        try {
          out[k.slice(LEGACY_PREFIX.length)] = JSON.parse(localStorage.getItem(k) || "");
        } catch {
          /* ignore an unreadable legacy record */
        }
      }
    }
  } catch {
    /* storage unavailable: no legacy lock can be recorded there either */
  }
  return out;
}

export function lockKind(): "pin" | "passphrase" {
  return record()?.kind ?? Object.values(legacyRecords())[0]?.kind ?? "pin";
}

/** Open in this session: seeds held, or (with "Require PIN for payments and keys") a
 *  view-only session. The lock screen and the auto-lock read this; the money paths read
 *  `seedsHeld()`. */
export function isUnlocked(): boolean {
  return unlocked !== null || viewSession !== null;
}

/** Are the wallets' seeds decrypted in memory right now? */
export function seedsHeld(): boolean {
  return unlocked !== null;
}

/** The active wallet's seed, or null while locked / not held here. */
export function unlockedDeviceSeed(): string | null {
  return unlocked?.[activeToken()] ?? null;
}

/** The master recovery phrase held for this session, or null while locked /
 * none set. `accounts.ts` prefers this over the plaintext key whenever a lock
 * exists, so a locked device exposes no phrase. */
export function unlockedMnemonic(): string | null {
  return sessionMnemonic;
}

/** The unsealed seed filed under `token` this session, or null (locked, view-only, or none). */
export function unlockedSeedOf(token: string): string | null {
  return unlocked?.[token] ?? null;
}

/** Every unsealed seed this session, by token (null while locked). Lets the
 * wallet recover a seed orphaned under a stale token — see findOrphanedSeed. */
export function allUnlockedSeeds(): Record<string, string> | null {
  return unlocked;
}

/**
 * Seal a seed that arrived while the device is unlocked — a wallet just created,
 * imported or restored. Without this, `setDeviceSeed` had nowhere to put a new
 * wallet's key with the lock on and silently dropped it, which loses the wallet.
 * Returns false when the device is locked (the caller must not keep cleartext).
 */
export async function sealNewSeed(token: string, seedHex: string, secret?: string): Promise<boolean> {
  const key = secret ?? sessionSecret;
  const start = record();
  if (!start || !unlocked || !key) return false;
  const sealed = await sealEntry(start, key, seedHex);
  // Everything from here on is synchronous: read the record AGAIN, change it, write it. The
  // record used to be read before the `await` above and written after it, so two seals in
  // flight at once (the key-slot heal at start-up and Add account, or two accounts of a
  // backup restore) each wrote the record they had read and the later write dropped the other
  // one's entry, including a key just parked as a stray. And a lock (auto-lock, or "Require PIN
  // for payments and keys" dropping the seeds) during the `await` left `unlocked` null, the
  // assignment below threw, and the caller fell back to a PLAINTEXT copy on a locked device.
  const rec = record();
  const open = unlocked;
  if (!rec || !open || (secret ?? sessionSecret) !== key) return false;
  // NEVER seal over another key. An entry already filed under this token that is not this seed
  // (or that this session could not open) is parked under `stray_<token>_<ts>` in the same
  // record, where the orphan scan still finds it, instead of being replaced: replacing it is
  // how a wallet's only copy of its key disappears (December 2026, "the first wallet does not
  // hold its key"). Same rule as the plain slot (deviceseed.ts `persistSeedFor`).
  const prev = rec.wallets[token];
  if (prev && (open[token] ?? "").trim() !== seedHex.trim()) {
    const stray = freeStrayName(token, (k) => k in rec.wallets);
    rec.wallets[stray] = prev;
    if (open[token] !== undefined) open[stray] = open[token];
  }
  rec.wallets[token] = sealed;
  write(rec);
  open[token] = seedHex;
  // A view-only session must find this wallet too (balance, history, receive).
  if (viewSession) await addViewEntries({ [token]: seedHex }).catch(() => undefined);
  return true;
}

/** Seal a phrase that arrived (or changed) while the device is unlocked. Mirrors
 * `sealNewSeed`. Returns false when locked, so the caller keeps the plaintext
 * fallback rather than dropping the phrase (a dropped phrase loses every account). */
export async function sealNewMnemonic(phrase: string, secret?: string): Promise<boolean> {
  const rec = record();
  const key = secret ?? sessionSecret;
  if (!rec || unlocked === null || !key) return false;
  rec.mnemonic = await sealEntry(rec, key, phrase);
  write(rec);
  sessionMnemonic = phrase;
  return true;
}

/** Re-seal any plaintext-fallback seed/phrase (written when a seal raced an
 * auto-lock, flagged `seed_unsealed_*` / `mnemonic_unsealed`) now that the
 * secret is verified and held, and remove the cleartext. Best-effort and
 * idempotent — a wallet with no fallback is untouched. */
async function resealFallbacks(secret: string): Promise<void> {
  const rec = record();
  if (!rec) return;
  let changed = false;
  const flags: string[] = [];
  // Guarded enumeration: a blocked store throws on `.length` itself, and this runs while
  // re-sealing fallback copies — a path that must not abort halfway with a key in the clear.
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith("seed_unsealed_")) flags.push(k);
    }
  } catch {
    /* nothing enumerable: no unsealed flags to reseal */
  }
  // SEAL EVERYTHING FIRST, PERSIST, AND ONLY THEN DROP THE CLEARTEXT.
  //
  // This used to delete `device_seed_<token>` inside the loop while the sealed copy existed
  // only in `rec`, a JavaScript object, and `write(rec)` ran once after the loop. `write` is
  // a bare `setItem`, which a full or blocked store throws outright — and there is an `await`
  // on every iteration, so the app can also be killed partway (this one has a crash log for
  // exactly that reason). Either way the cleartext was gone and the sealed copy had never
  // been persisted: the seed existed in neither place, and the wallet was recoverable only
  // from its recovery phrase. That is the silent key-drop this codebase has already paid for
  // once.
  //
  // Two passes make both failure directions safe. If the write throws, nothing has been
  // deleted and the fallback is still there to retry from. If the app dies after the write
  // but before the deletions, the cleartext simply remains flagged and the next unlock
  // re-seals it — which is what makes this function idempotent in the first place.
  const sealedSeeds: string[] = [];
  for (const flag of flags) {
    const token = flag.slice("seed_unsealed_".length);
    const seedHex = localStorage.getItem(`device_seed_${token}`);
    if (seedHex) {
      // A sealed entry already under this token that holds a DIFFERENT key is kept, parked as a
      // stray: a plaintext fallback must never replace a sealed key it does not match.
      const prev = rec.wallets[token];
      if (prev && (unlocked?.[token] ?? "").trim() !== seedHex.trim()) {
        const stray = freeStrayName(token, (k) => k in rec.wallets);
        rec.wallets[stray] = prev;
        if (unlocked && unlocked[token] !== undefined) unlocked[stray] = unlocked[token];
      }
      rec.wallets[token] = await sealEntry(rec, secret, seedHex);
      if (unlocked) unlocked[token] = seedHex;
      sealedSeeds.push(token);
      changed = true;
    } else {
      // A flag with no seed behind it is stale: drop it, there is nothing to lose.
      localStorage.removeItem(flag);
    }
  }
  let sealedMnemonic = false;
  if (localStorage.getItem(MNEMONIC_UNSEALED_FLAG)) {
    const phrase = localStorage.getItem(MNEMONIC_KEY);
    if (phrase) {
      if (rec.mnemonic && (sessionMnemonic ?? "").trim() !== phrase.trim()) {
        // A sealed master is already here and this fallback is a DIFFERENT phrase: never seal
        // over it (that erased the original master, the key of every account derived from it).
        // The fallback is kept too, parked sealed as a stray, where the orphan scan and the
        // key-slot heal find it like any other key.
        const stray = freeStrayName("mnemonic", (k) => k in rec.wallets);
        rec.wallets[stray] = await sealEntry(rec, secret, phrase);
        if (unlocked) unlocked[stray] = phrase;
      } else {
        rec.mnemonic = await sealEntry(rec, secret, phrase);
        sessionMnemonic = phrase;
      }
      sealedMnemonic = true;
      changed = true;
    } else {
      localStorage.removeItem(MNEMONIC_UNSEALED_FLAG);
    }
  }
  if (!changed) return;
  // Durable before destructive. A throw here leaves every fallback intact.
  write(rec);
  for (const token of sealedSeeds) {
    localStorage.removeItem(`device_seed_${token}`);
    localStorage.removeItem(`seed_unsealed_${token}`);
  }
  if (sealedMnemonic) {
    localStorage.removeItem(MNEMONIC_KEY);
    localStorage.removeItem(MNEMONIC_UNSEALED_FLAG);
  }
}

/** Turn the lock on: seal every wallet's seed and drop the cleartext copies. */
export class NothingToLock extends Error {
  constructor() {
    super("nothing-to-lock");
    this.name = "NothingToLock";
  }
}

export async function enableLock(secret: string, kind: "pin" | "passphrase"): Promise<void> {
  const seeds = { ...plaintextSeeds(), ...(unlocked ?? {}) };
  // With nothing to seal — a watch-only device, which has a viewing key and no
  // seed — this wrote `{version, kind, wallets: {}}`, a record that seals
  // nothing. `isLockEnabled` reads that as NO LOCK, so the lock the user had
  // just set did not exist: no lock screen on reload, Settings showing "Off",
  // and any wallet created afterwards written to localStorage in the clear
  // because persistDeviceSeed takes its plaintext branch when no lock is on.
  // `unlock()` also treats an empty record as "nothing to verify" and accepts
  // ANY input, so a biometric unlock could be enrolled against a lock that
  // protects nothing. `dropIfEmpty` exists to forbid exactly this state; this
  // was the one writer that bypassed it.
  const phraseToSeal = sessionMnemonic ?? localStorage.getItem(MNEMONIC_KEY) ?? "";
  if (Object.keys(seeds).length === 0 && !phraseToSeal) throw new NothingToLock();
  // A new secret, one shared salt: one PBKDF2 seals (and later opens) the whole record, in the
  // per-entry form every release reads (see the format notes at the top).
  const rec: LockRecord = { version: 2, kind, wallets: {} };
  sessionKey = null;
  for (const [token, seedHex] of Object.entries(seeds)) rec.wallets[token] = await sealEntry(rec, secret, seedHex);
  const phrase = sessionMnemonic ?? localStorage.getItem(MNEMONIC_KEY) ?? "";
  if (phrase) rec.mnemonic = await sealEntry(rec, secret, phrase);
  write(rec);
  writeAttempts(null); // a new secret starts with a clean count
  // A new secret starts with the PIN policy off: a view record sealed under an older
  // secret could never open again.
  removeViewRecord();
  viewSession = null;
  for (const token of Object.keys(seeds)) {
    localStorage.removeItem(`device_seed_${token}`);
    localStorage.removeItem(`seed_unsealed_${token}`); // sealed properly now — the fallback flag must not outlive it
  }
  // The phrase is now sealed in the record; its plaintext home must not remain.
  localStorage.removeItem(MNEMONIC_KEY);
  localStorage.removeItem(MNEMONIC_UNSEALED_FLAG);
  unlocked = seeds; // stay usable for the rest of this session
  sessionMnemonic = phrase || null;
  sessionSecret = secret;
  // The secret was typed (twice) for this very action: linking the fingerprint right after needs
  // no second check of it.
  issueProof(secret);
}

// ---------------------------------------------------------------------------
// Wrong-secret throttle.
//
// The seal makes a wrong PIN fail, but nothing made it SLOW: anyone holding an
// unlocked-then-locked phone could type PINs as fast as PBKDF2 allows, and a
// 6-digit PIN is a million guesses. Every check of a typed (or released) secret
// goes through `unlock()`, so the throttle lives there, not in any screen: a gate
// that forgot to show the countdown still cannot be used to guess faster.
//
// The counter is persisted, so a restart does not give fresh guesses, and it is
// counted BEFORE the check runs and cleared only on success, so killing the app
// while PBKDF2 runs does not either. It sits in its own key next to the lock
// record rather than inside it: the record holds every sealed seed, its writes
// are deliberately unguarded, and other tabs lock themselves when it changes
// (main.tsx), so rewriting it on every wrong PIN would be both a torn-write risk
// for the seeds and a way to lock every open window by mistyping.
//
// This is a device-theft deterrent. It does nothing against someone who copies
// the sealed record off the device and guesses offline; only a longer secret
// helps there, which is why Settings offers a passphrase.
const ATTEMPTS_KEY = "app_lock_v2_attempts";
/** Wrong entries allowed before any wait. */
export const FREE_ATTEMPTS = 5;
/** The first wait, after the FREE_ATTEMPTS-th failure; doubles per further failure. */
const FIRST_WAIT_MS = 30_000;
/** The longest wait. */
const MAX_WAIT_MS = 3_600_000;

interface Attempts {
  failures: number;
  /** Wall-clock ms of the last counted attempt. */
  at: number;
}

/** The wait owed after `failures` wrong entries: none for the first 4, then 30 s, 60 s, … up to an hour. Pure. */
export function lockDelayMs(failures: number): number {
  if (failures < FREE_ATTEMPTS) return 0;
  return Math.min(FIRST_WAIT_MS * 2 ** Math.min(failures - FREE_ATTEMPTS, 20), MAX_WAIT_MS);
}

function readAttempts(): Attempts {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ATTEMPTS_KEY);
  } catch {
    return { failures: 0, at: 0 }; // storage refused: no lock record can be stored here either
  }
  if (!raw) return { failures: 0, at: 0 };
  try {
    const a = JSON.parse(raw) as Partial<Attempts>;
    if (typeof a !== "object" || a === null) throw new Error("bad");
    const failures = Number.isFinite(a.failures) && (a.failures as number) > 0 ? Math.floor(a.failures as number) : 0;
    const at = Number.isFinite(a.at) ? (a.at as number) : 0;
    return { failures, at };
  } catch {
    // An unreadable counter is not a reset: editing it into garbage must not buy
    // guesses. Rewrite it as the first wait starting now, so it still expires.
    const fresh = { failures: FREE_ATTEMPTS, at: Date.now() };
    writeAttempts(fresh);
    return fresh;
  }
}

function writeAttempts(a: Attempts | null): void {
  try {
    if (a === null) localStorage.removeItem(ATTEMPTS_KEY);
    else localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(a));
  } catch {
    /* storage refused: nothing persists on this device, the lock record included */
  }
}

/** Wrong entries counted so far (0 after a success). */
export function lockFailures(): number {
  return readAttempts().failures;
}

/** How long until the next secret may be tried, in ms (0 = now). */
export function lockWaitMs(now: number = Date.now()): number {
  const a = readAttempts();
  const delay = lockDelayMs(a.failures);
  if (delay === 0) return 0;
  if (now < a.at) {
    // The clock went backwards (or was set back to dodge the wait). Restart the
    // wait from now rather than either skipping it or stretching it to wherever
    // the old timestamp points.
    writeAttempts({ failures: a.failures, at: now });
    return delay;
  }
  return Math.max(0, a.at + delay - now);
}

/** Thrown by `unlock()` while a wait is owed; nothing was checked. */
export class LockThrottled extends Error {
  readonly waitMs: number;
  constructor(waitMs: number) {
    super("lock-throttled");
    this.name = "LockThrottled";
    this.waitMs = waitMs;
  }
}

/**
 * Verify `secret` and hold every wallet's seed in memory for this session.
 *
 * Throws `LockThrottled` (without checking anything) while a wrong-secret wait
 * is owed. Every wrong answer counts; a right one clears the count.
 */
export async function unlock(secret: string, opts: { ticket?: boolean; quiet?: boolean } = {}): Promise<boolean> {
  const guarded = isLockEnabled();
  if (guarded) {
    const wait = lockWaitMs();
    if (wait > 0) throw new LockThrottled(wait);
    // Counted up front: see the throttle notes above.
    writeAttempts({ failures: readAttempts().failures + 1, at: Date.now() });
  }
  const ok = await unlockChecked(secret);
  if (guarded && ok) writeAttempts(null);
  if (ok) issueProof(secret);
  if (ok && viewRecord()) {
    // "Require PIN for payments and keys" is on: refresh the view keys and the view session
    // from the seeds this typed secret just opened, then let the policy decide how long the
    // seeds stay (pinpolicy.ts; by default only for the action the PIN was typed for).
    await openViewAfterTypedUnlock(secret);
    // Before the policy drops the seeds again: under this policy this is the only moment they
    // are open long enough for work that needs them (the key-slot heal, App.tsx).
    if (seedsOpenedHook) await seedsOpenedHook().catch(() => undefined);
    if (!opts.quiet) typedUnlockHook?.(!!opts.ticket);
  }
  return ok;
}

async function unlockChecked(secret: string): Promise<boolean> {
  const rec = record();
  if (rec) {
    // One PBKDF2 per distinct salt, all started at once, then every entry opened with the cached
    // keys. Entries sealed by this release share a salt, so that is one PBKDF2; "hkdf1" entries
    // share the record key. Nothing is re-sealed or rewritten: see the format notes at the top.
    sessionKey = null;
    const ks = keysFor(secret);
    const pending = new Map<string, Promise<CryptoKey>>();
    for (const e of [...Object.values(rec.wallets), ...(rec.mnemonic ? [rec.mnemonic] : [])]) {
      if (!e.kdf && !pending.has(e.saltB64)) pending.set(e.saltB64, deriveEntryKey(secret, e.saltB64));
    }
    const anyHkdf = Object.values(rec.wallets).some((e) => e.kdf === "hkdf1") || rec.mnemonic?.kdf === "hkdf1";
    const [derived] = await Promise.all([
      Promise.all([...pending.entries()].map(async ([salt, p]) => [salt, await p.catch(() => null)] as const)),
      anyHkdf ? recordKeyFor(rec, secret).catch(() => null) : null,
    ]);
    for (const [salt, key] of derived) if (key) ks.entry.set(salt, key);
    const out: Record<string, string> = {};
    let phrase: string | null = null;
    // A wrong passphrase fails EVERY entry (they were all sealed under the same
    // secret). One entry failing while others open is not a wrong passphrase —
    // it is a corrupt blob (a torn write), and it used to lock the user out of
    // ALL their wallets with the right passphrase. Now: all fail ⇒ wrong
    // passphrase; some open ⇒ correct passphrase, and only the corrupt wallet
    // is left without a key (it hits SEED_REQUIRED and asks to be restored).
    let anyOk = false;
    let anyFail = false;
    const opened = await Promise.all(Object.entries(rec.wallets).map(async ([token, sealed]) => [token, await openEntry(sealed, rec, secret)] as const));
    for (const [token, seed] of opened) {
      if (seed === null) {
        anyFail = true;
        continue;
      }
      out[token] = seed;
      anyOk = true;
    }
    if (rec.mnemonic) {
      phrase = await openEntry(rec.mnemonic, rec, secret);
      if (phrase === null) anyFail = true;
      else anyOk = true;
    }
    const nothingToVerify = Object.keys(rec.wallets).length === 0 && !rec.mnemonic;
    if (!anyOk && !nothingToVerify) {
      sessionKey = null; // keys stretched from a wrong secret are worth nothing
      return false; // every entry refused ⇒ wrong passphrase
    }
    if (anyFail) console.warn("app lock: a sealed entry did not open under the verified passphrase — that wallet needs restoring");
    if (phrase !== null) sessionMnemonic = phrase;
    // Keys whose entries did not open are not this secret's (a corrupt entry): never seal with them.
    const good = new Set<string>();
    for (const e of [...Object.entries(rec.wallets).filter(([t]) => t in out).map(([, e]) => e), ...(phrase !== null && rec.mnemonic ? [rec.mnemonic] : [])]) {
      if (!e.kdf) good.add(e.saltB64);
    }
    for (const salt of [...ks.entry.keys()]) if (!good.has(salt)) ks.entry.delete(salt);
    if (!rec.mnemonic) {
      // Migration: a phrase set before this field existed still sits in the
      // clear. Seal it under the now-verified secret and remove the plaintext.
      const legacyPhrase = localStorage.getItem(MNEMONIC_KEY);
      if (legacyPhrase) {
        rec.mnemonic = await sealEntry(rec, secret, legacyPhrase);
        write(rec);
        localStorage.removeItem(MNEMONIC_KEY);
        localStorage.removeItem(MNEMONIC_UNSEALED_FLAG);
        sessionMnemonic = legacyPhrase;
      }
    }
    unlocked = out;
    sessionSecret = secret;
    // OB-ZKW-02: heal any plaintext fallback written when a seal raced an
    // auto-lock. Now that the secret is verified and held, re-seal those seeds
    // and the phrase and drop their cleartext, so a flagged-but-unsealed key
    // does not linger in storage indefinitely.
    await resealFallbacks(secret);
    return true;
  }
  // Migrate a legacy per-wallet lock: same passphrase, now device-wide.
  const legacy = legacyRecords();
  if (Object.keys(legacy).length === 0) return false;
  const out: Record<string, string> = {};
  for (const [token, sealed] of Object.entries(legacy)) {
    const seed = await unseal(sealed, secret);
    if (seed === null) return false;
    out[token] = seed;
  }
  const migrated: LockRecord = { version: 2, kind: Object.values(legacy)[0]?.kind ?? "pin", wallets: {} };
  sessionKey = null;
  for (const [token, seedHex] of Object.entries(out)) migrated.wallets[token] = await sealEntry(migrated, secret, seedHex);
  write(migrated);
  for (const token of Object.keys(legacy)) localStorage.removeItem(LEGACY_PREFIX + token);
  unlocked = out;
  sessionSecret = secret;
  return true;
}

// ---------------------------------------------------------------------------
// One PIN check per user action.
//
// A settings change used to run the 600k PBKDF2 two or three times for ONE typed PIN: the gate's
// unlock(), then the setting's own unlock() of the same secret (enableViewPolicy, setViewPolicy,
// disableViewPolicy, disableLock), then the fingerprint re-link's (viewKeyForBiometric). Seconds
// each on a phone. Now a successful check leaves a short-lived proof: the secret it verified and
// a deadline. The follow-up steps of the same action call `verifySecret`, which accepts that
// exact secret without stretching it again while the proof is fresh AND this session still holds
// the seeds it opened under that secret. Anything else (a different secret, an expired proof,
// seeds dropped or locked) runs the full `unlock`, throttle included. The proof never lets a
// secret through that was not verified: it compares the typed text with the one just verified.
const PROOF_MS = 30_000;
let proof: { secret: string; until: number } | null = null;

function issueProof(secret: string): void {
  proof = { secret, until: Date.now() + PROOF_MS };
}

/** Is `secret` the one verified moments ago, with its seeds still open in this session? */
function proofCovers(secret: string): boolean {
  return !!proof && proof.secret === secret && Date.now() < proof.until && unlocked !== null && sessionSecret === secret;
}

/** Verify `secret` for a follow-up step of an action whose PIN was just checked: no second
 *  PBKDF2 when the proof covers it, the full `unlock` (quiet) otherwise. */
export async function verifySecret(secret: string): Promise<boolean> {
  if (proofCovers(secret)) return true;
  return unlock(secret, { quiet: true });
}

/** Forget the in-memory seeds. The sealed copies on disk are untouched. */
export function lock(): void {
  proof = null;
  unlocked = null;
  sessionMnemonic = null;
  sessionSecret = null;
  sessionKey = null;
  viewSession = null;
}

/**
 * Turn the lock off, restoring cleartext seeds. Requires the current secret —
 * otherwise "disable the lock" would be a way around it.
 */
export async function disableLock(secret: string): Promise<boolean> {
  // `quiet`: with "Require PIN for payments and keys" on, the typed-unlock hook would drop the
  // seeds straight after opening them (grace 0), and the loop below would then write NOTHING
  // back before the record is removed: every wallet's key gone. The seeds stay for this call.
  if (!(await verifySecret(secret))) return false;
  for (const [token, seedHex] of Object.entries(unlocked ?? {})) {
    localStorage.setItem(`device_seed_${token}`, seedHex);
  }
  if (sessionMnemonic) localStorage.setItem(MNEMONIC_KEY, sessionMnemonic);
  localStorage.removeItem(LOCK_KEY);
  removeViewRecord();
  viewSession = null;
  writeAttempts(null);
  sessionSecret = null;
  sessionKey = null;
  proof = null;
  return true;
}

/** Forget the sealed master phrase (used when the last phrase-derived wallet is
 * removed, so "Remove wallet" really does erase that wallet's key). */
/// Drop the lock record entirely once it protects nothing.
///
/// An emptied record is worse than no record. `unlock()` has a `nothingToVerify`
/// branch — with no sealed wallets and no sealed phrase there is nothing to test a
/// secret against, so it returns true for ANY input and then holds that input as
/// `sessionSecret`. Removing your last wallet left exactly that state: the app
/// still demanded a PIN, accepted the first thing typed, and sealed the NEXT
/// wallet's seed and master phrase under a 6-digit string the user had entered
/// once, blind, with no confirm field and no indication a secret was being set.
/// Their real PIN was then refused forever. That is a complete key-loss path, so
/// the empty record goes.
function dropIfEmpty(rec: LockRecord): void {
  if (Object.keys(rec.wallets).length === 0 && !rec.mnemonic) {
    localStorage.removeItem(LOCK_KEY);
    removeViewRecord();
    viewSession = null;
    writeAttempts(null);
    unlocked = null;
    sessionSecret = null;
    sessionMnemonic = null;
    sessionKey = null;
    return;
  }
  write(rec);
}

export function forgetMnemonicLock(): void {
  const rec = record();
  if (rec?.mnemonic) {
    delete rec.mnemonic;
    dropIfEmpty(rec);
  }
  sessionMnemonic = null;
}

/** Move the sealed entry filed under `token` aside to a free `stray_<token>_<ts>` in the same
 *  record (nothing is deleted; the orphan scan still finds it). Only while the seeds are held.
 *  For a key the heal found misfiled under a wallet that is not its own (deviceseed.ts). */
export function parkSealedSeed(token: string): boolean {
  const rec = record();
  const open = unlocked;
  if (!rec || !open || !rec.wallets[token]) return false;
  const stray = freeStrayName(token, (k) => k in rec.wallets);
  rec.wallets[stray] = rec.wallets[token];
  delete rec.wallets[token];
  write(rec);
  if (open[token] !== undefined) open[stray] = open[token];
  delete open[token];
  forgetViewEntry(token);
  return true;
}

/** The sealed entries parked under `token` (`stray_<token>_*`), each with its opened value, or
 *  null when this session cannot open it (locked, view-only). */
export function sealedStraysOf(token: string): { name: string; value: string | null }[] {
  const rec = record();
  if (!rec) return [];
  const prefix = `stray_${token}_`;
  return Object.keys(rec.wallets)
    .filter((k) => k.startsWith(prefix))
    .map((name) => ({ name, value: unlocked?.[name] ?? null }));
}

/** File a sealed entry under another name, unopened (no secret needed). False when `from` is
 *  absent or `to` is taken: nothing is ever replaced. */
export function renameSealedEntry(from: string, to: string): boolean {
  const rec = record();
  if (!rec || !rec.wallets[from] || rec.wallets[to]) return false;
  rec.wallets[to] = rec.wallets[from];
  delete rec.wallets[from];
  write(rec);
  if (unlocked && unlocked[from] !== undefined) {
    unlocked[to] = unlocked[from];
    delete unlocked[from];
  }
  return true;
}

/** Undo one seal: drop the entry filed under `token` and its view entry, and nothing else.
 *  For a key stored moments ago whose wallet then failed to register. Unlike
 *  `forgetWalletLock` (Remove wallet) it leaves every `stray_<token>_*` entry alone: a key
 *  parked there when the new one was stored is the previous key of that slot, and a failed
 *  restore must not take it with it. */
export function forgetSealedSeed(token: string): void {
  const rec = record();
  if (!rec) return;
  if (unlocked) delete unlocked[token];
  forgetViewEntry(token);
  if (!rec.wallets[token]) return;
  delete rec.wallets[token];
  dropIfEmpty(rec);
}

/** Forget one wallet's sealed seed (used when that wallet is removed). */
export function forgetWalletLock(token: string): void {
  const rec = record();
  if (!rec) return;
  delete rec.wallets[token];
  if (unlocked) delete unlocked[token];
  // ...and every seed shelved FROM this wallet. `shelveMismatchedSeed` parks a
  // seed that does not derive its wallet's address under `stray_<token>_<ts>`,
  // and when a lock is on it SEALS it in this same record. The plaintext variant
  // is swept by walletstate's `sweepScattered`; this one had no sweeper at all,
  // so removing a wallet left its spending key sealed on the device forever —
  // recoverable by anyone who later learns the lock passphrase.
  forgetViewEntry(token);
  const strayPrefix = `stray_${token}_`;
  for (const key of Object.keys(rec.wallets)) {
    if (key.startsWith(strayPrefix)) {
      delete rec.wallets[key];
      if (unlocked) delete unlocked[key];
    }
  }
  dropIfEmpty(rec);
}

// ---------------------------------------------------------------------------
// "Require PIN for payments and keys" (December 2026): fingerprint opens, PIN pays.
//
// Off (the default) nothing below runs and everything above behaves as before.
//
// On, the device keeps a second, separate credential: the VIEW KEY, 32 random bytes.
//   - The view key is sealed under the PIN record key (`vk` below), so a typed PIN yields it.
//   - Each wallet's full viewing key and address are sealed under the view key (`wallets`).
//   - The fingerprint store (BiometricKeyPlugin, auth-bound Keystore) holds the VIEW KEY,
//     never the PIN. A fingerprint therefore opens a VIEW-ONLY session: balance, history and
//     receive work from the viewing keys, and the sealed seeds and the master phrase stay
//     sealed, because nothing the fingerprint releases can open them. This is a property of
//     what is stored, not of which buttons are shown.
//   - A typed PIN opens the seeds as before; `pinpolicy.ts` then keeps them only for the
//     action the PIN was typed for (or the grace period the user chose) and drops them.
//   - The optional small-payment allowance needs a spend key without the PIN, so turning it
//     on keeps a copy of the seeds sealed under the view key (`spend`). That copy is the
//     whole wallet, and the ZKAS limits on it are enforced by this app, not by cryptography;
//     the setting says so, it is off by default, and turning it off deletes the copy.
const VIEW_KEY = "app_lock_view_v1";
const VIEW_CHECK = "zkas-view-key-v1";

export interface ViewPolicy {
  /** Minutes a typed PIN keeps the seeds open for further actions: 0 (default), 1 or 5. */
  graceMin: number;
  /** Small-payment allowance, sompi as decimal strings; both set or neither. */
  allowUnderSompi?: string;
  allowDaySompi?: string;
}

interface ViewRecord {
  version: 1;
  /** The view key (base64), sealed like a lock entry under the PIN (the per-entry form with the
   *  lock's shared salt; "hkdf1" with the record key on records from development builds). */
  vk: Sealed;
  /** A fixed text sealed under the view key, so a released key can be checked on its own. */
  check: Sealed;
  /** token -> JSON {fvk, address}, sealed under the view key. */
  wallets: Record<string, Sealed>;
  /** JSON {wallets, mnemonic}, sealed under the view key; only while the allowance is on. */
  spend?: Sealed;
  policy: ViewPolicy;
}

export interface WalletView {
  fvk: string;
  address: string;
}

/** The open view session: the view key and every wallet's viewing key. Null while locked or
 *  while the policy is off. */
let viewSession: { key: CryptoKey; views: Record<string, WalletView> } | null = null;

/** Derives a wallet's viewing key and address from its seed or phrase (the signer; installed by
 *  pinpolicy.ts so this module stays free of the WebAssembly signer). */
let viewDeriver: ((seed: string, token: string) => Promise<WalletView>) | null = null;
export function setViewDeriver(fn: ((seed: string, token: string) => Promise<WalletView>) | null): void {
  viewDeriver = fn;
}

/** Awaited inside every successful typed unlock while "Require PIN for payments and keys" is on,
 *  with the seeds open, before the policy drops them. */
let seedsOpenedHook: (() => Promise<void>) | null = null;
export function onSeedsOpened(fn: (() => Promise<void>) | null): void {
  seedsOpenedHook = fn;
}

/** Told after every successful TYPED unlock while the policy is on; `ticket` when the PIN was
 *  typed for an action (a gate), not at the lock screen. */
let typedUnlockHook: ((ticket: boolean) => void) | null = null;
export function onTypedUnlock(fn: ((ticket: boolean) => void) | null): void {
  typedUnlockHook = fn;
}

function viewRecord(): ViewRecord | null {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as ViewRecord;
    return v && v.version === 1 && v.vk && v.check && v.wallets ? v : null;
  } catch {
    return null;
  }
}

function writeViewRecord(v: ViewRecord): void {
  localStorage.setItem(VIEW_KEY, JSON.stringify(v));
}

function removeViewRecord(): void {
  try {
    localStorage.removeItem(VIEW_KEY);
  } catch {
    /* nothing stored */
  }
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function viewCryptoKey(vkB64: string): Promise<CryptoKey | null> {
  try {
    const raw = unb64(vkB64);
    if (raw.length !== 32) return null;
    return await crypto.subtle.importKey("raw", raw as BufferSource, "HKDF", false, ["deriveKey"]);
  } catch {
    return null;
  }
}

/** Is "Require PIN for payments and keys" on? Only ever with an app lock. */
export function viewPolicyOn(): boolean {
  return isLockEnabled() && viewRecord() !== null;
}

/** The policy's settings (defaults when off). */
export function viewPolicy(): ViewPolicy {
  return viewRecord()?.policy ?? { graceMin: 0 };
}

/** Open with only the view key: viewing works, the seeds stay sealed. */
export function viewOnlySession(): boolean {
  return viewSession !== null && unlocked === null;
}

/** The viewing key and address of `token`'s wallet held by the view session, or null. */
export function sessionView(token?: string): WalletView | null {
  return viewSession?.views[token ?? activeToken()] ?? null;
}

/** Does the lock record hold a sealed seed for `token` (the active wallet by default)? */
export function hasSealedSeed(token?: string): boolean {
  return !!record()?.wallets[token ?? activeToken()];
}

/** Does the lock record hold a sealed master phrase? (A view-only session cannot read it.) */
export function hasSealedMnemonic(): boolean {
  return !!record()?.mnemonic;
}

/** Seal views for `seeds` into the record and the open session. Needs the view key in memory. */
async function addViewEntries(seeds: Record<string, string>): Promise<void> {
  const v = viewRecord();
  if (!v || !viewSession || !viewDeriver) return;
  let changed = false;
  for (const [token, seed] of Object.entries(seeds)) {
    let view: WalletView;
    try {
      view = await viewDeriver(seed, token);
    } catch {
      continue; // not derivable now; the next typed unlock tries again
    }
    v.wallets[token] = await sealWithRecordKey(JSON.stringify(view), viewSession.key);
    viewSession.views[token] = view;
    changed = true;
  }
  if (changed) writeViewRecord(v);
}

function forgetViewEntry(token: string): void {
  const v = viewRecord();
  if (viewSession) delete viewSession.views[token];
  if (!v || !v.wallets[token]) return;
  delete v.wallets[token];
  try {
    writeViewRecord(v);
  } catch {
    /* a stale view entry opens nothing that can spend */
  }
}

/** The seeds and phrase as one JSON, for the allowance copy. */
function spendPayload(): string {
  return JSON.stringify({ wallets: unlocked ?? {}, mnemonic: sessionMnemonic });
}

function allowanceOn(p: ViewPolicy): boolean {
  return !!p.allowUnderSompi && !!p.allowDaySompi;
}

/** After a typed unlock with the policy on: open the view key with the PIN's key, add views
 *  for wallets that have none, refresh the allowance copy, and hold the view session. */
async function openViewAfterTypedUnlock(secret: string): Promise<void> {
  const v = viewRecord();
  const rec = record();
  if (!v || !rec) return;
  // The view key is sealed like a lock entry, with the lock's shared salt, so the key this unlock
  // already stretched opens it (no second PBKDF2). One sealed by a development build in the
  // "hkdf1" form opens with the record key.
  const vkB64 = await openEntry(v.vk, rec, secret);
  const key = vkB64 ? await viewCryptoKey(vkB64) : null;
  if (!key) {
    // The view record does not open under the verified secret: it is stale or damaged. Drop
    // it, which turns the policy off rather than leaving a fingerprint that opens nothing.
    removeViewRecord();
    viewSession = null;
    return;
  }
  const views: Record<string, WalletView> = {};
  for (const [token, sealed] of Object.entries(v.wallets)) {
    const plain = await unsealWithRecordKey(sealed, key);
    if (!plain) continue;
    try {
      views[token] = JSON.parse(plain) as WalletView;
    } catch {
      /* re-derived below */
    }
  }
  viewSession = { key, views };
  const missing: Record<string, string> = {};
  for (const [token, seed] of Object.entries(unlocked ?? {})) if (!views[token] && !token.startsWith("stray_")) missing[token] = seed;
  await addViewEntries(missing);
  if (allowanceOn(v.policy)) {
    const fresh = viewRecord();
    if (fresh) {
      fresh.spend = await sealWithRecordKey(spendPayload(), key);
      writeViewRecord(fresh);
    }
  }
}

/**
 * Turn the policy on. `secret` must be the app-lock secret (checked by `unlock`, with its wrong-
 * entry wait). Returns the view key (base64) so the caller can move the fingerprint binding
 * onto it; it is not kept anywhere else in the clear.
 */
export async function enableViewPolicy(secret: string, policy: ViewPolicy): Promise<string | null> {
  if (!isLockEnabled()) return null;
  if (!(await verifySecret(secret))) return null;
  const rec = record();
  if (!rec) return null;
  const vkBytes = crypto.getRandomValues(new Uint8Array(32));
  const vkB64 = b64(vkBytes);
  const key = await viewCryptoKey(vkB64);
  if (!key) return null;
  const clean = cleanPolicy(policy);
  const v: ViewRecord = { version: 1, vk: await sealEntry(rec, secret, vkB64), check: await sealWithRecordKey(VIEW_CHECK, key), wallets: {}, policy: clean };
  if (allowanceOn(clean)) v.spend = await sealWithRecordKey(spendPayload(), key);
  writeViewRecord(v);
  viewSession = { key, views: {} };
  const seeds: Record<string, string> = {};
  for (const [token, seed] of Object.entries(unlocked ?? {})) if (!token.startsWith("stray_")) seeds[token] = seed;
  await addViewEntries(seeds);
  typedUnlockHook?.(false);
  return vkB64;
}

function cleanPolicy(p: ViewPolicy): ViewPolicy {
  const grace = [0, 1, 5].includes(p.graceMin) ? p.graceMin : 0;
  const pos = (x?: string) => (x && /^\d+$/.test(x) && BigInt(x) > 0n ? x : undefined);
  const under = pos(p.allowUnderSompi);
  const day = pos(p.allowDaySompi);
  return under && day ? { graceMin: grace, allowUnderSompi: under, allowDaySompi: day } : { graceMin: grace };
}

/** Change the policy's settings; needs the typed secret. The allowance copy follows the
 *  allowance: written when it is on, deleted when it is off. */
export async function setViewPolicy(secret: string, policy: ViewPolicy): Promise<boolean> {
  if (!viewRecord()) return false;
  if (!(await verifySecret(secret))) return false;
  const v = viewRecord();
  if (!v || !viewSession) return false;
  v.policy = cleanPolicy(policy);
  if (allowanceOn(v.policy)) v.spend = await sealWithRecordKey(spendPayload(), viewSession.key);
  else delete v.spend;
  writeViewRecord(v);
  typedUnlockHook?.(false);
  return true;
}

/** Turn the policy off; needs the typed secret. The session keeps the seeds, as before. */
export async function disableViewPolicy(secret: string): Promise<boolean> {
  if (!viewRecord()) return true;
  if (!(await verifySecret(secret))) return false;
  removeViewRecord();
  viewSession = null;
  return true;
}

/** The view key, for linking a fingerprint to it; needs the typed secret. */
export async function viewKeyForBiometric(secret: string): Promise<string | null> {
  const v = viewRecord();
  const rec = record();
  if (!v || !rec || !(await verifySecret(secret))) return null;
  const vk = await openEntry(v.vk, record() ?? rec, secret);
  typedUnlockHook?.(false);
  return vk;
}

/** Is `vkB64` this device's current view key? (A cheap check: no PBKDF2.) */
export async function viewKeyValid(vkB64: string): Promise<boolean> {
  const v = viewRecord();
  const key = v ? await viewCryptoKey(vkB64) : null;
  return !!v && !!key && (await unsealWithRecordKey(v.check, key)) === VIEW_CHECK;
}

/**
 * Open a view-only session with the view key a fingerprint released. The seeds are NOT opened:
 * they are sealed under the PIN, which the fingerprint store does not hold.
 */
export async function unlockView(vkB64: string): Promise<boolean> {
  const v = viewRecord();
  if (!v || !isLockEnabled()) return false;
  const key = await viewCryptoKey(vkB64);
  if (!key) return false;
  // The fixed check text proves the key; a wrong one opens nothing.
  if ((await unsealWithRecordKey(v.check, key)) !== VIEW_CHECK) return false;
  const views: Record<string, WalletView> = {};
  for (const [token, sealed] of Object.entries(v.wallets)) {
    const plain = await unsealWithRecordKey(sealed, key);
    if (!plain) continue;
    try {
      views[token] = JSON.parse(plain) as WalletView;
    } catch {
      /* skip a damaged entry */
    }
  }
  viewSession = { key, views };
  return true;
}

/** Drop the seeds, the phrase and the secret from memory, keeping the view session. No-op
 *  (false) without a view session, so it can never lock someone out of the policy-off app. */
export function dropSeeds(): boolean {
  if (!viewSession) return false;
  proof = null;
  unlocked = null;
  sessionMnemonic = null;
  sessionSecret = null;
  sessionKey = null;
  return true;
}

/** One wallet's seed from the small-payment copy (allowance on, view session open), handed to
 *  the caller ONLY: nothing here keeps it, so `resolveDeviceSeed` and every other reader of the
 *  session still find no seed (a view-only session). The allowance's payment holds it in its own
 *  scope while it signs, and nothing else ever sees it. Null when the copy holds no seed for
 *  `token` (a wallet added since), or the allowance is off. */
export async function openSpendSeed(token?: string): Promise<string | null> {
  const v = viewRecord();
  if (!v?.spend || !viewSession || !allowanceOn(v.policy)) return null;
  const plain = await unsealWithRecordKey(v.spend, viewSession.key);
  if (!plain) return null;
  try {
    const j = JSON.parse(plain) as { wallets?: Record<string, string> };
    return j.wallets?.[token ?? activeToken()] ?? null;
  } catch {
    return null;
  }
}

/** Open the small-payment copy of ALL the seeds into the session. Kept for tests and tools; the
 *  payment path uses `openSpendSeed`, which shares nothing. */
export async function openSpendCopy(): Promise<boolean> {
  const v = viewRecord();
  if (!v?.spend || !viewSession || !allowanceOn(v.policy)) return false;
  const plain = await unsealWithRecordKey(v.spend, viewSession.key);
  if (!plain) return false;
  try {
    const j = JSON.parse(plain) as { wallets?: Record<string, string>; mnemonic?: string | null };
    unlocked = { ...(j.wallets ?? {}) };
    sessionMnemonic = j.mnemonic ?? null;
    return true;
  } catch {
    return false;
  }
}

/// Settings -> App lock -> "Lock after": seconds. Absent = the default below, which locks only
/// after time AWAY from the app (never mid-use). A value the user entered also locks after that
/// long without a touch, click or key while the app is open; 0 locks the moment the app is left.
const LOCK_AFTER_KEY = "app_lock_after_s";
/** The away time that locks when the user has not chosen one (the behaviour before the setting). */
export const DEFAULT_LOCK_AFTER_S = 90;
/** Upper bound accepted for the setting: a day. */
export const MAX_LOCK_AFTER_S = 86_400;

/** The user's "Lock after" in seconds, or null when they never set one. */
export function lockAfterSetting(): number | null {
  try {
    const v = localStorage.getItem(LOCK_AFTER_KEY);
    if (v === null || v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), MAX_LOCK_AFTER_S) : null;
  } catch {
    return null;
  }
}

/** Store "Lock after" (whole seconds, 0..a day); null returns to the default. */
export function setLockAfterSetting(seconds: number | null): void {
  try {
    if (seconds === null) localStorage.removeItem(LOCK_AFTER_KEY);
    else localStorage.setItem(LOCK_AFTER_KEY, String(Math.min(Math.max(0, Math.floor(seconds)), MAX_LOCK_AFTER_S)));
  } catch {
    /* no storage: the default applies */
  }
}

/** Whether to lock now. `hiddenFor`: ms the app was away (null while it is open); `idleFor`: ms
 *  without interaction while open (null when away). Pure, for tests. */
export function shouldAutoLock(setting: number | null, hiddenFor: number | null, idleFor: number | null): boolean {
  const limitMs = (setting ?? DEFAULT_LOCK_AFTER_S) * 1000;
  if (hiddenFor !== null && hiddenFor >= limitMs) return true;
  // Inactivity while open only counts once the user chose a time (never by default), and 0
  // means "when I leave", not "at once while I am using it".
  return idleFor !== null && setting !== null && setting > 0 && idleFor >= limitMs;
}

/**
 * Re-lock after the app has been in the BACKGROUND past the "Lock after" time (default 90 s,
 * the behaviour a locked wallet is expected to have, like a banking app), and, once the user
 * chose a time, after that long without interaction while open. A quick tab switch under the
 * time never relocks.
 */
export function installAutoLock(onLocked: () => void): void {
  if (typeof document === "undefined") return;
  let hiddenAt = 0;
  let lastActive = Date.now();
  // Locks while still away, so the seed is wiped from memory when the time passes rather than
  // when the user comes back. A platform that pauses timers in the background skips it; the
  // check on return below still applies then.
  let awayTimer: ReturnType<typeof setTimeout> | null = null;
  const clearAway = () => {
    if (awayTimer !== null) clearTimeout(awayTimer);
    awayTimer = null;
  };
  const touch = () => {
    lastActive = Date.now();
  };
  const fire = () => {
    clearAway();
    hiddenAt = 0;
    lastActive = Date.now();
    lock();
    onLocked();
  };
  for (const ev of ["pointerdown", "keydown", "touchstart", "wheel"]) document.addEventListener(ev, touch, { passive: true, capture: true });
  document.addEventListener("visibilitychange", () => {
    if (!isLockEnabled() || !isUnlocked()) {
      hiddenAt = 0;
      return;
    }
    const setting = lockAfterSetting();
    if (document.hidden) {
      hiddenAt = Date.now();
      if (setting === 0) {
        fire();
      } else {
        clearAway();
        const at = hiddenAt;
        awayTimer = setTimeout(() => {
          if (document.hidden && hiddenAt === at && isUnlocked() && shouldAutoLock(lockAfterSetting(), elapsedSince(at), null)) fire();
        }, (setting ?? DEFAULT_LOCK_AFTER_S) * 1000 + 250);
      }
      return;
    }
    clearAway();
    if (hiddenAt && shouldAutoLock(setting, elapsedSince(hiddenAt), null)) {
      fire();
    } else {
      hiddenAt = 0;
      touch();
    }
  });
  setInterval(() => {
    // isUnlocked first: it is a memory read, and isLockEnabled parses the lock record and walks
    // every storage key, once a second, on wallets that have no lock at all.
    if (document.hidden || !isUnlocked() || !lockEnabledNow()) return;
    // Not while a payment is being sent. Watching the progress is not "interaction", so a
    // minute-long multi-part send hit the idle lock in the middle; the lock tears the whole
    // tree down, and the Send screen came back knowing nothing of the payment still going out.
    // Idle time starts counting again when it ends. Time in the BACKGROUND still locks.
    if (sendInProgress()) {
      touch();
      return;
    }
    if (shouldAutoLock(lockAfterSetting(), null, elapsedSince(lastActive))) fire();
  }, 1000);
}

/// Open a sealed entry found OUTSIDE the current lock record (an older copy of the record, read
/// back from the WebView's own storage files by lib/keyrecovery.ts) with this session's lock
/// secret. Per-entry form only (the form every release writes); null while locked, on another form
/// or when the entry was sealed under a different PIN or passphrase. The plaintext goes to the
/// caller only, which tests it against a wallet address and drops it.
export async function openWithSessionSecret(sealed: Sealed): Promise<string | null> {
  const secret = sessionSecret;
  if (!secret || !unlocked || sealed.kdf) return null;
  try {
    return await unsealWithEntryKey(sealed, await entryKeyFor(secret, sealed.saltB64));
  } catch {
    return null;
  }
}
