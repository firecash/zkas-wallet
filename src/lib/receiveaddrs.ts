// Receive's addresses: a new random one each time Receive opens (owner, 9 Dec).
//
// Every address of a wallet's key pays the same wallet and is found by its one scan: payments by
// trial decryption with the one viewing key, and the engine's coinbase recognition and light
// filter cover every index below 2^64 (rusty many-addrs). So handing out many addresses costs the
// scan nothing. Receive takes a random index below 2^63: no counter has to agree between two
// devices of the same wallet, and no address is handed out twice.
//
// The list of handed-out addresses is kept here, per wallet, and never sent anywhere: like the
// address book, it says who was given what. After a restore it comes back from the payments
// themselves (each received payment names the address it went to and that address's index), so
// only addresses that were never paid are not listed again, and those keep working.
//
// Deriving an address needs the viewing key, and on a wallet with "Require PIN for payments and
// keys" the key is only open for a moment. So a few addresses are made ahead while it is open and
// kept in a small pool; Receive takes the next one at once.
//
// Everything here is tied to the wallet's MAIN address (index 0), because an address handed out
// must belong to the wallet on screen:
// - The key is the one that derives the main address, resolved the way Send resolves it
//   (`keyForWallet`): a key slot can hold a recovery phrase for account 0, or a key filed under
//   the wrong wallet by an older build. A key that does not derive the main address makes nothing.
// - Every address made ahead or handed out records the main address it belongs to, and is only
//   ever shown for that one. A key or network change under the same wallet leaves them behind.
// - An address learned from history is listed only once the key derives it at that index. In
//   service mode the service writes the history; it must not be able to put its own address in
//   this list, where it could be copied and shared as one of the wallet's.

import { readLocal, writeLocal } from "./safestore";
import { keyForWallet, seedOf } from "./deviceseed";
import { addressAt, addressIndexOf, fvkHex, type Network } from "../signer";

/** One address Receive handed out. */
export interface IssuedAddress {
  /** Diversifier index, decimal: up to 2^63, past the integers JavaScript holds exactly. */
  i: string;
  /** The address. */
  a: string;
  /** When Receive first showed it (ms). */
  t: number;
  /** The main address (index 0) of the key that derives it. */
  m?: string;
  label?: string;
  /** Last copied / shared from Receive (ms). */
  copied?: number;
  shared?: number;
  /** Taken out of the list by the person. It still receives: an address cannot be turned off. */
  hidden?: boolean;
  /** Came back from a payment to it (after a restore, or handed out on another device). */
  found?: boolean;
}

interface PoolEntry {
  i: string;
  a: string;
  /** The main address of the key that made it. */
  m?: string;
}

/** Addresses made ahead, per wallet. */
export const POOL_SIZE = 6;
/** Most addresses kept in the list; the oldest unpaid, unlabelled ones go first past it. */
export const LIST_CAP = 2000;
/** Most addresses from history checked against the key in one go (about 2 ms each). */
const ADOPT_BATCH = 200;

const listKey = (token: string) => `recv_addrs_${token}`;
const poolKey = (token: string) => `recv_pool_${token}`;
const SAME_KEY = "recv_same_address";

function readJson<T>(key: string): T[] {
  try {
    const raw = readLocal(key);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function writeJson<T>(key: string, list: T[]): void {
  try {
    writeLocal(key, JSON.stringify(list));
  } catch {
    /* storage full or refused: the address still works; only the list misses it */
  }
}

/** Read the list at the moment of writing, so two tabs cannot erase each other's entries. */
function mutateList(token: string, change: (list: IssuedAddress[]) => IssuedAddress[]): IssuedAddress[] {
  const next = change(readJson<IssuedAddress>(listKey(token)));
  writeJson(listKey(token), next);
  return next;
}

function wellFormed(e: IssuedAddress): boolean {
  return !!e && typeof e.i === "string" && typeof e.a === "string";
}

/** The addresses Receive handed out for the wallet whose main address is `main`, newest first. */
export function issuedAddresses(token: string, main: string): IssuedAddress[] {
  if (!main) return [];
  return readJson<IssuedAddress>(listKey(token))
    .filter((e) => wellFormed(e) && e.m === main)
    .sort((x, y) => y.t - x.t);
}

/** "Same address every time" (Settings). Off by default: Receive shows a new address each time. */
export function sameAddressEveryTime(): boolean {
  return readLocal(SAME_KEY) === "1";
}

export function setSameAddressEveryTime(on: boolean): void {
  writeLocal(SAME_KEY, on ? "1" : "0");
}

/** A random index in 1 ..= 2^63 - 1, as decimal text. */
export function randomIndex(rand: (n: number) => Uint32Array = (n) => crypto.getRandomValues(new Uint32Array(n))): string {
  for (;;) {
    const [hi, lo] = rand(2);
    const v = (BigInt(hi & 0x7fffffff) << 32n) | BigInt(lo >>> 0);
    if (v > 0n) return v.toString();
  }
}

/** The network an address belongs to, from its prefix. */
export function networkOf(address: string): Network {
  return address.startsWith("zkastest:") ? "testnet" : "mainnet";
}

/** Viewing keys already checked against the main address they derive (a main address names one key). */
const fvkFor = new Map<string, string>();
/**
 * History entries the key refused (main, index, address): history is read again on every refresh,
 * and a service that names addresses the key does not derive would otherwise cost the same checks
 * (about 2 ms each, up to ADOPT_BATCH) every time.
 */
const refused = new Set<string>();

/**
 * The viewing key of the wallet whose main address is `main`, when this device can read it right
 * now: from the key stored for `token` (resolved to the account that derives `main`), or the
 * viewing key a view-only wallet holds. Null while the key is locked away, and null when what is
 * stored does not derive `main`: an address made from it would pay some other wallet.
 */
export async function viewingKeyOf(token: string, main: string): Promise<string | null> {
  if (!main) return null;
  const known = fvkFor.get(main);
  if (known) return known;
  const net = networkOf(main);
  const candidates: (() => Promise<string | null>)[] = [
    async () => {
      const secret = seedOf(token);
      if (!secret) return null;
      const r = await keyForWallet(secret, main);
      return r ? fvkHex(r.keyHex) : null;
    },
    async () => readLocal(`watch_fvk_${token}`) || null,
  ];
  for (const candidate of candidates) {
    try {
      const fvk = await candidate();
      if (fvk && (await addressAt(fvk, net, "0")) === main) {
        fvkFor.set(main, fvk);
        return fvk;
      }
    } catch {
      /* this one cannot be read now; try the next */
    }
  }
  return null;
}

/** Make addresses ahead, up to POOL_SIZE, while the viewing key is readable. */
export async function refillPool(token: string, main: string): Promise<number> {
  const mine = (pool: PoolEntry[]) => pool.filter((e) => e && e.m === main);
  const have = mine(readJson<PoolEntry>(poolKey(token))).length;
  if (!main || have >= POOL_SIZE) return have;
  const fvk = await viewingKeyOf(token, main);
  if (!fvk) return have;
  const net = networkOf(main);
  const made: PoolEntry[] = [];
  for (let k = have; k < POOL_SIZE; k++) {
    const i = randomIndex();
    made.push({ i, a: await addressAt(fvk, net, i), m: main });
  }
  // Re-read: another tab may have taken from it meanwhile. Entries of another key are dropped.
  const pool = mine(readJson<PoolEntry>(poolKey(token))).concat(made).slice(0, POOL_SIZE * 2);
  writeJson(poolKey(token), pool);
  return pool.length;
}

/** Record `entry` as handed out (once; a later sighting keeps the first time). */
function record(token: string, entry: IssuedAddress): void {
  mutateList(token, (list) => {
    if (list.some((e) => e.i === entry.i && e.m === entry.m)) return list;
    const next = [entry, ...list];
    if (next.length <= LIST_CAP) return next;
    // Drop the oldest that nobody named or shared; those still receive, they only leave the list.
    const keep = next.slice().sort((x, y) => y.t - x.t);
    const drop = keep.reverse().find((e) => !e.label && !e.copied && !e.shared && !e.found);
    return drop ? next.filter((e) => e !== drop) : next.slice(0, LIST_CAP);
  });
}

/**
 * The address Receive shows now for the wallet whose main address is `main`: the next one made
 * ahead for it, recorded as handed out. Null when none is ready (the caller makes one with
 * `freshAddress`, or shows the main address).
 */
export function takeFromPool(token: string, main: string, now = Date.now()): IssuedAddress | null {
  if (!main) return null;
  const pool = readJson<PoolEntry>(poolKey(token)).filter((e) => e && e.m === main);
  const next = pool.shift();
  writeJson(poolKey(token), pool);
  if (!next) return null;
  const entry: IssuedAddress = { i: next.i, a: next.a, t: now, m: main };
  record(token, entry);
  return entry;
}

/** A new address made on the spot (the pool was empty), recorded. Null while the key is locked. */
export async function freshAddress(token: string, main: string, now = Date.now()): Promise<IssuedAddress | null> {
  const fvk = await viewingKeyOf(token, main);
  if (!fvk) return null;
  const i = randomIndex();
  const entry: IssuedAddress = { i, a: await addressAt(fvk, networkOf(main), i), t: now, m: main };
  record(token, entry);
  return entry;
}

export function setLabel(token: string, index: string, label: string): void {
  const clean = label.trim().slice(0, 60);
  mutateList(token, (list) => list.map((e) => (e.i === index ? { ...e, label: clean || undefined } : e)));
}

export function markUsed(token: string, index: string, how: "copied" | "shared", now = Date.now()): void {
  mutateList(token, (list) => list.map((e) => (e.i === index ? { ...e, [how]: now } : e)));
}

export function setHidden(token: string, index: string, hidden: boolean): void {
  mutateList(token, (list) => list.map((e) => (e.i === index ? { ...e, hidden: hidden || undefined } : e)));
}

/**
 * Entries listed before they carried their main address (the first test builds): kept and tied to
 * `main` when the key derives them at their index, dropped when it does not. Untied entries are
 * never shown. Returns how many were tied; nothing changes while the key is locked away.
 */
export async function bindUntied(token: string, main: string): Promise<number> {
  const untied = readJson<IssuedAddress>(listKey(token)).filter((e) => wellFormed(e) && !e.m);
  if (!untied.length || !main) return 0;
  const fvk = await viewingKeyOf(token, main);
  if (!fvk) return 0;
  const net = networkOf(main);
  const verdict = new Map<string, boolean>();
  for (const e of untied) {
    try {
      verdict.set(e.i + "\n" + e.a, (await addressAt(fvk, net, e.i)) === e.a);
    } catch {
      verdict.set(e.i + "\n" + e.a, false);
    }
  }
  let tied = 0;
  mutateList(token, (list) =>
    list.flatMap((e) => {
      if (!wellFormed(e) || e.m) return [e];
      const ok = verdict.get(e.i + "\n" + e.a);
      if (ok === undefined) return [e]; // written meanwhile: decided next time
      if (!ok) return [];
      tied++;
      return [{ ...e, m: main }];
    }),
  );
  return tied;
}

/** What a history row says about the addresses it paid (engines that report them). */
export interface CreditLike {
  recipient?: string;
  index?: string | null;
  amountSompi?: number;
}
export interface RowLike {
  kind: string;
  timestamp?: number;
  amountSompi?: number;
  credits?: CreditLike[];
}

/**
 * Put back in the list every address of this wallet that a payment went to and the list lacks:
 * after a restore from the recovery phrase, or one handed out on another device. The main address
 * (index 0) is not one of Receive's and is not listed.
 *
 * The rows are a claim, not a fact: in service mode the service writes them. Each address is
 * listed only after the key derives exactly it at the index the row names; while the key is
 * locked away nothing is listed, and the next history load tries again.
 */
export async function adoptFromHistory(token: string, main: string, rows: RowLike[], now = Date.now()): Promise<number> {
  if (!main) return 0;
  const have = new Set(issuedAddresses(token, main).map((e) => e.i));
  const found = new Map<string, IssuedAddress>();
  for (const r of rows) {
    if (r.kind !== "received") continue;
    for (const c of r.credits ?? []) {
      if (!c.index || c.index === "0" || !c.recipient || have.has(c.index)) continue;
      if (refused.has(main + "\n" + c.index + "\n" + c.recipient)) continue;
      const t = r.timestamp && r.timestamp > 0 ? r.timestamp : now;
      const prev = found.get(c.index);
      // Two rows naming one index with different addresses: keep the earliest; the check
      // below refuses whichever the key does not derive.
      if (!prev || t < prev.t) found.set(c.index, { i: c.index, a: c.recipient, t, m: main, found: true });
    }
  }
  if (!found.size) return 0;
  const fvk = await viewingKeyOf(token, main);
  if (!fvk) return 0;
  const net = networkOf(main);
  const checked: IssuedAddress[] = [];
  for (const e of [...found.values()].slice(0, ADOPT_BATCH)) {
    let ok = false;
    try {
      ok = (await addressAt(fvk, net, e.i)) === e.a;
    } catch {
      /* not an index this key takes: not listed */
    }
    if (ok) checked.push(e);
    else refused.add(main + "\n" + e.i + "\n" + e.a);
  }
  if (!checked.length) return 0;
  let added = 0;
  mutateList(token, (list) => {
    const listed = new Set(list.filter((e) => e.m === main).map((e) => e.i));
    const extra = checked.filter((e) => !listed.has(e.i));
    added = extra.length;
    return extra.length ? [...list, ...extra] : list;
  });
  return added;
}

/** Payments into each of this wallet's addresses, from history rows that name them. */
export function paymentsByAddress(rows: RowLike[]): Map<string, { count: number; sompi: number; last: number }> {
  const out = new Map<string, { count: number; sompi: number; last: number }>();
  for (const r of rows) {
    if (r.kind !== "received") continue;
    for (const c of r.credits ?? []) {
      if (!c.recipient) continue;
      const p = out.get(c.recipient) ?? { count: 0, sompi: 0, last: 0 };
      p.count += 1;
      p.sompi += c.amountSompi ?? 0;
      p.last = Math.max(p.last, r.timestamp ?? 0);
      out.set(c.recipient, p);
    }
  }
  return out;
}

/**
 * Whether `address` is one of this wallet's own (any index): the list first (every entry in it is
 * this key's), then the viewing key when readable. For Send: paying it moves nothing but the fee.
 */
export async function isOwnAddress(token: string, mainAddress: string, address: string): Promise<boolean> {
  const a = address.trim();
  if (!a || !mainAddress) return false;
  if (a === mainAddress) return true;
  if (issuedAddresses(token, mainAddress).some((e) => e.a === a)) return true;
  const fvk = await viewingKeyOf(token, mainAddress);
  if (!fvk) return false;
  try {
    return (await addressIndexOf(fvk, networkOf(mainAddress), a)) != null;
  } catch {
    return false;
  }
}

/** For tests: forget the viewing keys read and the history entries refused this session. */
export function __resetReceiveAddrs(): void {
  fvkFor.clear();
  refused.clear();
}
