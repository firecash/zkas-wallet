import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, type Status } from "../api";
import { resolveDeviceSeed } from "../lib/deviceseed";
import { safeText } from "../lib/safetext";
import { networkOf } from "../lib/utils";
import { isWatchOnly } from "../lib/watchonly";
import { browserModeChosen } from "../webengine";
import { hasReservation } from "../reserve";
import {
  ballotOutcomes,
  castVote,
  chooseVoteService,
  chosenVoteService,
  forgetOpenedPoll,
  listPolls,
  listRolls,
  openPoll,
  NotPosted,
  planVote,
  pollKeepsCoins,
  proposalText,
  ProposalMismatch,
  publishReveals,
  releasePollCoins,
  releaseRollCoins,
  registerOnRoll,
  rollStanding,
  settleRecord,
  standing,
  unrevealed,
  voteServiceBase,
  VoteServiceError,
  type Poll,
  type Roll,
  type Standing,
  type VotePlan,
  type VoteStage,
} from "../vote";

/** ZKAS with at most `decimals` places, trailing zeros dropped. Rounds down: a weight is never overstated. */
function zkas(sompi: bigint, decimals = 2): string {
  const whole = sompi / 100_000_000n;
  const fraction = (sompi % 100_000_000n).toString().padStart(8, "0").slice(0, decimals).replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""}`;
}

/** A span of DAA scores as rough time. Mainnet makes one block a second. */
function about(t: TFunction, seconds: number): string {
  if (seconds >= 2 * 86_400) return t("vote.days", { count: Math.round(seconds / 86_400) });
  if (seconds >= 2 * 3_600) return t("vote.hours", { count: Math.round(seconds / 3_600) });
  return t("vote.minutes", { count: Math.max(1, Math.round(seconds / 60)) });
}

function stateLine(t: TFunction, p: Poll): string {
  if (p.final) return t("vote.stateFinal");
  if (p.info.never_closes) return p.tip_daa < p.info.open_daa ? t("vote.stateSoon", { time: about(t, p.info.open_daa - p.tip_daa) }) : t("vote.stateNever");
  if (p.info.sealed && p.info.reveal_until && p.tip_daa > p.info.close_daa && p.tip_daa <= p.info.reveal_until) {
    return t("vote.stateRevealing", { time: about(t, p.info.reveal_until - p.tip_daa) });
  }
  if (p.closed || p.tip_daa >= p.info.close_daa) return t("vote.stateCounting");
  if (p.tip_daa < p.info.open_daa) return t("vote.stateSoon", { time: about(t, p.info.open_daa - p.tip_daa) });
  return t("vote.stateOpen", { time: about(t, p.info.close_daa - p.tip_daa) });
}

/** What this poll's setup asks of a voter, one line each. */
function SetupNotes({ poll }: { poll: Poll }) {
  const { t } = useTranslation();
  const i = poll.info;
  const lines: string[] = [];
  if (i.roll) lines.push(t("vote.setupRoll"));
  if (i.sealed) lines.push(t("vote.setupSealed"));
  if (i.hold === "close") lines.push(t("vote.setupHoldClose"));
  else if (i.hold === "unspent") lines.push(t("vote.setupHoldUnspent"));
  else if (typeof i.hold === "number") lines.push(t("vote.setupHoldUntil", { time: about(t, Math.max(0, i.hold - poll.tip_daa)) }));
  if (i.revote) lines.push(t("vote.setupRevote"));
  if (i.any_anchor) lines.push(t("vote.setupAnyAnchor"));
  if (!lines.length) return null;
  return (
    <ul className="vote-setup subtle">
      {lines.map((l) => <li key={l}>{l}</li>)}
    </ul>
  );
}

/** The poll's full proposal text, shown only once this device has checked it against the hash
 *  in the poll's definition. A stranger's text: shown through `safeText`, as plain text. */
function Proposal({ poll }: { poll: Poll }) {
  const { t } = useTranslation();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!poll.has_text) return null;
  const open = async () => {
    setBusy(true);
    setError("");
    try {
      // Line by line: `safeText` cleans one line of a stranger's text and would fold a
      // proposal's paragraphs into one.
      setText((await proposalText(poll.info)).split(/\r?\n/).map((line) => safeText(line)).join("\n"));
    } catch (e) {
      setError(e instanceof ProposalMismatch ? t("vote.proposalMismatch") : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vote-mine">
      {text === null ? (
        <button className="btn ghost" disabled={busy} onClick={() => void open()}>{t("vote.readProposal")}</button>
      ) : (
        <>
          <button className="btn ghost" onClick={() => setText(null)}>{t("vote.hideProposal")}</button>
          <pre className="vote-proposal" dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "50vh", overflowY: "auto" }}>{text}</pre>
        </>
      )}
      {error && <div className="control-error">{error}</div>}
    </div>
  );
}

/** A sealed poll after its close: publish this device's reveals, or say the relay holds them. */
function RevealBox({ poll, status }: { poll: Poll; status: Status | null }) {
  const { t } = useTranslation();
  const address = status?.address ?? "";
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const pending = address ? unrevealed(address, poll.id) : [];
  if (!pending.length) return message ? <div className="msg ok">{message}</div> : null;
  const reveal = async () => {
    setBusy(true);
    setError("");
    try {
      const seed = await resolveDeviceSeed(address);
      await publishReveals(seed, address, poll.poll_hex, networkOf(status));
      setMessage(t("vote.revealDone"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vote-mine">
      <div className="inline-warning">{t("vote.revealNeeded", { time: about(t, Math.max(0, (poll.info.reveal_until ?? 0) - poll.tip_daa)) })}</div>
      {error && <div className="control-error">{error}</div>}
      <button className="btn" disabled={busy} onClick={() => void reveal()}>{t("vote.revealButton")}</button>
    </div>
  );
}

/** Voter rolls: register once, then vote in private polls. The registration is built by this
 *  browser's engine or by the wallet service (this device signs it); votes are built here. */
function Rolls({ rolls, status }: { rolls: Roll[]; status: Status | null }) {
  const { t } = useTranslation();
  const address = status?.address ?? "";
  const [mine, setMine] = useState<Record<string, { registered: bigint; free: bigint }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  // Redraw after a release (the reservation store is not React state).
  const [, setTick] = useState(0);
  const kept = (rollId: string) => !!address && hasReservation(address, `roll:${rollId}`);
  const synced = !!status?.synced && !!address;
  const load = useCallback(async () => {
    if (!synced) return;
    const out: Record<string, { registered: bigint; free: bigint }> = {};
    for (const r of rolls) {
      const st = await rollStanding(address, r).catch(() => null);
      if (st) out[r.id] = { registered: st.registered, free: st.free };
    }
    setMine(out);
  }, [address, rolls, synced]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!rolls.length) return null;
  const register = async (r: Roll) => {
    setBusy(r.id);
    setError("");
    try {
      const seed = await resolveDeviceSeed(address);
      await registerOnRoll(seed, address, r, 1, 4, networkOf(status));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      void load();
    }
  };
  return (
    <section className="control-card vote-poll">
      <div className="card-title-row"><div><h2>{t("vote.rollsTitle")}</h2><p>{t("vote.rollIntro")}</p></div></div>
      {rolls.map((r) => {
        const m = mine[r.id];
        return (
          <div className="vote-mine" key={r.id}>
            <strong dir="auto">{r.info.title}</strong>
            <p className="subtle">{r.registering ? t("vote.rollRegistering", { time: about(t, Math.max(0, r.info.register_close - r.tip_daa)) }) : t("vote.rollClosed")}</p>
            {r.info.standing ? (
              <p className="subtle">{t("vote.rollStanding")}</p>
            ) : (
              r.info.has_lock && r.tip_daa <= r.info.lock_until && <p className="subtle">{t("vote.rollLock", { time: about(t, Math.max(0, r.info.lock_until - r.tip_daa)) })}</p>
            )}
            {m && m.registered > 0n && <div className="msg ok">{t("vote.rollRegistered", { amount: zkas(m.registered, 8) })}</div>}
            {kept(r.id) && (
              <button
                className="btn ghost"
                onClick={() => void resolveDeviceSeed(address).then((seed) => releaseRollCoins(seed, address, r.id)).then(() => setTick((n) => n + 1)).catch((e) => setError((e as Error).message))}
              >
                {t("vote.releaseCoins")}
              </button>
            )}
            {r.registering && m && m.free === 0n && m.registered === 0n && <p className="subtle">{t("vote.rollNothing")}</p>}
            {r.registering && m && m.free > 0n && !isWatchOnly() && (
              <button className="btn" disabled={busy !== null} onClick={() => void register(r)}>{t("vote.rollRegisterButton", { amount: zkas(m.free, 8) })}</button>
            )}
          </div>
        );
      })}
      {error && <div className="control-error">{error}</div>}
    </section>
  );
}

function Totals({ poll }: { poll: Poll }) {
  const { t } = useTranslation();
  const totals = poll.totals_sompi.map((v) => BigInt(v));
  const sum = totals.reduce((a, b) => a + b, 0n);
  // Counted and still-sealed weight as a share of every coin that existed at the snapshot, to two
  // places. The service's figure is its word, like the count itself; anyone can recompute both.
  let turnout: string | null = null;
  try {
    const supply = BigInt(poll.supply_sompi ?? "0");
    if (supply > 0n) turnout = (Number(((sum + BigInt(poll.sealed_sompi ?? "0")) * 1_000_000n) / supply) / 10_000).toFixed(2);
  } catch {
    turnout = null;
  }
  return (
    <div className="vote-totals">
      {poll.info.choices.map((choice, i) => {
        const percent = sum > 0n ? Number((totals[i] * 1000n) / sum) / 10 : 0;
        return (
          <div className="vote-total" key={i}>
            <div className="vote-total-head"><strong dir="auto">{choice}</strong><span>{t("vote.choiceLine", { amount: zkas(totals[i]), percent })}</span></div>
            <div className="vote-bar"><div style={{ width: `${percent}%` }} /></div>
          </div>
        );
      })}
      <p className="subtle">{poll.ready ? t("vote.counted", { count: poll.ballots_counted }) : t("vote.statePreparing")}</p>
      {poll.info.sealed && BigInt(poll.sealed_sompi ?? "0") > 0n && <p className="subtle">{t("vote.sealedWeight", { amount: zkas(BigInt(poll.sealed_sompi ?? "0")) })}</p>}
      {turnout !== null && <p className="subtle">{t("vote.turnout", { percent: turnout })}</p>}
    </div>
  );
}

function YourVote({ poll, status, onVoted }: { poll: Poll; status: Status | null; onVoted: () => void }) {
  const { t } = useTranslation();
  const address = status?.address ?? "";
  const browser = browserModeChosen();
  const [mine, setMine] = useState<Standing | null>(null);
  const [outcomes, setOutcomes] = useState<Map<string, { counted: boolean; sealed?: boolean; reason?: string }>>(new Map());
  const [choice, setChoice] = useState<number | null>(null);
  // What the confirm button names is exactly what is cast: one press casts at most 8 ballots.
  const [plan, setPlan] = useState<VotePlan | null>(null);
  const [stage, setStage] = useState<{ stage: VoteStage; n: number; total: number } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  // Sealed polls: keep the reveal on this device instead of handing it to the relay.
  const [keepReveal, setKeepReveal] = useState(false);
  const busy = stage !== null;
  const synced = !!status?.synced && !!address;

  const load = useCallback(async () => {
    if (!synced) return;
    try {
      const s = await standing(address, poll.info, poll.poll_hex);
      setMine(s);
      if (!s.cast.some((b) => b.txid)) return;
      const seen = await ballotOutcomes(poll.id).catch(() => null);
      if (!seen) return;
      setOutcomes(seen);
      // A ballot the count has seen is settled; one it should have seen by now is offered again.
      if (settleRecord(address, poll.id, seen, poll.current === true)) setMine(await standing(address, poll.info, poll.poll_hex));
    } catch (e) {
      // Right after a page load the status can say "synced" (from the last session) before the
      // engine in this browser is running: not an error to show, asked again in a moment.
      if (/still starting in this browser/.test((e as Error).message)) setRetry((n) => n + 1);
      else setError((e as Error).message);
    }
  }, [address, poll.current, poll.id, poll.info, poll.poll_hex, synced]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!retry) return;
    const timer = window.setTimeout(() => void load(), 3_000);
    return () => clearTimeout(timer);
  }, [retry, load]);

  const review = async () => {
    if (choice === null) return;
    setError("");
    setMessage("");
    try {
      const p = await planVote(address, poll.info, poll.poll_hex, choice);
      if (p.groups.length === 0) setError(t("vote.nothingFree", { choice: poll.info.choices[choice] }));
      else setPlan(p);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const cast = async () => {
    if (!plan) return;
    const approved = plan;
    setPlan(null);
    setError("");
    setMessage("");
    setStage({ stage: "proving", n: 1, total: 1 });
    try {
      const seed = await resolveDeviceSeed(address);
      const r = await castVote(seed, networkOf(status), address, poll.poll_hex, poll.relay, approved, (s, i, total) => setStage({ stage: s, n: i + 1, total }), keepReveal);
      const parts: string[] = [];
      if (r.posted) parts.push(t("vote.done", { count: r.posted, amount: zkas(r.weightSompi, 8) }));
      if (r.alreadyVoted) parts.push(t("vote.alreadyVoted", { count: r.alreadyVoted }));
      if (r.remaining) parts.push(t("vote.remaining", { count: r.remaining }));
      setMessage(parts.join(" "));
      if (r.stopped) setError(r.stopped);
      onVoted();
    } catch (e) {
      const cause = e instanceof NotPosted ? e.reason : (e as Error);
      const code = cause instanceof VoteServiceError ? cause.code : undefined;
      if (code === "not_open") setError(t("vote.notOpen"));
      else if (e instanceof NotPosted) setError(t("vote.savedNotPosted", { error: code === "no_relay" ? t("vote.noRelay") : cause.message }));
      else setError(cause.message);
    } finally {
      setStage(null);
      void load();
    }
  };

  if (!synced) return <p className="subtle">{t("vote.notSynced")}</p>;
  if (!mine) return error ? <div className="control-error">{error}</div> : <p className="subtle">{t("vote.checking")}</p>;
  const posted = mine.cast.filter((b) => b.txid);
  const elsewhere = mine.cast.filter((b) => b.elsewhere).reduce((s, b) => s + BigInt(b.weight_sompi), 0n);
  // A private poll's vote goes through a relay only: posting it from this wallet would link it.
  const canPost = poll.relay || !poll.info.roll;
  // Ballots handed in whose answer was lost, by choice: voting that choice again finishes them.
  const unsettled = poll.info.choices
    .map((name, i) => ({ name, weight: mine.unsettled.filter((b) => b.choice === i).reduce((s, b) => s + BigInt(b.weight_sompi), 0n) }))
    .filter((u) => u.weight > 0n);
  const canVote = mine.freeBallots > 0 || unsettled.length > 0;
  return (
    <div className="vote-mine">
      {poll.info.choices.map((name, i) => {
        const ballots = posted.filter((b) => b.choice === i);
        if (!ballots.length) return null;
        const weight = ballots.reduce((s, b) => s + BigInt(b.weight_sompi), 0n);
        const seen = ballots.map((b) => outcomes.get(b.txid!));
        const rejected = seen.find((o) => o && !o.counted && !o.sealed);
        const outcome = rejected
          ? t("vote.outcomeRejected", { reason: rejected.reason ?? "" })
          : seen.every((o) => o?.counted)
            ? t("vote.outcomeCounted")
            : seen.every((o) => o?.counted || o?.sealed)
              ? t("vote.outcomeSealed")
              : t("vote.outcomeWaiting");
        return <div className="msg ok" key={i}>{t("vote.voted", { choice: name, amount: zkas(weight, 8) })} {outcome}</div>;
      })}
      {elsewhere > 0n && <p className="subtle">{t("vote.votedElsewhere", { amount: zkas(elsewhere, 8) })}</p>}
      {/* A poll that holds coins for as long as it runs: the wallet keeps them out of payments
          until told otherwise. */}
      {poll.info.hold === "unspent" && pollKeepsCoins(address, poll.id) && (
        <button
          className="btn ghost"
          disabled={busy}
          onClick={() => void resolveDeviceSeed(address).then((seed) => releasePollCoins(seed, address, poll.id)).then(() => load()).catch((e) => setError((e as Error).message))}
        >
          {t("vote.releaseCoins")}
        </button>
      )}
      {unsettled.map((u) => <div className="inline-warning" key={u.name}>{t("vote.unsettled", { choice: u.name, amount: zkas(u.weight, 8) })}</div>)}
      {mine.heldSompi === 0n && !mine.cast.length && <p className="subtle">{t(poll.info.roll ? "vote.rollNoWeight" : "vote.noCoins")}</p>}
      {mine.spentSinceSnapshot && <p className="subtle">{t("vote.spentSince")}</p>}
      {canVote && (
        <>
          {mine.freeBallots > 0 && <p>{t("vote.yourWeight", { amount: zkas(mine.freeSompi, 8) })}{mine.freeBallots > 1 ? ` ${t("vote.ballotsNeeded", { count: mine.freeBallots })}` : ""}</p>}
          <div className="vote-choices" role="radiogroup">
            {poll.info.choices.map((name, i) => (
              <label key={i} className={choice === i ? "vote-choice active" : "vote-choice"}>
                <input type="radio" name={`vote-${poll.id}`} checked={choice === i} disabled={busy} onChange={() => { setChoice(i); setPlan(null); }} />
                <span dir="auto">{name}</span>
              </label>
            ))}
          </div>
          <p className="subtle">
            {poll.info.roll ? t("vote.privateNotice") : poll.info.sealed ? t("vote.sealedNotice") : poll.info.revote ? t("vote.publicNoticeRevote") : t("vote.publicNotice")}
            {browser || poll.info.roll ? "" : ` ${t("vote.serviceNotice")}`}
          </p>
          {/* What a private vote still gives away: its weight. */}
          {poll.info.roll && <p className="subtle">{t("vote.privateWeightNote")}{browser ? "" : ` ${t("vote.privateServiceNote")}`}</p>}
          {!poll.relay && <div className="inline-warning">{!poll.info.roll ? t("vote.selfPost") : t("vote.noRelay")}</div>}
          {/* The relay that posts a sealed ballot holds its reveal, so it knows the choice early.
              A voter who would rather not: this wallet posts and reveals by itself. */}
          {poll.relay && poll.info.sealed && !poll.info.roll && (
            <label className="vote-choice">
              <input type="checkbox" checked={keepReveal} disabled={busy} onChange={(e) => setKeepReveal(e.target.checked)} />
              <span>{t("vote.keepReveal")}</span>
            </label>
          )}
          {keepReveal && poll.relay && poll.info.sealed && !poll.info.roll && <p className="subtle">{t("vote.keepRevealHint")}</p>}
        </>
      )}
      {error && <div className="control-error">{error}</div>}
      {message && <div className="msg ok">{message}</div>}
      {canVote && (busy ? (
        <button className="btn" disabled>{t(stage.stage === "proving" ? "vote.stageProving" : stage.stage === "signing" ? "vote.stageSigning" : "vote.stagePosting", { n: stage.n, total: stage.total })}</button>
      ) : plan && plan.choice === choice && plan.groups.length > 0 ? (
        <div className="vote-confirm">
          <button className="btn" onClick={() => void cast()}>{t("vote.confirm", { choice: poll.info.choices[plan.choice], amount: zkas(plan.weightSompi, 8) })}</button>
          <button className="btn ghost" onClick={() => setPlan(null)}>{t("vote.cancel")}</button>
          {plan.remaining > 0 && <p className="subtle">{t("vote.remaining", { count: plan.remaining })}</p>}
        </div>
      ) : (
        <button className="btn" disabled={choice === null || !canPost} onClick={() => void review()}>{choice === null ? t("vote.choose") : t("vote.voteButton", { choice: poll.info.choices[choice] })}</button>
      ))}
    </div>
  );
}

/** The Vote page (`#/vote`): the polls the vote service lists, their running count, and this
 *  wallet's ballot. Poll titles and choices are a stranger's text, shown through `safeText`. */
export function Vote() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status | null>(null);
  const [polls, setPolls] = useState<Poll[] | null>(null);
  const [rolls, setRolls] = useState<Roll[]>([]);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const reachable = voteServiceBase() !== null;
  useEffect(() => {
    let live = true;
    const tick = () => void api.status().then((s) => live && setStatus(s)).catch(() => undefined);
    tick();
    const timer = window.setInterval(tick, 5_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const refresh = useCallback(async () => {
    if (!reachable || inFlight.current) return;
    inFlight.current = true;
    try {
      const listed = (await listPolls()).map((p) => ({ ...p, info: { ...p.info, title: safeText(p.info.title), choices: p.info.choices.map(safeText) } }));
      // Open polls first, then those about to open, then the finished ones, newest first.
      const rank = (p: Poll) => (p.open ? 0 : p.tip_daa < p.info.open_daa ? 1 : 2);
      listed.sort((a, b) => rank(a) - rank(b) || b.info.close_daa - a.info.close_daa);
      setPolls(listed);
      setRolls((await listRolls()).map((r) => ({ ...r, info: { ...r.info, title: safeText(r.info.title) } })));
      setFailed(false);
    } catch {
      // The last list stays on screen through a failed refresh.
      setFailed(true);
    } finally {
      inFlight.current = false;
    }
  }, [reachable]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => clearInterval(timer);
  }, [refresh]);
  // Open a poll by its id (one announced on chain that the list does not show yet).
  const [openId, setOpenId] = useState("");
  const [openError, setOpenError] = useState("");
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    setOpenError("");
    try {
      await openPoll(openId);
      setOpenId("");
      await refresh();
    } catch {
      setOpenError(t("vote.openNotFound"));
    } finally {
      setOpening(false);
    }
  };
  // Which vote service this device asks. Anyone can run one.
  const [serviceUrl, setServiceUrl] = useState(chosenVoteService());
  const [serviceError, setServiceError] = useState("");
  const switchService = (url: string) => {
    if (!chooseVoteService(url)) {
      setServiceError(t("vote.serviceBad"));
      return;
    }
    setServiceError("");
    setServiceUrl(chosenVoteService());
    setPolls(null);
    setRolls([]);
    void refresh();
  };
  const empty = !reachable ? t("vote.torOff") : polls === null ? (failed ? t("vote.none") : t("vote.loading")) : polls.length === 0 ? t("vote.none") : "";
  return (
    <main className="control-page vote-page">
      <div className="control-heading"><div><span className="eyebrow">{t("vote.eyebrow")}</span><h1>{t("vote.title")}</h1><p>{t("vote.intro")}</p></div></div>
      {empty && <section className="control-card"><p className="subtle">{empty}</p></section>}
      <Rolls rolls={rolls} status={status} />
      {(polls ?? []).map((poll) => (
        <section className="control-card vote-poll" key={poll.id}>
          <div className="card-title-row"><div><h2 dir="auto">{poll.info.title}</h2><p>{stateLine(t, poll)}</p></div></div>
          {poll.unlisted && (
            <div className="vote-mine">
              <p className="subtle">{t("vote.unlistedNote")}</p>
              <button className="btn ghost" onClick={() => { forgetOpenedPoll(poll.id); void refresh(); }}>{t("vote.openRemove")}</button>
            </div>
          )}
          <SetupNotes poll={poll} />
          <Proposal poll={poll} />
          <Totals poll={poll} />
          {poll.open && poll.ready && !isWatchOnly() && <YourVote poll={poll} status={status} onVoted={() => void refresh()} />}
          {poll.info.sealed && !poll.open && !isWatchOnly() && poll.tip_daa <= (poll.info.reveal_until ?? 0) && <RevealBox poll={poll} status={status} />}
        </section>
      ))}
      {reachable && (
        <section className="control-card vote-poll">
          <div className="card-title-row"><div><h2>{t("vote.openTitle")}</h2></div></div>
          <div className="vote-confirm">
            <input className="mono" value={openId} onChange={(e) => setOpenId(e.target.value)} placeholder={t("vote.openPlaceholder")} autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={80} />
            <button className="btn" disabled={opening || openId.trim().length !== 64} onClick={() => void open()}>{t("vote.openButton")}</button>
          </div>
          {openError && <div className="control-error">{openError}</div>}
        </section>
      )}
      <section className="control-card vote-poll">
        <div className="card-title-row"><div><h2>{t("vote.serviceTitle")}</h2><p>{t("vote.serviceHint")}</p></div></div>
        <p className="subtle mono" dir="ltr">{voteServiceBase() ?? ""}</p>
        <div className="vote-confirm">
          <input className="mono" value={serviceUrl} onChange={(e) => setServiceUrl(e.target.value)} placeholder="https://" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={200} />
          <button className="btn" disabled={!serviceUrl.trim()} onClick={() => switchService(serviceUrl)}>{t("vote.serviceSave")}</button>
          {chosenVoteService() && <button className="btn ghost" onClick={() => { setServiceUrl(""); switchService(""); }}>{t("vote.serviceReset")}</button>}
        </div>
        {serviceError && <div className="control-error">{serviceError}</div>}
      </section>
    </main>
  );
}
