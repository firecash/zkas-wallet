// Coins a vote depends on.
//
// A ballot in a poll that holds its coins, and a registration on a voter roll, stop counting when
// one of their coins is spent. The chain cannot stop the spend; the wallet can avoid making it by
// accident. This module remembers which coins those are, per wallet, on this device. Payments,
// merges and the fees of vote transactions leave them alone, and a payment that cannot be made
// without them asks first (the Send screen), never takes them silently.
//
// A wallet is named by the key the paying side knows it by: its address in "Run in this browser"
// mode (the engine), its viewing key with a wallet service (`api.prepare`).

import { readLocal, writeLocal } from "./lib/safestore";

export interface Reservation {
  /** Tree position of the coin. */
  position: number;
  /** The coin is reserved through this DAA score; `null` = until released. */
  until_daa: number | null;
  /** What depends on it: `poll:<id>` or `roll:<id>`. */
  ref: string;
}

/** How the engine's error starts when a payment needs reserved coins. */
export const RESERVED_PREFIX = "RESERVED:";

/** A payment needs coins a vote depends on. Nothing was signed or sent. */
export class ReservedCoinsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReservedCoinsError";
  }
}

const key = (wallet: string) => `reserve:${wallet}`;
// The newest chain height this page has seen, to let dated reservations lapse. A stale value only
// keeps a reservation longer (the user is asked once more than needed), never shorter.
let tipDaa = 0;

export function noteTipDaa(daa: number | undefined | null): void {
  if (typeof daa === "number" && Number.isFinite(daa) && daa > tipDaa) tipDaa = daa;
}

function load(wallet: string): Reservation[] {
  try {
    const v = JSON.parse(readLocal(key(wallet)) ?? "[]") as unknown;
    if (!Array.isArray(v)) return [];
    return (v as Reservation[]).filter((r) => Number.isInteger(r?.position) && typeof r.ref === "string" && (r.until_daa === null || Number.isInteger(r.until_daa)));
  } catch {
    return [];
  }
}

/** The wallet's live reservations (lapsed ones are dropped from storage as they are met). */
export function reservations(wallet: string): Reservation[] {
  if (!wallet) return [];
  const all = load(wallet);
  const live = all.filter((r) => r.until_daa === null || r.until_daa >= tipDaa);
  if (live.length !== all.length) writeLocal(key(wallet), JSON.stringify(live));
  return live;
}

/** The positions to keep out of payments, each once. */
export function reservedPositions(wallet: string): number[] {
  return [...new Set(reservations(wallet).map((r) => r.position))];
}

/** Reserve `positions` for `ref` through `untilDaa` (`null`: until released). A later call for
 *  the same coin and ref replaces the earlier one. */
export function reserveCoins(wallet: string, positions: number[], untilDaa: number | null, ref: string): void {
  if (!wallet || !positions.length) return;
  const rest = load(wallet).filter((r) => !(r.ref === ref && positions.includes(r.position)));
  writeLocal(key(wallet), JSON.stringify([...rest, ...positions.map((position) => ({ position, until_daa: untilDaa, ref }))]));
}

/** Release everything reserved for `ref` (the user gave the vote up, or the poll is over). */
export function releaseReservations(wallet: string, ref: string): void {
  if (!wallet) return;
  writeLocal(key(wallet), JSON.stringify(load(wallet).filter((r) => r.ref !== ref)));
}

/** Stop reserving `positions` for `ref` (a ballot that certainly never went out). */
export function unreserveCoins(wallet: string, positions: number[], ref: string): void {
  if (!wallet || !positions.length) return;
  writeLocal(key(wallet), JSON.stringify(load(wallet).filter((r) => !(r.ref === ref && positions.includes(r.position)))));
}

/** Whether anything is reserved for `ref`. */
export function hasReservation(wallet: string, ref: string): boolean {
  return reservations(wallet).some((r) => r.ref === ref);
}
