// Encrypted backup of the seed THIS DEVICE holds.
//
// Why this exists separately from the daemon's backup: the wallet is
// non-custodial by design — the seed is generated in the app, only the viewing
// key is registered with the daemon, and the seed itself lives in this device's
// localStorage. So the daemon genuinely has nothing to back up ("watch-only"),
// while the app has the one secret that matters. A backup must therefore be
// produced here, client-side, from `device_seed_<token>`.
//
// Crypto: PBKDF2-SHA256 (600k iterations, OWASP-current) → AES-256-GCM, all via
// WebCrypto so there is no dependency to audit. The file is useless without the
// passphrase; GCM's tag also makes a wrong passphrase a clean failure rather
// than silently yielding garbage that would restore an empty wallet.

const MAGIC = "zkas-wallet-backup";
const VERSION = 3;
const PBKDF2_ITERATIONS = 600_000;

export interface SeedBackup {
  magic: string;
  version: number;
  kind: "device-seed";
  network: string;
  /** Wallet birthday so a restore syncs from there, not genesis. For a PHRASE
   * backup this is the EARLIEST birthday of any account it covers. */
  birthday: number;
  /** Highest account index this phrase had on the device (v3+). A restore
   * re-creates accounts 1..accounts, so they do not look lost. Absent/0 for a
   * legacy hex seed. */
  accounts?: number;
  /** The account indices that actually existed (v4+). `accounts` alone is a
   * HIGH-WATER MARK, so a device holding accounts 0 and 5 restored as 0,1,2,3,4,5
   * — four accounts that never existed, each registered with the daemon, and the
   * wallet holding the money labelled "Wallet 6". Older files have only the
   * maximum, so the restore still falls back to 1..accounts for them. */
  accountList?: number[];
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdUnix: number;
}

const b64 = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));

const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Encrypt `seedHex` under `passphrase` into a portable backup document. */
export async function makeBackup(
  seedHex: string,
  passphrase: string,
  network: string,
  birthday: number,
  accounts = 0,
  accountList: number[] = [],
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    new TextEncoder().encode(seedHex),
  );
  const doc: SeedBackup = {
    magic: MAGIC,
    version: VERSION,
    kind: "device-seed",
    network,
    birthday,
    accounts: accounts > 0 ? Math.floor(accounts) : 0,
    ...(accountList.length ? { accountList: [...new Set(accountList.map((n) => Math.floor(n)))].filter((n) => n > 0).sort((a, b) => a - b) } : {}),
    saltB64: b64(salt),
    ivB64: b64(iv),
    ciphertextB64: b64(ct),
    createdUnix: Math.floor(Date.now() / 1000),
  };
  return JSON.stringify(doc, null, 2);
}

/** Recover the seed hex from a backup document. Throws a readable message. */
export async function readBackup(
  json: string,
  passphrase: string,
): Promise<{ seedHex: string; birthday: number; accounts: number; accountList: number[]; network: string }> {
  let doc: SeedBackup;
  try {
    doc = JSON.parse(json);
  } catch {
    throw new Error("That file is not a ZKas wallet backup.");
  }
  if (doc?.magic !== MAGIC) throw new Error("That file is not a ZKas wallet backup.");
  if (doc.version > VERSION) throw new Error("This backup was written by a newer wallet. Update the app first.");
  const key = await deriveKey(passphrase, unb64(doc.saltB64));
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(doc.ivB64) as BufferSource },
      key,
      unb64(doc.ciphertextB64),
    );
  } catch {
    // GCM authentication failed — the passphrase is wrong (or the file was edited).
    throw new Error("Wrong passphrase for this backup file.");
  }
  const seedHex = new TextDecoder().decode(plain).trim();
  // A backup holds either a legacy 64-hex seed or a recovery phrase. Both restore
  // a wallet; rejecting the phrase here would make phrase-era backups unreadable.
  const isHex = /^[0-9a-fA-F]{64}$/.test(seedHex);
  const words = seedHex.split(/\s+/);
  const isPhrase = words.length >= 12 && words.length <= 24 && words.every((w) => /^[a-z]+$/i.test(w));
  if (!isHex && !isPhrase) throw new Error("Backup decrypted but does not contain a valid seed.");
  const accounts = Number(doc.accounts ?? 0);
  // The explicit list when the file has one, otherwise 1..accounts from the
  // high-water mark, which is all an older file can tell us.
  const max = Number.isFinite(accounts) && accounts > 0 ? Math.floor(accounts) : 0;
  const listed = Array.isArray(doc.accountList)
    ? [...new Set(doc.accountList.map(Number).filter((n) => Number.isFinite(n) && n > 0).map(Math.floor))].sort((a, b) => a - b)
    : null;
  return {
    seedHex,
    birthday: doc.birthday ?? 0,
    accounts: max,
    accountList: listed && listed.length ? listed : Array.from({ length: max }, (_, i) => i + 1),
    network: doc.network ?? "mainnet",
  };
}

// --- Generic string encryption, shared with the app lock ------------------
// Same construction as the backup file; kept in one place so there is a single
// crypto path to review rather than two that drift.

export interface Sealed {
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  /// How this entry's key was made. Absent: PBKDF2-SHA256 600k over the passphrase with this
  /// entry's own salt (`seal`). "hkdf1": HKDF-SHA256 from a record key (`sealWithRecordKey`),
  /// with this entry's salt and a fixed label; the record key is PBKDF2-SHA256 600k over the
  /// passphrase with the RECORD's salt, so a guess still costs one full PBKDF2 run.
  kdf?: "hkdf1";
}

export async function seal(plaintext: string, passphrase: string): Promise<Sealed> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    new TextEncoder().encode(plaintext),
  );
  return { saltB64: b64(salt), ivB64: b64(iv), ciphertextB64: b64(ct) };
}

/** Returns null when the passphrase is wrong (GCM tag mismatch). */
export async function unseal(sealed: Sealed, passphrase: string): Promise<string | null> {
  try {
    const key = await deriveKey(passphrase, unb64(sealed.saltB64));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(sealed.ivB64) as BufferSource },
      key,
      unb64(sealed.ciphertextB64),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

// --- The per-entry (v2) form with a key already stretched ----------------------------------
//
// An entry in the per-entry form is AES-256-GCM under PBKDF2-SHA256 600k over the passphrase
// with the salt stored IN that entry. Nothing in the form says the salt must be unique per
// entry, so entries written with the same salt share one stretched key: whoever holds that key
// (this session, after one PBKDF2) seals and opens them with no further stretching, and any
// reader of the form, including every older release, still opens each entry with its own
// `unseal`. The IV stays random per entry, so a shared key never repeats a (key, IV) pair in
// practice (96-bit random IVs, a handful of entries).

/** The AES key of a per-entry seal for `saltB64` (one PBKDF2 run). */
export function deriveEntryKey(passphrase: string, saltB64: string): Promise<CryptoKey> {
  return deriveKey(passphrase, unb64(saltB64));
}

/** A fresh random entry salt, base64. */
export function newEntrySaltB64(): string {
  return b64(crypto.getRandomValues(new Uint8Array(16)));
}

/** Seal in the per-entry form with a key from `deriveEntryKey(passphrase, saltB64)`. The result
 *  is byte-for-byte what `seal` would write had it drawn this salt, so `unseal` opens it. */
export async function sealWithEntryKey(plaintext: string, key: CryptoKey, saltB64: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, new TextEncoder().encode(plaintext));
  return { saltB64, ivB64: b64(iv), ciphertextB64: b64(ct) };
}

/** Open a per-entry seal with its already-derived key. Null on a wrong key or another format. */
export async function unsealWithEntryKey(sealed: Sealed, key: CryptoKey): Promise<string | null> {
  if (sealed.kdf) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(sealed.ivB64) as BufferSource }, key, unb64(sealed.ciphertextB64));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

// --- One PBKDF2 per record, not per entry -------------------------------------------------
//
// The app lock seals one entry per wallet plus the recovery phrase under the same passphrase.
// Each entry used to run its own PBKDF2 (600k), serially, on every unlock: 2.7 s in Chromium and
// 10-13 s in WebKit for a device with a few wallets (measured 5 Dec). The work an attacker pays
// per guess was one PBKDF2 all along (any one entry verifies a guess), so the user paid N times
// for protection worth one. Now the passphrase is stretched ONCE, with the same 600k PBKDF2, into
// a record key, and each entry's AES key is HKDF-derived from it with the entry's own random
// salt. A guess still costs one full PBKDF2; the honest unlock pays it once.

const RECORD_KEY_INFO = new TextEncoder().encode("zkas app-lock entry v1");

/** The record key: PBKDF2-SHA256 600k over `passphrase` with the record's salt, held only as a
 *  non-extractable HKDF key (the stretched bits are dropped once imported). */
export async function deriveRecordKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, material, 256),
  );
  try {
    return await crypto.subtle.importKey("raw", bits as BufferSource, "HKDF", false, ["deriveKey"]);
  } finally {
    bits.fill(0);
  }
}

/** A fresh random salt for a record key, base64. */
export function newRecordSaltB64(): string {
  return b64(crypto.getRandomValues(new Uint8Array(16)));
}

export function recordSalt(saltB64: string): Uint8Array {
  return unb64(saltB64);
}

function entryKey(recordKey: CryptoKey, salt: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: RECORD_KEY_INFO as BufferSource },
    recordKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Seal under a record key (see `deriveRecordKey`): AES-256-GCM with an HKDF-derived key. */
export async function sealWithRecordKey(plaintext: string, recordKey: CryptoKey): Promise<Sealed> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await entryKey(recordKey, salt);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, new TextEncoder().encode(plaintext));
  return { saltB64: b64(salt), ivB64: b64(iv), ciphertextB64: b64(ct), kdf: "hkdf1" };
}

/** Open an entry sealed by `sealWithRecordKey`. Null on a wrong key (GCM tag) or another format. */
export async function unsealWithRecordKey(sealed: Sealed, recordKey: CryptoKey): Promise<string | null> {
  if (sealed.kdf !== "hkdf1") return null;
  try {
    const key = await entryKey(recordKey, unb64(sealed.saltB64));
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(sealed.ivB64) as BufferSource }, key, unb64(sealed.ciphertextB64));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
