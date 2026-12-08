// How a vote transaction reads in History: what the person did, in which poll, with what choice,
// and what it cost — not a payment of a few cents to an unnamed address. See `voteActivity.ts`.

import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { Sheet } from "./components/Sheet";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { ChainHistoryRow } from "./api";
import type { VoteAction } from "./history";
import { formatAmount, isolate } from "./i18n";
import { ballotFactsForRow, choicesForRow, pollByPrefix, shortFee } from "./voteActivity";
import { ballotOutcomes } from "./vote";
import { failureText } from "./lib/failure";
import { shortAddr } from "./lib/utils";

export type VoteRow = ChainHistoryRow & { voteAction: VoteAction; votePoll?: string; voteTxids?: string[]; confs?: number };

interface Formatters {
  /** The row's time as History shows it. */
  time: string;
  /** Kept for callers; the fee is formatted here (`shortFee`) so row and sheet agree. */
  fee: string;
  hidden: boolean;
  /** The fee in the display currency ("≈ €0.01"), when a price is known. */
  fiat?: string | null;
}

/** What the row says the wallet did: "Voted · Yes", "Created a poll", … Split votes read
 *  "Yes + No". */
export function voteHeadline(t: TFunction, action: VoteAction, choices: string[]): string {
  if (action === "ballot" && choices.length) return t("voteActivity.votedFor", { choice: choices.join(" + ") });
  return t(`voteActivity.head.${action}`);
}

/** The words of a vote row ("Voted · Yes in “Fund the audit?”"): History's CSV and search. */
export function voteRowText(t: TFunction, row: VoteRow, address: string | undefined): string {
  const poll = pollByPrefix(row.votePoll);
  const choices = row.voteAction === "ballot" && poll ? choicesForRow(address, poll.id, poll.choices, row.voteTxids ?? [row.txid]) : [];
  const where = poll ? t("voteActivity.inPoll", { title: poll.title }) : t(isRollAction(row.voteAction) ? "voteActivity.aRoll" : "voteActivity.aPoll");
  return `${voteHeadline(t, row.voteAction, choices)} ${where}`;
}

const isRollAction = (a: VoteAction) => a === "registration" || a === "roll" || a === "transfer";

function useVoteView(row: VoteRow, address: string | undefined) {
  const { t } = useTranslation();
  const poll = pollByPrefix(row.votePoll);
  const choices = row.voteAction === "ballot" && poll ? choicesForRow(address, poll.id, poll.choices, row.voteTxids ?? [row.txid]) : [];
  const n = row.voteTxids?.length ?? 1;
  const facts = row.voteAction === "ballot" && poll ? ballotFactsForRow(address, poll.id, row.voteTxids ?? [row.txid]) : null;
  return { t, poll, choices, n, facts, headline: voteHeadline(t, row.voteAction, choices) };
}

/** The inside of a History row for a vote transaction (the row's button is the caller's).
 *  Three lines: what was done (the whole width, wrapping between words), the poll, then the time
 *  and the fee. The fee used to sit beside the headline and squeezed it to one letter a line on
 *  a 360 px phone in German or Russian. */
export function VoteRowContent({ row, address, f }: { row: VoteRow; address: string | undefined; f: Formatters }) {
  const { t, poll, n, facts, headline } = useVoteView(row, address);
  const fee = isolate(shortFee(row.feeSompi));
  // What became of the vote, where it is not simply "posted": replaced by a later one, or sealed
  // until the poll closes.
  const tag = facts?.replaced ? t("voteActivity.rowReplaced") : facts?.sealed && !facts.revealed ? t("voteActivity.rowSealed") : null;
  return (
    <>
      <span className="txrow-vote">
        <span className="txrow-vote-head">{headline}</span>
      </span>
      <span className="txrow-vote-poll" dir="auto">{poll ? t("voteActivity.inPoll", { title: poll.title }) : t(isRollAction(row.voteAction) ? "voteActivity.aRoll" : "voteActivity.aPoll")}</span>
      <span className="tx-meta txrow-vote-meta">
        {f.time} · {f.hidden ? t("voteActivity.feeHidden") : n > 1 ? t("voteActivity.feeMany", { fee, count: n, n: isolate(String(n)) }) : t("voteActivity.fee", { fee })}
        {tag ? ` · ${tag}` : ""}
      </span>
    </>
  );
}

/** One transaction id in the sheet: a full-size row that copies it and says so. */
function TxidButton({ id, copy }: { id: string; copy: (value: string) => Promise<boolean> }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="vote-detail-tx"
      aria-label={t("voteActivity.copyTx")}
      onClick={() =>
        void copy(id).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      <span className="mono" dir="ltr">{shortAddr(id)}</span>
      <span className="vote-detail-copy">{copied ? t("txDetail.copied") : <Copy size={16} aria-hidden="true" />}</span>
    </button>
  );
}

/** The sheet a vote row opens. */
export function VoteDetail({
  row,
  address,
  f,
  onClose,
  onOpenPoll,
  copy,
}: {
  row: VoteRow;
  address: string | undefined;
  f: Formatters;
  onClose: () => void;
  onOpenPoll: (pollId: string | null) => void;
  copy: (value: string) => Promise<boolean>;
}) {
  const { t, poll, choices, n, facts, headline } = useVoteView(row, address);
  const txids = row.voteTxids ?? [row.txid];
  const count = useCount(row.voteAction === "ballot" && poll && !facts?.replaced ? poll.id : null, txids);
  const isRoll = isRollAction(row.voteAction);
  // A ballot's sheet says what this device knows: the answer, or that it does not know it. The
  // old text claimed the coins "were counted for this choice" with no choice named.
  const explain =
    row.voteAction === "ballot"
      ? choices.length
        ? t("voteActivity.explainVoted", { choice: choices.join(" + ") })
        : t("voteActivity.explainUnknown")
      : t(`voteActivity.explain.${row.voteAction}`);
  // The same three states a payment shows: a vote transaction is one.
  const confs = row.confs ?? null;
  const state: "final" | "confirming" | "waiting" = confs != null ? (confs >= 10 ? "final" : confs >= 1 ? "confirming" : "waiting") : "final";
  return (
      <Sheet onClose={onClose} className="tx-detail vote-detail" label={headline}>
        <span className="vote-detail-eyebrow"><BallotIcon /> {headline}</span>
        <p className="vote-detail-poll" dir="auto" style={{ marginTop: 8 }}>
          {poll ? poll.title : t(isRoll ? "voteActivity.unknownRoll" : "voteActivity.unknownPoll")}
        </p>
        <p className="vote-detail-explain">{explain}</p>

        {choices.length > 0 && (
          <div className="detail-row">
            <span className="k">{t("voteActivity.yourChoice")}</span>
            <span className="v" dir="auto"><strong>{choices.join(" + ")}</strong></span>
          </div>
        )}
        {facts?.weightSompi != null && facts.weightSompi > 0n && (
          <div className="detail-row">
            <span className="k">{t("voteActivity.weight")}</span>
            <span className="v mono">{f.hidden ? "••••" : t("txDetail.zkasAmount", { amount: isolate(formatAmount((Number(facts.weightSompi) / 1e8).toFixed(8).replace(/\.?0+$/, ""))) })}</span>
          </div>
        )}
        {row.voteAction === "ballot" && poll && (
          <div className="detail-row">
            <span className="k">{t("voteActivity.count")}</span>
            <span className="v" aria-live="polite">
              {facts?.replaced
                ? t("voteActivity.stateReplaced")
                : count === "loading"
                  ? t("voteActivity.countChecking")
                  : count === "unreachable"
                    ? t("voteActivity.countUnreachable")
                    : count.counted
                      ? t("voteActivity.countCounted")
                      : count.sealed || (facts?.sealed && count.waiting)
                        ? t("voteActivity.stateSealed")
                        : count.reason !== undefined
                          ? `${t("voteActivity.countRejected")}${count.reason ? ` ${failureText(count.reason)}` : ""}`
                          : t("voteActivity.countWaiting")}
            </span>
          </div>
        )}
        <div className="detail-row">
          <span className="k">{t("txDetail.status")}</span>
          <span className="v">
            <span className={"conf-pill" + (state === "final" ? " done" : "")}>{state === "final" ? t("txDetail.final") : state === "confirming" ? t("history.confirming") : t("txDetail.awaitingConfirmation")}</span>
          </span>
        </div>
        <div className="detail-row">
          <span className="k">{t("txDetail.when")}</span>
          <span className="v">{f.time}</span>
        </div>
        <div className="detail-row">
          <span className="k">{n > 1 ? t("voteActivity.feesTotal") : t("txDetail.networkFee")}</span>
          <span className="v">
            <span className="mono">{f.hidden ? t("voteActivity.feeHidden") : t("txDetail.zkasAmount", { amount: isolate(shortFee(row.feeSompi)) })}</span>
            {!f.hidden && f.fiat && <span className="vote-detail-fiat">{f.fiat}</span>}
          </span>
        </div>
        <div className="detail-row vote-detail-txs">
          <span className="k">{n > 1 ? t("voteActivity.parts", { count: n, n: isolate(String(n)) }) : t("txDetail.transaction")}</span>
          <span className="v">
            {txids.map((id) => <TxidButton key={id} id={id} copy={copy} />)}
          </span>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
          <button className="btn small" onClick={() => onOpenPoll(poll && !isRoll ? poll.id : null)}>
            {poll && !isRoll ? t("voteActivity.openPoll") : t("voteActivity.openVote")}
          </button>
          <a className="btn ghost small" href={`#/explore/tx/${txids[0]}`} onClick={onClose}>{t("txDetail.viewOnExplorer")}</a>
        </div>
        <p className="vote-detail-explain" style={{ marginTop: 12 }}>{t("voteActivity.privacy")}</p>
      </Sheet>
  );
}

type Count = "loading" | "unreachable" | { counted: boolean; sealed: boolean; waiting: boolean; reason?: string };

/** What the vote service's count says of these transactions, read when the sheet opens (one
 *  request; the sheet says it is checking, and a service out of reach is said as that). */
function useCount(pollId: string | null, txids: string[]): Count {
  const [count, setCount] = useState<Count>("loading");
  const key = txids.join(",");
  useEffect(() => {
    if (!pollId) return;
    let live = true;
    setCount("loading");
    ballotOutcomes(pollId)
      .then((seen) => {
        if (!live) return;
        const mine = key.split(",").map((id) => seen.get(id));
        const known = mine.filter((o): o is NonNullable<typeof o> => !!o);
        const refused = known.find((o) => !o.counted && !o.sealed);
        setCount({
          counted: known.length > 0 && known.length === mine.length && known.every((o) => o.counted),
          sealed: known.length > 0 && known.every((o) => o.counted || o.sealed) && known.some((o) => o.sealed),
          waiting: known.length < mine.length,
          ...(refused ? { reason: refused.reason ?? "" } : {}),
        });
      })
      .catch(() => live && setCount("unreachable"));
    return () => {
      live = false;
    };
  }, [pollId, key]);
  return count;
}

function BallotIcon() {
  return (
    <svg className="ballot-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 13h16v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
      <path d="M8 13V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v8" />
      <path d="M10 8.5l1.5 1.5 3-3" />
    </svg>
  );
}
