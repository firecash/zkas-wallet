import i18n from "../i18n";
import { event as diagEvent } from "../diag/log";

/// The text to show for a thrown value, whatever shape it arrived in.
///
/// The signer and the wasm bridge throw BARE STRINGS, not Errors, so reading
/// `.message` off them yields `undefined` — which is how a failed send, and a
/// mistyped recovery phrase, each managed to render an empty error box: the
/// spinner stopped and nothing said why. Lives here rather than in App.tsx so
/// screens that App itself renders (LockScreen) can use it without an import
/// cycle.
export function failureText(e: unknown): string {
  if (typeof e === "string" && e.trim()) return said(e);
  const msg = (e as { message?: unknown } | null)?.message;
  if (typeof msg === "string" && msg.trim()) return said(msg);
  const str = String(e ?? "").replace(/^Error: /, "");
  return str && str !== "[object Object]" ? said(str) : i18n.t("send.unknownFailure");
}

/// Words a sentence in English has and the other 24 languages' messages do not: an unrecognised
/// message that has them is the service's or the desktop shell's own English.
// "rpc error: code = Unavailable desc = transport is closing" (a node behind a hosted service) had
// none of the first words and was shown bare, English in every language.
const ENGLISH = /\b(the|failed|cannot|can't|could not|couldn't|unable|invalid|not found|timed out|refused|denied|must be|is not|does not|did not|was not|rpc error|unavailable|connection|closing|closed|reset by|aborted|unexpected|unknown|missing|exceeded|no such|already)\b/i;

/// The headline for a raw message: said in the person's language when it is recognised. An
/// unrecognised English message in another language gets a translated headline with the raw
/// words after it as the detail. Whatever is replaced is kept in the diagnostics log.
function said(raw: string): string {
  const known = serverText(raw);
  const lang = i18n.language || "en";
  if (known !== null) {
    if (known !== raw) keep(raw);
    return known;
  }
  if (lang === "en" || lang.startsWith("en-") || !ENGLISH.test(raw)) return raw;
  keep(raw);
  return i18n.t("failure.withDetail", { detail: raw.length > 160 ? raw.slice(0, 157) + "…" : raw });
}

function keep(raw: string) {
  try {
    diagEvent("ui", "failure-shown", { msg: raw.slice(0, 300) }, { lvl: "warn" });
  } catch {
    /* the log is best effort */
  }
}

/// The wallet service answers in English; the messages people actually meet are said here in
/// their language. Only what is recognised is replaced: anything else keeps the service's own
/// words. Code that decides on an error reads the raw message, never this text.
export function serverText(raw: string): string | null {
  const m = raw.toLowerCase();
  // A view-only session asked for a seed outside a protected action (see deviceseed.ts).
  if (raw === "PIN_REQUIRED") return i18n.t("pinPolicy.needPin");
  if (m.includes("cannot reach its node") || m.includes("node unreachable")) return i18n.t("serverError.noNode");
  if (m.includes("still preparing other payments")) return i18n.t("noncustodial.waitingPrevious");
  if (m.includes("being repaired after a reorg") || m.includes("anchor epoch changes")) return i18n.t("serverError.retryShortly");
  if (m.includes("has not established a matured anchor")) return i18n.t("serverError.stillSyncing");
  const sent = /already sent \(transaction ([0-9a-f]{8,64})\)/i.exec(raw);
  if (sent) return i18n.t("serverError.alreadySent", { txid: sent[1].slice(0, 12) });
  const merge = /note merge was prepared but never sent.*?(\d+) min/i.exec(raw);
  if (merge) return i18n.t("serverError.mergeCooldown", { min: merge[1] });
  if (m.includes("insufficient matured funds") || m.includes("must be ~10 min old")) return i18n.t("serverError.notMatured");
  if (m.includes("minimum network fee")) return i18n.t("serverError.belowMinFee");
  if (m.includes("not a shielded orchard address") || m.includes("invalid recipient address")) return i18n.t("serverError.badRecipient");
  // The node's own refusal, as the browser's gateway and the wallet service pass it on.
  if (m.includes("nullifier already claimed")) return i18n.t("serverError.alreadyClaimed");
  // Built against a point in the chain the network no longer takes (the wallet's view was out of
  // date, or it came back from a long sleep). Recoverable by waiting for the wallet to catch up;
  // the generic "refused" below said nothing of that.
  if (m.includes("anchor not final")) return i18n.t("serverError.anchorStale");
  // A ballot or announcement this wallet posts itself pays a fee from a settled coin.
  if (m.includes("no settled coin of this wallet covers")) return i18n.t("serverError.feeNotSettled");
  if (m.includes("rejected transaction") || m.includes("network refused the payment") || m.includes("would not accept this payment")) return i18n.t("serverError.refused");
  // The in-browser wallet's messages: its worker has no translations, so they are said here.
  // A vote, before the payment wording below catches "took too long" and "stopped or switched".
  if (m.includes("vote took too long to prepare")) return i18n.t("serverError.voteSlow");
  if (m.includes("before the vote was finished") || m === "the wallet in this browser was stopped") return i18n.t("serverError.voteStopped");
  if (m.includes("the wallet in this browser is not running") || m.includes("the wallet in this browser did not answer")) return i18n.t("serverError.browserNotAnswering");
  if (m.includes("still starting in this browser")) return i18n.t("serverError.browserStarting");
  if (m.includes("took too long to prepare in this browser")) return i18n.t("serverError.browserSlow");
  if (m.includes("was stopped or switched before the payment was sent")) return i18n.t("serverError.browserStopped");
  if (m.includes("wallet engine is out of date")) return i18n.t("serverError.browserOutdated");
  if (m.includes("not known whether it went out")) return i18n.t("serverError.browserUnknown");
  if (m.includes("there is no wallet in this browser")) return i18n.t("serverError.browserNoWallet");
  if (m.includes("refused to store the setting")) return i18n.t("serverError.browserStorage");
  if (m.includes("needs clearnet access")) return i18n.t("serverError.browserClearnet");
  // A wallet backup file being restored (backup.ts).
  if (m.includes("not a zkas wallet backup")) return i18n.t("serverError.backupNotBackup");
  if (m.includes("written by a newer wallet")) return i18n.t("serverError.backupNewer");
  if (m.includes("wrong passphrase for this backup")) return i18n.t("serverError.backupPassphrase");
  if (m.includes("does not contain a valid seed")) return i18n.t("serverError.backupNoSeed");
  if (m.includes("cannot build a private vote")) return i18n.t("serverError.browserNoWorker");
  for (const [said, text] of VOTE_ERRORS) if (m.includes(said)) return text();
  const desk = desktopText(raw, m);
  if (desk !== null) return desk;
  if (/^vote service answered \d+$/.test(m)) return i18n.t("voteError.serviceDown");
  return null;
}

/// What voting code (vote.ts, the wallet service's and the engine's vote routes) throws, in
/// English for the code that reads it, said here as a sentence in the person's language. Matched
/// on lower-case text; the first match wins.
const VOTE_ERRORS: [string, () => string][] = [
  ["vote-service-unavailable-on-tor", () => i18n.t("vote.torOff")],
  ["vote service answered something that is not a list", () => i18n.t("voteError.serviceDown")],
  ["not a poll id", () => i18n.t("voteError.notPollId")],
  ["the service answered for another poll", () => i18n.t("voteError.serviceOtherPoll")],
  ["the wallet answered for a different poll", () => i18n.t("voteError.walletOtherPoll")],
  ["the wallet answered for a different roll", () => i18n.t("voteError.walletOtherRoll")],
  ["a poll voted from a roll closes", () => i18n.t("voteError.rollNeedsClose")],
  ["the quorum is not an amount of zkas", () => i18n.t("voteError.quorumAmount")],
  ["connection dropped while the poll was being announced", () => i18n.t("voteError.lostAnnounce")],
  ["connection dropped while the text was being published", () => i18n.t("voteError.lostText")],
  ["connection dropped while the ballot was being posted", () => i18n.t("voteError.lostBallot")],
  ["connection dropped while the reveal was being posted", () => i18n.t("voteError.lostReveal")],
  ["connection dropped while the registration was being posted", () => i18n.t("voteError.lostRegistration")],
  ["this poll belongs to another network", () => i18n.t("voteError.otherNetwork")],
  ["the vote was planned for another poll", () => i18n.t("voteError.plannedOther")],
  ["the poll has no such choice", () => i18n.t("voteError.noSuchChoice")],
  ["this wallet holds no coins from the poll's snapshot", () => i18n.t("vote.noCoins")],
  ["your coins changed since you confirmed", () => i18n.t("voteError.coinsChanged")],
  ["the wallet built a different vote", () => i18n.t("voteError.builtOther")],
  ["the wallet service prepared a different vote", () => i18n.t("voteError.preparedOther")],
  ["the sealed ballot came back without its reveal", () => i18n.t("voteError.noReveal")],
  ["the ballot's weight differs from the amount you confirmed", () => i18n.t("voteError.weightDiffers")],
  ["nobody posts ballots for this poll right now", () => i18n.t("vote.noRelay")],
  ["an earlier attempt to post this ballot may still be on its way", () => i18n.t("voteError.earlierOnItsWay")],
  ["prepared a registration for another roll", () => i18n.t("voteError.registrationOther")],
  ["the registration's weight differs from the amount shown", () => i18n.t("voteError.registrationWeight")],
  ["the transfer was built for another roll", () => i18n.t("voteError.transferOther")],
  ["pool records do not lead to the poll's pool root", () => i18n.t("voteError.poolMismatch")],
  ["asked for a larger fee than this wallet signs for a vote", () => i18n.t("voteError.feeTooHigh")],
  ["seed_required", () => i18n.t("voteError.noKey")],
  // A vote this wallet posts itself pays its fee from a settled coin that is not voting.
  // (This browser's engine says "only coins", walletd "only settled coins".)
  ["coins that cover it still have to vote", () => i18n.t("voteError.feeCoinVoting")],
  // The wallet the vote was for is not the one the engine has open (switched, or still loading).
  ["is not the key of the wallet this token addresses", () => i18n.t("voteError.otherWallet")],
  ["no wallet loaded for this token", () => i18n.t("voteError.walletOpening")],
  ["this key is not tracked by the daemon yet", () => i18n.t("voteError.walletOpening")],
  ["has not synced past the poll's snapshot yet", () => i18n.t("voteError.notSyncedPast")],
  ["already preparing a payment or a ballot", () => i18n.t("voteError.busy")],
  ["another payment from this wallet is still being prepared", () => i18n.t("voteError.busy")],
  ["too many ballots are waiting for their signatures", () => i18n.t("voteError.busy")],
];

/// What the desktop shell (src-tauri/src/lib.rs) answers, in English, said in the person's
/// language at this boundary. Matched on lower-case text; the first match wins. "…; restored the
/// previous …" keeps its first half's meaning and says that the old setting is back.
const DESKTOP_ERRORS: [RegExp, string][] = [
  [/could not build a tor client/, "torClient"],
  [/cannot reach the tor wallet service/, "torUnreachable"],
  [/plain http:\/\/ wallet service is only allowed|must be an https:\/\/ address or a \.onion/, "serviceAddress"],
  [/cannot reach the wallet service at/, "serviceUnreachable"],
  [/cannot reach embedded wallet engine|cannot read embedded wallet response|wallet engine readiness check failed/, "engineNoAnswer"],
  [/wallet engine is not running|wallet engine has no listening port|wallet engine stopped during startup|cannot start the wallet engine|embedded walletd stopped|cannot bind |cannot read the wallet engine's address/, "engineDown"],
  [/no wallet on this device yet/, "noWallet"],
  [/^wrong passphrase$/, "wrongPassphrase"],
  [/passphrase must be at least 8 characters/, "passphraseShort"],
  [/refusing to open a path outside your home folder/, "outsideHome"],
  [/backup file is too large/, "backupTooLarge"],
  [/select a \.json zkas wallet backup/, "pickJson"],
  [/cannot write backup|cannot create backup folder|cannot create a unique backup filename/, "backupWrite"],
  [/cannot create wallet folder/, "walletFolder"],
  [/^cannot (open|read) /, "fileRead"],
  [/node address must be host:port/, "nodeAddress"],
  [/is still syncing\. the wallet remains on its previous source/, "nodeSyncing"],
  [/could not move the wallet to the public node/, "movePublicFailed"],
  [/bridge installed on this computer .* stopped accepting/, "bridgeTooOld"],
  [/dual mining is not available on/, "bridgeMissing"],
  [/before the 15 october 2026 network upgrade|predates the 15 october 2026 network upgrade/, "nodeTooOld"],
  [/has fetched shielded history to genesis but has not finished verifying/, "historyNotVerified"],
  [/serves shielded history from daa|holds shielded history only from daa/, "historyShort"],
  [/another node is already using/, "nodeBusy"],
  [/node binary not found/, "nodeMissing"],
  [/node did not finish syncing in time/, "nodeNotSynced"],
  [/cannot connect to node rpc|node rpc at .* (timed out|did not answer|did not become ready)|node rpc status timed out|getblockdaginfo failed|getsyncstatus failed|cannot read the zkas node's chain state|node never became ready/, "nodeUnreachable"],
  [/the managed zkas mining node is not running/, "miningNodeDown"],
  [/chain files address must start with/, "chainFilesAddress"],
  [/internet wallet access requires an https url/, "needHttps"],
  [/choose a stratum port from 1024 to 65535|wallet service port must be from 1024 to 65535/, "portRange"],
  [/port \d+ is already in use/, "portBusy"],
  [/stop mining before updating the stratum bridge/, "stopMiningFirst"],
  [/switch the wallet to public node before/, "publicFirst"],
  [/starting share difficulty must be between/, "difficultyRange"],
  [/cpu miner threads must be between/, "threadsRange"],
  [/payout address must start with|payout address: /, "payoutAddress"],
  [/no saved payout address/, "noPayout"],
  [/stop the managed node before changing its network access/, "stopNodeFirst"],
  [/could not update start-on-boot/, "startOnBoot"],
  [/cannot reach explorer|explorer returned (an error|invalid json)/, "explorerDown"],
  [/price feed/, "priceDown"],
  [/^(mode must be remote|invalid zkas node preset|node preset must be|wallet api (method|path) is not allowed|invalid wallet token|invalid explorer path|explorer path is not allowed|wallet access must be|zkas mining node mode must be|kaspa node mode must be|invalid [a-z ]+$|[a-z ]+ must be host:port$)/, "refused"],
];

function desktopText(raw: string, m: string): string | null {
  const restored = /^(.*); restored the (previous|local) [a-z ]+$/s.exec(raw);
  if (restored) {
    const first = serverText(restored[1]) ?? restored[1];
    return `${first} ${i18n.t("desktopError.restored")}`;
  }
  for (const [re, key] of DESKTOP_ERRORS) {
    if (!re.test(m)) continue;
    // The screens' own names for the choices a message points to.
    return i18n.t(`desktopError.${key}`, { existing: i18n.t("mining.existingNode"), mine: i18n.t("mainNav.mine"), public: i18n.t("nodeRunner.sourcePublic") });
  }
  return null;
}
