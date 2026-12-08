// What a wallet's vote transactions mean, for its History.
//
// A vote is posted as a payment to the ballot box: a small transaction whose memos are the box's
// binary message chunks. History used to list each one as a payment ("− 0.13217 ZKAS · Ballot
// posted"), one row per transaction, with no poll and no choice, so a wallet that voted with
// four ballots and registered twice showed six indistinguishable debits. Here they become what
// the person did — "Voted · Yes" in a named poll — folded into one row per action and poll,
// with what it cost shown as a fee.

import { loadStatusCache, type ChainHistoryRow } from "./api";
import { voteActionOf, type VoteAction } from "./history";
import { castRecord } from "./vote";
import { readLocal, writeLocal } from "./lib/safestore";
import { bumpVoteRecordRev } from "./voteRev";
import { safeText } from "./lib/safetext";
import { formatAmount } from "./i18n";

/** What the engine reports for a vote transaction (`history` rows' `vote`): the message kind and
 *  the first 8 bytes of the poll or roll id it is for, from the memo's raw bytes. */
export interface EngineVote {
  kind: string;
  poll: string;
}

const KINDS: readonly VoteAction[] = ["ballot", "poll", "intent", "reveal", "roll", "registration", "transfer", "text"];

/** A history row as the History view holds it, vote fields filled. */
export type VoteFolded<R> = R & {
  voteAction?: VoteAction;
  /** First 8 bytes (hex) of the poll or roll id, when the engine reports it. */
  votePoll?: string;
  /** The transactions folded into this row, newest first (the row's own included). */
  voteTxids?: string[];
  /** The rows folded into this one, as they were (the CSV lists each transaction). */
  voteParts?: R[];
};

/** The vote action and poll prefix of a row: from the engine when it says, else from the memo
 *  text (an engine before `vote` existed). `null` for any other row. */
export function voteOf(row: { kind: string; memo?: string | null; vote?: EngineVote | null }): { action: VoteAction; poll?: string } | null {
  if (row.kind !== "sent") return null;
  const v = row.vote;
  if (v && (KINDS as readonly string[]).includes(v.kind)) {
    return { action: v.kind as VoteAction, poll: /^[0-9a-f]{16}$/.test(v.poll) ? v.poll : undefined };
  }
  const action = voteActionOf(row.memo);
  return action ? { action } : null;
}

/** Rows of one action for one poll made within this long of each other are one row. A vote
 *  with several ballots, or a registration in several parts, is posted as several transactions
 *  within minutes. */
const FOLD_MS = 60 * 60_000;

/**
 * Fold vote rows: in a newest-first list, a vote row directly after another of the same action
 * and poll, within [`FOLD_MS`], joins it (fees added, txids kept). Rows of different polls, or
 * with anything else between them, stay apart. Other rows pass through unchanged.
 */
export function foldVoteRows<R extends ChainHistoryRow & { voteAction?: VoteAction; votePoll?: string; voteTxids?: string[]; voteParts?: R[] }>(rows: R[], address = loadStatusCache()?.address ?? undefined): R[] {
  const out: R[] = [];
  // A ballot row's answer, as this device recorded it: a vote and the later vote that replaced it
  // ("yes", then "no" in a poll that takes a new vote) are two rows, never one "yes + no".
  const answer = (row: R) => {
    if (row.voteAction !== "ballot") return "";
    const poll = pollByPrefix(row.votePoll);
    return poll ? choicesForRow(address, poll.id, null, [row.txid]).join("+") : "";
  };
  for (const r of rows) {
    const prev = out[out.length - 1];
    if (
      r.voteAction &&
      prev?.voteAction === r.voteAction &&
      prev.votePoll === r.votePoll &&
      prev.votePoll !== undefined &&
      Math.abs((prev.timestamp || 0) - (r.timestamp || 0)) <= FOLD_MS &&
      !(r.voteAction === "ballot" && answer(r) && answer(prev) && answer(r) !== answer(prev))
    ) {
      out[out.length - 1] = {
        ...prev,
        feeSompi: prev.feeSompi + r.feeSompi,
        voteTxids: [...(prev.voteTxids ?? [prev.txid]), r.txid],
        voteParts: [...(prev.voteParts ?? [prev]), r],
      };
      continue;
    }
    out.push(r.voteAction ? { ...r, voteTxids: [r.txid], voteParts: [r] } : r);
  }
  return out;
}

// ---- Poll names --------------------------------------------------------------------------------

const TITLES_KEY = "vote_titles";
const MAX_TITLES = 200;

interface Named {
  t: string;
  c?: string[];
}

/** Remember poll and roll titles (and a poll's choices) by id, whenever a list of them is read,
 *  so History can name the poll a vote transaction was for and the choice it carried. */
export function rememberTitles(items: { id: string; info: { title: string; choices?: string[] } }[]): void {
  if (!items.length) return;
  const now = knownTitles();
  let changed = false;
  for (const it of items) {
    const id = it.id.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id) || !it.info?.title) continue;
    // A stranger's text, cleaned before it is kept: History and the home card read it from here
    // (bidi overrides and invisible characters would reorder what is shown around it).
    const next: Named = { t: safeText(it.info.title), ...(it.info.choices ? { c: it.info.choices.map((c) => safeText(c)) } : {}) };
    if (JSON.stringify(now[id]) !== JSON.stringify(next)) {
      now[id] = next;
      changed = true;
    }
  }
  if (!changed) return;
  const keys = Object.keys(now);
  const kept = keys.length > MAX_TITLES ? Object.fromEntries(keys.slice(keys.length - MAX_TITLES).map((k) => [k, now[k]])) : now;
  writeLocal(TITLES_KEY, JSON.stringify(kept));
  bumpVoteRecordRev();
}

function knownTitles(): Record<string, Named> {
  try {
    const v = JSON.parse(readLocal(TITLES_KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, Named> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const n = x as Named;
      if (n && typeof n.t === "string") out[k] = { t: n.t, ...(Array.isArray(n.c) ? { c: n.c.filter((c) => typeof c === "string") } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

/** The poll (or roll) a prefix names, when this device has seen it: full id, title, choices. */
export function pollByPrefix(prefix: string | undefined): { id: string; title: string; choices: string[] | null } | null {
  if (!prefix) return null;
  const titles = knownTitles();
  const id = Object.keys(titles).find((k) => k.startsWith(prefix));
  return id ? { id, title: titles[id].t, choices: titles[id].c ?? null } : null;
}

/** The choices this wallet voted in a poll, as recorded on this device when it voted. */
export function choicesVoted(address: string | undefined, pollId: string, choices: string[] | null): string[] {
  if (!address) return [];
  const picked = new Set(castRecord(address, pollId).filter((b) => !b.replaced && (!!b.txid || !!b.carrier || !!b.elsewhere)).map((b) => b.choice));
  return [...picked].sort((a, b) => a - b).map((c) => choices?.[c] ?? String(c + 1));
}

/**
 * The choices one History row voted: the ballots of this device whose transaction is one of the
 * row's. A poll that takes a new vote over an earlier one keeps both rows, and each names what it
 * carried (the per-poll answer named the newest choice on every row). A row none of whose
 * transactions this device recorded falls back to the poll's record only when that holds a
 * single choice; otherwise the choice is unknown and the row says so.
 */
export function choicesForRow(address: string | undefined, pollId: string, choices: string[] | null, txids: string[]): string[] {
  if (!address) return [];
  const record = castRecord(address, pollId);
  const ids = new Set(txids);
  const hit = record.filter((b) => (b.txid && ids.has(b.txid)) || (b.carrier && ids.has(b.carrier.txid)));
  const picked = new Set((hit.length ? hit : record.filter((b) => !!b.txid || !!b.carrier || !!b.elsewhere)).map((b) => b.choice));
  if (!hit.length && picked.size !== 1) return [];
  return [...picked].sort((a, b) => a - b).map((c) => choices?.[c] ?? String(c + 1));
}

/** A fee for a row or a sheet: at most 4 decimals, grouped the way the language writes numbers. */
export function shortFee(sompi: number): string {
  const v = sompi / 1e8;
  if (v > 0 && v < 0.0001) return `<${formatAmount("0.0001")}`;
  return formatAmount(v.toFixed(4));
}

/** What this device knows of the ballots one History row carried. */
export interface BallotFacts {
  /** Their weight, when this device recorded them. */
  weightSompi: bigint | null;
  /** A later vote of the same coins replaced every one of them. */
  replaced: boolean;
  /** Sealed ballots (their answer opens after the close). */
  sealed: boolean;
  /** Their answer is published, or held by the relay that posts it after the close. */
  revealed: boolean;
}

export function ballotFactsForRow(address: string | undefined, pollId: string, txids: string[]): BallotFacts {
  const none = { weightSompi: null, replaced: false, sealed: false, revealed: false };
  if (!address) return none;
  const ids = new Set(txids);
  const hit = castRecord(address, pollId).filter((b) => (b.txid && ids.has(b.txid)) || (b.carrier && ids.has(b.carrier.txid)));
  if (!hit.length) return none;
  return {
    weightSompi: hit.reduce((s, b) => s + (/^\d+$/.test(b.weight_sompi) ? BigInt(b.weight_sompi) : 0n), 0n),
    replaced: hit.every((b) => !!b.replaced),
    sealed: hit.some((b) => !!b.reveal_hex),
    revealed: hit.some((b) => !!b.reveal_hex) && hit.every((b) => !b.reveal_hex || !!b.revealed),
  };
}
