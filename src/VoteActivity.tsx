// How a vote transaction reads in History: what the person did, in which poll, with what choice,
// and what it cost — not a payment of a few cents to an unnamed address. See `voteActivity.ts`.

import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { ChainHistoryRow } from "./api";
import type { VoteAction } from "./history";
import { choicesVoted, pollByPrefix, shortFee } from "./voteActivity";
import { shortAddr } from "./lib/utils";

export type VoteRow = ChainHistoryRow & { voteAction: VoteAction; votePoll?: string; voteTxids?: string[]; confs?: number };

interface Formatters {
  /** The row's time as History shows it. */
  time: string;
  /** "0.13217" — the fee, masked when balances are hidden. */
  fee: string;
  hidden: boolean;
}

/** What the row says the wallet did: "Voted · Yes", "Created a poll", … */
export function voteHeadline(t: TFunction, action: VoteAction, choices: string[]): string {
  if (action === "ballot" && choices.length) return t("voteActivity.votedFor", { choice: choices.join(", ") });
  return t(`voteActivity.head.${action}`);
}

function useVoteView(row: VoteRow, address: string | undefined) {
  const { t } = useTranslation();
  const poll = pollByPrefix(row.votePoll);
  const choices = row.voteAction === "ballot" && poll ? choicesVoted(address, poll.id, poll.choices) : [];
  const n = row.voteTxids?.length ?? 1;
  return { t, poll, choices, n, headline: voteHeadline(t, row.voteAction, choices) };
}

/** The inside of a History row for a vote transaction (the row's button is the caller's). */
export function VoteRowContent({ row, address, f }: { row: VoteRow; address: string | undefined; f: Formatters }) {
  const { t, poll, n, headline } = useVoteView(row, address);
  return (
    <>
      <div className="txrow-main">
        <span className="txrow-vote">
          <BallotIcon />
          <span className="txrow-vote-head">{headline}</span>
        </span>
        <span className="txrow-vote-fee">{f.hidden ? t("voteActivity.feeHidden") : n > 1 ? t("voteActivity.feeMany", { fee: shortFee(row.feeSompi), count: n }) : t("voteActivity.fee", { fee: shortFee(row.feeSompi) })}</span>
      </div>
      <div className="txrow-sub">
        <span className="txrow-vote-poll" dir="auto">{poll ? t("voteActivity.inPoll", { title: poll.title }) : t(row.voteAction === "registration" || row.voteAction === "roll" || row.voteAction === "transfer" ? "voteActivity.aRoll" : "voteActivity.aPoll")}</span>
        <span>{f.time}</span>
      </div>
    </>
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
  const { t, poll, choices, n, headline } = useVoteView(row, address);
  const [copied, setCopied] = useState("");
  const txids = row.voteTxids ?? [row.txid];
  const isRoll = row.voteAction === "registration" || row.voteAction === "roll" || row.voteAction === "transfer";
  return createPortal(
    <div className="modalwrap" onClick={onClose}>
      <div className="card modalcard wide vote-detail" onClick={(e) => e.stopPropagation()}>
        <span className="vote-detail-eyebrow"><BallotIcon /> {headline}</span>
        <p className="vote-detail-poll" dir="auto" style={{ marginTop: 8 }}>
          {poll ? poll.title : t(isRoll ? "voteActivity.unknownRoll" : "voteActivity.unknownPoll")}
        </p>
        <p className="muted small" style={{ marginTop: 0 }}>{t(`voteActivity.explain.${row.voteAction}`)}</p>

        {choices.length > 0 && (
          <div className="detail-row">
            <span className="k">{t("voteActivity.yourChoice")}</span>
            <span className="v" dir="auto"><strong>{choices.join(", ")}</strong></span>
          </div>
        )}
        <div className="detail-row">
          <span className="k">{t("txDetail.status")}</span>
          <span className="v">
            <span className="conf-pill done">{t("txDetail.confirmedOnChain")}</span>
          </span>
        </div>
        <div className="detail-row">
          <span className="k">{t("txDetail.when")}</span>
          <span className="v">{f.time}</span>
        </div>
        <div className="detail-row">
          <span className="k">{n > 1 ? t("voteActivity.feesTotal") : t("txDetail.networkFee")}</span>
          <span className="v mono">{f.hidden ? t("voteActivity.feeHidden") : t("txDetail.zkasAmount", { amount: f.fee })}</span>
        </div>
        <div className="detail-row" style={{ alignItems: "flex-start" }}>
          <span className="k">{n > 1 ? t("voteActivity.transactions", { count: n }) : t("txDetail.transaction")}</span>
          <span className="v" style={{ display: "grid", gap: 4, justifyItems: "end" }}>
            {txids.map((id) => (
              <button key={id} type="button" className="vote-detail-tx mono" onClick={() => void copy(id).then((ok) => ok && setCopied(id))}>
                {copied === id ? t("txDetail.copied") : shortAddr(id)}
              </button>
            ))}
          </span>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
          <button className="btn small" onClick={() => onOpenPoll(poll && !isRoll ? poll.id : null)}>
            {poll && !isRoll ? t("voteActivity.openPoll") : t("voteActivity.openVote")}
          </button>
          <a className="btn ghost small" href={`#/explore/tx/${txids[0]}`}>{t("txDetail.viewOnExplorer")}</a>
        </div>
        <p className="muted small" style={{ marginTop: 12 }}>{t("voteActivity.privacy")}</p>
        <button className="btn ghost" onClick={onClose}>{t("txDetail.close")}</button>
      </div>
    </div>,
    document.body,
  );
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
