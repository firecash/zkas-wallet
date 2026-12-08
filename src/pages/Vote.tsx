import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatAmount, formatDate, formatPercent, isolate } from "../i18n";
import type { TFunction } from "i18next";
import { choicesVoted } from "../voteActivity";
import { api, type Status } from "../api";
import { PIN_REQUIRED, resolveDeviceSeed } from "../lib/deviceseed";
import { PinCancelled, protect, withProtected, type Lease } from "../pinpolicy";
import { failureText } from "../lib/failure";
import { useToast } from "../toast";
import { safeText } from "../lib/safetext";
import { copyText, networkOf } from "../lib/utils";
import { isWatchOnly } from "../lib/watchonly";
import { browserModeChosen } from "../webengine";
import { hasReservation } from "../reserve";
import {
  ballotOutcomes,
  addVoteCounter,
  announcePoll,
  castVote,
  delegate,
  delegations,
  myVoteAddress,
  draftPoll,
  pendingText,
  publishText,
  snapshotOffer,
  type PollDraft,
  type SnapshotOffer,
  checkCount,
  chooseVoteService,
  chosenVoteService,
  forgetOpenedPoll,
  listPolls,
  listRolls,
  openPoll,
  pollIdFrom,
  pollLink,
  NotPosted,
  planVote,
  pollKeepsCoins,
  proposalText,
  ProposalMismatch,
  publishReveals,
  releasePollCoins,
  releaseRollCoins,
  removeVoteCounter,
  countersHoldReveals,
  setCountersHoldReveals,
  spreadReveals,
  voteCounters,
  type CountCheck,
  registerOnRoll,
  rollStanding,
  settleRecord,
  standardCover,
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

/** Hint in the service URL fields: a URL prefix, the same in every language. */
const URL_HINT = "https://";

/** Copy a link that opens this poll (see `pollLink`): what to send people instead of the id. */
function ShareLink({ id }: { id: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="linkbtn vote-share"
      onClick={() => void copyText(pollLink(id)).then((ok) => {
        if (!ok) return;
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })}
    >
      {copied ? t("vote.linkCopied") : t("vote.copyLink")}
    </button>
  );
}

/** ZKAS with at most `decimals` places, trailing zeros dropped. Rounds down: a weight is never overstated. */
function zkas(sompi: bigint, decimals = 2): string {
  const whole = sompi / 100_000_000n;
  const fraction = (sompi % 100_000_000n).toString().padStart(8, "0").slice(0, decimals).replace(/0+$/, "");
  return isolate(formatAmount(`${whole}${fraction ? `.${fraction}` : ""}`));
}

/** A count inside a sentence ("412 votes counted"): grouped as the language writes numbers. */
const num = (n: number) => isolate(formatAmount(String(n)));
/** The clock time `secs` from now, in the reader's own format ("18:42", "6:42 PM"). */
const clockIn = (secs: number) => isolate(formatDate(Date.now() + Math.max(0, secs) * 1000, { timeStyle: "short" }));

/** The network fee of one registration on a voter roll, about (ZKAS): each is a payment of its
 *  own, like a ballot this wallet posts (they cost about 0.2). Shown before Register. */
const REGISTRATION_FEE_SOMPI = 21_000_000n;

/** After the close, how long (DAA, ~1 h on mainnet) a count may still move: late ballots mined just
 *  before the close. Past it a poll is shown as finished, whatever the service's flag says. */
const SETTLE_DAA = 3_600;

/** Finished: closed and settled (or sealed and past its reveal window). Shown under "Past polls". */
function finished(p: Poll): boolean {
  if (p.final) return true;
  if (p.info.never_closes || p.open || p.tip_daa < p.info.close_daa) return false;
  const end = p.info.sealed && p.info.reveal_until ? p.info.reveal_until : p.info.close_daa;
  return p.tip_daa >= end + SETTLE_DAA;
}

/** A span of DAA scores as rough time. Mainnet makes one block a second. */
function about(t: TFunction, seconds: number): string {
  if (seconds >= 2 * 86_400) return t("vote.days", { count: Math.round(seconds / 86_400) });
  if (seconds >= 2 * 3_600) return t("vote.hours", { count: Math.round(seconds / 3_600) });
  return t("vote.minutes", { count: Math.max(1, Math.round(seconds / 60)) });
}

function stateLine(t: TFunction, p: Poll): string {
  if (finished(p)) return t("vote.stateFinal");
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
  // Once voting is over, the rules for voters (hold, vote again, any anchor) say nothing a
  // reader can act on; what the poll is (private, sealed) still explains the count.
  const over = !i.never_closes && (poll.closed || poll.tip_daa >= i.close_daa);
  const lines: string[] = [];
  if (i.roll) lines.push(t("vote.setupRoll"));
  if (i.sealed) lines.push(t("vote.setupSealed"));
  if (!over) {
    if (i.hold === "close") lines.push(t("vote.setupHoldClose"));
    else if (i.hold === "unspent") lines.push(t("vote.setupHoldUnspent"));
    else if (typeof i.hold === "number") lines.push(t("vote.setupHoldUntil", { time: about(t, Math.max(0, i.hold - poll.tip_daa)) }));
    if (i.revote) lines.push(t("vote.setupRevote"));
    if (i.any_anchor) lines.push(t("vote.setupAnyAnchor"));
  }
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
      setError(e instanceof ProposalMismatch ? t("vote.proposalMismatch") : failureText(e));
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

/** The proposal text of a poll this device announced, while it is still to be published. */
function UnpublishedText({ poll, status, onDone }: { poll: Poll; status: Status | null; onDone: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (poll.has_text || !pendingText(poll.id) || isWatchOnly()) return null;
  const publish = async () => {
    setBusy(true);
    setError("");
    try {
      await publishText(await resolveDeviceSeed(status?.address ?? ""), poll.poll_hex, networkOf(status));
      onDone();
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vote-mine">
      <p className="subtle">{t("vote.textUnpublished")}</p>
      <button className="btn ghost" disabled={busy} onClick={() => void voteGuard(publish)}>{t("vote.publishText")}</button>
      {error && <div className="control-error">{error}</div>}
    </div>
  );
}

const EMPTY_DRAFT: PollDraft = { title: "", choices: [], days: 7, sealed: false, revote: false, hold: false, quorumZkas: "", text: "" };

/** Make a poll: typed here, made by the device's signer at the snapshot the vote service offers,
 *  shown as the device reads it back, and announced on chain in a payment this wallet pays. */
function CreatePoll({ status, rolls, onMade }: { status: Status | null; rolls: Roll[]; onMade: () => void }) {
  const { t } = useTranslation();
  const address = status?.address ?? "";
  const [shown, setShown] = useState(false);
  const [offer, setOffer] = useState<SnapshotOffer | "preparing" | null | undefined>(undefined);
  const [draft, setDraft] = useState<PollDraft>(EMPTY_DRAFT);
  const [choices, setChoices] = useState("");
  const [days, setDays] = useState("7");
  const [never, setNever] = useState(false);
  const [made, setMade] = useState<Awaited<ReturnType<typeof draftPoll>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [doneId, setDoneId] = useState("");
  // Who votes: every coin holder, or the registrants of a roll whose pool has formed.
  const [rollId, setRollId] = useState("");
  const formed = rolls.filter((r) => r.frozen);
  const roll = formed.find((r) => r.id === rollId);
  const show = (forRoll = rollId) => {
    setShown(true);
    setOffer(undefined);
    void snapshotOffer(forRoll || undefined).then(setOffer);
  };
  const set = (patch: Partial<PollDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const review = async () => {
    setError("");
    setBusy(true);
    try {
      // The newest offer: the opening is counted from the service's tip.
      const got = await snapshotOffer(rollId || undefined);
      const fresh = got && got !== "preparing" ? got : offer && offer !== "preparing" ? offer : null;
      if (!fresh) throw new Error(t(got === "preparing" ? "vote.createPreparing" : "vote.createNone"));
      setOffer(fresh);
      const d = Number(days);
      if (!never && !(d > 0 && d <= 3650)) throw new Error(t("vote.daysBad", { max: num(3650) }));
      setMade(await draftPoll({ ...draft, choices: choices.split(/\r?\n/), days: never && !roll ? null : d, roll: roll?.id }, fresh, networkOf(status)));
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };
  const announce = async () => {
    if (!made) return;
    setError("");
    setBusy(true);
    try {
      const seed = await resolveDeviceSeed(address);
      const id = await announcePoll(seed, made.pollHex, draft.text, made.feeSompi, networkOf(status));
      setDoneId(id);
      setMade(null);
      setDraft(EMPTY_DRAFT);
      setChoices("");
      setDays("7");
      setNever(false);
      // Closed after announcing: the empty form under "Announced" read as if it had not worked.
      setShown(false);
      // The text goes out in a payment of its own, from another settled coin; when none is
      // free yet it stays on this device and the poll's card offers to publish it.
      if (draft.text.trim()) await publishText(seed, made.pollHex, networkOf(status)).catch(() => undefined);
      onMade();
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };
  if (isWatchOnly()) return null;
  return (
    <section className="control-card vote-poll">
      <div className="card-title-row"><div><h2>{t("vote.createTitle")}</h2><p>{t("vote.createHint")}</p></div></div>
      {!shown && <button className="btn ghost" onClick={() => { setDoneId(""); show(); }}>{t("vote.createStart")}</button>}
      {shown && !made && formed.length > 0 && (
        <div className="vote-mine">
          <label className="subtle">{t("vote.createElectorate")}</label>
          <select value={rollId} disabled={busy} onChange={(e) => { setRollId(e.target.value); show(e.target.value); }}>
            <option value="">{t("vote.createEveryone")}</option>
            {formed.map((r) => <option key={r.id} value={r.id}>{t("vote.createRoll", { title: r.info.title })}</option>)}
          </select>
        </div>
      )}
      {shown && offer === undefined && <p className="subtle">{t("vote.loading")}</p>}
      {shown && offer === null && <p className="subtle">{t("vote.createNone")}</p>}
      {shown && offer === "preparing" && (
        <div className="vote-mine">
          <p className="subtle">{t("vote.createPreparing")}</p>
          <button className="btn ghost" onClick={() => show()}>{t("vote.createRetry")}</button>
        </div>
      )}
      {doneId && (
        <div className="msg ok">
          {t("vote.createDone")} <span className="mono" dir="ltr" style={{ overflowWrap: "anywhere" }}>{doneId}</span>
          <div className="vote-confirm"><ShareLink id={doneId} /></div>
        </div>
      )}
      {shown && offer && offer !== "preparing" && !made && (
        <div className="vote-mine">
          {!offer.lists_announced && <div className="inline-warning">{t("vote.createNotListed")}</div>}
          <label className="subtle">{t("vote.createQuestion")}</label>
          <input value={draft.title} onChange={(e) => set({ title: e.target.value })} maxLength={120} dir="auto" />
          <label className="subtle">{t("vote.createChoices")}</label>
          <textarea value={choices} onChange={(e) => setChoices(e.target.value)} rows={3} dir="auto" style={{ fontFamily: "inherit" }} />
          {(!never || roll) && (
            <>
              <label className="subtle">{t("vote.createDays")}</label>
              <input value={days} onChange={(e) => setDays(e.target.value)} inputMode="decimal" maxLength={8} />
            </>
          )}
          {/* The rules most polls leave alone, folded away so the form reads as three fields. */}
          <details className="vote-more">
            <summary>{t("vote.createMore")}</summary>
          {!roll && (
            <label className="vote-choice">
              <input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} />
              <span>{t("vote.createNever")}</span>
            </label>
          )}
          {(!never || roll) && (
            <>
              <label className="vote-choice">
                <input type="checkbox" checked={draft.sealed} onChange={(e) => set({ sealed: e.target.checked })} />
                <span>{t("vote.createSealed")}</span>
              </label>
              <label className="vote-choice">
                <input type="checkbox" checked={draft.revote} onChange={(e) => set({ revote: e.target.checked })} />
                <span>{t("vote.createRevote")}</span>
              </label>
              {!roll && (
                <label className="vote-choice">
                  <input type="checkbox" checked={draft.hold} onChange={(e) => set({ hold: e.target.checked })} />
                  <span>{t("vote.createHold")}</span>
                </label>
              )}
            </>
          )}
          <label className="subtle">{t("vote.createQuorum")}</label>
          <input value={draft.quorumZkas} onChange={(e) => set({ quorumZkas: e.target.value })} inputMode="decimal" maxLength={20} />
          <label className="subtle">{t("vote.createText")}</label>
          <textarea value={draft.text} onChange={(e) => set({ text: e.target.value })} rows={5} dir="auto" style={{ fontFamily: "inherit" }} />
          </details>
          <button className="btn" disabled={busy || !draft.title.trim() || !choices.trim()} onClick={() => void review()}>{t("vote.createReview")}</button>
        </div>
      )}
      {shown && offer && offer !== "preparing" && made && (
        <div className="vote-mine">
          <strong dir="auto">{made.info.title}</strong>
          <ul className="vote-setup">
            {made.info.choices.map((c, i) => <li key={i} dir="auto">{c}</li>)}
          </ul>
          <p className="subtle">
            {made.info.roll
              ? t("vote.createRollSnapshot", { title: roll?.info.title ?? "", time: about(t, Math.max(0, offer.tip_daa - made.info.snapshot_daa)) })
              : t("vote.createSnapshot", { time: about(t, Math.max(0, offer.tip_daa - made.info.snapshot_daa)) })}
          </p>
          <p className="subtle">{t("vote.stateSoon", { time: about(t, Math.max(0, made.info.open_daa - offer.tip_daa)) })}</p>
          <p className="subtle">{made.info.never_closes ? t("vote.stateNever") : t("vote.createRuns", { time: about(t, made.info.close_daa - made.info.open_daa) })}</p>
          <SetupNotes poll={{ info: made.info, tip_daa: offer.tip_daa } as Poll} />
          {made.info.quorum_sompi && <p className="subtle">{t("vote.quorumLine", { amount: zkas(BigInt(made.info.quorum_sompi)) })}</p>}
          <p className="subtle">{made.feeSompi > 0n ? t("vote.createFee", { amount: zkas(made.feeSompi, 8) }) : t("vote.createFeeMin")}</p>
          {offer.lists_announced && BigInt(offer.announced_min_weight_sompi || "0") > 0n && (
            <p className="subtle">{t("vote.createSeconded", { amount: zkas(BigInt(offer.announced_min_weight_sompi)) })}</p>
          )}
          <div className="vote-confirm">
            <button className="btn" disabled={busy} onClick={() => void voteGuard(announce)}>{t("vote.createAnnounce")}</button>
            <button className="btn ghost" disabled={busy} onClick={() => setMade(null)}>{t("vote.createBack")}</button>
          </div>
        </div>
      )}
      {error && <div className="control-error">{error}</div>}
    </section>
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
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vote-mine">
      <div className="inline-warning">{t("vote.revealNeeded", { time: about(t, Math.max(0, (poll.info.reveal_until ?? 0) - poll.tip_daa)) })}</div>
      {error && <div className="control-error">{error}</div>}
      <button className="btn" disabled={busy} onClick={() => void voteGuard(reveal)}>{t("vote.revealButton")}</button>
    </div>
  );
}

/** Voter rolls: register once, then vote in private polls. The registration is built by this
 *  browser's engine or by the wallet service (this device signs it); votes are built here. */
/** Delegation on a roll that allows it, once its pool has formed: this wallet's vote address to
 *  hand out, and a field to pass this wallet's registered weight to someone else's. */
function Delegate({ roll, status, registered }: { roll: Roll; status: Status | null; registered: bigint }) {
  const { t } = useTranslation();
  const address = status?.address ?? "";
  const [mine, setMine] = useState("");
  const [to, setTo] = useState("");
  // The address typed, held for the confirm step: nothing is given away on one tap.
  const [review, setReview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(delegations(address, roll.id));
  if (!roll.info.delegation || !roll.frozen || isWatchOnly() || !address) return null;
  const run = async (what: (seed: string) => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await what(await resolveDeviceSeed(address));
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
      setDone(delegations(address, roll.id));
    }
  };
  const moved = done.reduce((a, d) => a + BigInt(d.weight_sompi), 0n);
  const left = registered > moved ? registered - moved : 0n;
  const typed = to.trim().toLowerCase();
  return (
    <div className="vote-mine">
      <strong>{t("vote.delegateTitle")}</strong>
      <p className="subtle">{t("vote.delegateHint")}</p>
      {mine ? (
        <p className="subtle mono" dir="ltr" style={{ overflowWrap: "anywhere" }}>{mine}</p>
      ) : (
        <button className="btn ghost" disabled={busy} onClick={() => void voteGuard(() => run(async (seed) => setMine(await myVoteAddress(seed, roll))))}>{t("vote.delegateShowMine")}</button>
      )}
      {review ? (
        <div className="vote-confirm vote-review" role="group" aria-label={t("vote.delegateTitle")}>
          <p>{t("vote.delegateConfirm", { amount: zkas(left, 8), address: isolate(`${review.slice(0, 10)}…${review.slice(-6)}`) })}</p>
          <button className="btn" disabled={busy} onClick={() => void voteGuard(() => run(async (seed) => { await delegate(seed, address, roll, review); setTo(""); setReview(""); }))}>{t("vote.delegateButton")}</button>
          <button className="btn ghost" disabled={busy} onClick={() => setReview("")}>{t("vote.cancel")}</button>
        </div>
      ) : (
        <div className="vote-confirm">
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder={t("vote.delegateTo")} aria-label={t("vote.delegateTo")} autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={90} />
          <button className="btn" disabled={busy || typed.length !== 86 || left === 0n} onClick={() => setReview(typed)}>{t("vote.delegateButton")}</button>
        </div>
      )}
      {moved > 0n && <div className="msg ok">{t("vote.delegateDone", { amount: zkas(moved, 8) })} {t("vote.delegateLeft", { amount: zkas(left, 8) })}</div>}
      {error && <div className="control-error">{error}</div>}
    </div>
  );
}

function Rolls({ rolls, status }: { rolls: Roll[]; status: Status | null }) {
  const { t } = useTranslation();
  const address = status?.address ?? "";
  const [mine, setMine] = useState<Record<string, { registered: bigint; free: bigint; leftover: bigint; parts: number }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  // A roll's coins are read with the vote key: in a view-only session that waits for the PIN.
  const [needPin, setNeedPin] = useState(false);
  // The roll whose Register button was pressed: the confirm step shows the amount and the fee.
  const [confirming, setConfirming] = useState<string | null>(null);
  // Register in common sizes (the default): a vote's amount then points at nobody.
  const [hide, setHide] = useState(true);
  // Redraw after a release (the reservation store is not React state).
  const [, setTick] = useState(0);
  const kept = (rollId: string) => !!address && hasReservation(address, `roll:${rollId}`);
  const synced = !!status?.synced && !!address;
  const load = useCallback(async () => {
    if (!synced) return;
    const out: Record<string, { registered: bigint; free: bigint; leftover: bigint; parts: number }> = {};
    let pin = false;
    for (const r of rolls) {
      const st = await rollStanding(address, r).catch((e: unknown) => {
        if ((e as Error)?.message === PIN_REQUIRED) pin = true;
        return null;
      });
      if (!st) continue;
      const cover = await standardCover(st.groups.slice(0, 4)).catch(() => null);
      out[r.id] = { registered: st.registered, free: st.free, leftover: cover?.leftover ?? 0n, parts: Math.min(4, st.groups.length) };
    }
    setNeedPin(pin);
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
      await registerOnRoll(seed, address, r, hide ? 4 : 1, 4, networkOf(status));
      setConfirming(null);
    } catch (e) {
      // The fee wording for a vote ("send your vote again") is wrong here: said for a registration.
      setError(/coins that cover it still have to vote/.test((e as Error)?.message ?? "") ? t("vote.rollFeeCoin") : failureText(e));
    } finally {
      setBusy(null);
      void load();
    }
  };
  return (
    <section className="control-card vote-poll vote-rolls">
      <div className="card-title-row"><div><h2>{t("vote.rollsTitle")}</h2><p>{t("vote.rollIntro")}</p></div></div>
      {needPin && (
        <div className="vote-mine">
          <p className="subtle">{t("vote.pinToSee")}</p>
          <button className="btn ghost" onClick={() => void voteGuard(load)}>{t("vote.typePin")}</button>
        </div>
      )}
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
                onClick={() => void voteGuard(() => resolveDeviceSeed(address).then((seed) => releaseRollCoins(seed, address, r.id)).then(() => setTick((n) => n + 1)).catch((e) => setError(failureText(e))))}
              >
                {t("vote.releaseCoins")}
              </button>
            )}
            {r.registering && m && m.free === 0n && m.registered === 0n && <p className="subtle">{t("vote.rollNothing")}</p>}
            {r.registering && m && m.free > 0n && isWatchOnly() && <p className="subtle">{t("vote.watchOnly")}</p>}
            {r.registering && m && m.free > 0n && !isWatchOnly() && (
              confirming === r.id ? (
                <div className="vote-confirm vote-review" role="group" aria-label={t("vote.rollsTitle")}>
                  <p>{t("vote.rollConfirm", { amount: zkas(m.free, 8), fee: zkas(REGISTRATION_FEE_SOMPI * BigInt(Math.max(1, m.parts))) })}</p>
                  <button className="btn" disabled={busy !== null} onClick={() => void voteGuard(() => register(r))}>{t("vote.rollRegisterButton", { amount: zkas(m.free, 8) })}</button>
                  <button className="btn ghost" disabled={busy !== null} onClick={() => setConfirming(null)}>{t("vote.cancel")}</button>
                </div>
              ) : (
                <>
                  <label className="vote-choice">
                    <input type="checkbox" checked={hide} disabled={busy !== null} onChange={(e) => setHide(e.target.checked)} />
                    <span>{t("vote.rollHide")}</span>
                  </label>
                  <p className="subtle">{hide ? t("vote.rollHideHint", { amount: zkas(m.leftover, 8) }) : t("vote.rollExactHint")}</p>
                  <button className="btn" disabled={busy !== null} onClick={() => setConfirming(r.id)}>{t("vote.rollRegisterButton", { amount: zkas(m.free, 8) })}</button>
                </>
              )
            )}
            {busy === r.id && <p className="subtle" role="status">{t("vote.rollBusy")}</p>}
            <Delegate roll={r} status={status} registered={m?.registered ?? 0n} />
          </div>
        );
      })}
      {error && <div className="control-error">{error}</div>}
    </section>
  );
}

/** What the other counters say about this poll's count (nothing when none is set). Asked when
 *  the card appears and every five minutes: a counter's answer lists every ballot. */
function OtherCounters({ poll }: { poll: Poll }) {
  const { t } = useTranslation();
  const [check, setCheck] = useState<CountCheck | null>(null);
  const counters = voteCounters().join(" ");
  useEffect(() => {
    if (!counters || !poll.ready) return;
    let live = true;
    const ask = () => void checkCount(poll.id).then((c) => live && setCheck(c)).catch(() => undefined);
    ask();
    // Not while the app is hidden: each answer lists every ballot, which is data and battery
    // spent on a screen nobody is looking at. The next tick after it is shown asks again.
    const timer = window.setInterval(() => {
      if (!document.hidden) ask();
    }, 300_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [counters, poll.id, poll.ready, poll.final]);
  if (!check) return null;
  const what = { missing: t("vote.diffMissing"), weight: t("vote.diffWeight"), totals: t("vote.diffTotals") };
  return (
    <div className="vote-mine">
      {check.differ.map((d) => <div className="control-error" key={d.host}>{t("vote.differentCount", { host: d.host, what: what[d.what] })}</div>)}
      {check.same > 0 && <p className="subtle">{t("vote.sameCount", { count: check.same })}</p>}
      {check.silent.map((h) => <p className="subtle" key={h}>{t("vote.counterSilent", { host: h })}</p>)}
      {check.absent.map((h) => <p className="subtle" key={h}>{t("vote.counterAbsent", { host: h })}</p>)}
    </div>
  );
}

/** Each answer's share of the count, as the totals and the answer buttons both show it. */
function choiceFigures(poll: Poll, t: (k: string, o?: Record<string, unknown>) => string): { line: string; percent: number }[] {
  const totals = poll.totals_sompi.map((v) => BigInt(v));
  const sum = totals.reduce((a, b) => a + b, 0n);
  return poll.info.choices.map((_, i) => {
    const percent = sum > 0n ? Number(((totals[i] ?? 0n) * 1000n) / sum) / 10 : 0;
    return { line: t("vote.choiceLine", { amount: zkas(totals[i] ?? 0n), percent: isolate(formatPercent(percent, 1)) }), percent };
  });
}

/** `inVote`: the answers are listed, with these figures, as the buttons to vote with just
 *  below; the totals then keep only what is said about the count as a whole, so an open public
 *  poll does not list every answer twice (a 12-answer card was 2,123 px tall at 390 px). */
export function Totals({ poll, inVote = false }: { poll: Poll; inVote?: boolean }) {
  const { t } = useTranslation();
  const totals = poll.totals_sompi.map((v) => BigInt(v));
  const sum = totals.reduce((a, b) => a + b, 0n);
  let sealedSompi = 0n;
  try {
    sealedSompi = BigInt(poll.sealed_sompi ?? "0");
  } catch {
    sealedSompi = 0n;
  }
  // Counted and still-sealed weight as a share of every coin that existed at the snapshot. The
  // service's figure is its word, like the count itself; anyone can recompute both. A share under
  // 0.01% reads "under 0.01%", never "0.00%" beside coins that did vote.
  let turnout: string | null = null;
  try {
    const supply = BigInt(poll.supply_sompi ?? "0");
    if (supply > 0n) {
      const share = Number(((sum + sealedSompi) * 1_000_000n) / supply) / 10_000;
      turnout = sum + sealedSompi > 0n && share < 0.01 ? t("vote.turnoutTiny", { percent: isolate(formatPercent(0.01, 2)) }) : t("vote.turnout", { percent: isolate(formatPercent(share, 2)) });
    }
  } catch {
    turnout = null;
  }
  // The quorum is the one the device read from the poll itself; the sum is the service's count.
  let quorum = 0n;
  try {
    quorum = BigInt(poll.info.quorum_sompi ?? "0");
  } catch {
    quorum = 0n;
  }
  const done = finished(poll);
  const quorumLine = quorum > 0n && (
    <p className="subtle">{t("vote.quorumLine", { amount: zkas(quorum) })} {sum >= quorum ? t("vote.quorumMet") : done ? "" : t("vote.quorumNotYet")}</p>
  );
  // A sealed poll that is still open: every answer reads 0 until the close, so bars and per-answer
  // figures would show a count that does not exist. Said as what is known: how much has voted.
  if (poll.info.sealed && !done && (poll.open || poll.tip_daa < poll.info.close_daa)) {
    return (
      <div className="vote-totals">
        <p className="vote-result">{sealedSompi > 0n ? t("vote.sealedSoFar", { amount: zkas(sealedSompi) }) : t("vote.sealedNone")}</p>
        {turnout !== null && sealedSompi > 0n && <p className="subtle">{turnout}</p>}
        {quorumLine}
      </div>
    );
  }
  if (sum === 0n && !poll.open && poll.ready && sealedSompi === 0n) {
    return (
      <div className="vote-totals">
        <p className="vote-empty">{done ? t("vote.noBallotsFinal") : t("vote.noBallotsYet")}</p>
      </div>
    );
  }
  const top = totals.reduce((best, v) => (v > best ? v : best), 0n);
  const tied = sum > 0n && totals.filter((v) => v === top).length > 1;
  // A result exists only when the poll is over, something was counted, its quorum (if any) was
  // met and one answer leads alone. "Won" is never shown beside a poll that, by its own rule,
  // has no result.
  const noQuorum = quorum > 0n && sum < quorum;
  const lead = sum > 0n && !tied ? totals.indexOf(top) : -1;
  const figures = choiceFigures(poll, t);
  return (
    <div className="vote-totals">
      {done && noQuorum && <p className="vote-result">{t("vote.noResultQuorum")}</p>}
      {done && !noQuorum && tied && <p className="vote-result">{t("vote.tie")}</p>}
      {!inVote && poll.info.choices.map((choice, i) => {
        const percent = figures[i].percent;
        const leading = i === lead;
        return (
          <div className={"vote-total" + (leading && !(done && noQuorum) ? " lead" : "")} key={i}>
            <div className="vote-total-head">
              <strong dir="auto">{choice}{leading && done && !noQuorum && <span className="vote-won">{t("vote.won")}</span>}</strong>
              <span>{figures[i].line}</span>
            </div>
            <div className="vote-bar"><div style={{ width: `${percent}%` }} /></div>
          </div>
        );
      })}
      <p className="subtle">{poll.ready ? t("vote.counted", { count: poll.ballots_counted, n: num(poll.ballots_counted) }) : t("vote.statePreparing")}</p>
      {poll.info.sealed && sealedSompi > 0n && <p className="subtle">{t("vote.sealedWeight", { amount: zkas(sealedSompi) })}</p>}
      {turnout !== null && <p className="subtle">{turnout}</p>}
      {quorumLine}
    </div>
  );
}

export function YourVote({ poll, status, onVoted, onShowsChoices }: { poll: Poll; status: Status | null; onVoted: () => void; onShowsChoices?: (shows: boolean) => void }) {
  const { t } = useTranslation();
  const address = status?.address ?? "";
  const browser = browserModeChosen();
  const [mine, setMine] = useState<Standing | null>(null);
  const [outcomes, setOutcomes] = useState<Map<string, { counted: boolean; sealed?: boolean; reason?: string }>>(new Map());
  const [choice, setChoice] = useState<number | null>(null);
  // What the confirm button names is exactly what is cast: one press casts at most 8 ballots.
  const [plan, setPlan] = useState<VotePlan | null>(null);
  // "Require PIN for payments and keys": one PIN for the vote, asked at the review (a private
  // poll's plan already needs the vote key) and held until the plan is cast or dropped.
  const voteLease = useRef<Lease | null>(null);
  useEffect(() => {
    if (!plan) {
      voteLease.current?.release();
      voteLease.current = null;
    }
  }, [plan]);
  useEffect(() => () => voteLease.current?.release(), []);
  const [stage, setStage] = useState<{ stage: VoteStage; n: number; total: number } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  // A private poll reads its pool with the vote key: in a session the fingerprint opened for
  // viewing only, that key waits for the typed PIN. Asked for by a button, never on load.
  const [needPin, setNeedPin] = useState(false);
  const toast = useToast();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Sealed polls: keep the reveal on this device instead of handing it to the relay.
  const [keepReveal, setKeepReveal] = useState(false);
  // Private polls: also vote the odd-sized remainder of a standard-size registration.
  const [oddToo, setOddToo] = useState(false);
  // This wallet posts its own ballots (and pays their fees): no relay takes them, or the user
  // keeps a sealed ballot's reveal here.
  const selfPost = !poll.relay || (keepReveal && !!poll.info.sealed && !poll.info.roll);
  // Planning reads the wallet (slow on a phone link): the button says so and takes no second tap.
  const [reviewing, setReviewing] = useState(false);
  // Seconds the current step has taken, shown beside it: a phone proving a part can take minutes.
  const [elapsed, setElapsed] = useState(0);
  const busy = stage !== null;
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy, stage?.stage, stage?.n]);
  const synced = !!status?.synced && !!address;
  // Whether this card lists the answers to vote with, figures included (a public poll): the
  // totals above then leave them out instead of listing every answer twice.
  const showsChoices = synced && !!mine && !poll.info.sealed && (mine.freeBallots > 0 || mine.unsettled.some((b) => BigInt(b.weight_sompi) > 0n));
  const showsRef = useRef(onShowsChoices);
  showsRef.current = onShowsChoices;
  useEffect(() => {
    showsRef.current?.(showsChoices);
  }, [showsChoices]);
  useEffect(() => () => showsRef.current?.(false), []);

  const load = useCallback(async () => {
    if (!synced) return;
    try {
      const s = await standing(address, poll.info, poll.poll_hex, oddToo, selfPost);
      setNeedPin(false);
      setMine(s);
      if (!s.cast.some((b) => b.txid)) return;
      const seen = await ballotOutcomes(poll.id).catch(() => null);
      if (!seen) return;
      setOutcomes(seen);
      // A ballot the count has seen is settled; one it should have seen by now is offered again.
      if (settleRecord(address, poll.id, seen, poll.current === true)) setMine(await standing(address, poll.info, poll.poll_hex, oddToo, selfPost));
    } catch (e) {
      // Right after a page load the status can say "synced" (from the last session) before the
      // engine in this browser is running: not an error to show, asked again in a moment.
      if (/still starting in this browser/.test(String((e as Error)?.message ?? e))) setRetry((n) => n + 1);
      else if ((e as Error)?.message === PIN_REQUIRED) setNeedPin(true);
      else setError(failureText(e));
    }
  }, [address, oddToo, poll.current, poll.id, poll.info, poll.poll_hex, synced, selfPost]);
  // Not while ballots are being cast: the record then holds the ballot in flight as "handed in,
  // no answer yet", and the card would say so beside the progress line. Read again when done.
  useEffect(() => {
    if (!busy) void load();
  }, [load, busy]);
  useEffect(() => {
    if (!retry) return;
    const timer = window.setTimeout(() => void load(), 3_000);
    return () => clearTimeout(timer);
  }, [retry, load]);

  // A vote being prepared lives in this page: closing the tab or the app stops it. The browser
  // asks before it unloads; moving to another screen of the wallet lets it finish and says how
  // it ended in a toast.
  useEffect(() => {
    if (!busy) return;
    const hold = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [busy]);

  const review = async () => {
    if (choice === null || reviewing) return;
    setError("");
    setMessage("");
    setReviewing(true);
    try {
      if (!voteLease.current) {
        try {
          voteLease.current = await protect("vote");
        } catch (e) {
          if (e instanceof PinCancelled) return;
          throw e;
        }
      }
      const p = await planVote(address, poll.info, poll.poll_hex, choice, 8, oddToo, selfPost);
      if (p.groups.length === 0) {
        setError(p.feeBlocked ? feeBlockedText() : t("vote.nothingFree", { choice: poll.info.choices[choice] }));
        voteLease.current?.release();
        voteLease.current = null;
      } else setPlan(p);
    } catch (e) {
      voteLease.current?.release();
      voteLease.current = null;
      setError(failureText(e));
    } finally {
      setReviewing(false);
    }
  };

  /** Why nothing can pay the posting fee now, and when it can. */
  const feeBlockedText = () => {
    const eta = status?.next_spendable_eta_secs;
    return typeof eta === "number" && eta > 0 ? t("vote.feeWaitUntil", { time: clockIn(eta) }) : t("vote.feeNoCoin");
  };

  const cast = async () => {
    if (!plan) return;
    const approved = plan;
    // The review's PIN lease moves to this cast (clearing the plan would release it): the vote
    // reads the seed again while it proves, so it is held until the cast ends.
    const lease = voteLease.current;
    voteLease.current = null;
    setPlan(null);
    setError("");
    setMessage("");
    setStage({ stage: "proving", n: 1, total: 1 });
    try {
      const seed = await resolveDeviceSeed(address);
      const r = await castVote(seed, networkOf(status), address, poll.poll_hex, poll.relay, approved, (s, i, total) => setStage({ stage: s, n: i + 1, total }), keepReveal);
      const parts: string[] = [];
      if (r.posted) parts.push(r.posted === 1 ? t("vote.doneOne", { amount: zkas(r.weightSompi, 8) }) : t("vote.done", { count: r.posted, n: num(r.posted), amount: zkas(r.weightSompi, 8) }));
      if (r.alreadyVoted) parts.push(t("vote.alreadyVoted", { count: r.alreadyVoted, n: num(r.alreadyVoted) }));
      if (r.remaining) parts.push(t("vote.remaining", { count: r.remaining, n: num(r.remaining) }));
      setMessage(parts.join(" "));
      if (r.stopped) setError(failureText(r.stopped));
      if (!mounted.current) toast.show(r.stopped ? "bad" : "good", parts.join(" ") || t("vote.title"), r.stopped ? failureText(r.stopped) : undefined);
      onVoted();
    } catch (e) {
      const cause = e instanceof NotPosted ? e.reason : (e as Error);
      const code = cause instanceof VoteServiceError ? cause.code : undefined;
      const said = code === "no_relay" ? t("vote.noRelay") : failureText(cause);
      // "Saved on this device" only when a finished ballot really is: one that failed before it
      // was built leaves nothing to keep, and saying otherwise promised a vote that did not exist.
      const text =
        code === "not_open"
          ? t("vote.notOpen")
          : e instanceof NotPosted && e.saved
            ? // Waiting a few minutes does not bring a fee coin: the reason says what does.
              /coins that cover it still have to vote|no settled coin/i.test(cause?.message ?? "")
              ? `${said} ${t("vote.savedKept")}`
              : t("vote.savedNotPosted", { error: said })
            : said === t("serverError.noNode")
              ? t("vote.notSentNoNode")
              : t("vote.notSent", { error: said });
      setError(text);
      if (!mounted.current) toast.show("bad", text);
    } finally {
      lease?.release();
      setStage(null);
      void load();
    }
  };

  if (!synced) return <p className="subtle">{t("vote.notSynced")}</p>;
  if (!mine && needPin) {
    return (
      <div className="vote-mine">
        <p className="subtle">{t("vote.pinToSee")}</p>
        <button className="btn ghost" onClick={() => void voteGuard(load)}>{t("vote.typePin")}</button>
      </div>
    );
  }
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
  const figures = showsChoices ? choiceFigures(poll, t) : null;
  // A ballot this wallet posts itself pays its fee from a settled coin. Without one, say so before
  // the vote is chosen and proven, not after (it failed only at the posting step).
  const spendable = parseFloat(status?.spendable_fc ?? status?.balance_fc ?? "0");
  const feeWaits = mine.fee.kind === "unknown" ? !poll.relay && !(spendable > 0) : mine.fee.kind === "noFeeCoin" && mine.freeBallots > 0;
  // A wallet that delegated its weight on the poll's roll has nothing to vote with; said as that.
  const delegatedAway = poll.info.roll ? delegations(address, poll.info.roll).reduce((a, d) => a + BigInt(d.weight_sompi), 0n) : 0n;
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
          onClick={() => void voteGuard(() => resolveDeviceSeed(address).then((seed) => releasePollCoins(seed, address, poll.id)).then(() => load()).catch((e) => setError(failureText(e))))}
        >
          {t("vote.releaseCoins")}
        </button>
      )}
      {poll.info.roll && mine.oddLeftOutSompi > 0n && (
        <div className="vote-mine">
          <p className="subtle">{t("vote.oddLeftOut", { amount: zkas(mine.oddLeftOutSompi, 8) })}</p>
          <button className="btn ghost" disabled={busy} onClick={() => setOddToo(true)}>{t("vote.oddVote")}</button>
        </div>
      )}
      {unsettled.map((u) => <div className="inline-warning" key={u.name}>{t("vote.unsettled", { choice: u.name, amount: zkas(u.weight, 8) })}</div>)}
      {/* "Held no coins" is wrong for a wallet whose snapshot coins were spent since: the line
          below says that instead, and the two together contradicted each other. */}
      {mine.heldSompi === 0n && !mine.cast.length && !mine.spentSinceSnapshot && !(poll.info.any_anchor && mine.laterSompi > 0n) && (delegatedAway > 0n ? <p className="subtle">{t("vote.delegateDone", { amount: zkas(delegatedAway, 8) })}</p> : <p className="subtle">{t(poll.info.roll ? "vote.rollNoWeight" : "vote.noCoins")}</p>)}
      {mine.spentSinceSnapshot && !(mine.anchorLater && mine.laterSompi > 0n) && <p className="subtle">{(poll.info.hold ?? "none") === "none" ? t("vote.spentSince") : t("vote.spentSinceHold")}</p>}
      {/* A poll that takes later anchors votes at a checkpoint: coins newer than it (a payment's
          change) wait for the next one. Said with when, instead of "held nothing". */}
      {poll.info.any_anchor && mine.laterSompi > 0n && (
        <p className="subtle">
          {mine.laterReadySecs !== null
            ? t("vote.laterCoins", { amount: zkas(mine.laterSompi, 8), time: clockIn(mine.laterReadySecs) })
            : t("vote.laterCoinsSoon", { amount: zkas(mine.laterSompi, 8) })}
        </p>
      )}
      {canVote && (
        <>
          {mine.freeBallots > 0 && <p>{t("vote.yourWeight", { amount: zkas(mine.freeSompi, 8) })}{mine.freeBallots > 1 ? ` ${t("vote.ballotsNeeded", { count: mine.freeBallots, n: num(mine.freeBallots) })}` : ""}</p>}
          <div className="vote-choices" role="radiogroup">
            {poll.info.choices.map((name, i) => (
              <label key={i} className={choice === i ? "vote-choice active" : "vote-choice"}>
                <input type="radio" name={`vote-${poll.id}`} checked={choice === i} disabled={busy} onChange={() => { setChoice(i); setPlan(null); }} />
                {showsChoices && figures ? (
                  <span className="vote-choice-body">
                    <span className="vote-total-head"><strong dir="auto">{name}</strong><span>{figures[i].line}</span></span>
                    <span className="vote-bar" aria-hidden="true"><span style={{ width: `${figures[i].percent}%` }} /></span>
                  </span>
                ) : (
                  <span dir="auto">{name}</span>
                )}
              </label>
            ))}
          </div>
          <p className="subtle vote-notice">
            {poll.info.roll ? t("vote.privateNotice") : poll.info.sealed ? t("vote.sealedNotice") : poll.info.revote ? t("vote.publicNoticeRevote") : t("vote.publicNotice")}
            {browser || poll.info.roll ? "" : ` ${t("vote.serviceNotice")}`}
          </p>
          {/* What a private vote still gives away: its weight, when that is not a standard size. */}
          {poll.info.roll && mine.exposes && <p className="subtle">{t("vote.privateWeightNote")}{browser ? "" : ` ${t("vote.privateServiceNote")}`}</p>}
          {!poll.relay && <div className="inline-warning">{!poll.info.roll ? t("vote.selfPost") : t("vote.noRelay")}</div>}
          {feeWaits && !poll.info.roll && <div className="inline-warning">{mine.fee.kind === "noFeeCoin" ? feeBlockedText() : t("vote.feeWaits")}</div>}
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
        <div className="vote-confirm" role="status">
          <button className="btn" disabled>
            {stage.total === 1
              ? stage.stage === "proving"
                ? t("vote.stageProvingOne")
                : stage.stage === "signing"
                  ? t("vote.stageSigningOne")
                  : t("vote.stagePostingOne")
              : stage.stage === "proving"
                ? t("vote.stageProving", { count: stage.total, n: num(stage.n), total: num(stage.total) })
                : stage.stage === "signing"
                  ? t("vote.stageSigning", { count: stage.total, n: num(stage.n), total: num(stage.total) })
                  : t("vote.stagePosting", { count: stage.total, n: num(stage.n), total: num(stage.total) })}
            {elapsed >= 5 ? <span className="vote-elapsed"> · {isolate(`${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`)}</span> : null}
          </button>
          <p className="subtle">{t("vote.keepOpen")}</p>
        </div>
      ) : plan && plan.choice === choice && plan.groups.length > 0 ? (
        <div className="vote-confirm">
          <button className="btn" onClick={() => void cast()}>{t("vote.confirm", { choice: poll.info.choices[plan.choice], amount: zkas(plan.weightSompi, 8) })}</button>
          <button className="btn ghost" onClick={() => setPlan(null)}>{t("vote.cancel")}</button>
          {plan.remaining > 0 && <p className="subtle">{t("vote.remaining", { count: plan.remaining, n: num(plan.remaining) })}</p>}
          {plan.feeCoin && <p className="subtle">{poll.info.any_anchor ? t("vote.feeCoinLater", { amount: zkas(plan.feeCoin.sompi, 8) }) : t("vote.feeCoinSnapshot", { amount: zkas(plan.feeCoin.sompi, 8) })}</p>}
          {plan.feeLimited && <p className="subtle">{t("vote.feeLimited")}</p>}
        </div>
      ) : (
        <button className="btn" disabled={choice === null || !canPost || feeWaits || reviewing} aria-busy={reviewing} onClick={() => void review()}>
          {reviewing ? t("vote.checking") : choice === null ? t("vote.choose") : t("vote.voteButton", { choice: poll.info.choices[choice] })}
        </button>
      ))}
    </div>
  );
}

/** The Vote page (`#/vote`): the polls the vote service lists, their running count, and this
 *  wallet's ballot. Poll titles and choices are a stranger's text, shown through `safeText`. */

/// One voting action behind the typed PIN when "Require PIN for payments and keys" wants it
/// (pinpolicy.ts). The seed stays open for the action and is dropped after; a dismissed prompt
/// does nothing.
function voteGuard(fn: () => Promise<unknown>): Promise<void> {
  return withProtected("vote", async () => {
    await fn();
  }).catch((e) => {
    if (!(e instanceof PinCancelled)) throw e;
  });
}

export function Vote() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status | null>(null);
  const [polls, setPolls] = useState<Poll[] | null>(null);
  const [rolls, setRolls] = useState<Roll[]>([]);
  const [failed, setFailed] = useState(false);
  // When the list on screen was last read: a failed refresh keeps it and says how old it is.
  const [loadedAt, setLoadedAt] = useState(0);
  const inFlight = useRef(false);
  const reachable = voteServiceBase() !== null;
  useEffect(() => {
    let live = true;
    const ask = () => void api.status().then((s) => live && setStatus(s)).catch(() => undefined);
    // Nobody reads a hidden page: no request and no render until it is shown again.
    const tick = () => {
      if (!document.hidden) ask();
    };
    ask();
    const timer = window.setInterval(tick, 5_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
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
      setLoadedAt(Date.now());
    } catch {
      // The last list stays on screen through a failed refresh.
      setFailed(true);
    } finally {
      inFlight.current = false;
    }
  }, [reachable]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);
  // Sealed votes the relay holds go to the other counters too, when the user asked for that.
  const address = status?.address ?? "";
  const sealedOpen = (polls ?? []).filter((p) => p.info.sealed && p.tip_daa <= (p.info.reveal_until ?? 0)).map((p) => p.id).join(" ");
  useEffect(() => {
    if (!address || !sealedOpen) return;
    for (const id of sealedOpen.split(" ")) void spreadReveals(address, id).catch(() => undefined);
  }, [address, sealedOpen]);
  // Open a poll by its id (one announced on chain that the list does not show yet), or by a
  // link to it (`pollLink`): pasted here, or opened as `#/vote?poll=<id>`.
  const [openId, setOpenId] = useState("");
  const [openError, setOpenError] = useState("");
  const [opening, setOpening] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const open = async (raw: string) => {
    const id = pollIdFrom(raw);
    if (!id) return;
    setOpening(true);
    setOpenError("");
    try {
      // A listed poll needs no opening; one the list lacks is kept on this device.
      if (!(polls ?? []).some((p) => p.id === id)) await openPoll(id);
      setOpenId("");
      await refresh();
      setFocus(id);
    } catch {
      setOpenError(t("vote.openNotFound"));
    } finally {
      setOpening(false);
    }
  };
  const [params, setParams] = useSearchParams();
  const linked = params.get("poll");
  useEffect(() => {
    if (!linked || !reachable) return;
    const next = new URLSearchParams(params);
    next.delete("poll");
    setParams(next, { replace: true });
    void open(linked);
    // Once per link: `open` and `params` change with every render.
  }, [linked, reachable]);
  // Bring the opened poll into view once its card is on the page.
  useEffect(() => {
    if (!focus) return;
    const el = document.getElementById(`poll-${focus}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    setFocus(null);
  }, [focus, polls]);
  // Polls whose card lists the answers as the buttons to vote with (see Totals' `inVote`).
  const [inVote, setInVote] = useState<Record<string, boolean>>({});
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
  // Other counters this device compares counts with.
  const [counters, setCounters] = useState(voteCounters());
  const [counterUrl, setCounterUrl] = useState("");
  const [counterError, setCounterError] = useState("");
  const [escrow, setEscrow] = useState(countersHoldReveals());
  const addCounter = () => {
    if (!addVoteCounter(counterUrl)) {
      setCounterError(t("vote.serviceBad"));
      return;
    }
    setCounterError("");
    setCounterUrl("");
    setCounters(voteCounters());
  };
  const active = (polls ?? []).filter((p) => !finished(p));
  const past = (polls ?? []).filter((p) => finished(p));
  const focusOpen = focus ?? "";
  const card = (poll: Poll) => {
    const mine = choicesVoted(address, poll.id, poll.info.choices);
    const shows = (on: boolean) => setInVote((prev) => (!!prev[poll.id] === on ? prev : { ...prev, [poll.id]: on }));
    return (
        <section className="control-card vote-poll" key={poll.id} id={`poll-${poll.id}`}>
          <div className="card-title-row">
            <div>
              <h2 dir="auto">{poll.info.title}</h2>
              <p className="vote-state">
                <span className={"vote-state-dot " + (poll.open ? "open" : finished(poll) ? "done" : poll.tip_daa < poll.info.open_daa ? "soon" : "wait")} />
                {stateLine(t, poll)}
              </p>
              {/* The close as a date and time too: "about 9 hours" alone gives nothing to plan by. */}
              {poll.open && !poll.info.never_closes && poll.info.close_daa > poll.tip_daa && (
                <p className="subtle vote-when">{t("vote.closesOn", { date: formatDate(Date.now() + (poll.info.close_daa - poll.tip_daa) * 1000) })}</p>
              )}
              {mine.length > 0 && <span className="vote-mine-chip" dir="auto">{t("vote.youVoted", { choice: mine.join(" + ") })}</span>}
            </div>
          </div>
          {poll.unlisted && (
            <div className="vote-mine">
              <p className="subtle">{t("vote.unlistedNote")}</p>
              <button className="btn ghost" onClick={() => { forgetOpenedPoll(poll.id); void refresh(); }}>{t("vote.openRemove")}</button>
            </div>
          )}
          {!finished(poll) && <SetupNotes poll={poll} />}
          <Proposal poll={poll} />
          <UnpublishedText poll={poll} status={status} onDone={() => void refresh()} />
          <Totals poll={poll} inVote={!!inVote[poll.id] && poll.open && poll.ready && !isWatchOnly()} />
          <OtherCounters poll={poll} />
          {poll.open && poll.ready && !isWatchOnly() && <YourVote poll={poll} status={status} onVoted={() => void refresh()} onShowsChoices={shows} />}
          {poll.open && poll.ready && isWatchOnly() && <p className="subtle vote-mine">{t("vote.watchOnly")}</p>}
          {poll.info.sealed && !poll.open && !isWatchOnly() && poll.tip_daa <= (poll.info.reveal_until ?? 0) && <RevealBox poll={poll} status={status} />}
          {!poll.info.roll && <div className="vote-confirm"><ShareLink id={poll.id} /></div>}
        </section>
    );
  };
  // Not reached is not empty: "There are no polls right now" over a dead connection told people
  // there was nothing to vote on.
  const unreachable = reachable && polls === null && failed;
  const empty = !reachable ? t("vote.torOff") : polls === null ? (failed ? "" : t("vote.loading")) : polls.length === 0 ? t("vote.none") : "";
  return (
    <main className="control-page vote-page">
      <div className="control-heading"><div><span className="eyebrow">{t("vote.eyebrow")}</span><h1>{t("vote.title")}</h1><p>{t("vote.intro")}</p></div></div>
      {empty && <section className="control-card"><p className="subtle">{empty}</p></section>}
      {unreachable && (
        <section className="control-card vote-poll" role="alert">
          <p>{t("vote.loadFailed")}</p>
          <div className="vote-confirm"><button className="btn ghost" onClick={() => void refresh()}>{t("vote.createRetry")}</button></div>
        </section>
      )}
      {/* The list on screen, kept through a failed refresh: said to be old, with its age. */}
      {failed && polls !== null && loadedAt > 0 && (
        <div className="inline-warning vote-stale" role="status">
          {t("vote.stale", { time: about(t, Math.max(60, Math.round((Date.now() - loadedAt) / 1000))) })}{" "}
          <button type="button" className="linkbtn" onClick={() => void refresh()}>{t("vote.createRetry")}</button>
        </div>
      )}
      {active.map((poll) => card(poll))}
      {/* Voter rolls after the open polls: on a phone the rolls used to fill the first screen. */}
      <Rolls rolls={rolls} status={status} />
      {polls !== null && active.length === 0 && past.length > 0 && (
        <section className="control-card vote-nothing-open"><p>{t("vote.noneOpen")}</p></section>
      )}
      {past.length > 0 && (
        <details className="vote-past" open={past.some((p) => p.id === focusOpen)}>
          <summary className="control-card">{t("vote.pastTitle", { count: past.length })}</summary>
          {past.map((poll) => card(poll))}
        </details>
      )}
      {reachable && polls !== null && (
        <section className="control-card vote-poll">
          <details className="vote-more" open={!!openError}>
            <summary>{t("vote.openTitle")}</summary>
            <div className="vote-confirm">
              <input className="mono" value={openId} onChange={(e) => setOpenId(e.target.value)} placeholder={t("vote.openPlaceholder")} autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={200} />
              <button className="btn" disabled={opening || !pollIdFrom(openId)} onClick={() => void open(openId)}>{t("vote.openButton")}</button>
            </div>
          </details>
          {openError && <div className="control-error">{openError}</div>}
        </section>
      )}
      {reachable && polls !== null && <CreatePoll status={status} rolls={rolls} onMade={() => void refresh()} />}
      {/* Who lists and counts the polls, and whom to check that count against: set once by the
          few who care, folded away for everyone else. Open while one is set by hand. */}
      <section className="control-card vote-poll">
        <details className="vote-more" open={!!chosenVoteService() || counters.length > 0}>
        <summary>{t("vote.advancedTitle")}</summary>
        <div className="card-title-row"><div><h2>{t("vote.serviceTitle")}</h2><p>{t("vote.serviceHint")}</p></div></div>
        <p className="subtle mono" dir="ltr">{voteServiceBase() ?? ""}</p>
        <div className="vote-confirm">
          <input className="mono" value={serviceUrl} onChange={(e) => setServiceUrl(e.target.value)} placeholder={URL_HINT} autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={200} />
          <button className="btn" disabled={!serviceUrl.trim() || serviceUrl.trim().replace(/\/+$/, "") === chosenVoteService()} onClick={() => switchService(serviceUrl)}>{t("vote.serviceSave")}</button>
          {chosenVoteService() && <button className="btn ghost" onClick={() => { setServiceUrl(""); switchService(""); }}>{t("vote.serviceReset")}</button>}
        </div>
        {serviceError && <div className="control-error">{serviceError}</div>}
        <div className="vote-mine">
          <strong>{t("vote.countersTitle")}</strong>
          <p className="subtle">{t("vote.countersHint")}</p>
          {counters.map((u) => (
            <div className="vote-confirm" key={u}>
              <span className="subtle mono" dir="ltr">{u}</span>
              <button className="btn ghost" onClick={() => { removeVoteCounter(u); setCounters(voteCounters()); }}>{t("vote.countersRemove")}</button>
            </div>
          ))}
          <div className="vote-confirm">
            <input className="mono" value={counterUrl} onChange={(e) => setCounterUrl(e.target.value)} placeholder={URL_HINT} autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={200} />
            <button className="btn" disabled={!counterUrl.trim()} onClick={addCounter}>{t("vote.countersAdd")}</button>
          </div>
          {counterError && <div className="control-error">{counterError}</div>}
          {counters.length > 0 && (
            <label className="vote-choice">
              <input type="checkbox" checked={escrow} onChange={(e) => { setCountersHoldReveals(e.target.checked); setEscrow(e.target.checked); }} />
              <span>{t("vote.countersEscrow")}</span>
            </label>
          )}
        </div>
        </details>
      </section>
    </main>
  );
}
