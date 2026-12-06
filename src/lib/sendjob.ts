// The payment in flight, held OUTSIDE the Send screen.
//
// Locking the app replaces the whole tree with the lock screen (main.tsx), and the hosted
// "unreachable" screen used to do the same to the Send sheet. The payment itself kept running —
// it is a promise holding what it needs in its own closure — but everything the screen knew
// about it was component state and a ref: on unlock the Send form came back EMPTY of that
// knowledge, with the saved draft restored, a fresh double-tap guard and a fresh request id.
// One more tap on Confirm built a second payment from other coins while the first was still
// being broadcast.
//
// So the facts about a running payment live here, in module state the remounted screen reads:
// whether one is running, its stage, and what became of it. The request id it was sent under is
// persisted by noncustodial.ts before /prepare (the same record an unknown outcome uses), so a
// resend of the same payment carries the same id and walletd answers "already sent". A small
// marker in storage also survives a reload or a killed app, so the screen can ask walletd what
// happened (`GET /api/wallet/requests/{id}`) instead of offering an editable resend.
import { useSyncExternalStore } from "react";
import { readLocal, removeLocal, writeLocal } from "./safestore";
import { elapsedSince } from "./elapsed";

export type JobStage = "warming" | "proving" | "signing" | "broadcasting";
export interface JobProgress {
  part: number;
  parts: number;
  sentFc: number;
  totalFc: number;
  warmingPct?: number | null;
  warmingEtaSecs?: number | null;
  note?: string;
}

export interface SendJob {
  token: string;
  to: string;
  amountFc: number;
  startedAt: number;
  stage: JobStage | null;
  progress: JobProgress | null;
  /// Set once the payment's promise settled.
  settled: boolean;
  /// What the screen that started it would have shown on failure; read by a screen that
  /// mounted while it ran (the starter's own state died with it).
  error?: string;
  /// A batch payment (Wallet tools). Absent: one payment from the Send screen.
  kind?: "batch";
  /// What the screen that started it would have shown on success, for one that mounted later.
  result?: string;
}

let job: SendJob | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function currentSendJob(): SendJob | null {
  return job;
}

/** A payment is being prepared, signed or broadcast right now, in this page. */
export function sendInProgress(): boolean {
  return !!job && !job.settled;
}

/// `persist: false` keeps the job in memory only. A batch payment is several payments, each sent
/// under its own request id (noncustodial.ts keeps those); the single-payment marker, which the
/// Send screen turns into "this payment to X may have gone out", would name one line of it as
/// the whole and check only the last line's id.
export function beginSendJob(info: { token: string; to: string; amountFc: number; kind?: "batch" }, opts?: { persist?: boolean }): void {
  job = { ...info, startedAt: Date.now(), stage: null, progress: null, settled: false };
  if (opts?.persist !== false) saveSendMarker({ token: info.token, to: info.to, amountFc: info.amountFc, at: Date.now() });
  emit();
}

export function updateSendJob(stage: JobStage, progress?: JobProgress): void {
  if (!job || job.settled) return;
  job = { ...job, stage, progress: progress ?? job.progress };
  emit();
}

/**
 * The payment's promise settled. `definite`: its outcome is known (sent, or refused before
 * anything could have gone out), so the persisted marker goes; an unknown outcome keeps it, so
 * the next visit asks walletd instead of guessing.
 */
export function endSendJob(definite: boolean, error?: string, result?: string): void {
  if (job) {
    job = { ...job, settled: true, stage: null, error, result };
    emit();
  }
  if (definite) clearSendMarker();
}

/** A remounted screen has shown the outcome; forget it. */
export function acknowledgeSendJob(): void {
  if (job?.settled) {
    job = null;
    emit();
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Be told whenever the job changes (starts, moves, settles). Returns the unsubscribe. */
export function onSendJobChange(l: () => void): () => void {
  return subscribe(l);
}

export function useSendJob(): SendJob | null {
  return useSyncExternalStore(subscribe, currentSendJob, currentSendJob);
}

// ---- Delivering the recorded payment ------------------------------------------------------
//
// A finished payment is handed to whoever records it (App's `onSent`: History, the optimistic
// balance). The screen that started it may be gone by then, so the hand-off goes to the latest
// mounted recorder, or waits for the next one to mount.
type Recorder = (rows: never[], opts?: { stay?: boolean; shown?: boolean }) => void;
const recorders: Recorder[] = [];
let queued: { rows: unknown[]; opts?: { stay?: boolean; shown?: boolean } }[] = [];

export function attachSentRecorder<R>(fn: (rows: R[], opts?: { stay?: boolean; shown?: boolean }) => void): () => void {
  const r = fn as unknown as Recorder;
  recorders.push(r);
  const waiting = queued;
  queued = [];
  for (const q of waiting) r(q.rows as never[], q.opts);
  return () => {
    const i = recorders.lastIndexOf(r);
    if (i !== -1) recorders.splice(i, 1);
  };
}

export function deliverSent<R>(rows: R[], opts?: { stay?: boolean; shown?: boolean }): void {
  const r = recorders[recorders.length - 1];
  if (r) r(rows as never[], opts);
  else queued.push({ rows, opts });
}

// ---- The persisted marker -----------------------------------------------------------------

const MARKER_KEY = "zkas_send_marker";
/// How long a marker left by a page that died mid-send is still shown. The request id itself
/// is kept for 24 h by noncustodial.ts; this is only how long the Send screen leads with it.
export const SEND_MARKER_FRESH_MS = 30 * 60_000;

export interface SendMarker {
  token: string;
  to: string;
  amountFc: number;
  at: number;
  /// The request id of the payment's first transaction, once noncustodial.ts drew it.
  rid?: string;
}

function saveSendMarker(m: SendMarker): void {
  writeLocal(MARKER_KEY, JSON.stringify(m));
}

/** Called by sendNonCustodial with the request id, before /prepare. */
export function noteSendRequestId(rid: string): void {
  const m = loadSendMarker();
  // A batch keeps no marker: one left by an EARLIER payment must not take a batch line's id.
  if (!m || !job || job.settled || job.kind === "batch") return;
  saveSendMarker({ ...m, rid });
}

export function loadSendMarker(token?: string): SendMarker | null {
  try {
    const m = JSON.parse(readLocal(MARKER_KEY) || "null") as SendMarker | null;
    if (!m || typeof m.token !== "string" || typeof m.at !== "number" || typeof m.to !== "string") return null;
    if (token !== undefined && m.token !== token) return null;
    return m;
  } catch {
    return null;
  }
}

/** A marker from a payment this page is NOT running (a reload, a killed app), recent enough to show. */
export function freshSendMarker(token: string): SendMarker | null {
  const m = loadSendMarker(token);
  if (!m) return null;
  return elapsedSince(m.at) < SEND_MARKER_FRESH_MS ? m : null;
}

export function clearSendMarker(): void {
  removeLocal(MARKER_KEY);
}

/** Test hook: forget everything held in memory. */
export function _resetSendJobForTests(): void {
  job = null;
  recorders.length = 0;
  queued = [];
  listeners.clear();
}
