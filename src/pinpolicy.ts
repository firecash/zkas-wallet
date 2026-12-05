// "Require PIN for payments and keys": when the seeds may be open, and for how long.
//
// The cryptography is in applock.ts (a fingerprint releases only the view key, so a
// fingerprint session cannot open a seed). This module is the policy on top of it:
//
//   - Every protected action asks `protect(action)` before it touches a seed. With the policy
//     off that is a no-op and the app behaves exactly as before.
//   - With it on, the action gets the seeds only from a TYPED PIN: the shared prompt (one at a
//     time, so two screens asking at once see one prompt), or an inline gate that just
//     verified the PIN for this action (a "ticket", used once, valid for a minute).
//   - A grace period the user chose (0, 1 or 5 minutes; 0 by default) lets further actions
//     through without asking again.
//   - The optional small-payment allowance skips the PIN for a single payment under X ZKAS
//     while the last 24 hours stay under Y ZKAS, both counted in ZKAS (never a fiat figure).
//   - When the last action ends and no grace or ticket is left, the seeds are dropped from
//     memory (`dropSeeds`). Not while a payment is in flight: that payment holds what it needs
//     in its own closure and the drop happens when it settles.

import {
  dropSeeds,
  onTypedUnlock,
  openSpendSeed,
  seedsHeld,
  setViewDeriver,
  viewPolicy,
  viewPolicyOn,
  type ViewPolicy,
} from "./applock";
import { onSendJobChange, sendInProgress } from "./lib/sendjob";
import { readLocal } from "./lib/safestore";

export type ProtectedAction = "send" | "batch" | "consolidate" | "sign" | "vote" | "reveal" | "backup" | "viewKey" | "wallet" | "settings";

/** Grace choices offered, in minutes. */
export const GRACE_CHOICES = [0, 1, 5] as const;
/** How long a PIN typed into an inline gate stays good for the action it was typed for. */
export const TICKET_MS = 60_000;
/** The allowance window. */
export const ALLOWANCE_WINDOW_MS = 24 * 3600_000;
const ALLOWANCE_LOG_KEY = "pin_allowance_log";

export class PinCancelled extends Error {
  constructor() {
    super("pin-cancelled");
    this.name = "PinCancelled";
  }
}

export interface Lease {
  /** Ends the action; the seeds go when nothing else holds them. Safe to call twice. */
  release(): void;
  /** Set when this action skipped the PIN under the allowance: the ZKAS (sompi) to log when
   *  the payment is actually attempted (`recordAllowanceSpend`). */
  allowanceSompi: bigint | null;
  /** Allowance leases only: the paying wallet's seed from the allowance copy, for the payment
   *  itself, at the moment it signs. The seed is opened per call and handed only to the caller:
   *  it never enters the session, so no other screen or `resolveDeviceSeed` caller can use it
   *  while the Confirm screen is open. Null after release. */
  spendSeed: (() => Promise<string | null>) | null;
}

const NOOP: Lease = { release: () => undefined, allowanceSompi: null, spendSeed: null };

let graceUntil = 0;
let ticketUntil = 0;
let leases = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Is the policy on (an app lock exists and the user turned it on)? */
export function pinPolicyOn(): boolean {
  return viewPolicyOn();
}

export function currentPolicy(): ViewPolicy {
  return viewPolicy();
}

/** Called by applock after every typed unlock while the policy is on. */
function typedPin(ticket: boolean): void {
  const now = Date.now();
  const grace = (currentPolicy().graceMin || 0) * 60_000;
  graceUntil = grace > 0 ? now + grace : 0;
  ticketUntil = ticket ? now + TICKET_MS : 0;
  settle();
}

/** Drop the seeds now if nothing holds them, else when the last holder lets go. */
export function settle(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  if (!pinPolicyOn() || !seedsHeld()) return;
  if (leases > 0 || sendInProgress()) return; // re-checked on release / when the payment settles
  const now = Date.now();
  const until = Math.max(graceUntil, ticketUntil);
  if (now >= until) {
    dropSeeds();
    return;
  }
  timer = setTimeout(settle, until - now + 25);
}

/** Forget a ticket nobody used (a gate whose action needed no seed, e.g. a settings change). */
export function endTypedUse(): void {
  ticketUntil = 0;
  settle();
}

function take(allowanceSompi: bigint | null, allowanceToken?: string): Lease {
  leases++;
  let done = false;
  return {
    allowanceSompi,
    spendSeed: allowanceToken === undefined ? null : async () => (done ? null : openSpendSeed(allowanceToken)),
    release: () => {
      if (done) return;
      done = true;
      leases = Math.max(0, leases - 1);
      settle();
    },
  };
}

function activeWalletToken(): string {
  return readLocal("wallet_token") || "default";
}

// ---- the shared prompt ----------------------------------------------------------------------

type Prompter = (action: ProtectedAction) => Promise<boolean>;
let prompter: Prompter | null = null;
let pending: Promise<boolean> | null = null;

/** The UI's PIN prompt (PinPromptHost). Resolves true once the typed PIN opened the seal. */
export function installPinPrompter(fn: Prompter | null): void {
  prompter = fn;
}

function askPin(action: ProtectedAction): Promise<boolean> {
  if (!prompter) return Promise.resolve(false);
  if (!pending) {
    pending = prompter(action).finally(() => {
      pending = null;
    });
  }
  return pending;
}

/** Would `protect(action)` ask for the PIN right now? For labels only; `protect` decides. */
export function pinWillBeAsked(action: ProtectedAction, amountSompi?: bigint, now = Date.now()): boolean {
  if (!pinPolicyOn()) return false;
  if (seedsHeld() && (now < graceUntil || now < ticketUntil || leases > 0)) return false;
  return !(action === "send" && amountSompi !== undefined && allowanceCovers(amountSompi, now));
}

/**
 * Get the seeds for one protected action. Policy off: nothing to do. Policy on: grace, a fresh
 * ticket, the allowance (single payments only), or the typed-PIN prompt. Throws PinCancelled
 * when the prompt is dismissed; the caller then simply does not act.
 */
export async function protect(action: ProtectedAction, opts: { amountSompi?: bigint } = {}): Promise<Lease> {
  if (!pinPolicyOn()) return NOOP;
  const now = Date.now();
  if (seedsHeld() && (now < graceUntil || now < ticketUntil)) {
    ticketUntil = 0;
    return take(null);
  }
  if (action === "send" && opts.amountSompi !== undefined && allowanceCovers(opts.amountSompi, now)) {
    // The allowance opens NO seed into the session (it used to load every wallet's seed for as
    // long as the Confirm screen stayed open, readable by any other caller). It only checks that
    // the copy holds this wallet's seed; the payment opens it itself when it signs (`spendSeed`).
    const token = activeWalletToken();
    if (seedsHeld() || (await openSpendSeed(token)) !== null) return take(opts.amountSompi, token);
    // The copy does not hold this wallet (added since): ask for the PIN instead.
  }
  if (!(await askPin(action))) throw new PinCancelled();
  if (!seedsHeld()) throw new PinCancelled();
  ticketUntil = 0;
  return take(null);
}

/** Run `fn` as one protected action. */
export async function withProtected<T>(action: ProtectedAction, fn: (lease: Lease) => Promise<T>, opts: { amountSompi?: bigint } = {}): Promise<T> {
  const lease = await protect(action, opts);
  try {
    if (lease.allowanceSompi !== null) recordAllowanceSpend(lease.allowanceSompi);
    return await fn(lease);
  } finally {
    lease.release();
  }
}

// ---- the small-payment allowance --------------------------------------------------------------

interface Spent {
  at: number;
  sompi: string;
}

function readLog(): Spent[] {
  try {
    const v = JSON.parse(localStorage.getItem(ALLOWANCE_LOG_KEY) || "[]") as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((e): e is Spent => !!e && typeof (e as Spent).at === "number" && typeof (e as Spent).sompi === "string" && /^\d+$/.test((e as Spent).sompi));
  } catch {
    return [];
  }
}

/** ZKAS (sompi) paid under the allowance in the 24 hours before `now`. An entry stamped in the
 *  future (a clock set back) still counts: a changed clock must not buy allowance. */
export function spentInWindow(now = Date.now()): bigint {
  let sum = 0n;
  for (const e of readLog()) if (e.at > now - ALLOWANCE_WINDOW_MS) sum += BigInt(e.sompi);
  return sum;
}

/** Does the allowance cover a payment of `amountSompi` now? Strictly under the per-payment
 *  limit, and the day's total including it at most the daily limit. */
export function allowanceCovers(amountSompi: bigint, now = Date.now(), policy: ViewPolicy = currentPolicy()): boolean {
  if (!policy.allowUnderSompi || !policy.allowDaySompi) return false;
  if (amountSompi <= 0n || amountSompi >= BigInt(policy.allowUnderSompi)) return false;
  return spentInWindow(now) + amountSompi <= BigInt(policy.allowDaySompi);
}

/** Log a payment made under the allowance, when it is attempted (before /prepare): a payment
 *  whose outcome is unknown has to count. */
export function recordAllowanceSpend(amountSompi: bigint, now = Date.now()): void {
  const kept = readLog().filter((e) => e.at > now - ALLOWANCE_WINDOW_MS);
  kept.push({ at: now, sompi: amountSompi.toString() });
  try {
    localStorage.setItem(ALLOWANCE_LOG_KEY, JSON.stringify(kept));
  } catch {
    /* no storage: no policy record either */
  }
}

// ---- wiring ---------------------------------------------------------------------------------

let installed = false;
/** Connect the policy to applock (the typed-unlock hook, the view-key deriver) and to the send
 *  job. Idempotent; main.tsx calls it at boot. */
export function installPinPolicy(deriver: Parameters<typeof setViewDeriver>[0]): void {
  setViewDeriver(deriver);
  if (installed) return;
  installed = true;
  onTypedUnlock(typedPin);
  onSendJobChange(() => {
    if (!sendInProgress()) settle();
  });
}

/** Test hook. */
export function _resetPinPolicyForTests(): void {
  graceUntil = 0;
  ticketUntil = 0;
  leases = 0;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  prompter = null;
  pending = null;
  installed = false;
}
