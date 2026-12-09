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

import { readLocal, writeLocal } from "./safestore";
import { seedOf } from "./deviceseed";
import { addressAt, addressIndexOf, fvkHex, type Network } from "../signer";

/** One address Receive handed out. */
export interface IssuedAddress {
  /** Diversifier index, decimal: up to 2^63, past the integers JavaScript holds exactly. */
  i: string;
  /** The address. */
  a: string;
  /** When Receive first showed it (ms). */
  t: number;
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
}

/** Addresses made ahead, per wallet. */
export const POOL_SIZE = 6;
/** Most addresses kept in the list; the oldest unpaid, unlabelled ones go first past it. */
export const LIST_CAP = 2000;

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

/** The addresses Receive handed out for `token`, newest first. */
export function issuedAddresses(token: string): IssuedAddress[] {
  return readJson<IssuedAddress>(listKey(token))
    .filter((e) => e && typeof e.i === "string" && typeof e.a === "string")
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

const fvkCache = new Map<string, string>();

/** The wallet's viewing key, when this device can read it right now: from its key, or the
 *  viewing key a view-only wallet holds. Null while the key is locked away. */
export async function viewingKeyOf(token: string): Promise<string | null> {
  const known = fvkCache.get(token);
  if (known) return known;
  const seed = seedOf(token);
  let fvk: string | null = null;
  if (seed) {
    try {
      fvk = await fvkHex(seed);
    } catch {
      fvk = null;
    }
  }
  if (!fvk) fvk = readLocal(`watch_fvk_${token}`) || null;
  if (fvk) fvkCache.set(token, fvk);
  return fvk;
}

/** Make addresses ahead, up to POOL_SIZE, while the viewing key is readable. */
export async function refillPool(token: string, network: Network): Promise<number> {
  const have = readJson<PoolEntry>(poolKey(token)).length;
  if (have >= POOL_SIZE) return have;
  const fvk = await viewingKeyOf(token);
  if (!fvk) return have;
  const made: PoolEntry[] = [];
  for (let k = have; k < POOL_SIZE; k++) {
    const i = randomIndex();
    made.push({ i, a: await addressAt(fvk, network, i) });
  }
  const pool = readJson<PoolEntry>(poolKey(token)).concat(made).slice(0, POOL_SIZE * 2);
  writeJson(poolKey(token), pool);
  return pool.length;
}

/** Record `entry` as handed out (once; a later sighting keeps the first time). */
function record(token: string, entry: IssuedAddress): void {
  mutateList(token, (list) => {
    if (list.some((e) => e.i === entry.i)) return list;
    const next = [entry, ...list];
    if (next.length <= LIST_CAP) return next;
    // Drop the oldest that nobody named or shared; those still receive, they only leave the list.
    const keep = next.slice().sort((x, y) => y.t - x.t);
    const drop = keep.reverse().find((e) => !e.label && !e.copied && !e.shared && !e.found);
    return drop ? next.filter((e) => e !== drop) : next.slice(0, LIST_CAP);
  });
}

/**
 * The address Receive shows now: the next one made ahead, recorded as handed out. Null when none
 * is ready (the caller makes one with `freshAddress`, or shows the main address).
 */
export function takeFromPool(token: string, now = Date.now()): IssuedAddress | null {
  const pool = readJson<PoolEntry>(poolKey(token));
  const next = pool.shift();
  if (!next) return null;
  writeJson(poolKey(token), pool);
  const entry: IssuedAddress = { i: next.i, a: next.a, t: now };
  record(token, entry);
  return entry;
}

/** A new address made on the spot (the pool was empty), recorded. Null while the key is locked. */
export async function freshAddress(token: string, network: Network, now = Date.now()): Promise<IssuedAddress | null> {
  const fvk = await viewingKeyOf(token);
  if (!fvk) return null;
  const i = randomIndex();
  const entry: IssuedAddress = { i, a: await addressAt(fvk, network, i), t: now };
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
 */
export function adoptFromHistory(token: string, rows: RowLike[], now = Date.now()): number {
  const found = new Map<string, IssuedAddress>();
  for (const r of rows) {
    if (r.kind !== "received") continue;
    for (const c of r.credits ?? []) {
      if (!c.index || c.index === "0" || !c.recipient) continue;
      const t = r.timestamp && r.timestamp > 0 ? r.timestamp : now;
      const prev = found.get(c.index);
      if (!prev || t < prev.t) found.set(c.index, { i: c.index, a: c.recipient, t, found: true });
    }
  }
  if (!found.size) return 0;
  let added = 0;
  mutateList(token, (list) => {
    const have = new Set(list.map((e) => e.i));
    const extra = [...found.values()].filter((e) => !have.has(e.i));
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
 * Whether `address` is one of this wallet's own (any index): the list first, then the viewing key
 * when readable. For Send: paying it moves nothing but the fee.
 */
export async function isOwnAddress(token: string, mainAddress: string, address: string): Promise<boolean> {
  const a = address.trim();
  if (!a) return false;
  if (a === mainAddress) return true;
  if (issuedAddresses(token).some((e) => e.a === a)) return true;
  const fvk = await viewingKeyOf(token);
  if (!fvk) return false;
  try {
    return (await addressIndexOf(fvk, networkOf(mainAddress), a)) != null;
  } catch {
    return false;
  }
}

/** For tests: forget the viewing keys read this session. */
export function __resetReceiveAddrs(): void {
  fvkCache.clear();
}
