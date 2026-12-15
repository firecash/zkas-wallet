import { useTranslation, Trans } from "react-i18next";
import { elapsedSince } from "./lib/elapsed";
import { recordSyncSample, syncRate, fmtCount, fmtDuration, fmtRate, SETTLE_MARGIN } from "./lib/syncrate";
import { markInteractive, observePollFailure, observeStatus, useScreenLog } from "./diag";
import i18n, { currentLanguage, formatAmount, formatDate, formatNumber, formatPercent, languageName } from "./i18n";
import { LanguagePicker, LanguageButton } from "./LanguagePicker";
import { TopNotice, useAppNotices } from "./TopNotice";
import { relativeDay } from "./historyGroups";
import { HistoryList, type HistoryFormat } from "./HistoryList";
import { useDeferredValue } from "react";
import { ProvePayment } from "./PaymentProof";
import { useCallback, useEffect, useRef, useState, lazy, Suspense, useMemo, memo, useSyncExternalStore, type ReactNode } from "react";
import { screenPortal } from "./lib/screenPortal";
import { dotQrDataUrl } from "./lib/dotqr";
import { abortInFlight, api, takePrefetchedStatus, recentDaaScore, chainTx, warmChainLink, findReachableDaemon, getBase, getToken, getWalletdBearer, setBase, setToken, setWalletdBearer, normalizeDaemonInput, walletdTransportError, isOnionAddress, isNative, localEngine, loadStatusCache, saveStatusCache, type ChainHistory, type ChainHistoryRow, type Status } from "./api";
import { attachTapHaptics, errorFeedback, hapticsOn, setHapticsOn, successFeedback } from "./haptics";
import { unlockAudio } from "./sounds";
import { announceArriving, announceSent, announceSettled } from "./paymoment";
import { SoundSetting } from "./SoundSetting";
import { animationsOn, FxLayer, setAnimationsOn, showFx } from "./fx";
import { AddressText } from "./components/AddressText";
import { ResultMark, SendWait } from "./components/SendParts";
import { checkAddress, useAddressChecksum } from "./lib/addresscheck";
import { motionAllowed } from "./lib/motion";
import { Sheet, WORKSPACE_HOST_ID } from "./components/Sheet";
import { SkeletonRows } from "./components/Skeleton";
import { ensureNotificationPermission, notifyOs, useToast } from "./toast";
import {
  loadTxs,
  recordSend,
  reconcile,
  bumpConfTry,
  pendingTotal,
  applyChainStatus,
  markReturned,
  saveSnapshot,
  loadSnapshot,
  type LocalTx,
} from "./localtx";
import { ensureSigner, fvkHex, generateMnemonicWallet, accountSeedHex, isValidMnemonic, signLocal, verifyLocal, type Network } from "./signer";
import { ReservedCoinsError, reservations } from "./reserve";
import { noteStatusSeen, answerSamePayment, paymentIntent, retryStanding, consolidateNonCustodial, FragmentedWalletError, sendNonCustodial, prepareAhead, prepareAheadUsable, PartialSendError, SubmitUnknownError, MAX_CONSOLIDATION_ROUNDS, MAX_NOTES_PER_TX, MIN_NOTES_PER_MERGE, type PreparedAhead, type SendPart, type SendStage, type SendProgress } from "./noncustodial";
import { scanFraction, signerCanSign, walletCanSpend, walletStatus, formatDuration, daemonNoteIsProblem, isSlowNodeNote, isNodeLinkNote, arrivingRowKeys } from "./status";
import { useZkasPrice, fmtFiat, fiatValue, withApprox, type ZkasPrice } from "./price";
import { arrivalAmount, ownActivityExplainsRise, quietUntil } from "./arrivals";
import { RETURN_CHECK_EVERY_MS, requestSaysReturned, sentPhase, settlingEtaSecs, settlingFc, wantsReturnCheck } from "./sendstate";
import { feeReserveSompi } from "./fees";
import { useMaintenance, mergeInFlight, exclusiveMerge } from "./useMaintenance";
import { isMaintenanceEnabled, setMaintenanceEnabled } from "./maintenance";
import { estimateDuration, recordDuration, remainingLabel } from "./timing";
import { forgetReceipts, loadBaseline, recordArrival, saveBaseline } from "./receipts";
import { byNewest, isConsolidationRow, usableTime, withDeviceDetails } from "./history";
import { foldVoteRows, shortFee, voteOf } from "./voteActivity";
import { VoteDetail, voteRowText, type VoteRow } from "./VoteActivityView";
import { tickedConfirmations } from "./confirmations";
import { looksLikeAddress, networkOf, parsePaymentUri, pasteText, shortAddr, trimTrailingZeros, typedAmount, parseAmountText, decimalMarkFor, searchNeedle, amountForField, addressNetwork, walletNetworkName, recipientOk, balanceDecimals } from "./lib/utils";
import { acknowledgeSendJob, attachSentRecorder, beginSendJob, clearSendMarker, deliverSent, endSendJob, freshSendMarker, sendInProgress, updateSendJob, useSendJob, type SendJob, type SendMarker } from "./lib/sendjob";
import { readLocal, removeLocal, writeLocal } from "./lib/safestore";
import { safariMayEraseStorage } from "./lib/iosweb";
import { WALLET_DOWNLOAD } from "./lib/sitelinks";
import { takeReveal, useDecrypt } from "./lib/reveal";
import { birthdayAheadOfTip, birthdayFromDate } from "./lib/birthday";
import { skipPollWhileFailing } from "./lib/pollbackoff";
import { MEMO_MAX_BYTES, clampUtf8Bytes, safeText } from "./lib/safetext";
import { SEED_REQUIRED, getDeviceSeed, setDeviceSeed, resolveDeviceSeed, deviceCanSign, isSecretShaped, isPhraseSecret, keyForWallet, bindResolvedKey, findOrphanedSeed, birthdayOfToken, addressBirthday, knownBirthday, rememberBirthday, walletBirthday, networkOfAddress, secretOwnsAddress, phraseAccountFor, markBackupPending, backupPending, clearBackupPending, persistSeedFor, rollbackSeedFor, healKeySlots, type HealReport } from "./lib/deviceseed";
import { KeylessHelp, KEYS_CHANGED, announceKeysChanged } from "./KeylessHelp";
import { searchPhoneForLostKeys, phoneSearchAvailable } from "./lib/keyrecovery";
import { noteHeal, noteSearch } from "./lib/keycheck";
import { keepUnprovenStrays } from "./lib/strayrescue";
import { watchConfirmations } from "./lib/fastconfirm";
import { masterMnemonic, setMasterMnemonic, clearMasterMnemonic, setAccountOf, clearAccountOf, nextFreeAccount, releaseAccount, reserveAccount, accountOf, adoptExistingPhrase, hasMaster } from "./accounts";

const WalletTools = lazy(() => import("./pages/WalletTools").then((m) => ({ default: m.WalletTools })));
import { exportFile, exportMessage } from "./exportfile";
import {
  backupWallet,
  initDesktop,
  isDesktop,
  forgetWallet,
  listBackups,
  lockVault,
  openPath,
  readBackupFile,
  setNodeSource,
  setDesktopRemoteBase,
  vaultStatus,
  writeBackupFile,
  type DesktopConfig,
} from "./desktop";
import { makeBackup, readBackup } from "./backup";
import { listWallets as listAllWallets, normBase } from "./wallets";
import { AccentPicker, ThemePicker } from "./components/ThemePicker";
import { currentTheme } from "./theme";
import { failureText } from "./lib/failure";
import { NothingToLock, hasSealedMnemonic, hasSealedSeed, onSeedsOpened, seedsHeld, sessionView, viewOnlySession } from "./applock";
import { PinCancelled, pinPolicyOn, pinWillBeAsked, protect, recordAllowanceSpend, type Lease, type ProtectedAction } from "./pinpolicy";
import { loadSendDraft, saveSendDraft, clearSendDraft } from "./lib/senddraft";
import { wipeWalletState } from "./walletstate";
import {
  activeToken,
  addWallet,
  ensureRegistered,
  listWallets,
  renameWallet,
  switchWallet,
  unregisterWallet,
  type WalletRef,
} from "./wallets";
import {
  addContact,
  findContact,
  loadContacts,
  removeContact,
  displayName,
  sortedContacts,
  updateContact,
  type Contact,
} from "./contacts";
import { disableLock, enableLock, forgetWalletLock, forgetMnemonicLock, isLockEnabled, lock, lockKind, LockThrottled, sealNewSeed, unlock, unlockedDeviceSeed, lockAfterSetting, setLockAfterSetting } from "./applock";
import { LockWaitNotice, useLockWait } from "./LockWait";
import { TypedLockGate, typedGateRequired } from "./TypedLockGate";
import { PinPaymentsSetting } from "./PinPaymentsSetting";
import { DisplayCurrencySetting } from "./DisplayCurrencySetting";
import { useConcealWhenAway, useSecureScreen } from "./screenprivacy";
import { SecretTextarea } from "./components/SecretTextarea";
import { disableBiometricUnlock, enableBiometricUnlock, isBiometricAvailable, isBiometricConfigured } from "./biometric";
import { bgSyncAvailable, bgSyncDisable, bgSyncEnable, bgSyncEnabled, bgSyncReconfigure, bgShouldPromptForBackground, bgRequestBackground, bgSuppressPrompt, takeBackgroundPromptPending } from "./bgsync";
import { startPrewarm, stopPrewarm } from "./prewarm";
import { getTxLabel, setTxLabel } from "./txlabels";
import { takePaymentLink } from "./paymentlinks";
import { HOSTED_WALLETD_URL } from "./lib/relay";
import { LOG_PARTS, collapseTransportNoise, partEnabled, setPartEnabled, type LogPart } from "./diag/parts";
import { stillOnScreenFor, walletScreenShown } from "./lifecycle";
import { embeddedFastSync, embeddedAvailable, embeddedChosen, setEmbeddedChosen, ensureEmbedded, stopEmbedded, engineLogs, setEngineDebugLogs, embeddedDebugChosen, setEmbeddedDebug, engineBusy, setEngineBusy, engineKeepAlive } from "./embedded";
import { adoptScanReceipt, haveScanReceipt } from "./scanreceipt";
import { rotatePublicNode } from "./embedded";
import { FastSyncSettings, fastSyncSummary } from "./FastSyncSettings";
import { browserMayResumeSynced, browserModeChosen, browserPrepareAhead, browserSend, setBrowserModeChosen, stopBrowserEngine } from "./webengine";
import { isWatchOnly, clearWatchKey, isViewKey, watchKey } from "./lib/watchonly";
import { showAccessTokenField, setShowAccessTokenField } from "./lib/accesstoken";
import { adoptViewKey } from "./lib/watchadopt";
import { APP_BUILT, APP_VERSION, platformName, versionLine, versionTag } from "./version";
import { desktopServices } from "./desktop-services";
import { ServiceLogsDialog } from "./components/ServiceLogsDialog";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, Copy, Info, Lock, MessageCircle, Palette, ScanLine, Search, Server, Settings, SlidersHorizontal, TriangleAlert, UserRound, WalletCards, X } from "lucide-react";
import { useHideBalances, toggleBalancesHidden, balancesHidden, MASK } from "./hidebal";
import { useBackClose } from "./lib/backclose";
// Chat is opt-in and most wallets never turn it on, yet its screens were ~32 KB
// of the main chunk for everyone. The unread counter already imports the
// transport dynamically; the screens now follow. Suspense has no fallback on
// purpose — both render inside an overlay that is itself appearing.
const ChatConsent = lazy(() => import("./Chat").then((m) => ({ default: m.ChatConsent })));
const ChatScreen = lazy(() => import("./Chat").then((m) => ({ default: m.ChatScreen })));
import { chatEnabled, followedRooms, lastSeen, myChatPubkey, seenDmWraps, setChatEnabled } from "./lib/chatprefs";
import { runMode, runModeSwitching, switchRunMode, type Where } from "./runmode";
import { MovingSheet, WhereItRuns, placeLabel } from "./WhereItRuns";
import { ReceiveAddresses } from "./ReceiveAddresses";
import {
  adoptFromHistory,
  bindUntied,
  freshAddress,
  issuedAddresses,
  markUsed,
  refillPool,
  sameAddressEveryTime,
  isOwnAddress,
  setLabel,
  setSameAddressEveryTime,
  takeFromPool,
  type IssuedAddress,
} from "./lib/receiveaddrs";
import { displayCurrency } from "./displaycurrency";
import type { TFunction } from "i18next";

// navigator.clipboard is absent or throws in some native WebViews; fall back to a
// hidden textarea so "copy" never dies with an unhandled rejection on a phone.
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/// looksLikeAddress and parsePaymentUri — ONE implementation, in ./lib/utils.
///
/// This file carried its own byte-identical copies, and because it defined them locally it
/// never imported the originals: every screen ran the copies, and no test touched them.
/// That is the arrangement that already bit this codebase once — the note on
/// resolveDeviceSeed below records copies drifting until the app ran the stale, destructive
/// one. These two decide where money goes, so they get the same treatment: imported, not
/// duplicated.


/// Build the payment URI a payee hands out: address plus whatever they want
/// filled in for the payer. Everything after the address is a request, not a
/// commitment — the payer's wallet shows it and they can change it.
/// Read the clipboard for a paste button (mobile keyboards make long addresses
/// painful to type).
///
/// Programmatic READ is far less available than write: Firefox exposes
/// `readText` only to extensions, Safari gates it behind a permission prompt tied
/// to a user gesture, some WebViews refuse it outright, and on a non-secure origin
/// `navigator.clipboard` is not defined at all. There is no fallback the way
/// `copyText` has one — `execCommand("paste")` is blocked everywhere on purpose,
/// because a page that could silently read your clipboard would be a menace.
///
/// This used to return "" on every one of those, so the button did NOTHING: no
/// text, no error, no clue. Reported as "paste doesn't work on some platforms",
/// which is exactly right and exactly invisible. Now the caller can tell "the
/// clipboard was empty" from "this browser won't let me" and say so.
/// Imported, NOT reimplemented. This file carried its own copy of `pasteText`, and the
/// Paste button called that copy — so fixing the one in `lib/utils.ts` to use the native
/// clipboard plugin changed nothing at all on Android, where the web clipboard READ api
/// does not exist. Two implementations of one behaviour means fixing one of them is a
/// coin flip; there is now one.

/// Keep a money field to something that can actually be a number: digits, one
/// decimal point, at most 8 places (a sompi is 1e-8 ZKAS — more digits are not
/// representable and silently round). Stripping only non-[0-9.] let "1.2.3"
/// through, which parses as NaN and left the user staring at a disabled button
/// with no explanation.


// "12.34500000" or "12.345" -> 12.345 (number); NaN if not a clean amount.
function parseAmount(s: string): number {
  if (!/^\d*\.?\d*$/.test(s.trim()) || s.trim() === "" || s.trim() === ".") return NaN;
  return parseFloat(s);
}

const EXPLORER = "https://explorer.zkas.info";
type Tab = "receive" | "send" | "history" | "signatures" | "tools" | "settings";

const TAB_NAMES: readonly string[] = ["receive", "send", "history", "signatures", "tools", "settings"];

function asTab(value: string | null | undefined): Tab | null {
  return value && TAB_NAMES.includes(value) ? value as Tab : null;
}

/// Seeds the initial tab when App is rendered without route props. Live route
/// changes never come from here — they arrive as props (see WalletRoute), and
/// AppShell keeps the router in step with any direct location.hash write.
function walletTabFromHash(): Tab | null {
  if (typeof location === "undefined") return null;
  const query = location.hash.split("?", 2)[1];
  return asTab(query ? new URLSearchParams(query).get("tab") : null);
}

export type AppRouteProps = {
  /// Tab the URL is asking for: "settings" on the /settings route, or the
  /// ?tab= quick action on "/".
  routeTab?: string | null;
  /// True for /settings — a real location that stays in the URL, unlike a
  /// one-shot ?tab= parameter which is consumed once applied.
  routeSticky?: boolean;
  /// Returns to "/" through the router. Must be used instead of replaceState:
  /// the router cannot see a raw history write and would strand the nav.
  onClearRoute?: () => void;
  /// The Settings page the URL names (`/settings?p=security`), null for the Settings list.
  routePage?: string | null;
};
/// Does a media query match right now — and keep matching as the window changes?
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mql = matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/// Tabs that became Settings pages, and where their old links go.
const SETTINGS_TAB_PAGE: Partial<Record<Tab, string>> = {
  settings: "#/settings",
  tools: "#/settings?p=tools",
  signatures: "#/settings?p=sign",
};

/// Do two status snapshots differ in anything the UI renders?
///
/// Deliberately field-by-field rather than a deep compare: the daemon's answer
/// carries liveness fields (`updated_unix`, and scan counters that tick even when
/// the view is identical) which change every second and mean nothing on screen.
/// Comparing those would defeat the purpose.
export function sameStatus(a: Status, b: Status): boolean {
  return (
    a.has_wallet === b.has_wallet &&
    a.address === b.address &&
    a.synced === b.synced &&
    a.warming === b.warming &&
    // Spend-index build progress: the one busy state that now HAS a number, so
    // it must repaint as the number moves.
    a.warming_pct === b.warming_pct &&
    a.warming_eta_secs === b.warming_eta_secs &&
    // The spend gate and the "still opening" flag: Send/Notes and the balance hero
    // key on these directly, and the daemon can flip either without any balance,
    // note or warming field moving — dropped here, the buttons stayed disabled and
    // the hero read "Finishing up" until something unrelated changed.
    a.spend_ready === b.spend_ready &&
    a.loading === b.loading &&
    a.node_connected === b.node_connected &&
    a.balance_fc === b.balance_fc &&
    a.spendable_fc === b.spendable_fc &&
    a.maturing_fc === b.maturing_fc &&
    a.pending_in_fc === b.pending_in_fc &&
    a.pending_out_fc === b.pending_out_fc &&
    a.pending_change_fc === b.pending_change_fc &&
    a.note_count === b.note_count &&
    a.error === b.error &&
    // Warnings/badges: a lower-bound balance (pruned node) or watch-only state
    // must appear and clear reactively, not on the next unrelated change.
    a.missing_history === b.missing_history &&
    a.history_from_daa === b.history_from_daa &&
    a.watch_only === b.watch_only &&
    // Anonymous sends. Omitting it meant the daemon could confirm the setting had
    // been turned ON and `sameStatus` would still judge the status unchanged, so
    // `setStatus` kept the previous object, nothing re-rendered, and the Settings
    // row went on reading "Off" until a full reload. That is an irreversible
    // privacy choice being reported backwards — the user believes their payments
    // still carry a recoverable copy when they no longer do. Same shape as
    // `sameTxs` omitting `confTries` and freezing "Sending…" forever.
    a.private_sends === b.private_sends &&
    // Scan progress only matters while it is being shown as progress.
    (a.synced ? true : a.scanned_blocks === b.scanned_blocks && a.chain_len === b.chain_len && a.blocks_behind === b.blocks_behind)
  );
}

/// Same idea for the on-device send list: identity, confirmations and pending
/// state are what the History rows show.
function sameTxs(a: LocalTx[], b: LocalTx[]): boolean {
  if (a.length !== b.length) return false;
  // `confTries` belongs here too. It is what `confBadge` reads to decide a send
  // was never seen on chain, and leaving it out froze the badge: the counter kept
  // rising in storage while the React copy stayed put, so a send the chain never
  // acknowledged displayed "Sending…" for the rest of the session. It only moves
  // on a genuinely unanswered lookup, so including it costs nothing at rest.
  return a.every(
    (x, i) => x.txid === b[i].txid && x.confs === b[i].confs && x.pending === b[i].pending && x.confTries === b[i].confTries && x.returned === b[i].returned,
  );
}

/// Animate a balance from its previous value to the new one.
///
/// A balance that snaps is a balance you can miss. Counting it up draws the eye to
/// exactly the thing the user opened the wallet for, and makes an arriving payment
/// feel like it lands rather than like a re-render. Short and eased-out, so it
/// reads as motion rather than as a delay: the true figure is on screen in 600ms.
///
/// The FIRST value is never animated — the wallet opening should show your balance,
/// not count up to it from zero — and anything under a tenth of a coin snaps, so
/// dust and rounding do not jitter the hero all day.
function useCountUp(value: number): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      from.current = value;
      setShown(value);
      return;
    }
    const start = from.current;
    const delta = value - start;
    if (Math.abs(delta) < 0.1 || prefersReducedMotion()) {
      from.current = value;
      setShown(value);
      return;
    }
    const t0 = performance.now();
    const DUR = 600;
    let raf = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / DUR);
      // easeOutCubic: fast to begin, settling gently onto the real number.
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(start + delta * eased);
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return shown;
}

/// The balance figure: the whole part and up to three decimals at full size, any further
/// decimals small and muted, so a long fraction never shrinks the number as a whole. The
/// character count sizes the figure down only when it would not fit its column.
function BalanceFigure({ text: real, dp, revealKey = 0 }: { text: string; dp: number; revealKey?: number }) {
  // The decrypt reveal (lib/reveal): digits settle left to right; the layout holds still.
  const text = useDecrypt(real, revealKey, animationsOn());
  const extra = Math.max(0, dp - 3);
  const big = extra ? text.slice(0, -extra) : text;
  return (
    <span className="amt-num" style={{ ["--amt-ch" as string]: big.length + (extra ? 2 : 0) }}>
      {big}
      {extra > 0 && <span className="amt-rest">{text.slice(-extra)}</span>}
    </span>
  );
}

function prefersReducedMotion(): boolean {
  return !motionAllowed();
}

/// How many recent device-recorded sends one poll will look up confirmations for.
/// A payment split across many transactions produces a row each, and the poll runs
/// once a second — this keeps that bounded without starving a normal wallet.
const CONF_LOOKUP_LIMIT = 12;
/// Give up asking the chain about a row after this many unanswered lookups
/// (~2 min of polling) unless it is still `pending`. The chain answers about a
/// real transaction within a few seconds of it being mined; a hundred empty
/// answers means this txid will never resolve (dropped send, record from a
/// previous chain), and retrying it forever starves rows that can.
const CONF_MAX_TRIES = 120;
/// A temporary explorer/API outage must not permanently freeze a real recent send
/// at `0-conf` after CONF_MAX_TRIES. Keep retrying recent rows; the cap remains for
/// old/dead records so they cannot starve current payments.
const CONF_RECENT_RETRY_MS = 60 * 60 * 1000;
/// A wallet this close to the tip announces money arriving from `pending_in` even before it
/// reads as synced: the preview covers the blocks above its cursor (walletd never ingests the
/// newest ~200 until they settle, so a few hundred behind is the normal running state).
const ARRIVING_NEAR_TIP_BLOCKS = 1_000;
/// Status poll cadence while the page is hidden. Under the daemon's 90 s
/// active-sync window, so a backgrounded wallet keeps syncing; far above the
/// 1 s foreground cadence, so a background tab is no longer a request per second.
const HIDDEN_POLL_MS = 30_000;
/// How long the on-device engine's node must stay unreachable before the automatic assignment
/// moves to another public node. A node that blips should not cost an engine restart, and a
/// restart discards warm page state.
///
/// It was six polls, about six seconds. A just-started engine reports no node until it has
/// connected, which took five seconds on a phone on 7 Dec, and walletd's own reconnect after a
/// missed health probe takes three 10-second probes. So a move to the phone restarted the engine
/// on the backup node five seconds after starting it, every time, and the backup was the slow
/// one. A minute is past both, and still short next to a node that is really gone.
const NODE_DOWN_ROTATE_MS = 60_000;
/// How long the daemon must report no node before the wallet says it cannot reach the network.
const NODE_DOWN_HOLD_MS = 20_000;

function nextConfirmationPoll(tx: LocalTx, confirmations: number | null): number {
  const age = Date.now() - tx.ts;
  if (confirmations != null && confirmations > 0) {
    if (age < 2 * 60_000) return 5_000;
    if (age < 10 * 60_000) return 15_000;
    return 60_000;
  }
  if (age < 30_000) return 1_000;
  if (age < 2 * 60_000) return 2_000;
  if (age < 10 * 60_000) return 5_000;
  return 30_000;
}

/// Which device-recorded sends History must still show as its own 0-conf rows.
///
/// A device row is suppressed ONLY when the chain reports the same transaction as
/// a SEND. Matching on txid alone was wrong: our own payment also produces change
/// coming back, and a wallet that has not yet attributed the spend records that as
/// a `received` row under the same txid. The device row was then dropped in favour
/// of a chain row that says "+ received" — the send appeared to vanish, and the
/// same payment showed up under the Received filter.
///
/// Exported for the tests: this merge is where the History tab has broken twice.
export function visibleDeviceRows(txs: LocalTx[], chainRows: { txid: string; kind: string }[]): LocalTx[] {
  const sentOnChain = new Set(chainRows.filter((r) => r.kind === "sent").map((r) => r.txid));
  return txs.filter((t) => !sentOnChain.has(t.txid));
}

/// Confirmation badge for a device-recorded send. Lookups stop ~1h after
/// broadcast (CONF_RECENT_RETRY_MS): a live count frozen mid-life would read
/// "7 confs" months later, so it settles to "confirmed". A txid the chain never
/// answered for after CONF_MAX_TRIES is not "0-conf" — it was never seen, and
/// saying otherwise claims a dead send is still live.
function confBadge(t: LocalTx): string {
  // Interpolated between polls rather than taken raw. The count grows ~1 block/s but is
  // only sampled every few seconds, so shown raw it sat still and then leapt — 4, then
  // 12 — which reads as the wallet being asleep. See `confirmations.ts` for why the
  // local tick runs slow and never counts down.
  // Only interpolate when we know WHEN the count was learned. Rows recorded before
  // `confAt` existed would otherwise be dated from their broadcast time, and a row that
  // stopped being polled would quietly accrue the full local allowance on top of a
  // stale count. Without that timestamp the raw number is the only honest one.
  const confs = (t.confAt ? tickedConfirmations({ serverConfs: t.confs ?? null, serverAt: t.confAt }) : t.confs) ?? 0;
  if (confs >= 1) {
    return Date.now() - t.ts > CONF_RECENT_RETRY_MS ? i18n.t("appShell.confConfirmed") : i18n.t("appShell.confs", { count: confs });
  }
  if (t.confs == null && (t.confTries ?? 0) >= CONF_MAX_TRIES) return i18n.t("appShell.confNotSeen");
  // "0-conf" is exchange jargon. What the user needs to know is that the payment has
  // left and is waiting to be included in a block.
  return i18n.t("appShell.confSending");
}

/// History renders windowed: a miner wallet accrues thousands of chain rows and
/// a multi-thousand-button list makes the tab unusable (and the phone hot).
const HISTORY_PAGE = 50;
/// What "show all" actually asks for.
///
/// It used to ask for NOTHING, and `/api/wallet/history` reads
/// `query.limit.unwrap_or(500).clamp(1, 5_000)` — so omitting the limit did not mean "all",
/// it meant 500, a tenth of what the daemon was willing to serve. A wallet with more than
/// 500 rows showed 500 of them, the button disappeared because `showAll` was now set, and
/// nothing on screen said the rest existed.
///
/// 5000 is the daemon's own ceiling, so this asks for the most it can give. Past that, the
/// view is honestly labelled as truncated (see `history.truncated`) rather than pretending:
/// the daemon also supports `offset`, which this client does not use yet, so real paging is
/// the fix if anyone needs beyond 5000 rows.
const HISTORY_MAX = 5_000;

/// Last snapshot written, so an unchanged balance does not rewrite localStorage
/// once a second for the lifetime of the app.
let lastSnapshotKey = "";
function snapshotDirty(s: Status): boolean {
  const key = `${s.balance_fc}|${s.spendable_fc}|${s.maturing_fc}|${s.note_count}`;
  if (key === lastSnapshotKey) return false;
  lastSnapshotKey = key;
  return true;
}

/// How many consecutive "no wallet" answers to ride out before believing them.
/// ~10s at the 1s poll: long enough to cover a daemon restart, short enough that
/// a real removal takes effect while the user is still looking at the screen.
const MISSING_TOLERANCE = 10;

/// ...except against an engine running on THIS device, where ~10s is far too short.
///
/// A local engine answers `has_wallet:false` while it is still opening the wallet
/// file — the comment below on `has_wallet` says so itself: "after a daemon
/// restart every wallet is unloaded at once for minutes". On a phone that window
/// routinely outlasts ten polls, so reopening the app armed the auto-repair
/// against a wallet that was never lost, only still loading.
///
/// `/watch` defends itself well — same key plus an existing checkpoint RESUMES —
/// so this is usually survivable. It is not survivable when there is no
/// checkpoint yet: the engine writes one every 60s, so an app closed during its
/// first minute of syncing has none, and the repair re-registers it into a scan
/// from birthday. That is the "I closed it and it started from zero" report.
///
/// Time-based, not poll-based: the poll throttles itself when the tab is hidden,
/// which is exactly when a phone is doing this.
const LOCAL_ENGINE_MISSING_GRACE_MS = 150_000;

/// Scroll the active tab pane to sit just under the sticky tab bar, so whatever
/// the user is here to do (type an address, read tx details) is immediately in
/// view — never the header/balance they'd have to scroll past.
///
/// **Mobile only.** On a phone the pane genuinely starts below the fold, so this
/// saves a scroll. On a desktop window the whole card is already visible, so the
/// same call just yanks the page under the user for no reason — the view jumping
/// on every tab click. Gated on viewport rather than build target so a narrow
/// desktop window (and the mobile PWA, which is not `isNative()`) still benefits.
const MOBILE_SCROLL_MAX_WIDTH = 720;

// `force` scrolls on every width, not just mobile: the post-send jump to History
// must land on the "Sent" banner at the top of the pane even on a wide desktop
// window, which the mobile-only gate would otherwise leave scrolled to wherever
// the tall Send form left it (reported live: send lands at the bottom of History).
function scrollToPane(force = false) {
  if (typeof window === "undefined") return;
  if (!force && window.innerWidth > MOBILE_SCROLL_MAX_WIDTH) return;
  requestAnimationFrame(() => {
    document.querySelector(".pane")?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  });
}

/// A tab pane that stays mounted but stops re-rendering while it is hidden.
///
/// Keeping panes mounted is what makes a tab switch instant (no mount, no refetch, no
/// skeleton), but it would otherwise make every hidden pane re-render on each status
/// change — during a sync that is once per block, for Settings and Tools nobody is
/// looking at. The comparator freezes a hidden subtree: while `visible` is false and
/// stays false, React skips the update entirely; the moment it flips, the pane renders
/// with current data.
const Pane = memo(
  function Pane({ visible, children }: { visible: boolean; children: React.ReactNode }) {
    return <div hidden={!visible}>{children}</div>;
  },
  (prev, next) => !prev.visible && !next.visible,
);

export default function App({ routeTab = null, routeSticky = false, onClearRoute, routePage = null }: AppRouteProps = {}) {
  const { t } = useTranslation();
  // Boot from the cached last-known status: the whole UI (balance, address, QR)
  // renders in the first frame instead of trickling in as network calls land —
  // the 1s poll then corrects anything stale within a second.
  const [status, setStatus] = useState<Status | null>(() => bootStatus());
  const [showConsolidate, setShowConsolidate] = useState(false);
  // Chat is a separate surface, not a tab: it opens full-screen over the wallet
  // and is only reachable once the user has accepted what it costs them.
  const [showChat, setShowChat] = useState(false);
  const [showChatConsent, setShowChatConsent] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);
  // Unread badge. Counted with one short-lived connection on open, not a
  // persistent background socket: holding the radio open and telling the relay
  // whenever the wallet is running, for a number, is a bad trade. The chat
  // client is imported lazily so a wallet with chat off never loads it.
  //
  // Counted across every room the user follows AND their private messages: it
  // used to count the one room that happened to be open last, so a message in
  // your own language's room or a private message never showed up here.
  //
  // Recounted rather than assumed. It ran once per mount, so after reading
  // everything the badge kept its old number until the whole app remounted —
  // "1 new" for a message already read. `chatUnreadTick` is bumped on closing
  // chat and on coming back to the tab, and the count is REDONE, not zeroed:
  // zeroing is a guess, and it is wrong whenever something arrived while chat
  // was open in another room.
  const [chatUnreadTick, setChatUnreadTick] = useState(0);
  useEffect(() => {
    if (!chatEnabled()) return;
    let alive = true;
    const rooms = followedRooms(i18n.language);
    void import("./chatclient")
      .then((m) => m.countUnread({ rooms, since: lastSeen, mine: myChatPubkey(), seenWraps: seenDmWraps() }))
      .then((n) => { if (alive) setChatUnread(n.rooms + n.dms); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [chatUnreadTick]);

  // Coming back to a backgrounded wallet is exactly when the number is stale.
  useEffect(() => {
    if (!chatEnabled()) return;
    const onVisible = () => { if (!document.hidden) setChatUnreadTick((n) => n + 1); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  // Settings opens chat (or its consent sheet) through this event: the overlay lives here.
  // Settings > Wallets > Chat off closes it and drops the unread count (nothing connects).
  useEffect(() => {
    const open = () => (chatEnabled() ? setShowChat(true) : setShowChatConsent(true));
    const off = () => {
      setShowChat(false);
      setShowChatConsent(false);
      setChatUnread(0);
    };
    window.addEventListener("zkas:open-chat", open);
    window.addEventListener("zkas:chat-off", off);
    return () => {
      window.removeEventListener("zkas:open-chat", open);
      window.removeEventListener("zkas:chat-off", off);
    };
  }, []);
  const [reachable, setReachable] = useState<boolean | null>(() => (loadStatusCache() ? true : null));
  const [reachError, setReachError] = useState<string | null>(null);
  // Polls have been failing for a while but not long enough to flip the screen. The
  // balance on display is then the last one the daemon confirmed, and saying nothing
  // showed it as if it were live — measured at ~2 minutes on the hosted path, where a
  // timeout needs twelve failures at 10s each before anything changes.
  const [pollStalled, setPollStalled] = useState(false);
  // Whether the LAST failure was the daemon refusing the token rather than the daemon
  // being out of reach. The two need different words: see Setup's heading.
  const [reachAuth, setReachAuth] = useState(false);
  // Opens on History, not Receive. "Receive" is now a button, and landing inside it
  // meant every launch started with a QR code nobody asked for; what a person wants on
  // opening a wallet is to see that their money is there and what happened to it.
  // A link to a tab that became a Settings page (`/?tab=tools`, `/?tab=signatures`, `/?tab=settings`)
  // opens that page: the wallet's tab row is gone (A2 C4).
  const initialTab = (routeSticky ? null : asTab(routeTab)) ?? walletTabFromHash();
  const [tab, setTab] = useState<Tab>(() => (initialTab === "send" || initialTab === "receive" ? initialTab : "history"));
  useEffect(() => {
    if (initialTab && SETTINGS_TAB_PAGE[initialTab] !== undefined) window.location.replace(SETTINGS_TAB_PAGE[initialTab]);
    // Once, at mount: later links arrive through `routeTab` below.
  }, []);
  // This device holds a viewing key and no seed. It cannot sign a spend at all —
  // the UI simply must not offer what would fail, and must not imply the balance
  // is spendable from here.
  const viewOnly = isWatchOnly();
  // Switching tabs aligns the new pane under the tab bar so its form/content is
  // instantly usable — e.g. tapping Send lands you on the address field, not on
  // the balance hero with the form below the fold. Skipped on first render so
  // opening the wallet still starts at the top with the balance visible.
  const firstTab = useRef(true);
  // Every wallet tab is a screen in the diagnostic log: tap → commit → paint, per tab.
  useScreenLog(`wallet.${tab}`);
  // A ?tab= quick action is consumed once applied, so Back cannot reopen it.
  //
  // /settings deliberately does NOT touch `tab`: it is its own screen, and the
  // two used to fight. Arriving on the route re-ran the tab->route effect with
  // the tab the user was still on, which cleared the route right back to "/" and
  // landed them on History — tapping Settings bounced straight to the wallet.
  useEffect(() => {
    if (routeSticky) return;
    const routed = asTab(routeTab);
    if (!routed) return;
    if (SETTINGS_TAB_PAGE[routed] !== undefined) {
      window.location.replace(SETTINGS_TAB_PAGE[routed]);
      return;
    }
    setTab(routed);
    onClearRoute?.();
    // onClearRoute is intentionally not a dependency: a caller passing an inline
    // arrow would re-create it every render and loop this effect forever.
  }, [routeTab, routeSticky]);
  useEffect(() => {
    if (firstTab.current) {
      firstTab.current = false;
      return;
    }
    // The "just sent" banner/highlight lives only for the History visit right
    // after the send — navigating away retires it.
    if (tab !== "history") setJustSent(null);
    // Every activity starts at the top. Switching tabs used to inherit the
    // previous pane's scroll offset — tap Settings while deep in History and land
    // mid-page. Reset the window instead of scrolling the pane into view.
    // ...but not for the tabs that open a full-screen sheet over everything.
    // Receive and Send render into a portal that covers the page, so scrolling
    // the page underneath changes nothing a user can see — while still forcing
    // the layout and paint of everything below. Profiled on the production build
    // at 6x CPU, `scrollTo` was 190ms of a 622ms Receive tap: the single largest
    // item, spent entirely on hidden content. The scroll still runs when the
    // sheet CLOSES, which is the case it was written for.
    if (tab !== "receive" && tab !== "send") {
      try { window.scrollTo({ top: 0, behavior: "auto" }); } catch { /* SSR */ }
    }
  }, [tab]);
  // A freshly created seed, held at the top level so the 4-second status poll
  // (which flips has_wallet true) can never unmount the backup screen mid-copy.
  /// The backup card, which must survive leaving the screen.
  ///
  /// This was state alone, so tapping "Explore" — the nav bar is live and sits
  /// 40px under the card — or reloading destroyed it for good, with the phrase
  /// never revealed and nothing recording that it had been skipped. Seeded from
  /// durable storage so the card comes back until the quiz is actually finished.
  // `registration`: a wallet created in this page is shown its phrase while its registration is
  // still in flight (see Onboard's create); opening it waits for that. Absent after a reload.
  const [freshSeed, setFreshSeed] = useState<{ seed: string; address: string; registration?: Promise<string> } | null>(() => {
    const token = readLocal("wallet_token") || "default";
    const address = backupPending(token);
    // Only where the phrase is owed at create (Safari tab on iPhone). Elsewhere a pending backup
    // is the home notice and the Receive gate, not a screen forced on every start (A2 3.3).
    if (!address || !backupAtCreate()) return null;
    // The PHRASE, not the key derived from it. `create()` stores
    // `accountSeedHex(mnemonic, 0)` under the token and keeps the mnemonic
    // separately, so reading `getDeviceSeed()` here handed SeedBackup 64 hex
    // characters: it rendered the legacy single screen, skipped the
    // write-it-down quiz entirely, and the user copied down an account key.
    // That key restores this one wallet and nothing else — every account added
    // later is unrecoverable from it, and the quiz that catches a mis-copied
    // word never ran. Reproduced by creating a wallet and tapping Explore (the
    // nav bar sits 40px under the card) before finishing the backup.
    const account = accountOf(token);
    const master = masterMnemonic();
    const seed = account !== null && master ? master : getDeviceSeed();
    return seed ? { seed, address } : null;
  });
  // ...and confirm that choice against the address, asynchronously, the way
  // `walletBackupSecret` does. An account label can be stale; only deriving the
  // address proves the phrase backs up THIS wallet.
  useEffect(() => {
    if (!freshSeed) return;
    let alive = true;
    void walletBackupSecret(freshSeed.address)
      .then((correct) => {
        if (alive && correct && correct !== freshSeed.seed) {
          setFreshSeed({ seed: correct, address: freshSeed.address, registration: freshSeed.registration });
        }
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [freshSeed?.address]);
  // The daemon lost this wallet's registration AND this device holds no key to
  // auto-repair with: show a recovery screen, never a bare "create a new wallet"
  // over someone's existing wallet.
  const [walletLost, setWalletLost] = useState(false);
  /// "Back up your recovery phrase", opened from the home notice, Receive or Settings: the phrase
  /// (behind the PIN when the policy asks for it) and the two-word check.
  const [backupFlow, setBackupFlow] = useState<{ seed: string; address: string } | null>(null);
  /// With an app lock set, the words are shown only after the typed PIN (rc34 audit P1-2): a
  /// fingerprint opens the app, it does not show the keys ("fingerprint opens, PIN pays").
  const [backupGate, setBackupGate] = useState<string | null>(null);
  const openBackup = useCallback((address: string) => {
    void guardedRun("backup", async () => {
      const seed = await walletBackupSecret(address);
      setBackupFlow({ seed, address });
    }).catch(() => undefined);
  }, []);
  useEffect(() => {
    const open = () => {
      const address = backupPending(readLocal("wallet_token") || "default") ?? loadStatusCache()?.address ?? undefined;
      if (!address) return;
      if (typedGateRequired()) {
        setBackupGate(address);
        return;
      }
      openBackup(address);
    };
    window.addEventListener("zkas:backup-now", open);
    return () => window.removeEventListener("zkas:backup-now", open);
  }, []);
  const recoveryNeeded = useRef(false);
  // On-device send history; drives the optimistic (0-conf) balance and History tab.
  const [txs, setTxs] = useState<LocalTx[]>(() => loadTxs());
  /// Set once the on-device signer has been asked to initialise; see the poll below.
  const signerWarmed = useRef(false);
  /// Address whose receive QR has already been encoded and cached.
  const warmedQrFor = useRef<string | null>(null);
  // Which wallet token `/api/wallet/warm` has been asked for this session (see refresh).
  const warmArmedFor = useRef<string | null>(null);
  // Consecutive polls answering "no wallet"; see the guard in `refresh`.
  const missingPolls = useRef(0);
  /// When the daemon first said "no wallet" in this run, for the time-based grace.
  const missingSince = useRef<number | null>(null);
  // Auto-repair state: when the daemon has genuinely forgotten this token's
  // wallet (server-side GC, a wiped wallet dir, a fresh hosted instance) but
  // this device holds the seed, we re-register the viewing key ourselves
  // instead of dumping the user into onboarding. Capped attempts so a real
  // removal (which wipes the device seed — so it never reaches this path) and
  // a permanently-refusing daemon both still end at onboarding.
  const repairAttempts = useRef(0);
  const lastRepairAt = useRef(0);
  const repairNeeded = useRef(false);
  /// Set once a repair attempt has looked everywhere and found no key. Retrying
  /// and holding the wallet on screen after that is 20 seconds of false hope
  /// before the same answer.
  const noKeyHere = useRef(false);
  // A status poll can overlap the previous one while a cold wallet is loading.
  // Keep one repair operation in flight; otherwise several polls can all call
  // `/watch` and start duplicate reloads for the same wallet.
  const repairInFlight = useRef(false);
  // The address whose birthday copies were reconciled this session (see refresh).
  const birthdayBackfilledFor = useRef("");
  // Consecutive FAILED status calls. One network blip must not flip the app to
  // the "can't reach the wallet service" screen — that unmounts the whole wallet
  // (a half-filled Send form included) and oscillates on a flaky connection.
  const failedPolls = useRef(0);
  /// When the current run of failed polls began (set on its first failure).
  const firstFailAt = useRef(0);
  /// When the last poll ran inside the failing-service backoff (see skipPollWhileFailing).
  const lastFailingPoll = useRef(0);
  /// Consecutive polls the on-device engine's node has been unreachable. Sustained, not
  /// instantaneous: a node blips, and restarting the engine on every blip costs more
  /// than the blip does.
  /** Since when the on-device engine has reported no node (0 while it has one). */
  const nodeLostSince = useRef(0);
  // Guards a single in-flight self-heal restart of the on-device engine, so a
  // failure streak triggers at most one restart at a time (not one per second).
  const engineHealing = useRef(false);
  /// Last balance seen while the wallet was FULLY synced, so an arrival is a real
  /// arrival and not the scan still finding notes. null until the first final reading.
  // Seeded from storage, NOT null. A baseline that resets on every launch cannot
  // notice anything that happened between launches — which is precisely when the
  // Android worker is doing its job and notifying about incoming payments.
  const lastFinalBalance = useRef<number | null>(loadBaseline());
  /// True until the first final reading of this session, so an arrival found by
  /// comparing against the STORED baseline can be told apart from one watched live.
  const firstFinalRead = useRef(true);
  // The instant "money arriving" ping: the 0-conf incoming figure last seen, per wallet. That the
  // same payment turning final ~10 min later does not ping again is paymoment.ts's job.
  const lastPendingIn = useRef<{ token: string; value: number } | null>(null);
  const toast = useToast();
  // "Remove wallet" could not delete the wallet on its service: said once, after its reload.
  useEffect(() => {
    const reason = readLocal(REMOVE_NOTICE_KEY);
    if (!reason) return;
    removeLocal(REMOVE_NOTICE_KEY);
    toast.show("bad", t("switchWallet.serviceDeleteFailed", { reason }));
  }, [toast, t]);
  const refreshInFlight = useRef(false);
  const confirmationNextAt = useRef(new Map<string, number>());
  /// Return checks (see pollConfirmations): when each payment may next be asked about, and the
  /// payments whose last answer already said "came back".
  const returnCheckAt = useRef(new Map<string, number>());
  const returnSeen = useRef(new Set<string>());
  const confirmationInFlight = useRef(new Set<string>());

  const pollConfirmations = useCallback(async (list: LocalTx[]) => {
    const now = Date.now();
    const eligible = list
      .filter(
        (tx) =>
          tx.pending ||
          now - tx.ts < CONF_RECENT_RETRY_MS ||
          (tx.confs == null && (tx.confTries ?? 0) < CONF_MAX_TRIES) ||
          // Still worth asking whether it came back (walletd reclaims after about an hour).
          wantsReturnCheck(tx, now),
      )
      .filter(
        (tx) =>
          !confirmationInFlight.current.has(tx.txid) &&
          (confirmationNextAt.current.get(tx.txid) ?? 0) <= now,
      )
      .slice(0, CONF_LOOKUP_LIMIT);
    if (!eligible.length) return;

    for (const tx of eligible) {
      confirmationInFlight.current.add(tx.txid);
      // Reserve before awaiting: another status tick cannot launch the same fetch.
      confirmationNextAt.current.set(tx.txid, now + nextConfirmationPoll(tx, tx.confs ?? null));
    }
    const answers = await Promise.all(eligible.map(async (tx) => [tx, await chainTx(tx.txid)] as const));
    let updated = loadTxs();
    for (const [tx, answer] of answers) {
      confirmationInFlight.current.delete(tx.txid);
      confirmationNextAt.current.set(tx.txid, Date.now() + nextConfirmationPoll(tx, answer?.confirmations ?? null));
      updated = answer?.confirmations != null ? applyChainStatus(tx.txid, answer.confirmations) : bumpConfTry(tx.txid);
    }
    // A payment the chain still has not answered for, minutes after it was sent: ask the service
    // whether it gave the coins back (the network never took it). Said only after two answers a
    // minute apart agree, so a scan that has just moved past it cannot be read as a return.
    const unseen = new Set(answers.filter(([, a]) => a?.confirmations == null).map(([tx]) => tx.txid));
    const back = new Set<string>();
    await Promise.all(
      updated
        .filter((tx) => unseen.has(tx.txid) && wantsReturnCheck(tx) && !(returnCheckAt.current.get(tx.txid)! > Date.now()))
        .map(async (tx) => {
          returnCheckAt.current.set(tx.txid, Date.now() + RETURN_CHECK_EVERY_MS);
          const said = await api.requestStatus(tx.rid!).catch(() => null);
          if (!requestSaysReturned(said, tx.txid)) {
            returnSeen.current.delete(tx.txid);
            return;
          }
          if (returnSeen.current.has(tx.txid)) back.add(tx.txid);
          else returnSeen.current.add(tx.txid);
        }),
    );
    if (back.size) {
      updated = markReturned(back);
      const amount = updated.filter((tx) => back.has(tx.txid)).reduce((n, tx) => n + tx.amountFc, 0);
      errorFeedback();
      toast.show("bad", i18n.t("send.returnedTitle"), i18n.t("send.returnedBody", { amount: balancesHidden() ? MASK : formatAmount(amount) }));
    }
    setTxs((previous) => (sameTxs(previous, updated) ? previous : updated));
  }, [toast]);

  // Hysteresis timers: the 1s poll can flip `synced` and `warming` for a beat
  // (a block lands, the background warm re-runs) and rendering every flip made the
  // hero text flap "synced" ↔ "syncing" ↔ "speeding up" — unsettling to watch.
  // A state change is only shown once it has held for a few seconds; brief dips
  // keep displaying the previous steady state.
  const unsyncedSince = useRef<number | null>(null);
  /// First poll in the current run of "the daemon's node link is down", so a blip does
  /// not replace the wallet with an alarm. See where it is read.
  const nodeDownSince = useRef<number | null>(null);
  const warmingSince = useRef<number | null>(null);
  /// When the last poll ran while the page was hidden (see HIDDEN_POLL_MS).
  const lastHiddenPoll = useRef(0);

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) return;
    // A hidden tab (screen off, task-switched, another browser tab) has nobody
    // looking at it, yet the 1 Hz poll kept going — a status request per second
    // per background tab through the hosted proxy, plus explorer lookups for recent
    // sends. Slow to one poll per HIDDEN_POLL_MS instead of stopping outright: the
    // daemon keeps a wallet in its active sync set for 90 s after the last status
    // call, so this keeps the wallet warm and the next open instant. The resume
    // handler polls immediately on foreground.
    const hidden = typeof document !== "undefined" && document.hidden;
    if (hidden) {
      // elapsedSince: a backward clock makes this negative, which is less than the interval,
      // so the throttle would return early every time and the hidden-tab poll would stop
      // altogether until the skew passed.
      if (elapsedSince(lastHiddenPoll.current) < HIDDEN_POLL_MS) return;
      lastHiddenPoll.current = Date.now();
    }
    // Stop hammering a service that has been failing for minutes. See skipPollWhileFailing:
    // the threshold sits past the longest `flipAt`, so no user-visible timing changes.
    if (skipPollWhileFailing(failedPolls.current, lastFailingPoll.current)) return;
    lastFailingPoll.current = Date.now();
    refreshInFlight.current = true;
    // WHICH wallet this poll is about. Captured before the request, because the
    // active token can change while it is in flight — `recreatePhraseAccounts`
    // mints and activates a token per account with no reload between them, and
    // the desktop shell can hand back a new token at any moment. Everything
    // below used to read `wallet_token` AFTER the await and attribute this
    // response to whatever was active by then.
    // getToken(), not a bare read: on a first visit there is no token until the request itself
    // mints one, so a bare read captured null, the check below saw the token "change", and the
    // first answer was thrown away — the welcome screen waited a whole extra poll (1-1.4 s
    // measured, 5 Dec). Minting it here is what the request would have done a moment later.
    const pollToken = getToken();
    try {
      // The first poll adopts the status main.tsx started at boot (see prefetchStatus).
      const s = await (takePrefetchedStatus() ?? api.status());
      // The wallet changed under us: this answer describes the previous one.
      // Applying it wrote another wallet's address into the registry row of the
      // new one — "Your wallets" then listed a wallet beside an address that was
      // not its own — and briefly showed that wallet's balance too.
      if (readLocal("wallet_token") !== pollToken) return;
      // Record the reading for the sync-rate view (Settings -> diagnostics). Done HERE, on the
      // accepted answer for the current token, so a status that belonged to a previous wallet
      // never lands in the history — and before the smoothing below, because the rate wants
      // the daemon's raw numbers, not the held ones.
      // Not while the wallet is still LOADING: its scanned_blocks is then a placeholder 0, and
      // the jump from 0 to the birthday once it loads read as ~86,000 blocks/s on the first
      // real on-device run (Android, fresh wallet, 2026-10-22).
      if (s.has_wallet && !s.loading) recordSyncSample(s.scanned_blocks, Math.max(s.daa_score, s.chain_len), getBase());
      // The diagnostic log's sync story (state changes, progress, stalls, time to synced),
      // from the same accepted, raw reading.
      observeStatus(s);
      // The send path reads this instead of asking /api/status again before its /prepare.
      noteStatusSeen(s);
      markInteractive(s.has_wallet ? "wallet_status" : "no_wallet_status");
      // Never let a transient poll un-render the wallet. While the daemon is reloading a
      // wallet (or a status call races a sync pass) it can answer has_wallet:false /
      // address:null for a beat. Rendering that verbatim unmounted the whole tab block —
      // the address and QR blinked out and the layout jumped on every such poll. Once we
      // have seen a wallet, keep showing it and just take the fresh numbers.
      setStatus((prev) => {
        const now = Date.now();
        // synced: hold a displayed "synced" through dips shorter than 6s.
        if (s.synced) unsyncedSince.current = null;
        else if (unsyncedSince.current == null) unsyncedSince.current = now;
        // The hold smooths one-poll dips, but it must NOT paper over a wallet the daemon
        // has closed and is re-opening: there the balance is unknown, and holding
        // `synced` true over an unknown balance is what let "0 ZKAS · your balance is up
        // to date" reach the screen.
        const syncedStable = s.synced || (!s.loading && !!prev?.synced && now - (unsyncedSince.current ?? now) < 6000);
        // warming: only show the warm-up notice once it has held for 8s — the
        // steady-state background catch-up flips it on for a moment after every
        // new block, and that must not flash the notice.
        if (!s.warming) warmingSince.current = null;
        else if (warmingSince.current == null) warmingSince.current = now;
        const warmingStable = !!s.warming && now - (warmingSince.current ?? now) >= 8000;
        // node_connected: the SAME treatment, and for the same reason.
        //
        // `walletStatus` returns a whole "Can't reach the network" phase the instant this
        // reads false, so one poll landing while the daemon's RPC link to its node blips
        // — a node restart, an overloaded node, a reconnect — replaced the wallet with an
        // alarm. The daemon is answering; the balance and the address are known;
        // receiving is unaffected. The only thing genuinely unavailable in that state is
        // broadcasting a new payment, which is not what "can't reach the network" says.
        //
        // Held for NODE_DOWN_HOLD_MS, so a real outage still surfaces and a blip does not.
        // Reported as the wallet flipping to an error on a daemon that was fine. It was 6 s, the
        // same as `synced`; a phone engine that has just started (every move to the phone, every
        // node change) reports no node until it connects, 5 s on 7 Dec and longer on a slow
        // link, and walletd's own reconnect takes a few seconds more. Each of those put "Not
        // updating. Your coins are safe." up for a moment.
        if (s.node_connected !== false) nodeDownSince.current = null;
        else if (nodeDownSince.current == null) nodeDownSince.current = now;
        const nodeDownStable = s.node_connected === false && elapsedSince(nodeDownSince.current ?? now, now) >= NODE_DOWN_HOLD_MS;
        const stable = {
          ...s,
          synced: syncedStable,
          warming: warmingStable,
          // Undefined rather than true while unconfirmed: `walletStatus` only acts on an
          // explicit false, and claiming a connection we have not confirmed would be the
          // opposite error.
          node_connected: s.node_connected === false && !nodeDownStable ? undefined : s.node_connected,
          // The engine's note for that same missing link waits with it (see isNodeLinkNote).
          error: s.node_connected === false && !nodeDownStable && isNodeLinkNote(s.error) ? null : s.error,
        };
        // Hold a known wallet through a TRANSIENT "no wallet" answer (the daemon
        // reloading, or a status racing a sync pass) — but only transiently. This
        // guard used to be unconditional, so a wallet the user had deliberately
        // removed was resurrected on every poll and the app looked like it had
        // ignored them. After MISSING_TOLERANCE consecutive denials we believe it.
        //
        // Existence is answered by `has_wallet` ALONE. It used to require an address as
        // well, which conflated "this wallet is gone" with "this wallet is not open yet":
        // the daemon can only name a wallet it has loaded, and after a daemon restart
        // every wallet is unloaded at once for minutes. Users were shown the recovery
        // screen — asked to retype a 64-character seed — for wallets that were merely
        // still opening. A daemon that says it HAS the wallet has not forgotten it.
        if (s.has_wallet) {
          missingPolls.current = 0;
          missingSince.current = null;
          repairAttempts.current = 0;
          noKeyHere.current = false;
        } else {
          missingPolls.current += 1;
          if (missingSince.current == null) missingSince.current = now;
        }
        // An engine on this device gets a much longer, TIME-based grace: it is
        // opening the wallet, not missing it. See LOCAL_ENGINE_MISSING_GRACE_MS.
        // "An engine WE started on this device", not "the base looks local": a
        // self-hosted walletd on localhost is a separate server whose restart is
        // a hosted restart, and `localEngine()` is additionally true under jsdom,
        // where the origin is localhost. The grace is for the embedded engine
        // whose startup we are waiting on.
        const ownEngine = embeddedChosen() || (isDesktop() && localEngine());
        const stillOpeningLocally =
          // elapsedSince: a backward clock makes this negative, so a wallet the daemon has
          // genuinely stopped serving would read as "still opening locally" indefinitely and
          // the real problem would never surface.
          ownEngine && missingSince.current != null && elapsedSince(missingSince.current, now) < LOCAL_ENGINE_MISSING_GRACE_MS;
        const transient = missingPolls.current <= MISSING_TOLERANCE || stillOpeningLocally;
        const denied = !!prev?.has_wallet && !s.has_wallet;
        // Out of grace with a wallet on record: if this device holds the seed,
        // the daemon has LOST the registration — re-register the viewing key
        // (fired just below the setStatus, never inside it) and hold the wallet
        // UI while the repair is in flight. The server is disposable; the
        // device is the wallet.
        // Out of grace with a wallet on record: the daemon has LOST the
        // registration. Arm a SILENT repair — the direct device seed, or the
        // orphan scan (the key can sit under a stale token; see
        // findOrphanedSeed). The user must never see a recovery prompt for a
        // key this device already holds.
        const registeredAddress = listWallets().find((w) => w.token === activeToken())?.address ?? null;
        // Evidence THIS TOKEN has ever had a wallet, from token-scoped storage only.
        //
        // `prev` is the previous poll's status. Every path that changes wallet reloads
        // the page, so today it always belongs to the active token — but nothing
        // enforces that, and if a future switch ever skips the reload, `prev` becomes a
        // previous WALLET's address. That address then feeds `missingKnownWallet` below,
        // which forces `has_wallet: true` and displays it: a brand-new wallet showing
        // the old one's address, and a repair that re-registers the old seed under the
        // new token. Reported as "I create a new wallet and see the old one copied".
        //
        // So the DECISION uses only per-token evidence. `prev` is still allowed to fill
        // the address in for display continuity below, but it can no longer be the
        // reason we believe a wallet exists.
        const tokenScopedAddress = loadStatusCache()?.address ?? registeredAddress;
        const cachedAddress = tokenScopedAddress;
        const hasLocalKey = !!(getDeviceSeed() || cachedAddress || hasSealedSeed());
        // A cold boot can answer `has_wallet:false` before the first successful
        // status, so `denied` is false even though the cached wallet is known.
        // Treat that as the same recoverable server-side registration loss once
        // the normal transient grace has elapsed.
        const missingKnownWallet = !s.has_wallet && !!cachedAddress;
        if ((denied || missingKnownWallet) && !transient && repairAttempts.current < 3 && hasLocalKey && !repairInFlight.current)
          repairNeeded.current = true;
        const holdForRepair =
          (denied || missingKnownWallet) &&
          hasLocalKey &&
          !noKeyHere.current &&
          // elapsedSince for the same reason: negative means "repaired moments ago", which
          // would hold the wallet in the repair state permanently.
          (repairInFlight.current || (repairAttempts.current > 0 && elapsedSince(lastRepairAt.current, now) < 20_000));
        // The hold is ending and no repair can run (this device holds no key for
        // the wallet under ANY token): do NOT drop to "create a new wallet" —
        // surface the recovery screen instead. A user watching their wallet
        // vanish into onboarding panic-creates over the existing one.
        if ((denied || missingKnownWallet) && !transient && !holdForRepair && !(repairAttempts.current < 3 && hasLocalKey))
          recoveryNeeded.current = true;
        const next =
          (denied || missingKnownWallet) && (transient || holdForRepair)
            ? { ...stable, has_wallet: true, address: s.address ?? prev?.address ?? cachedAddress }
            : stable;
        // Return the PREVIOUS object when nothing meaningful moved, so React
        // bails out instead of re-rendering.
        //
        // This poll runs every second and used to hand back a fresh object every
        // time, re-rendering the entire tree 60×/minute for a wallet that had not
        // changed. On Android that dismisses the native paste bubble before the
        // user can tap it (reported: "I can't paste my seed, the Paste button
        // disappears") and interrupts momentum scrolling. `updated_unix` and other
        // liveness fields tick constantly and are deliberately not compared —
        // only what is actually displayed.
        return prev && sameStatus(prev, next) ? prev : next;
      });
      // Fire the armed auto-repair OUTSIDE the state updater (updaters must be
      // pure): re-register this wallet's viewing key from the device seed, with
      // the remembered birthday so the rescan starts at the wallet's birth, not
      // genesis. The poll's own hold keeps the wallet UI up meanwhile.
      // Fire the armed repair OUTSIDE the state updater (updaters must be
      // pure). Silent order: the active token's seed, then an orphan scan by
      // the last-known address (stale-token misfiles) — the user is only ever
      // asked for a seed when this device genuinely holds none.
      if (repairNeeded.current) {
        repairNeeded.current = false;
        repairAttempts.current += 1;
        lastRepairAt.current = Date.now();
        repairInFlight.current = true;
        void (async () => {
          try {
            const addr = loadStatusCache()?.address;
            // A view-only session ("Require PIN for payments and keys") re-registers from the
            // viewing key it holds; the seed is sealed and is not needed for that.
            const view = viewOnlySession() ? sessionView() : null;
            let seed = view ? "" : getDeviceSeed();
            if (!seed && addr && !view) seed = await findOrphanedSeed(addr);
            // knownBirthday, not the token's copy alone: this path fires on every
            // switch to a service that has not seen this token (desktop → public
            // service/Tor, phone → on-phone engine), and the token copy is exactly
            // what a paired/restored/orphaned wallet lacks. Sending 0 here is what
            // re-registered fully synced wallets at genesis.
            if (seed || view) {
              await api.watch(view ? view.fvk : await fvkHex(seed), knownBirthday(addr));
              // Registered here, but this daemon has never scanned for it. If we kept a
              // receipt from the service we just left, hand it over now: the finished
              // scan travels as kilobytes instead of being redone from the birthday.
              // Best effort — an older daemon simply does not know the endpoint.
              await adoptScanReceipt(addr);
            } else {
              // No key here and none orphaned under another token. Retrying cannot
              // change that — localStorage does not refill itself — so two more
              // rounds would only hold a wallet on screen for another 40 seconds
              // before admitting the same thing. Give up now and say so.
              repairAttempts.current = 3;
              noKeyHere.current = true;
            }
          } catch {
            /* a later poll re-arms while attempts remain */
          } finally {
            repairInFlight.current = false;
          }
        })();
      }
      // The wallet is back on the daemon (repair succeeded or never lost) — any
      // recovery screen must go. And the inverse: the updater flagged that the
      // hold expired with no repair possible → show recovery, not onboarding.
      if (s.has_wallet && s.address) setWalletLost(false);
      if (recoveryNeeded.current) {
        recoveryNeeded.current = false;
        setWalletLost(true);
      }
      saveStatusCache(s);
      if (s.has_wallet && s.address && !s.synced && haveScanReceipt(s.address)) void adoptScanReceipt(s.address);
      // On-device engine: leave a node that is not answering.
      //
      // The public node assignment is sticky, which is what keeps warm page state warm
      // across engine restarts — but it also means an install that landed on an
      // unreachable node would sit there forever. So count sustained failures and move
      // on. Only ever for an AUTOMATIC assignment: a node somebody typed on purpose is
      // theirs, and its failure is worth reporting rather than silently routing around.
      // `rotatePublicNode` answers null when no backup is configured, which is a valid
      // setup — it just cannot be failed away from, and reporting that beats pretending.
      if (embeddedChosen() && !s.node_connected) {
        if (!nodeLostSince.current) nodeLostSince.current = Date.now();
        if (elapsedSince(nodeLostSince.current) >= NODE_DOWN_ROTATE_MS) {
          nodeLostSince.current = 0;
          const next = rotatePublicNode();
          if (next) {
            void (async () => {
              try {
                const url = await ensureEmbedded(next, undefined, false);
                setBase(url);
                void bgSyncReconfigure();
              } catch {
                /* the next poll re-arms; nothing here is worth failing the UI over */
              }
            })();
          }
        }
      } else if (s.node_connected) {
        nodeLostSince.current = 0;
      }
      // Once per wallet per session: make the birthday travel with the wallet.
      // Wallets from before the per-address copy existed have it only under their
      // token; paired/restored ones may have it only under another token, under
      // the address, or in the daemon's own status. Whatever is known, write it to
      // both places, so the next re-registration anywhere starts at the real birth.
      if (s.has_wallet && s.address && birthdayBackfilledFor.current !== s.address) {
        birthdayBackfilledFor.current = s.address;
        const known = knownBirthday(s.address);
        if (known > 0 && (walletBirthday() !== known || addressBirthday(s.address) !== known)) rememberBirthday(known, s.address);
      }
      failedPolls.current = 0;
      setPollStalled(false);
      setReachError(null);
      setReachable(true);
      // Warm the on-device signer the moment a wallet is present, not when Send is
      // pressed.
      //
      // The signer is a ~0.5MB wasm module in its own lazily-fetched chunk — kept out of
      // the main bundle so first paint is fast, which is right. But it was initialised on
      // FIRST USE, so the very first payment paid to fetch, base64-decode and instantiate
      // it before any signing could start. That cost is invisible in the daemon's log
      // (which showed the same payment taking ~4s server-side) and lands squarely inside
      // the spinner the user is watching.
      //
      // Opening a wallet is a strong signal that a payment may follow, and the seconds
      // spent reading a balance or typing an address are free. `ensureSigner` is
      // idempotent and cached, so this only ever moves the work earlier — never repeats
      // it. Failure is ignored on purpose: the send path awaits the same promise and will
      // surface a real problem there, in context.
      if (s.has_wallet && !signerWarmed.current) {
        signerWarmed.current = true;
        void ensureSigner().catch(() => {});
      }
      // Same reasoning for the receive QR. It was encoded on the TAP, and the
      // address never changes, so the first Receive of a wallet's life paid for
      // a 440px encode before it could paint: measured at ~363ms of a ~500ms
      // open on a 6x-throttled phone, the single largest cost on that path.
      // Doing it here moves the work to a moment nobody is waiting on, and the
      // sheet's own cache read then hits on the very first open.
      if (s.address && warmedQrFor.current !== s.address) {
        warmedQrFor.current = s.address;
        const addr = s.address;
        void (async () => {
          try {
            if (readLocal("qr_" + addr)) return;
            cacheQr(addr, dotQrDataUrl(addr, { size: 440, margin: 2 }));
          } catch {
            /* best-effort: Receive still encodes on demand */
          }
        })();
      }
      // Notification permission is NOT requested here. It used to be, from this poll, once a
      // wallet existed: a prompt with no tap behind it, which Safari ignores or blocks outright
      // and every browser counts against the site. Now only from the user's own tap on
      // Settings -> "Payment alerts" (NotificationSetting). Alerts still fire wherever
      // permission was granted (`notifyOs`).
      // Have a LOCAL engine build the wallet's spend index now, in the background,
      // rather than on the first payment. The engine only ever armed that build at the
      // end of a caught-up sync pass and behind a memory floor sized for the hosted
      // service, so on a laptop the first Send paid the whole one-time fold — an hour
      // on one core, with the UI giving up at five minutes. The endpoint is idempotent
      // and applies the engine's own gates; its progress arrives as `warming_pct`.
      // Once per wallet per session; only once the scan is caught up, since a build
      // under a moving stream cannot install. Not for the hosted service, whose
      // shared tree already serves witnesses (see `localEngine`). Older engines 404;
      // ignored.
      if (s.has_wallet && s.synced && localEngine() && warmArmedFor.current !== getToken()) {
        warmArmedFor.current = getToken();
        void api.warm().catch(() => {});
      }
      // Announce money ARRIVING. The wallet knew — the number changed — but it never
      // said so, and a payment you have to notice yourself is a payment you distrust.
      //
      // Only ever compares two FINAL balances. A scan reports what it has found so far,
      // climbing from zero, so comparing mid-scan would announce a "payment" for every
      // note the wallet rediscovers about itself. `synced && !warming` is the same
      // condition `balanceIsFinal` uses; the first final reading only sets the baseline.
      // Money ARRIVING, the moment it does: `pending_in` rises seconds after the payment is
      // mined, long before the balance it will join is final. Pinged then, the way a payment
      // app does, unless this wallet's own send explains the rise (its change lands there
      // too; see `arrivals.ts`). The toast still waits for the final balance below.
      // Near the tip is enough: `pending_in` previews the newest blocks (and the mempool) above
      // the scan's cursor, so a wallet a few hundred blocks behind already sees a payment the
      // moment it is mined. Waiting for `synced` held the sound back until the scan got there.
      if (s.has_wallet && !s.loading && (s.synced || (typeof s.blocks_behind === "number" && s.blocks_behind <= ARRIVING_NEAR_TIP_BLOCKS))) {
        const pin = parseFloat(s.pending_in_fc || "0");
        const tok = getToken() ?? "";
        const prev = lastPendingIn.current?.token === tok ? lastPendingIn.current.value : null;
        lastPendingIn.current = { token: tok, value: pin };
        const change = parseFloat(s.pending_change_fc || "0");
        if (prev !== null && Number.isFinite(pin) && pin > prev + 1e-9 && !(change > 0) && !ownActivityExplainsRise(loadTxs())) {
          const amount = formatAmount(pin - prev);
          // The whole announcement happens HERE, at first sight: sound, haptic, the OS
          // notification and the toast. When the same money turns final below, the moment is
          // already spent (paymoment's cover) and nothing sounds or notifies again.
          if (announceArriving(tok, s.balance_fc ?? "", s.pending_in_fc ?? "", pin - prev, amount)) {
            const hideAmt = balancesHidden();
            notifyOs(i18n.t("app.arrivingNotifTitle"), hideAmt ? i18n.t("app.receivedNotifBodyHidden") : i18n.t("app.arrivingNotifBody", { amount }));
            toast.show("good", hideAmt ? i18n.t("app.receivedToastHidden") : i18n.t("app.arrivingToast", { amount }));
          }
        }
      } else if (!s.has_wallet) {
        lastPendingIn.current = null;
      }
      if (s.synced && !s.warming && s.has_wallet) {
        const now = parseFloat(s.balance_fc || "0");
        // This device's own outgoing history. A balance rise that our own settling
        // payment can explain — change coming back, or the optimistic spend
        // subtraction being released — is not an arrival, and must not be
        // announced as one. See `arrivals.ts`.
        //
        // Read from storage, NOT from the `txs` state. `refresh` is a useCallback
        // whose deps reduce to [], so it is built once and every value it closes
        // over is frozen at mount. Closing over `txs` meant a send made in this
        // session was invisible here, and its change note — arriving ~10 minutes
        // later — was announced as "Received 100 ZKAS". That is verbatim the live
        // report `arrivals.ts` was written to fix: the fix was correct and its
        // wiring defeated it. `recordSend` writes this key synchronously, so a
        // fresh read is always current.
        const gained = arrivalAmount(lastFinalBalance.current, now, true, loadTxs());
        const whileAway = firstFinalRead.current;
        firstFinalRead.current = false;
        if (gained !== null) {
          const amount = formatAmount(gained);
          // Write it down before announcing it: the on-device record of arrivals is
          // what lets a notification be corroborated even before the chain scan has
          // written the matching history row.
          recordArrival(gained, whileAway);
          // An arrival found on opening was almost certainly already announced by the
          // background worker that woke for it. Saying it twice is noise; the record
          // above is the part that was missing.
          // The eye toggle masks the balance to `••••••` precisely so someone
          // glancing cannot read it. Announcing the exact figure in a toast at the
          // top of the screen — and in an OS notification on the lock screen —
          // defeated that completely, and did it at the one moment the user is most
          // likely to be looking at the phone in public. Hidden means hidden: the
          // arrival is still announced, the amount is not.
          const hideAmt = balancesHidden();
          // Money already announced when it was seen arriving (pending_in) is not announced
          // again now that it is final: no second sound, notification or toast. Only a rise
          // nobody saw arriving (the app was closed, the preview missed it) is told here.
          if (announceSettled(getToken() ?? "", gained, amount)) {
            if (!whileAway) {
              notifyOs(
                i18n.t("app.receivedNotifTitle"),
                hideAmt ? i18n.t("app.receivedNotifBodyHidden") : i18n.t("app.receivedNotifBody", { amount }),
              );
            }
            toast.show("good", hideAmt ? i18n.t("app.receivedToastHidden") : i18n.t("app.receivedToast", { amount }));
          }
        }
        lastFinalBalance.current = now;
        saveBaseline(now);
      }
      let list = reconcile(parseFloat(s.balance_fc || "0"), !!s.synced);
      // Ask the chain about every send that has no confirmation count yet — NOT
      // just the ones still flagged `pending`.
      //
      // `pending` means "the daemon's balance has not dropped yet", and `reconcile`
      // clears it as soon as it does (~3 min) or after the 20-minute age-out. That
      // is routinely BEFORE the chain has answered about the transaction, and the
      // old filter then stopped asking forever, leaving `confs` undefined and the
      // row rendering "0-conf" for the rest of its life. The two states are
      // unrelated: one drives the optimistic balance, the other is display.
      //
      // Three rules keep this loop from being the thing that makes confirmations
      // LATE (as it briefly was): lookups run in PARALLEL, not one awaited fetch
      // after another (12 sequential cross-network requests turned a "1-second"
      // poll into ~10+ seconds, so a fresh send's count crawled); a row the chain
      // has repeatedly not answered for stops being asked after CONF_MAX_TRIES
      // (dead txids — dropped sends, pre-relaunch records — were eating the whole
      // budget forever); and each fetch carries its own 4s timeout (in chainTx)
      // so one hung request cannot stall the poll.
      // A poll has no authority to DELETE this device's own send record — it only
      // ever updates confirmations and the pending flag. `reconcile` re-reads
      // localStorage under `wallet_token`, so if that key is momentarily absent or
      // has just been rotated (wallet switch, restore, desktop shell handing back a
      // new token), it answers [] for a wallet that really does have rows, and this
      // line used to write that emptiness straight into the UI: the History tab
      // painted the row from the initial `useState(loadTxs)` snapshot and the first
      // 1-second poll wiped it. Rows are removed only by an explicit wallet wipe.
      setTxs((prev) => (sameTxs(prev, list) ? prev : list.length === 0 && prev.length > 0 ? prev : list));
      // Confirmation lookups have their own schedule and never hold the one-second
      // balance/sync poll hostage to a slow explorer request. Not while hidden:
      // nobody is watching the badge tick, and it catches up on resume.
      if (!hidden) void pollConfirmations(list);
      // Remember a balance the daemon actually knows, so a later reload/restart — when
      // it answers with zeros while rebuilding — has something honest to show instead.
      // Keep the wallet registry in step: a wallet that existed before the
      // switcher (or one just created) must appear in the list, with an address
      // recognisable enough to pick from.
      // getBase() here records WHICH daemon served this status, so prewarm can tell which
      // of the user's wallets this daemon actually holds. See WalletRef.base.
      if (s.has_wallet && s.address && pollToken) ensureRegistered(pollToken, s.address, getBase());
      // ONLY snapshot a SYNCED wallet. A mid-scan balance is a partial count that
      // climbs from zero, so saving it overwrote the last known good figure with a
      // fraction of it — the safety net eating itself. A pool wallet rescanning at
      // 5% saved "29,703" over the true "423,997", and from then on even the
      // fallback was wrong.
      // On-device engine: hold the foreground service while the wallet is still
      // syncing so Android does not freeze/kill the process when the screen goes
      // dark; release it the moment the wallet is synced.
      // Any wallet the engine is catching up keeps the background service, not just the one
      // on screen: a second wallet syncing behind a synced one was frozen by Android the
      // moment the screen went off.
      if (embeddedChosen()) void engineKeepAlive(!s.synced || !!s.engine_syncing);
      if (s.has_wallet && s.synced && s.scanned_blocks > 0 && snapshotDirty(s)) {
        saveSnapshot({
          balanceFc: parseFloat(s.balance_fc || "0"),
          spendableFc: spendableFc(s),
          maturingFc: maturingFc(s),
          noteCount: s.note_count,
          ts: Date.now(),
        });
      }
    } catch (error) {
      {
        const m = error as { timedOut?: boolean; unreachable?: boolean; httpStatus?: number };
        observePollFailure(m?.timedOut ? "timeout" : m?.unreachable ? "unreachable" : (error as Error)?.name === "WalletdUnauthorizedError" ? "unauthorized" : m?.httpStatus ? `http_${m.httpStatus}` : (error as Error)?.name || "error");
      }
      // One failed poll (a flaky mobile hop, a proxy 502, a slow cold load) used
      // to flip the whole app to the "can't reach the wallet service" screen
      // INSTANTLY — unmounting the wallet (and a half-filled Send form) and
      // oscillating every second on a bad connection. Ride out a few failures;
      // the last-known UI stays up meanwhile, and a real outage still surfaces.
      // A failure while the app is BACKGROUNDED (screen off, task-switched) is not
      // evidence the engine is down: the webview throttles timers and the OS may
      // pause the on-device engine. Counting those flipped a just-resumed wallet
      // straight to "can't reach the wallet service". Only count while visible; the
      // resume handler clears the counter and re-ensures the engine on foreground.
      if (typeof document === "undefined" || !document.hidden) {
        failedPolls.current += 1;
        if (failedPolls.current === 1) firstFailAt.current = Date.now();
        // A heavy on-device send/consolidation blocks the single-process engine, so
        // the 1s status poll times out for the whole ~50s it runs. That is the engine
        // WORKING, not down: don't self-heal (a restart would kill the send in flight)
        // and don't flip to "can't reach" until far longer (2 min) than any send takes.
        // A desktop chain-source switch restarts the embedded engine on purpose
        // and the modal is already showing its progress; flipping to the
        // engine-down screen meanwhile would only add a reload once it answers.
        const busy = (embeddedChosen() && engineBusy()) || runModeSwitching();
        // Starting the on-device engine is not instant — it opens the wallet store
        // and binds a loopback port — and the poll keeps failing the whole time.
        // Counting those against the 5-failure flip put "can't reach the wallet
        // service" on screen WHILE the engine was coming up, which is what a phone
        // shows on a normal cold start. Reported from a real device on rc4.
        const starting = embeddedChosen() && engineHealing.current;
        if (embeddedChosen() && !busy && failedPolls.current === 3 && !engineHealing.current) {
          // Not mid-send: the engine may have died — try once to revive it.
          // ensureEmbedded is a no-op if running, and restarts it (new port) if not.
          engineHealing.current = true;
          void ensureEmbedded()
            .then((url) => { if (url) setBase(url); })
            .catch(() => {})
            .finally(() => { engineHealing.current = false; });
        }
        // A TIMEOUT is not the same fact as a refused connection. Something accepted the
        // socket and is still working on the answer, which on the hosted daemon means it
        // is loading this wallet from its checkpoint — measured median 13s there, because
        // it serves thousands of wallets and only keeps a few resident. A refusal means
        // nothing is listening.
        //
        // Both used to flip the "can't reach the wallet service" screen after five
        // failures, so a slow-but-healthy daemon read as offline. Each timeout already
        // costs a full 10s before it counts, so twelve of them is two minutes of a daemon
        // genuinely not finishing a request — a fair point to stop claiming it is fine —
        // while a refusal still flips in five, because five refusals in five seconds does
        // mean nothing is there.
        const timedOut = !!(error as { timedOut?: boolean })?.timedOut;
        const flipAt = busy ? 120 : starting ? 60 : timedOut ? 12 : 5;
        // A refused TOKEN is not an unreachable service, and it was reaching this screen
        // as one: the daemon answered all five times and only rejected the credential,
        // but the heading still read "Can't reach the wallet service", which sends
        // somebody looking for a network fault that does not exist. `req` already
        // distinguishes it — this is where that distinction has to be USED, or marking
        // the error changes nothing that anyone sees.
        // Three failures is late enough not to fire on a single blip and early enough
        // to stop presenting a held figure as a live one. Not while the engine is BUSY
        // or STARTING: a send blocks the in-process engine for ~50s and a cold start
        // fails every poll until the port is up, and in both cases the wallet is
        // working, so a staleness note there would be noise about nothing.
        // And at least STALL_AFTER_MS of it: three refusals take three seconds, which is an engine
        // restarting (a port rebind, an app resume), not a wallet the user cannot see.
        if (!busy && !starting && failedPolls.current >= 3 && elapsedSince(firstFailAt.current) >= STALL_AFTER_MS) setPollStalled(true);
        const tokenRejected = (error as Error)?.name === "WalletdUnauthorizedError";
        // Never while a payment is being sent. This flip unmounts the Send sheet, and with it
        // everything the screen knew about the payment still going out; a hosted daemon busy
        // broadcasting a slow multi-part send can miss polls for longer than `flipAt`. The flag
        // is the send's own (lib/sendjob), not engineBusy, which only the phone engine reads here.
        if ((failedPolls.current >= flipAt || tokenRejected) && !sendInProgress()) {
          setReachError(failureText(error));
          setReachAuth(tokenRejected);
          setReachable(false);
        }
      }
    } finally {
      refreshInFlight.current = false;
    }
  }, [pollConfirmations]);


  // Called by Send the instant a tx is broadcast: record it, jump straight to
  // History (highlighting the new row) so the confirmations can be watched
  // arriving live, and answer with a success haptic on the phone.
  const [justSent, setJustSent] = useState<string | null>(null);
  // "Send again" from a transaction carries the recipient across to the form.
  const [sendPrefill, setSendPrefill] = useState<string | null>(null);
  /// Bumped to start the Send screen over with a new prefill (a payment link, "Send again").
  const [sendKey, setSendKey] = useState(0);

  // Keep the wallet payable. A payment can spend at most ~38 notes, so a wallet
  // that accumulates more cannot pay its own balance in one transaction — and the
  // daemon's own merger cannot fix that for a non-custodial wallet, because
  // merging is a spend and it holds no spend key (measured on the hosted daemon:
  // zero merges ever, every over-ceiling wallet skipped as watch-only). Doing it
  // here, where the key is, means the count stays low and ordinary payments remain
  // single-transaction — which is what makes them all-or-nothing for free.
  useMaintenance({
    status,
    token: activeToken() ?? "default",
    network: networkOf(status),
    // Never compete with something the user is waiting on.
    busy: showConsolidate || tab === "send" || justSent !== null || sendInProgress(),
    getSeed: () => resolveDeviceSeed(status?.address ?? undefined),
    onMerged: () => void refresh(),
  });
  // Turn accounts on for a device that already had a phrase wallet. Without this
  // the master is only ever written when a wallet is CREATED, so every existing
  // user kept the old "each wallet is its own island" behaviour and never saw the
  // feature at all. No-op once a master exists, and never touches a legacy hex
  // wallet (a raw key has no phrase to adopt).
  useEffect(() => {
    const token = activeToken();
    const secret = getDeviceSeed();
    const address = status?.address;
    if (!token || !secret || !address) return;
    void (async () => {
      // Adopting a phrase that does not derive this wallet would label the wallet
      // "account 0" of a phrase that cannot restore it.
      if (await secretOwnsAddress(secret, address)) await adoptExistingPhrase(token, secret);
    })().catch(() => undefined);
  }, [status?.address]);
  // Every wallet's key back in its own slot, once per session, as soon as the seeds are readable
  // (healKeySlots, lib/deviceseed.ts). Brings back the wallets that rc32-rc34's "Add account"
  // left without their key (their key was overwritten in the slot, or filed under another
  // wallet), with no action from the owner; a wallet the service had re-registered with the
  // wrong viewing key is registered again with its own (only on the service that holds it,
  // reRegisterHere). Checked again every few seconds until it has run to the end (a run the lock
  // cut short is run again). With "Require PIN for payments and keys" the seeds are open only
  // inside a typed unlock, so there it runs from applock's onSeedsOpened (healKeySlotsOnce).
  useEffect(() => {
    if (!status?.address) return;
    const attempt = () => {
      void healKeySlotsOnce().then((r) => {
        if (r && (r.refiled.length || r.reRegister.length)) void refresh();
      });
    };
    attempt();
    const id = window.setInterval(attempt, 5000);
    return () => window.clearInterval(id);
  }, [status?.address]);
  useEffect(() => {
    const open = () => {
      const request = takePaymentLink();
      if (!request) return;
      setJustSent(null);
      setSendPrefill(request);
      // Send reads its prefill when it mounts: a link tapped while Send is already open was
      // ignored there and filled in the NEXT time Send opened. A new Send takes it now, unless a
      // payment is going out (that screen must keep showing it).
      if (!sendInProgress()) setSendKey((k) => k + 1);
      setTab("send");
      scrollToPane(true);
    };
    open();
    window.addEventListener("zkas-payment-link", open);
    return () => window.removeEventListener("zkas-payment-link", open);
  }, []);
  // A payment arrives here as one row per transaction it took — usually one, but
  // several when the amount needed more notes than a single transaction can spend.
  // `opts.stay` records the rows WITHOUT the jump to History: a partially-sent
  // payment must keep the Send screen mounted so its error stays visible.
  /// The fast confirmation watchers started by payments (lib/fastconfirm): stopped with this view,
  /// so none outlives it (each runs up to 45 s).
  const confirmWatchers = useRef<(() => void)[]>([]);
  useEffect(() => () => confirmWatchers.current.splice(0).forEach((stop) => stop()), []);
  const onSent = useCallback(
    (sent: Omit<LocalTx, "pending">[], opts?: { stay?: boolean; shown?: boolean }) => {
      let list = loadTxs();
      for (const tx of sent) list = recordSend(tx);
      setTxs(list);
      // Tell the background worker to stop calling balance increases "payments" for a
      // while. It runs natively against its own baseline and cannot see this list, so a
      // send it knows nothing about would have it announce the change coming back as
      // money received. The deadline is recomputed from the list we just wrote.
      void bgSyncReconfigure();
      // Highlight the first transaction of the payment: it is the one the History
      // tab scrolls to, and the parts are recorded newest-first above it.
      setJustSent(sent[0]?.txid ?? null);
      if (opts?.stay) return;
      // Sound, haptic and the check's ripple, once per payment (keyed by its txids).
      announceSent(getToken() ?? "", sent.map((x) => x.txid));
      // "Confirmed" as soon as the chain has it, not at the next 1-2 s status tick (lib/fastconfirm).
      confirmWatchers.current.push(watchConfirmations(sent, (list) => setTxs(list)));
      refresh();
      // The Send sheet is up and shows Done itself; closing it lands on the row.
      if (opts?.shown) return;
      // The sheet was left while the payment ran: the home screen says how it ended.
      setTab("history");
      const paid = sent.reduce((a, x) => a + (Number.isFinite(x.amountFc) ? x.amountFc : 0), 0);
      toast.show("good", t("txDetail.kindSent"), paid > 0 ? t("send.zkasAmount", { amount: balancesHidden() ? MASK : formatAmount(paid) }) : undefined);
      // Land at the top of History (the "Sent" banner) on every width — the tab
      // effect's scrollToPane is mobile-only and would leave a desktop window
      // scrolled to the bottom where the Send form's send button sat.
      scrollToPane(true);
    },
    // `t` and `toast` too: without them the "Sent" toast could speak the previous language.
    [refresh, t, toast],
  );
  // A payment that finishes while the Send screen is gone (the app was locked mid-send) is
  // recorded here when this wallet view comes back, rather than lost with that screen.
  useEffect(() => attachSentRecorder(onSent), [onSent]);
  // The Send sheet can be left while a payment runs. One that is then refused says so here,
  // at once; the sheet shows the reason in full the next time it opens.
  const sendJob = useSendJob();
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const toldJob = useRef(0);
  useEffect(() => {
    if (!sendJob?.settled || !sendJob.error || sendJob.kind === "batch" || tabRef.current === "send") return;
    if (toldJob.current === sendJob.startedAt) return;
    toldJob.current = sendJob.startedAt;
    errorFeedback();
    toast.show("bad", t("send.notSentTitle"), sendJob.error);
  }, [sendJob, toast, t]);
  useEffect(() => {
    if (tab !== "send" || !viewOnly) return;
    setTab("history");
    setSendPrefill(null);
    toast.show("info", t("send.viewOnlyCannot"));
  }, [tab, viewOnly, toast, t]);
  // Stable identity: History is memoised (it re-rendered on every 1 s status
  // tick during a scan), and an inline arrow here would defeat that.
  const onSendAnother = useCallback((prefill?: string) => {
    setJustSent(null);
    setSendPrefill(prefill ?? null);
    if (prefill && !sendInProgress()) setSendKey((k) => k + 1);
    setTab("send");
  }, []);

  // The address QR is drawn while the wallet idles, so Receive paints it in its first frame.
  useEffect(() => {
    const address = status?.address;
    if (!address) return;
    const timer = window.setTimeout(() => void addressQr(address), 1200);
    return () => window.clearTimeout(timer);
  }, [status?.address]);

  // Native app: every tap on a control answers with a soft haptic tick.
  useEffect(() => attachTapHaptics(), []);
  // Sound can only start after a gesture: arm it on the first one, so an arrival is heard.
  useEffect(() => unlockAudio(), []);

  // Warm the signer WASM in the background, so the first send/sign never waits on its
  // (lazily-chunked) download + compile. Scheduled on an IDLE callback rather than a
  // fixed 800 ms timer: on a phone that timer landed while the first screens were still
  // painting and the base64 decode competed with them for the main thread. Idle means
  // "after the UI is done", and the fallback timer keeps the old behaviour where
  // requestIdleCallback does not exist (Safari/WKWebView).
  useEffect(() => {
    const warm = () => void ensureSigner().catch(() => {});
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) {
      const id = ric(warm, { timeout: 4000 });
      return () => (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
    }
    const t = setTimeout(warm, 1500);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    refresh();
    // Keep Android's background-sync worker pointed at the ACTIVE wallet and
    // current daemon URL — wallet switches and daemon changes reload the app,
    // so this one boot-time call covers every rotation.
    void bgSyncReconfigure();
    // Notification permission is NOT requested here, nor from `refresh`: only from a tap on
    // Settings -> "Payment alerts".
    // 1s, not 4s: the daemon now sees a payment in the mempool within a second of it
    // being broadcast, so a slow poll here would be the only thing left making a payment
    // feel sluggish. The call is a cheap read of in-memory state.
    const t = setInterval(refresh, 1000);
    // Come back the moment the network does. Changing network — wifi to
    // cellular, a tunnel going up, a captive portal clearing — kills in-flight
    // requests, and five failed polls put the "can't reach the wallet service"
    // screen up. Nothing was listening for the recovery, so the wallet sat
    // there until a hung request hit its 10s timeout and the next tick happened
    // to succeed. Reported as being stuck on that screen after a network
    // change. The browser tells us; `failedPolls` is reset so one more failure
    // cannot flip it straight back.
    const onOnline = () => {
      // Abandon whatever is outstanding first. Those requests went out over a
      // connection that no longer exists; they will not answer, and the poll
      // serialises behind them, so without this the retry below returns
      // immediately and the wallet waits for a dead socket to time out.
      abortInFlight();
      failedPolls.current = 0;
      refreshInFlight.current = false;
      void refresh();
    };
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(t);
      window.removeEventListener("online", onOnline);
    };
  }, [refresh]);

  // Resume: when the app returns to the foreground (screen on, task switch), the
  // on-device engine may have been paused or killed by the OS while the webview's
  // timers were throttled — the wallet would then flash "can't reach the wallet
  // service" for a few seconds until the poll caught up, and a first tap was eaten
  // while the webview woke. On foreground: clear stale background failures,
  // re-ensure the engine (revives it and adopts a possibly-new loopback port), and
  // poll at once so the recovery is instant instead of tap-triggered.
  // COLD START, phone mode. The engine runs inside this app, so a freshly launched
  // process has none running — and nothing asked for one. The poll simply failed
  // until the self-heal noticed at the third failure, started it, and the screen
  // flipped to "can't reach the wallet service" two polls later while it was still
  // coming up. That is what a phone showed on an ordinary launch.
  //
  // Ask for it immediately instead. `ensureEmbedded` is a no-op when one is already
  // running and adopts its port, so this costs nothing on a warm start and is the
  // difference between a wallet opening and an error screen on a cold one.
  useEffect(() => {
    if (!embeddedChosen()) return;
    engineHealing.current = true;
    void ensureEmbedded()
      .then((url) => { if (url) setBase(url); })
      .catch(() => {})
      .finally(() => {
        engineHealing.current = false;
        failedPolls.current = 0;
        void refresh();
      });
    // Once, on mount: later revivals are the resume handler's and the poll's job.
  }, []);

  useEffect(() => {
    const onResume = () => {
      failedPolls.current = 0;
      if (embeddedChosen()) {
        void ensureEmbedded()
          .then((url) => { if (url) setBase(url); })
          .catch(() => {})
          .finally(() => void refresh());
      } else {
        void refresh();
      }
    };
    // Going to the background, leaving the page, and another tab switching wallet are handled
    // by the shell (lifecycle.ts), not here: this screen sits in a hidden <Activity> while
    // Explore, Services or Vote is shown, and its effects do not run then.
    const onVis = () => {
      if (typeof document === "undefined") return;
      if (!document.hidden) onResume();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onResume);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onResume);
    };
  }, [refresh]);
  // While this screen is shown its 1 s poll keeps the wallet active; off screen the shell's
  // slow keep-alive does (lifecycle.ts).
  useEffect(() => walletScreenShown(), []);

  // Android Back dismisses the Send/Receive sheet the way a backdrop tap does —
  // and, like the tap, never while a payment is broadcasting.
  // The wallet stays on screen when the connection or the service is down: the address, the
  // last balance and the history are on this device, and showing an address must never need a
  // server. Only a rejected token, or a desktop engine that stopped, has no wallet view to show.
  const offlineView = reachable === false && !reachAuth && !!status?.has_wallet && !isDesktop();
  const up = !!reachable || offlineView;
  const noNetwork = typeof navigator !== "undefined" && navigator.onLine === false;
  const down: "offline" | "service" | null = offlineView ? (noNetwork ? "offline" : "service") : pollStalled && noNetwork ? "offline" : null;
  // A view-only wallet has no Send: a payment link, ?tab=send or "Send again" opened an empty
  // full-screen sheet (rc34 audit P1-10). It is said instead, below.
  const sheetOpen = (tab === "receive" || (tab === "send" && !viewOnly)) && up && !freshSeed && !!status?.has_wallet;

  return (
    <div className={`wrap wallet-wrap${status?.has_wallet ? " has-wallet" : ""}`}>
      <FxLayer />
      <div className="wallet-topline">
        {/* Before a wallet exists there is nothing to switch between (A4 F28), unless this
            device already holds other wallets to go back to. */}
        {(status?.has_wallet || listWallets().length > 1) && <WalletBar />}
        {status?.has_wallet ? (
          <>
            {/* Chat is always one tap away. Off: the button opens the question that turns it
                on. Then the eye, and where the wallet runs; the language is in Settings. */}
            <button
              type="button"
              className="topbar-btn chat-chip"
              onClick={() => (chatEnabled() ? setShowChat(true) : setShowChatConsent(true))}
              aria-label={chatUnread > 0 ? t("app.chatUnreadAria", { n: chatUnread }) : t("app.chatAria")}
              title={t("app.chat")}
            >
              <MessageCircle size={20} aria-hidden="true" />
              {chatUnread > 0 && <span className="chat-chip-badge">{chatUnread > 99 ? "99+" : chatUnread}</span>}
            </button>
            <EyeButton />
            {/* Where the wallet runs, as a button that switches it (owner, 9 Dec: "as a button so
                switch modes possible ... like before"). The status line still names it too. */}
            <ConnectionButton />
          </>
        ) : (
          <>
            <LanguageButton compact />
            <TopNotice hasWallet={false} statusKnown={!!status} />
            <ConnectionButton hiddenTrigger />
          </>
        )}
      </div>
      {/* First-ever open (nothing cached yet): the wallet's own layout at its final size,
          as shapes, while the first status call is in flight. Never a stretch of empty page. */}
      {reachable === null && !status && (
        <div className="home-skel" role="status" aria-label={t("app.connectTitle")}>
          <span className="skel skel-label" />
          <span className="skel skel-balance" />
          <div className="status-line busy">
            <span className="status-dot busy" aria-hidden="true" />
            <span className="status-text">{t("status.openingLabel")}</span>
          </div>
          <div className="quick-actions" aria-hidden="true">
            <span className="qa qa-receive" />
            <span className="qa qa-send" />
          </div>
          <SkeletonRows rows={5} label={t("app.loading")} />
        </div>
      )}
      {(showChatConsent || showChat) && (
        <Suspense fallback={null}>
          {showChatConsent && (
            <ChatConsent
              onEnable={() => { setShowChatConsent(false); setShowChat(true); }}
              onClose={() => setShowChatConsent(false)}
            />
          )}
          {showChat && (
            <ChatScreen
              onClose={() => { setShowChat(false); setChatUnreadTick((n) => n + 1); }}
              // Tipping hands off to the normal send flow, prefilled. Chat
              // never touches the spend path itself.
              onTip={(addr) => onSendAnother(addr)}
              // So "publish an address so people can pay me" is one tap
              // instead of a trip to Receive and a paste.
              myAddress={status?.address ?? undefined}
            />
          )}
        </Suspense>
      )}
      {reachable === false && !offlineView && <Setup error={reachError} tokenRejected={reachAuth} />}
      {/* Seed backup takes priority and stays until dismissed — independent of has_wallet. */}
      {reachable && freshSeed && (
        <SeedBackup
          seed={freshSeed.seed}
          address={freshSeed.address}
          registration={freshSeed.registration}
          onDone={() => {
            clearBackupPending(readLocal("wallet_token") || "default");
            // Registered moments ago, in the background, so the last poll may predate it and
            // still say "no wallet": the welcome screen flashed for a couple of seconds before
            // the wallet (5 Dec). The registration has answered, so open the wallet now, as
            // still opening (zeros here are "not known yet", never a balance); the next poll
            // fills it in, and a poll that disagrees is held like any transient answer.
            if (freshSeed.registration) {
              const address = freshSeed.address;
              setStatus((prev) =>
                prev && !prev.has_wallet ? { ...prev, has_wallet: true, address, loading: true, synced: false, scanned_blocks: 0 } : prev,
              );
              void refresh();
            }
            setFreshSeed(null);
          }}
          // The registration failed and the creation was rolled back: back to the welcome screen.
          onAbandon={() => {
            clearBackupPending(readLocal("wallet_token") || "default");
            setFreshSeed(null);
            void refresh();
          }}
        />
      )}
      {/* The backup, opened on purpose (the home notice, Receive, Settings): the words at once,
          two to check, "Not now" leaves it pending. */}
      {backupGate && !backupFlow && !freshSeed && (
        <Sheet size="full" onClose={() => setBackupGate(null)} label={t("seedBackup.title")} workspace={false} className="backup-sheet">
          <TypedLockGate
            intro={t("typedLockGate.phraseIntro")}
            autoFocus
            onVerified={() => {
              const address = backupGate;
              setBackupGate(null);
              openBackup(address);
            }}
            onCancel={() => setBackupGate(null)}
          />
        </Sheet>
      )}
      {backupFlow && !freshSeed && (
        <Sheet size="full" onClose={() => setBackupFlow(null)} label={t("seedBackup.title")} workspace={false} className="backup-sheet">
          <SeedBackup
            seed={backupFlow.seed}
            address={backupFlow.address}
            onDone={() => {
              clearBackupPending(readLocal("wallet_token") || "default");
              setBackupFlow(null);
              setStatus((prev) => (prev ? { ...prev } : prev));
            }}
            onLater={() => setBackupFlow(null)}
          />
        </Sheet>
      )}
      {reachable && !freshSeed && walletLost && (
        <RecoverWallet onRecovered={refresh} onStartOver={() => setWalletLost(false)} />
      )}
      {reachable && !freshSeed && !walletLost && status && !status.has_wallet && (
        <Onboard
          status={status}
          onCreated={(seed, address, registration) => {
            markBackupPending(readLocal("wallet_token") || "default", address);
            setFreshSeed({ seed, address, registration });
          }}
          onOpened={(address) => {
            // Registered: open the wallet now, as still opening (zeros are "not known yet"); the
            // next poll fills it in. The same step SeedBackup's onDone takes.
            setStatus((prev) => (prev && !prev.has_wallet ? { ...prev, has_wallet: true, address, loading: true, synced: false, scanned_blocks: 0 } : prev));
            void refresh();
          }}
          onImported={refresh}
        />
      )}
      {/* Settings is its own screen, the way a phone expects: the nav opens it,
          Back leaves it, and the wallet underneath keeps whichever tab the user
          was on. Making it a wallet TAB is what caused Settings to bounce to
          History. The desktop gear still opens the tab-based pane below. */}
      {/* Not inside `.wallet-dashboard`: at ≥1100px that is the two-column grid,
          and Settings as its only child sat in the narrow balance column with the
          right ~60% of the page empty. A plain full-width section instead. */}
      {/* No "← Wallet" button: Settings is an item of the bottom bar and the rail, and the bar
          is the way back (A1 2.8, A4 F39a). */}
      {up && !freshSeed && status && status.has_wallet && routeSticky && (
        <section className="pane appear settings-route" aria-label={t("app.settingsAria")}>
          <SettingsPane status={status} page={routePage} />
        </section>
      )}
      {up && !freshSeed && status && status.has_wallet && !routeSticky && (
        <div className="wallet-dashboard">
          <section className="wallet-overview" aria-label={t("app.overviewAria")}>
            {/* A waiting node update is shown HERE as well as on the Node page: that page is the
                one screen nobody opens while the wallet looks fine, and a node left behind a
                consensus fork fails closed — it stops accepting payments and serves a chain that
                has stopped moving, which reaches the user as a stale balance and a refused send.
                Renders nothing on web, in the mobile shell, or when no update is pending. */}
            <BalanceHero
              status={status}
              txs={txs}
              stalled={pollStalled}
              down={down}
              downError={reachError}
              onRetry={() => {
                failedPolls.current = 0;
                void refresh();
              }}
              // Coins are housekeeping: a row in the status sheet, never a chip on the balance.
              onManageNotes={
                viewOnly || !walletCanSpend({ online: true, synced: status.synced, spendReady: status.spend_ready, network: status?.network })
                  ? undefined
                  : () => setShowConsolidate(true)
              }
            />
          {/* The two things people open a wallet to DO, as the two biggest targets on
              the screen.
              Before this they were tabs — 13px text in a 9px-padded pill, the same
              weight as "History" and the settings gear, and well under the ~44px a
              thumb needs. Sending and receiving are not navigation; every wallet people
              rate highly (Kaspium, Cake, Phantom) puts them here, directly under the
              balance, and leaves the tabs for browsing.
              Send explains itself rather than failing: while the wallet cannot spend yet
              it is disabled and says why, instead of accepting a tap and erroring. */}
            {/* A viewer gets Receive and nothing else. Receive is safe and useful —
                the address is public — while Send and Consolidate both end in a
                signature this device cannot produce. */}
            <div className="quick-actions">
              <button
                className="qa qa-receive"
                onClick={() => setTab("receive")}
                aria-label={t("app.receiveAria")}
                title={t("app.receive")}
              >
                <ArrowDownLeft className="qa-icon" aria-hidden="true" size={19} strokeWidth={2.2} />
                <span className="qa-label">{t("app.receive")}</span>
              </button>
              {!viewOnly && <button
                className="qa qa-send"
                onClick={() => setTab("send")}
                // The single spend predicate — see `walletCanSpend`. A synced wallet
                // may spend, including while it is still warming up. An unsynced one
                // may not: it does not yet know about all of its own notes.
                // Up to date but not able to pay YET (a new wallet's first ~10 minutes) opens
                // the Send screen anyway: it says why and when, where a greyed button said
                // nothing at all. The screen's own Review button keeps the real gate.
                // Never dead: while the wallet cannot pay, Send still opens and says why and
                // when. It only looks quieter.
                data-waiting={!walletCanSpend({ online: !down, synced: status.synced, spendReady: status.spend_ready, network: status?.network }) || undefined}
                aria-label={t("app.sendAria")}
                title={t("app.send")}
              >
                <ArrowUpRight className="qa-icon" aria-hidden="true" size={19} strokeWidth={2.2} />
                <span className="qa-label">{t("app.send")}</span>
              </button>}
            </div>
            {viewOnly && (
              <p className="viewonly-line" aria-live="polite">
                <b>{t("app.viewOnly")}</b> <span>{t("app.viewOnlyDetail")}</span>
              </p>
            )}
            {/* One notice, under the actions, never above the balance. A waiting node update is
                shown here as well as on the Node page: a node left behind a consensus fork fails
                closed. Those two render nothing on web, in the phone app, or with no update. */}
            {/* Node and mining-software updates are part of the one notice line (A2 3.5 #3),
                and keep their cards on the Node and Mine pages. */}
            <HomeNotice status={status} viewOnly={viewOnly} down={!!down} sendJob={sendJob} onOpenSend={() => setTab("send")} />
            {showConsolidate && (
              <ConsolidateDialog
                status={status}
                onClose={() => setShowConsolidate(false)}
                onDone={() => {
                  setShowConsolidate(false);
                  void refresh();
                }}
              />
            )}
          </section>
          <section className="wallet-workspace" aria-label={t("app.activityAria")}>
            {/* On a desktop-width window Send, Receive, a payment's details and the PIN prompt
                render here in place of History (components/Sheet.tsx). Empty otherwise. */}
            <div id={WORKSPACE_HOST_ID} className="ws-host" />
            {/* The wallet's tab row is gone (A2 C4): History is the home screen's content,
                Settings is a nav item on every platform, and Signatures and Wallet tools are
                Settings > Wallets > Advanced (`/?tab=tools` and `/?tab=signatures` open them). */}
          {/* Panes stay MOUNTED and are hidden with CSS, they are not remounted per tab.
              Remounting (a `key={tab}`) replayed the entrance animation but also threw
              away every pane's state on each switch: History refetched and showed its
              skeleton, Settings lost its open sections, and the switch cost a mount +
              network round trip instead of a style change. The entrance animation now
              plays once, when the wallet first renders.
              Send & Receive are NOT here — they open as a full-screen sheet (portal
              below) so the form is never something you scroll the balance away to reach. */}
            <div className="pane appear">
            <Pane visible={tab === "history"}>
              <History
                txs={txs}
                arrivingZkas={pendingInFc(status)}
                maturingSompi={Number(status?.maturing_sompi ?? 0)}
                justSent={justSent}
                synced={!!status?.synced}
                daaScore={status?.daa_score}
                down={!!down}
                onSendAnother={onSendAnother}
                address={status?.address ?? ""}
              />
            </Pane>
            </div>
          </section>
        </div>
      )}
      {up && !freshSeed && status?.has_wallet && (
        <MovingSheet
          hasWallet={!!status.has_wallet && !status.loading}
          synced={!!status.synced}
          scanned={Number(status.scanned_blocks ?? 0)}
          tip={Number(status.chain_len ?? status.daa_score ?? 0)}
          fromDate={null}
        />
      )}
      <BackgroundPermissionPrompt />
      <Prewarm />
      {/* Send & Receive open as a full-screen sheet OVER the wallet — everything for
          the action happens inside it, with its own scroll, so nothing pushes the
          balance/tabs around and there is nothing to scroll past to reach the form.
          It can always be left. A payment being sent does not stop when the sheet closes:
          it lives outside the screen (lib/sendjob), and the home screen shows it. */}
      {status?.has_wallet && (
        <Sheet
          open={sheetOpen}
          size="full"
          label={tab === "receive" ? t("app.receive") : t("app.send")}
          onClose={() => setTab("history")}
        >
              {tab === "receive" && <Receive status={status} />}
              {tab === "send" && !viewOnly && (
                <Send
                  key={sendKey}
                  status={status}
                  offline={!!down}
                  onSent={onSent}
                  prefillTo={sendPrefill}
                  onPrefillConsumed={() => setSendPrefill(null)}
                  // The SAME figure the hero subtracts: max(daemon's pendingOut,
                  // this device's record). Passing only the local total made Send
                  // disagree with the balance above it whenever the daemon had
                  // seen the spend and the local row had aged out — Max then
                  // offered an amount the daemon would refuse. Its own doc says
                  // the Send form must validate against the same figure.
                  outflow={Math.max(pendingOutFc(status), pendingTotal(txs))}
                  onLeave={() => setTab("history")}
                  onViewTx={(txid) => {
                    setTab("history");
                    // After the sheet has let go of the workspace column and the focus.
                    window.setTimeout(() => window.dispatchEvent(new CustomEvent("zkas-open-tx", { detail: txid })), 260);
                  }}
                />
              )}
        </Sheet>
      )}
    </div>
  );
}

/// Re-exported from `lib/deviceseed`, which is where this lives now.
///
/// There were two copies of this function with the same logic and different reads: that one
/// goes through `readSeed`, which catches the throw a BLOCKED store raises on every access
/// (and deliberately skips safestore's session fallback, because a spending key must never
/// live somewhere that empties on reload). This copy used a bare `localStorage.getItem`.
///
/// This was the copy called from render — `!!(getDeviceSeed() || cachedAddress)` in a
/// derived value, the status poll, the send path — so on a browser with site data blocked it
/// threw where its twin would have answered "no seed stored" and asked for the recovery
/// phrase. Exactly what `bgSyncEnabled` was fixed for: "a bare accessor takes the settings
/// row down on a browser with site data blocked".
export { getDeviceSeed };
/// `setDeviceSeed` — ONE implementation, in ./lib/deviceseed, re-exported here.
///
/// There were two. The copy over there had the same shape but only a `.then`, no
/// `.catch(fallback)` — and it was NOT dead: `resolveDeviceSeed` calls it on the
/// orphan-recovery path, where a seed found under a stale token is re-homed under the
/// current one. So on a full or blocked store the seal rejected, the `then` never ran, and
/// the rescued seed was persisted NOWHERE: the recovery returned a working key for that one
/// call and lost it again on reload, which is the very key-drop this function's own comment
/// was written about.
///
/// Consolidated rather than patched in place, exactly as SEED_REQUIRED and resolveDeviceSeed
/// already were: two writers for the most dangerous value in the app will drift again.
export { setDeviceSeed };

// The wallet's scan birthday (DAA height) — rememberBirthday / walletBirthday /
// knownBirthday — lives in ./lib/deviceseed (one implementation, no drift). It is
// kept per token AND per address: a copy that exists only under the token is
// missing for every wallet that arrived here by pairing, shell restore or a stale
// token, and re-registering such a wallet with 0 scans it from genesis.
// findOrphanedSeed lives there too (one account-aware implementation, no drift).

/// SEED_REQUIRED and resolveDeviceSeed — ONE implementation, in ./lib/deviceseed,
/// re-exported here for the many call sites in this file.
///
/// This file used to carry its own copy, beside the comment above claiming its
/// siblings had exactly one each. The copies then drifted: the shelve-on-mismatch
/// guard was tightened in `lib/deviceseed` and the copy here kept the old,
/// destructive behaviour — which is the version every screen in the app actually
/// ran, since this module shadowed the import.
export { SEED_REQUIRED, resolveDeviceSeed };

/// The status the app opens on: the last one it saw (see `loadStatusCache`). In browser mode the
/// engine starts with the page, and the cached "up to date" may no longer hold: a rescan may be
/// pending, the checkpoint gone. Opening on it showed "Up to date" for a second over a wallet
/// about to scan 30 days (WebKit and Chromium runs, 5 Dec) — the poll that corrects it waits for
/// the engine to start. So the cache keeps its balance and address, but says "synced" only when
/// the engine's own resume rule would (`browserMayResumeSynced`: its last synced report, recent,
/// at the position its checkpoint restarts from); otherwise the engine's first status decides.
/// Never spend-ready: only the running engine knows that.
///
/// The phone's own engine, the same way: on a cold open it is not even listening for the first
/// seconds, and after a pause it is behind the tip and reconnecting. The cached "Ready" with Send
/// enabled lasted until the first poll and then dropped to "waiting" (build 5, Android 15 emulator,
/// 8 Dec: "Ready" at 9 s, Send waiting at 15.8 s, sendable at 24 s). So the balance, address and
/// history open at once, as "catching up", and Send waits for the engine's own answer.
export function bootStatus(): Status | null {
  const c = loadStatusCache();
  if (!c) return c;
  if (embeddedChosen()) return { ...c, synced: false, spend_ready: false };
  if (!browserModeChosen()) return c;
  return { ...c, synced: !!c.synced && !!c.address && browserMayResumeSynced(c.address), spend_ready: false };
}

/// Which wallet you are looking at — on the main screen, not buried in settings.
///
/// Switching wallets is a thing people do constantly (spending vs savings, work
/// vs personal); settings is where you go once. So the active wallet is named in
/// the open, directly above the balance it belongs to, and one tap swaps it. This
/// is also the honest place for it: a balance with no visible owner invites
/// exactly the "wait, which wallet is this?" mistake that ends in a payment from
/// the wrong one.
function WalletBar() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [, bump] = useState(0);
  useEffect(() => {
    const h = () => bump((n) => n + 1);
    window.addEventListener("wallets-changed", h);
    return () => window.removeEventListener("wallets-changed", h);
  }, []);

  const active = activeToken();
  const wallets = listWallets();
  const current = wallets.find((w) => w.token === active);

  return (
    <>
      <button className="walletbar" onClick={() => setOpen(true)} aria-label={t("walletBar.switchWallet")}>
        <WalletCards aria-hidden="true" size={18} strokeWidth={2.2} />
        <span className="walletbar-name" title={current?.label ?? t("walletBar.defaultName")}>{current?.label ?? t("walletBar.defaultName")}</span>
        <span className="walletbar-chev" aria-hidden="true">
          <ChevronDown size={16} strokeWidth={2.2} />
        </span>
      </button>
      {open && <WalletSwitcher onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The connection is daily-use state, not a buried preference. On desktop this
 * selects the ZKAS node read by the embedded wallet engine. On web/mobile it
 * selects a hosted or self-run walletd. The two are deliberately separate:
 * pointing the desktop webview at an arbitrary walletd would bypass the
 * embedded, locally-held wallet and weaken the desktop custody model.
 */
/// Android Back dismisses the topmost overlay. main.tsx dispatches a cancelable
/// "zkas:back" on window before it walks the router history; an open overlay
/// claims the press with preventDefault() and closes itself instead. Overlays
/// nest (the QR scanner opens inside the connection modal), and window listeners
/// fire in registration order — the OUTER one first — so the open overlays are
/// kept on a stack and only the one on top answers.
function ConnectionButton({ hiddenTrigger = false }: { hiddenTrigger?: boolean } = {}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [, bump] = useState(0);
  // The desktop's node source is known once the shell answers; read it, then name the place.
  useEffect(() => {
    if (isDesktop()) void initDesktop().then(() => bump((n) => n + 1)).catch(() => undefined);
  }, []);
  const m = runMode();
  const label = shortPlaceLabel(t, m.where, m.tor);
  const hasWallet = !!loadStatusCache()?.address;
  // The status line names where the wallet runs, and its sheet opens this screen.
  useEffect(() => publishConnLabel(label), [label]);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("zkas-open-connection", onOpen);
    return () => window.removeEventListener("zkas-open-connection", onOpen);
  }, []);
  return (
    <>
      <button className="connection-button" hidden={hiddenTrigger || undefined} onClick={() => setOpen(true)} aria-label={t("connectionButton.connectionAria", { label })} title={t("connectionButton.connectionAria", { label })}>
        <Server aria-hidden="true" size={17} strokeWidth={2.2} />
        <span><b title={label}>{label}</b></span>
        <ChevronDown aria-hidden="true" size={15} />
      </button>
      {open && (
        <Sheet onClose={() => setOpen(false)} label={t("whereRuns.title")} workspace={false} className="where-sheet">
          <WhereItRuns
            confirm={hasWallet}
            scanner={(onResult, onClose) => <QrScanner onResult={onResult} onClose={onClose} />}
            onDone={() => {
              setOpen(false);
              bump((n) => n + 1);
            }}
            advanced={hasWallet ? () => { setOpen(false); openSettings("advanced"); } : undefined}
          />
        </Sheet>
      )}
    </>
  );
}

/// The chip's one word for where the wallet runs (A2 3.1), with a Tor tag when Tor is on.
function shortPlaceLabel(t: TFunction, where: Where, tor: boolean): string {
  const word =
    where === "device"
      ? isDesktop()
        ? t("whereRuns.shortComputer")
        : embeddedAvailable()
          ? t("whereRuns.shortPhone")
          : t("whereRuns.shortBrowser")
      : where === "service"
        ? t("whereRuns.shortService")
        : t("whereRuns.shortOwn");
  return tor ? `${word} · Tor` : word;
}

function WalletSwitcher({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  useBackClose(true, onClose);
  /// Which add is running, so the buttons can show progress and refuse a second
  /// tap — both of these mint a wallet, and two at once means two wallets.
  const [adding, setAdding] = useState<null | "account" | "separate">(null);
  const [addErr, setAddErr] = useState("");
  const active = activeToken();
  const registered = listWallets();
  // The first status poll registers legacy wallets. If the switcher is opened
  // before that sub-second repair completes, still show the active wallet.
  const wallets = registered.length || !active ? registered : [{ token: active, label: t("walletSwitcher.defaultLabel") }];
  return screenPortal(
    <div className="modalwrap" onClick={onClose}>
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{t("walletSwitcher.title")}</h2>
        {wallets.map((w) => (
          <div
            key={w.token}
            className="contact-row"
            style={{ cursor: w.token === active ? "default" : "pointer" }}
            onClick={() => {
              if (w.token === active) return;
              switchWallet(w.token);
              location.reload();
            }}
          >
            <div className="avatar" style={w.token === active ? undefined : { opacity: 0.45 }}>
              {(w.label.match(/\d+/)?.[0] ?? w.label.slice(0, 1)).toString()}
            </div>
            <div className="contact-main">
              <div className="contact-name">
                {w.label} {w.token === active && <span className="muted small">{t("walletSwitcher.active")}</span>}
              </div>
              {accountOf(w.token) !== null && (
                <div className="muted small">{t("walletSwitcher.account", { n: accountOf(w.token)! + 1 })}</div>
              )}
              {w.address && <div className="contact-addr">{w.address}</div>}
            </div>
          </div>
        ))}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          {/* Two genuinely different things, so the user picks rather than the app
              guessing: an ACCOUNT is covered by the backup they already made, a
              separate WALLET has its own phrase and needs its own backup. */}
          {/* `void` discarded the reason, so a failed "Add account" was a button
              that did nothing at all: no new wallet, no message. Both paths
              report now, and both show a spinner while they work — creating an
              account derives a key and registers a viewing key, which is not
              instant on a phone. */}
          {masterShown() && (
            <button className="btn" disabled={!!adding} onClick={() => {
              setAddErr("");
              setAdding("account");
              guardedRun("wallet", addAccountWallet)
                .catch((e) => setAddErr(failureText(e)))
                .finally(() => setAdding(null));
            }}>
              {adding === "account" ? <span className="spin" /> : t("walletSwitcher.addAccount")}
            </button>
          )}
          <button className={masterShown() ? "btn ghost" : "btn"} disabled={!!adding} onClick={() => {
            setAddErr("");
            setAdding("separate");
            try {
              addSeparateWallet(); // mints and reloads; nothing async to await
            } catch (e) {
              setAddErr(failureText(e));
              setAdding(null);
            }
          }}>
            {adding === "separate" ? <span className="spin" /> : t("walletSwitcher.addSeparate")}
          </button>
          <button className="btn ghost" disabled={!!adding} onClick={onClose}>
            {t("walletSwitcher.close")}
          </button>
        </div>
        {addErr && <div className="msg err" style={{ marginTop: 10 }}>{addErr}</div>}
        <p className="muted small" style={{ marginTop: 10 }}>
          {masterShown()
            ? t("walletSwitcher.hintAccounts")
            : t("walletSwitcher.hintSeparate")}
        </p>
      </div>
    </div>,
    document.body,
  );
}
function spendableFc(status: Status | null): number {
  if (!status) return 0;
  return status.spendable_fc != null ? parseFloat(status.spendable_fc) : parseFloat(status.balance_fc || "0");
}
/// No coin at all, settled or arriving: a wallet that cannot pay yet has nothing to pay WITH.
function noCoinsYet(status: Status | null): boolean {
  if (!status) return false;
  return (
    !(parseFloat(status.balance_fc || "0") > 0) &&
    !(maturingFc(status) > 0) &&
    !(pendingInFc(status) > 0) &&
    !(pendingChangeFc(status) > 0) &&
    !((status.note_count ?? 0) > 0)
  );
}
function maturingFc(status: Status | null): number {
  return status?.maturing_fc != null ? parseFloat(status.maturing_fc) : 0;
}
// The balance to remember when recording a send, so `reconcile` can later tell the spend
// has landed by watching the daemon balance fall to `preFc - spentFc`. `balance_fc` can
// momentarily read 0 while the daemon reloads/evicts the wallet, and a 0 here would make
// that drop test meaningless (it requires preFc > 0) — leaving the send subtracted until
// the 20-min age-out. Fall back to the last-known-good snapshot, which is never spuriously 0.
function reliablePreFc(status: Status | null): number {
  const b = parseFloat(status?.balance_fc || "0");
  return b > 0 ? b : loadSnapshot()?.balanceFc ?? 0;
}
// 0-conf value the chain has already confirmed but the wallet's own tree has not
// ingested yet (it holds back SYNC_TIP_MARGIN blocks from the tip). Showing these is
// what makes a payment appear seconds after it is mined rather than ~3 minutes later.
function pendingInFc(status: Status | null): number {
  return status?.pending_in_fc != null ? parseFloat(status.pending_in_fc) : 0;
}
function pendingOutFc(status: Status | null): number {
  return status?.pending_out_fc != null ? parseFloat(status.pending_out_fc) : 0;
}
// Change coming back from this wallet's own in-flight send. The daemon parks the
// WHOLE input note at submit (so it can never be double-spent), which took the
// change out of `balance_fc` too — a one-note wallet read 0 for the seconds until
// the change note was seen on-chain. Counts toward the headline and "maturing",
// never toward spendable. Absent on older daemons.
function pendingChangeFc(status: Status | null): number {
  return status?.pending_change_fc != null ? parseFloat(status.pending_change_fc) : 0;
}

/// Hold a transient flag ON for at least `minMs` once it shows.
///
/// The status poll runs every second and the daemon legitimately flips these
/// states on and off as blocks land, so a notice could appear and vanish inside
/// one frame — the balance line visibly flickering between "synced", "syncing"
/// and "updating…" several times in a few seconds. The upstream hysteresis only
/// delays *entry* (don't show a blip); this guarantees *dwell* (once shown, stay
/// long enough to read). Together: a state must persist to appear, and must
/// linger to disappear, so the line changes at most every few seconds.
function useMinDwell(on: boolean, minMs = 4000) {
  const [shown, setShown] = useState(on);
  const shownAt = useRef(0);
  useEffect(() => {
    if (on) {
      if (!shown) {
        shownAt.current = Date.now();
        setShown(true);
      }
      return;
    }
    if (!shown) return;
    const held = Date.now() - shownAt.current;
    if (held >= minMs) {
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(false), minMs - held);
    return () => clearTimeout(t);
  }, [on, shown, minMs]);
  return shown;
}

/// In-app confirmation dialog.
///
/// NOT `window.confirm`: inside the desktop shell's macOS WKWebView the native
/// JS dialogs do not behave like a browser's — `confirm()` comes back false
/// without ever showing a panel, so every action guarded by it silently did
/// nothing (reported live: "I clicked turn history off and nothing happens").
/// Rendering our own dialog also keeps these prompts styled like the rest of the
/// wallet instead of an OS alert.
/// A display-currency figure: "≈ €1.20", or "~€1.20" when the rate is approximate (stale, or
/// older than three days), which then opens its date on tap. `today`: says it is today's value
/// (a past payment's sheet).
function FiatFigure({ zkas, price, today }: { zkas: number; price: ZkasPrice | null; today?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const v = fiatValue(zkas, price);
  if (!v) return null;
  const shown = today && !v.tiny ? t("displayCurrency.todayValue", { value: withApprox(v.text) }) : withApprox(v.text);
  if (!v.approx) return <>{shown}</>;
  return (
    <button type="button" className="linkbtn fiat-approx" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
      {shown}
      {open && <span className="fiat-approx-date"> {t("displayCurrency.rateFrom", { date: formatDate(v.rateAsOf, { dateStyle: "medium" }) })}</span>}
    </button>
  );
}

function ConfirmDialog({
  title,
  body,
  confirmLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  useBackClose(true, onCancel);
  // Rendered through a portal on <body>: a `position: fixed` overlay inside an
  // ancestor that has a transform (the pane's entrance animation) would be
  // positioned against that ancestor instead of the viewport — the classic
  // "modal opened but you cannot see it" bug. A portal is immune to it.
  return screenPortal(
    <div className="modalwrap" onClick={onCancel}>
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{title}</h2>
        <p className="muted small">{body}</p>
        <div className="dialog-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
          <button className={"btn" + (danger ? " danger" : "")} onClick={onConfirm}>
            {confirmLabel}
          </button>
          <button className="btn ghost" onClick={onCancel}>
            {t("confirmDialog.cancel")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/// Compact clock for an operation measured in seconds to minutes: "48s", "3m 20s".
/// Deliberately not `formatDuration`, whose coarse "about 3 minutes" is right for an
/// estimate but wrong for a running timer — a timer that does not visibly move is the
/// thing that makes people think a slow operation has hung.
function formatElapsed(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return i18n.t("formatElapsed.zero");
  if (secs < 60) return i18n.t("formatElapsed.seconds", { s: secs });
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return s ? i18n.t("formatElapsed.minutesSeconds", { m, s }) : i18n.t("formatElapsed.minutes", { m });
}

/// Asks WHEN this wallet started before replaying the chain for it.
///
/// Recovery used to be a yes/no confirmation that always rescanned from genesis —
/// millions of leaves, minutes of work, most of it over blocks the wallet did not
/// exist for. Nobody knows their block height, but everybody knows roughly when
/// they made the wallet, and this chain runs at one block per second, so a calendar
/// date converts straight into one. Same question the importer asks, same
/// conversion, and the same two days of margin: scanning a little too far back
/// costs seconds, starting too late costs notes.
function RecoverHistoryDialog({
  daaScore,
  known = 0,
  onConfirm,
  onCancel,
}: {
  daaScore: number;
  /// The wallet's birthday as this device knows it (knownBirthday). Pre-fills the
  /// height: the old default, "Not sure", sent no birthday, and the daemon then
  /// wrote 0 into the wallet file for good — the next rebuild of a wallet born
  /// last month replayed the chain from genesis. Genesis stays an explicit choice.
  known?: number;
  onConfirm: (birthday?: number) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  useBackClose(true, onCancel);
  const [when, setWhen] = useState<"unknown" | "date">(known > 0 ? "date" : "unknown");
  const [createdDate, setCreatedDate] = useState("");
  const [height, setHeight] = useState(known > 0 ? String(known) : "");

  const birthday = (): number | undefined => {
    // Only while "I know roughly when" is selected: the height is pre-filled from
    // `known`, so "Not sure" must not silently send it as the start of the scan.
    if (when === "date" && height.trim()) return Math.max(0, Math.floor(Number(height.trim()))) || undefined;
    if (when === "date" && createdDate) return birthdayFromDate(createdDate, daaScore) || undefined;
    return undefined;
  };
  const from = birthday();
  const days = from && daaScore > from ? Math.round((daaScore - from) / 86400) : null;

  return screenPortal(
    <div className="modalwrap" onClick={onCancel}>
      <div className="card modalcard" onClick={(event) => event.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{t("recoverHistoryDialog.title")}</h2>
        <p className="muted small">
          {t("recoverHistoryDialog.intro")}
          </p>
        <div className="choice-grid">
          <button className={`choice-button ${when === "date" ? "selected" : ""}`} onClick={() => setWhen("date")}>
            <strong>{t("recoverHistoryDialog.knowWhen")}</strong>
            <span>{t("recoverHistoryDialog.knowWhenHint")}</span>
          </button>
          <button className={`choice-button ${when === "unknown" ? "selected" : ""}`} onClick={() => setWhen("unknown")}>
            <strong>{t("recoverHistoryDialog.notSure")}</strong>
            <span>{t("recoverHistoryDialog.notSureHint")}</span>
          </button>
        </div>
        {when === "date" && (
          <>
            <label>{t("recoverHistoryDialog.createdAround")}</label>
            <input type="date" className="control-input" value={createdDate} max={new Date().toISOString().slice(0, 10)} onChange={(event) => setCreatedDate(event.target.value)} />
            <details style={{ marginTop: 8 }} open={known > 0 || undefined}>
              <summary className="muted small">{known > 0 ? t("recoverHistoryDialog.heightKnown") : t("recoverHistoryDialog.heightAsk")}</summary>
              <input className="control-input mono" value={height} onChange={(event) => setHeight(event.target.value.replace(/[^0-9]/g, ""))} placeholder={t("recoverHistoryDialog.heightPlaceholder")} inputMode="numeric" />
            </details>
          </>
        )}
        <p className="subtle">
          {from
            ? days
              ? t("recoverHistoryDialog.scanningFromDays", { from: fmtCount(from), count: days })
              : t("recoverHistoryDialog.scanningFrom", { from: fmtCount(from) })
            : t("recoverHistoryDialog.scanningWhole")}
        </p>
        <div className="row">
          <button className="btn ghost" onClick={onCancel}>{t("recoverHistoryDialog.cancel")}</button>
          <button className="btn" disabled={when === "date" && !from} onClick={() => onConfirm(from)}>
            {t("recoverHistoryDialog.agree")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Device-signed one-pass note consolidation. It uses the same noncustodial
 * prepare/verify/submit path as Send; the seed never goes to walletd. */
function ConsolidateDialog({
  status,
  onClose,
  onDone,
}: {
  status: Status;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  // Back behaves like the backdrop: claimed, but no closing mid-consolidation.
  useBackClose(true, () => { if (!busy) onClose(); });
  const [stage, setStage] = useState<SendStage | null>(null);
  const [error, setError] = useState("");
  const [needSeed, setNeedSeed] = useState(false);
  const [seedInput, setSeedInput] = useState("");
  // How many notes to LEAVE. One tidy note is the worst result to live with: the
  // next payment's change is unmatured for ~10 minutes, so the wallet cannot pay
  // again until it matures. Three lets the user pay a few times back to back.
  // Deliberately NOT capped from note_count. walletd fills that field from
  // `db.notes().len()` — every unspent note, matured or not — and exposes no
  // count of the spendable ones, so a cap derived from it is a guess: a wallet
  // showing four notes may have only one that can actually be spent. The run
  // itself knows: a pass that would merge too few notes falls back to a full
  // sweep, and one that still cannot reduce the count is refused before it is
  // broadcast. So offer the choice, and let the pass with the real numbers decide.
  const notesNow = status.note_count ?? 0;
  const [targetNotes, setTargetNotes] = useState(3);
  // Direction is inferred, not asked: more than you hold now = split, fewer = combine.
  const grow = targetNotes > notesNow;
  const stillMaturing = BigInt(status.maturing_sompi ?? "0") > 0n;
  const [result, setResult] = useState<{ inputs: number; txid: string; fee: number; rounds: number; more: boolean } | null>(null);
  // Live count of merged notes. A fragmented wallet needs several transactions,
  // which takes minutes — without this the dialog looks hung.
  const [merged, setMerged] = useState<{ round: number; notes: number } | null>(null);
  // Consolidation runs one Halo 2 proof per pass and a fragmented wallet needs many,
  // so this legitimately runs for minutes. A spinner alone is indistinguishable from a
  // hang. Time is MEASURED here, never guessed: elapsed always, and a remaining figure
  // only once a completed pass has given us a real per-pass rate.
  const [startedAt, setStartedAt] = useState(0);
  const [tick, setTick] = useState(0);
  const [passEndedAt, setPassEndedAt] = useState<number[]>([]);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  const expectedPasses = Math.min(
    MAX_CONSOLIDATION_ROUNDS,
    Math.max(1, Math.ceil((status.note_count ?? 0) / MAX_NOTES_PER_TX)),
  );
  // A whole-run estimate: one pass' measured cost times the passes still to go.
  // Counting down the entire run rather than the current pass is the honest scope —
  // what the user is waiting for is a merged wallet, not a particular proof.
  const passEstimateMs = useMemo(() => {
    const per = estimateDuration("consolidate-pass", activeToken() ?? "default", MAX_NOTES_PER_TX);
    if (per === null) return null;
    const done = passEndedAt.length;
    return per * Math.max(1, expectedPasses - done);
  }, [expectedPasses, passEndedAt.length]);
  const elapsed = busy && startedAt ? Math.max(0, Math.round((Math.max(tick, Date.now()) - startedAt) / 1000)) : 0;
  // Average a COMPLETED pass, so the estimate is this machine's real proving rate on
  // this wallet rather than a constant that would be wrong on half the hardware.
  const remainingSecs =
    passEndedAt.length > 0 && passEndedAt.length < expectedPasses
      ? Math.round(((passEndedAt[passEndedAt.length - 1] - startedAt) / passEndedAt.length / 1000) * (expectedPasses - passEndedAt.length))
      : null;

  const run = async () => {
    // Monotonic, like the send path's: this value is only ever subtracted to get a duration,
    // and mixing it with performance.now() below would be worse than either clock alone.
    const runStartedAt = performance.now();
    setBusy(true);
    setEngineBusy(true); // on-device engine is now busy — don't let the status poll flip to "unreachable" mid-consolidation
    setError("");
    setStartedAt(Date.now());
    setPassEndedAt([]);
    try {
      let seed: string;
      try {
        seed = await resolveDeviceSeed(status.address ?? undefined);
      } catch (cause) {
        if ((cause as Error).message !== SEED_REQUIRED) throw cause;
        if (!isSecretShaped(seedInput.trim())) {
          setNeedSeed(true);
          throw new Error(t("consolidateDialog.errEnterSeed"));
        }
        const entered = seedInput.trim();
        seed = entered;
        if (status.address) {
          const r = await keyForWallet(entered, status.address);
          if (!r) throw new Error(t("consolidateDialog.errWrongSeed"));
          seed = r.keyHex;
          const tk = activeToken();
          if (tk) await bindResolvedKey(tk, entered, r);
        }
        setDeviceSeed(seed);
        setNeedSeed(false);
        setSeedInput("");
      }
      if (!status.address) throw new Error(t("consolidateDialog.errNoAddress"));
      const spendable = BigInt(
        status.spendable_sompi ?? Math.max(0, Math.round(spendableFc(status) * 100_000_000)).toString(),
      );
      const address = status.address;
      const noteCount = status.note_count ?? 0;
      const consolidated = await exclusiveMerge(() => consolidateNonCustodial(
        seed,
        networkOf(status),
        address,
        spendable,
        setStage,
        undefined,
        (round, notes) => {
          setMerged({ round, notes });
          setPassEndedAt((done) => [...done, Date.now()]);
        },
        targetNotes,
        noteCount,
        grow,
      ));
      // Each pass is one proof of a known shape (~38 notes), so a single completed
      // run predicts the next one well. Divide by rounds: what we want to learn is
      // the cost of a PASS, not of however many happened to run this time.
      if (consolidated.rounds > 0 && consolidated.inputs > 0) {
        recordDuration(
          "consolidate-pass",
          activeToken() ?? "default",
          Math.max(1, Math.round(consolidated.inputs / consolidated.rounds)),
          Math.round((performance.now() - runStartedAt) / consolidated.rounds),
        );
      }
      setResult({
        inputs: consolidated.inputs,
        txid: consolidated.txid,
        fee: consolidated.fee_sompi / 100_000_000,
        rounds: consolidated.rounds,
        more: consolidated.more,
      });
      successFeedback();
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setBusy(false);
      setEngineBusy(false);
      setStage(null);
      setMerged(null);
    }
  };

  return screenPortal(
    <div className="modalwrap" onClick={() => !busy && onClose()}>
      <div className="card modalcard consolidate-dialog" onClick={(event) => event.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{result ? t("consolidateDialog.titleDone") : t("consolidateDialog.title")}</h2>
        {result ? (
          <>
            <div className="msg ok">{t("consolidateDialog.done")}</div>
            <p className="muted small">{t("consolidateDialog.fee", { fee: formatAmount(result.fee) })}</p>
            {/* Saying "done" while the wallet is still too fragmented to pay is how
                a user ends up repeating this by hand and never being told why. */}
            {result.more && (
              <div className="msg warn small">{t("consolidateDialog.more")}</div>
            )}
            <div className="addr">{result.txid}</div>
            <button className="btn" onClick={onDone}>{t("consolidateDialog.doneBtn")}</button>
          </>
        ) : (
          <>
            <p className="muted small" style={{ marginTop: 0 }}>
              <Trans i18nKey="consolidateDialog.split" count={notesNow} components={{ b: <b /> }} />
            </p>
            <label style={{ marginTop: 6 }}>{t("consolidateDialog.holdMany")}</label>
            <div className="filterbar" style={{ marginBottom: 4 }}>
              {[1, 2, 3, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={"chip" + (targetNotes === n ? " on" : "")}
                  disabled={busy}
                  onClick={() => setTargetNotes(n)}
                >
                  {n}
                </button>
              ))}
            </div>
            {needSeed && (
              <>
                <label>{t("consolidateDialog.seedLabel")}</label>
                <SecretTextarea value={seedInput} onChange={(event) => setSeedInput(event.target.value)} placeholder={t("consolidateDialog.seedPlaceholder")} />
              </>
            )}
            {busy && <SendScene stage={stage ?? undefined} estimateMs={passEstimateMs} />}
            {/* Each pass is its own proof, so this runs for minutes on a very
                fragmented wallet. Report the work already banked — those
                transactions are broadcast and survive closing this dialog. */}
            {busy && (
              <p className="muted small" style={{ marginTop: 8 }}>
                {merged
                  ? t("consolidateDialog.merged", { notes: merged.notes, round: merged.round, count: expectedPasses })
                  : t("consolidateDialog.passOne", { passes: expectedPasses })}
                {" · "}
                {t("consolidateDialog.elapsed", { elapsed: formatElapsed(elapsed) })}
                {/* No estimate until a pass has finished: a number invented before we
                    have measured anything is exactly the kind of promise that makes a
                    slow operation feel broken when it overruns. */}
                {remainingSecs != null && ` · ${t("consolidateDialog.left", { remaining: formatElapsed(remainingSecs) })}`}
              </p>
            )}
            {error && <div className="msg err">{error}</div>}
            <div className="row">
              <button className="btn ghost" disabled={busy} onClick={onClose}>{t("consolidateDialog.cancel")}</button>
              <button className="btn" disabled={busy} onClick={() => void guardedRun("consolidate", run)}>
                {busy ? stage === "warming" ? t("consolidateDialog.preparing") : stage === "signing" ? t("consolidateDialog.signing") : stage === "broadcasting" ? t("consolidateDialog.broadcasting") : t("consolidateDialog.proving") : grow ? t("consolidateDialog.addNotes") : t("consolidateDialog.combine")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/// Show a flag only once it has held for `delayMs` — the mirror of
/// [`useMinDwell`]. Used for whole-view switches, where reacting to a single
/// poll would swap the entire card out and back.
/// Latch a flag ON until the caller resets it.
///
/// Used for "this send is confirmed": the daemon's view of a pending spend can
/// waver between polls (the nullifier is seen, then a status races a sync pass),
/// but a confirmation is not something that un-happens. Without the latch the
/// message under the outflow line alternated between "confirmed on-chain,
/// updating your balance shortly" and "broadcast (0-conf)" once a second, which
/// is what made "updating…" appear to strobe even after the line itself was
/// given a dwell.
function useLatch(on: boolean, reset: boolean) {
  const [latched, setLatched] = useState(false);
  useEffect(() => {
    if (reset) setLatched(false);
    else if (on) setLatched(true);
  }, [on, reset]);
  return latched && !reset;
}

/// [`useMinDwell`] for a money figure: while the notice is held open past the
/// value going to zero, keep showing the last real amount — otherwise the dwell
/// would render "0 ZKAS incoming" for its final seconds.
function useHeldAmount(amount: number, minMs = 4000) {
  const on = amount > 0.00000001;
  const shown = useMinDwell(on, minMs);
  const last = useRef(amount);
  useEffect(() => {
    if (on) last.current = amount;
  }, [on, amount]);
  return { shown, amount: on ? amount : last.current };
}

/// Seconds left in a chain scan, from the rate actually observed on this device.
/// The old copy promised "a few minutes"; a note-heavy wallet rescanning from
/// genesis takes over an hour, and being told "a few minutes" for an hour is how
/// a slow-but-healthy rebuild reads as a hang. Measure, don't guess. Returns null
/// until there is enough movement to quote honestly.
function useScanEta(scanned: number, total: number, active: boolean): number | null {
  const samples = useRef<{ t: number; n: number }[]>([]);
  const [eta, setEta] = useState<number | null>(null);
  useEffect(() => {
    if (!active || total <= 0) {
      samples.current = [];
      setEta(null);
      return;
    }
    const now = Date.now();
    const s = samples.current;
    // A fresh rescan walks the counter backwards — the old rate says nothing
    // about the new scan, so start over rather than blend them.
    if (s.length && scanned < s[s.length - 1].n) s.length = 0;
    if (!s.length || scanned !== s[s.length - 1].n) s.push({ t: now, n: scanned });
    // Rolling ~2-minute window, so the estimate tracks the rate right now rather
    // than an average dragged down by a slow start.
    while (s.length > 3 && now - s[0].t > 120_000) s.shift();

    // MEDIAN of the per-interval rates, not the endpoint average.
    //
    // The endpoint average is wrong here, and wrong in the direction that makes the
    // wallet lie. A scan does not advance evenly: resuming a checkpoint, skipping to a
    // birthday, or the first few cached pages all move the counter a long way in one
    // poll. Averaged end to end, that single burst sets the rate for the whole window —
    // reported live as "44.8% · about 1 minute left" when ~580,000 blocks remained and
    // the real answer was closer to nine minutes.
    //
    // A median is unmoved by one outlier interval, so a burst is ignored and the figure
    // reflects the rate the scan is ACTUALLY sustaining. Needs a few intervals to mean
    // anything, hence the sample floor — and saying nothing is always allowed.
    if (s.length < 4) return;
    const spanSecs = (now - s[0].t) / 1000;
    if (spanSecs < 20) return;
    const rates: number[] = [];
    for (let i = 1; i < s.length; i++) {
      const dt = (s[i].t - s[i - 1].t) / 1000;
      const dn = s[i].n - s[i - 1].n;
      if (dt > 0.5 && dn > 0) rates.push(dn / dt);
    }
    if (rates.length < 3) return;
    rates.sort((a, b) => a - b);
    const rate = rates[Math.floor(rates.length / 2)];
    if (!(rate > 0)) return;
    setEta(Math.round(Math.max(0, total - scanned) / rate));
  }, [scanned, total, active]);
  return eta;
}

/// Coarse on purpose — a scan rate wobbles, and a precise-looking figure that
/// keeps changing is less trustworthy than a rounded one that holds.
function fmtEta(secs: number): string {
  if (secs < 45) return i18n.t("fmtEta.underMinute");
  const m = Math.round(secs / 60);
  if (m < 60) return i18n.t("fmtEta.minutes", { m });
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? i18n.t("fmtEta.hoursMinutes", { h, m: rem }) : i18n.t("fmtEta.hours", { h });
}

/// Seconds elapsed since `on` became true; null while it is false. For states the
/// daemon reports no progress for, where the only honest figure is how long it has been.
function useElapsedWhile(on: boolean): number | null {
  const [secs, setSecs] = useState<number | null>(null);
  const since = useRef<number | null>(null);
  useEffect(() => {
    if (!on) {
      since.current = null;
      setSecs(null);
      return;
    }
    if (since.current == null) since.current = Date.now();
    const tick = () => setSecs(Math.floor((Date.now() - (since.current ?? Date.now())) / 1000));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [on]);
  return secs;
}

/// How long the status poll must keep failing before the balance is marked as not updating.
const STALL_AFTER_MS = 15_000;

/// Milliseconds since `value` last changed (0 on the render that sees it change). Read on every
/// render; the status poll re-renders about once a second, which is all the precision it needs.
function useSinceChange(value: unknown): number {
  const seen = useRef<{ value: unknown; at: number }>({ value, at: Date.now() });
  const now = Date.now();
  if (!Object.is(seen.current.value, value)) seen.current = { value, at: now };
  // A clock that stepped back reads as a long time: a stuck wallet is never hidden by it.
  // Only time on screen counts (see stillOnScreenFor): a wallet left for 15 minutes has not
  // been "stuck for 15 minutes" the moment it is reopened.
  return stillOnScreenFor(seen.current.at, now);
}

/// A daemon fault, said in words the person reading it can act on.
///
/// `status.error` was rendered verbatim: a red box reading
/// `rpc error: connection reset by peer` directly under a green "Ready" pill.
/// It is contradictory, it is untranslatable, and it names no action. The raw
/// text still matters when something is actually broken, so it is kept — one
/// disclosure away, where it helps whoever is diagnosing rather than alarming
/// whoever is not.
function friendlyDaemonError(msg: string): string {
  const m = msg.toLowerCase();
  // The node turning clients away is its OWN condition, not an unexplained
  // fault. It is the commonest thing a phone meets in "run on this phone" mode:
  // the engine dials a PUBLIC node, and a node serving a few hundred wallets
  // reaches its client cap and refuses the next one. gRPC reports that as
  // RESOURCE_EXHAUSTED, which matched nothing here and fell through to "hit a
  // problem while reading the chain" — a sentence that explains nothing and
  // sends people hunting for a node address to type, when the address was never
  // wrong and the fix is to retry or use the other node.
  if (/resource.?exhausted|too many clients|max.?clients|connection limit|server is busy/.test(m)) {
    return i18n.t("daemonError.nodeBusy");
  }
  if (/connection reset|connection refused|broken pipe|transport|rpc error|timed out|timeout|unavailable|eof/.test(m)) {
    return i18n.t("daemonError.network");
  }
  return i18n.t("daemonError.generic");
}

function BalanceHero({
  status,
  txs,
  stalled,
  onManageNotes,
  down,
  downError,
  onRetry,
}: {
  status: Status;
  txs: LocalTx[];
  stalled?: boolean;
  onManageNotes?: () => void;
  /** The wallet cannot be reached: no connection at all, or the service does not answer. */
  down?: "offline" | "service" | null;
  downError?: string | null;
  onRetry?: () => void;
}) {
  // NB: every hook here runs BEFORE the `restoring` early return below. That
  // return comes and goes with the daemon's scan state, so a hook placed after
  // it would change hook order between renders — React's "rendered fewer hooks
  // than expected" crash, on exactly the path a user hits after a restart.
  const { t } = useTranslation();
  const syncing = useMinDwell(!status.synced, 5000);
  const warming = useMinDwell(!!status.warming, 6000);
  // How long this wallet has been getting ready. The daemon publishes no progress for
  // it, so the honest thing to show is elapsed time — see `status.ts`.
  const warmingSeconds = useElapsedWhile(warming);
  // How long the scan cursor has stood still: a retrying note is only a problem after a while.
  const sinceProgress = useSinceChange(status.scanned_blocks);
  // The displayed balance folds in what the CHAIN has already confirmed but the
  // wallet's tree has not ingested yet (the daemon's 0-conf preview of the
  // unsettled window), so a received payment lands here seconds after it is mined.
  const pendingIn = pendingInFc(status);
  const pendingOut = pendingOutFc(status);
  const pendingChange = pendingChangeFc(status);
  // Outflow is known two ways: this device's own record of a just-broadcast send,
  // and the daemon seeing our nullifier on-chain. Take the larger rather than the
  // sum — they describe the same spend, and adding them would debit it twice.
  const localOut = pendingTotal(txs);
  const outflow = Math.max(pendingOut, localOut);
  // Both money notices dwell, so a value that blinks to zero between polls does
  // not blink the whole line out of the layout under the user's eyes.
  // 10s: long enough that a notice reads as a state, not a blink.
  const inNotice = useHeldAmount(pendingIn, 10_000);
  const outNotice = useHeldAmount(outflow, 10_000);
  const changeNotice = useHeldAmount(pendingChange, 10_000);
  // Whether the outgoing send has been seen on-chain. Latched for as long as the
  // notice is up, so the wording cannot oscillate under the user.
  const outConfirmed = useLatch(
    pendingOut > 0 || txs.some((t) => t.pending && (t.confs ?? 0) >= 1),
    !outNotice.shown,
  );
  // While the daemon is still LOADING a wallet it reports scanned_blocks 0 — it has
  // not rebuilt the entry yet, it is not starting over. Painting that as 0% was read
  // as "my sync restarted from zero" every time the app was reopened (a phone's
  // engine reloads from its checkpoint on every cold start, and the load can take a
  // while). Show the last progress we actually saw, labelled as resuming, until the
  // daemon reports real numbers again.
  const resumeFrom = (() => {
    if (!(status.loading && status.scanned_blocks === 0)) return null;
    const c = loadStatusCache();
    return c && c.scanned_blocks > 0 && c.chain_len > 0 ? c : null;
  })();
  const shownScanned = resumeFrom ? resumeFrom.scanned_blocks : status.scanned_blocks;
  const shownChainLen = resumeFrom ? resumeFrom.chain_len : status.chain_len;
  // Of THIS wallet's scan (birthday to tip), not of the chain since genesis — see `scanFrom`.
  const scanFrom = status.birthday ?? resumeFrom?.birthday ?? null;
  const pct = Math.round((scanFraction(shownScanned, shownChainLen, scanFrom) ?? 0) * 100);
  // The daemon has not rebuilt this wallet's state yet — it reports zeros because it
  // does not KNOW the balance, not because the balance is zero. Never render those
  // zeros as a balance; fall back to the last figure it gave us.
  // IMMEDIATE, deliberately. I briefly delayed this by 2s to stop the card
  // flapping — which opened a two-second window where the daemon's "I don't know
  // yet" zeros rendered as the user's balance. Telling somebody their coins are
  // gone, even for two seconds, is far worse than a card that changes twice; the
  // whole point of the snapshot below is that this state NEVER shows a zero.
  const restoring = status.scanned_blocks === 0 && !status.synced;
  const snap = loadSnapshot();
  // A scan in progress reports the value found SO FAR, climbing from zero to the
  // real total. Rendering that as the balance is how a healthy rescan reads as a
  // theft: a pool wallet mid-rebuild showed "29,703 ZKAS" under a small "syncing
  // 5%" while the true figure was 423,997. So while the running count is still
  // below the last confirmed figure, the confirmed figure stays the headline and
  // the partial is labelled as progress.
  const partialFc = parseFloat(status.balance_fc || "0");
  // A wallet that has never finished a scan has no snapshot — `saveSnapshot` runs
  // only for a SYNCED wallet, and rightly so. But that left the first scan, which is
  // the longest and most anxious one a user ever sits through, as the ONE case with
  // no protection: with no snapshot to compare against, this fell through to the
  // settled card below and rendered the climbing partial as the headline balance
  // under a small "syncing 44%". That is the exact failure the comment above
  // describes — a healthy scan reading as a theft — just reached by the other door.
  // Reported live 2026-08-07: "34.75 ZKAS · 2 shielded notes · syncing 44%", where
  // 34.75 was a fraction of the real figure.
  //
  // So: while a scan is genuinely incomplete and we have nothing confirmed to show,
  // present it as progress, never as a balance.
  const firstScan = !snap;
  const rebuilding = !status.synced && (restoring || firstScan || (!!snap && partialFc < snap.balanceFc * 0.995));
  const eta = useScanEta(status.scanned_blocks, status.chain_len, !status.synced);
  // One model decides what state this wallet is in and how to name it — see
  // `status.ts`. The booleans above still drive WHICH card renders (they encode
  // hard-won detail about partial counts); `view` supplies every word the user
  // reads, so the wording cannot drift between branches again.
  // A viewer must never be told the balance is "ready to spend". The daemon
  // answers spend-readiness for the WALLET, and a watch-only wallet is perfectly
  // spend-ready — from the device that holds the seed. This one does not, so the
  // card would offer a figure that Send is not even there to accept.
  const view = walletStatus({
    browserMode: browserModeChosen(),
    online: true, // this card only renders once a poll has produced a status
    synced: status.synced,
    spendReady: isWatchOnly() ? false : status.spend_ready,
    scannedBlocks: shownScanned,
    chainLen: shownChainLen,
    scanFrom,
    warming: !!status.warming,
    loading: !!status.loading,
    loadingReason: status.loading_reason ?? null,
    downloadPct: status.download_pct ?? null,
    nodeConnected: status.node_connected,
    blocksBehind: status.blocks_behind,
    // Any coin at all, settled or on its way: with none, an up-to-date wallet that cannot spend
    // yet is simply ready to receive (status.ts), not "finishing up".
    holdsCoins: !noCoinsYet(status),
    haveConfirmedBalance: !!snap,
    etaSeconds: eta,
    warmingSeconds,
    warmingPct: status.warming_pct ?? null,
    warmingEtaSeconds: status.warming_eta_secs ?? null,
  });
  const pendingCount = txs.filter((t) => t.pending).length;
  const offline = view.phase === "offline";
  // A daemon fault (not a progress note it happens to put in the same field).
  // A fault at once; a note about something the service is already retrying only once the
  // wallet has stood still for NOT_MOVING_MS (status.ts `daemonNoteKind`).
  const problem = daemonNoteIsProblem(status.error, sinceProgress);
  const slowNode = problem && isSlowNodeNote(status.error);
  // The change owed back by our own in-flight send is part of the headline: the
  // daemon already debited the whole input note, so leaving it out reads as the
  // money being gone for the seconds until the send is mined — the "balance goes
  // to 0 after a small send" report. Never spendable until it settles.
  const shownBal = Math.max(0, parseFloat(status.balance_fc || "0") + pendingIn + pendingChange - outflow);
  // Spendable now vs still-maturing (shielded anchor depth ~10 min). Incoming 0-conf
  // value and pending change are NOT spendable yet, so they only count toward maturing.
  const maturing = maturingFc(status) + pendingIn + pendingChange;
  const spendable = spendableFc(status) - outflow;
  // What the change / arriving line already names, so the maturing line does not repeat it.
  const explained = changeNotice.shown ? changeNotice.amount : inNotice.shown ? inNotice.amount : 0;
  const arrivingRest = Math.max(0, maturing - explained);
  // When the next settling coin (the change from a payment, most often) can be spent: the
  // engine's figure, or an estimate from this device's newest send (sendstate.ts). A balance
  // that reads "0 ready" for ten minutes after a payment needs this said, not left to guess.
  const settleEta = settlingEtaSecs(status, txs);
  // MUST be called before the `restoring` early return: a hook below it renders
  // only on some renders, and the moment "restoring" flips off React throws
  // #310 (more hooks than the previous render) and takes the whole UI down.
  const animBal = useCountUp(shownBal);
  /// Decimal places for the count-up, taken from where it is GOING.
  ///
  /// The tween rendered `trimFc(animBal.toFixed(8))`, and trimming only removes
  /// TRAILING zeros — so mid-flight the string was full precision. Counting
  /// 12.7 -> 14.51 rendered 4, 11, 8, 11 then 5 characters: the largest number on
  /// screen, centred at up to 48px, swelling about 180px wide and snapping back,
  /// twice, every time money arrives. `tabular-nums` equalises digit WIDTHS, not
  /// digit COUNTS, so it could not help. Fixing the precision turns the count-up
  /// from something that looks like a rendering fault into the thing it was
  /// written to be.
  ///
  /// Two decimals, cut, unless the figure was tapped for the exact amount (balanceDecimals).
  const [exactBal, setExactBal] = useState(false);
  const balanceDp = balanceDecimals(shownBal, exactBal);
  const price = useZkasPrice();
  const hide = useHideBalances();
  /// An amount printed in the hero's notice lines, masked when balances are hidden.
  ///
  /// These sit DIRECTLY UNDER the masked balance and were printing the exact figure
  /// in accent colour — so the eye toggle hid `12.70` on one line and a bright
  /// "+12.70 arriving" appeared on the next. The notice still says what happened;
  /// only the number goes.
  const noticeAmt = (v: number) => (hide ? MASK : formatAmount(v));

  const where = useConnLabel();
  // The reveal runs once after an accepted PIN, and each time the eye opens the amounts.
  const [revealKey, setRevealKey] = useState(() => (takeReveal() ? 1 : 0));
  const wasHidden = useRef(hide);
  useEffect(() => {
    if (wasHidden.current && !hide) setRevealKey((n) => n + 1);
    wasHidden.current = hide;
  }, [hide]);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const open = () => setSheet(true);
    window.addEventListener("zkas-open-status", open);
    return () => window.removeEventListener("zkas-open-status", open);
  }, []);
  // The scan percent as shown: it never goes down while one scan runs, and it never reads 100
  // before the wallet says it is synced. One decimal under 10%, whole numbers above.
  // The scan and the first-payment preparation are two runs, each with its own ratchet: the
  // preparation runs after the scan is synced, so a reset on `synced` alone left it unguarded.
  const pctSeen = useRef<{ key: string; max: number }>({ key: "", max: 0 });
  const warmPct = view.phase === "almost-ready" && view.pct != null ? view.pct : null;
  const pctKey = `${activeToken() ?? ""}:${scanFrom ?? 0}:${warmPct != null ? "warm" : "scan"}`;
  if ((status.synced && warmPct == null) || pctSeen.current.key !== pctKey) pctSeen.current = { key: pctKey, max: 0 };
  // The last stretch of a scan (under SHORT_GAP_BLOCKS) has no percent of its own, so a run that
  // has been showing one would drop its number and its bar at 90% and sit on a bare "Catching up".
  // A run already under way keeps counting to the end instead.
  const tailPct =
    warmPct == null && !view.pctFine && view.phase === "catching-up" && !status.synced && pctSeen.current.max > 0
      ? (scanFraction(shownScanned, shownChainLen, scanFrom) ?? 0) * 100
      : null;
  const rawPct = warmPct ?? (view.pctFine ? parseFloat(view.pctFine) : tailPct);
  if (rawPct != null && Number.isFinite(rawPct)) pctSeen.current.max = Math.max(pctSeen.current.max, Math.min(rawPct, 99.9));
  const pctNow = rawPct == null ? null : pctSeen.current.max;
  const pctStr = pctNow == null ? null : pctNow < 10 ? formatPercent(Math.floor(pctNow * 10) / 10, 1) : formatPercent(Math.min(99, Math.floor(pctNow)), 0);

  // What the figure is. A number the wallet cannot vouch for right now is drawn muted and
  // says how old it is; a scan's running count says "so far". Never a stale number in full ink.
  const unreachable = !!down;
  const stale = unreachable || offline || problem || !!stalled;
  const soFar = rebuilding && !snap && !stale;
  const headline = rebuilding ? (snap ? snap.balanceFc : partialFc) : shownBal;
  // The figure as drawn: the count-up while it runs, cut (never rounded) to figDp places.
  const figDp = rebuilding ? balanceDecimals(headline, exactBal) : balanceDp;
  const figDash = rebuilding && !snap && !!resumeFrom;
  // A tap shows every decimal, a second tap the short figure again. Only when there is more to show.
  const figTap = !hide && !figDash && balanceDecimals(headline, true) > balanceDecimals(headline);
  const toggleExact = () => setExactBal((v) => !v);
  const settled = !rebuilding && !stale && view.phase !== "opening";
  const ageMs = snap?.ts && stale ? snap.ts : null;
  const ageText = ageMs ? t("balanceHero.asOf", { time: new Date(ageMs).toDateString() === new Date().toDateString() ? fmtClock(ageMs) : fmtTime(ageMs) }) : "";
  const fiat = !hide && fmtFiat(headline, price);
  const viewer = isWatchOnly();

  // ONE line says what the wallet is doing. Priority: a problem, then the sync state, then
  // money on its way out, then money arriving, then "Ready".
  type Line = { tone: "ok" | "busy" | "warn"; text: string; right?: string | null; retry?: boolean };
  // Incoming 0-conf value (mined or in the mempool, not yet in the wallet's own count).
  const arrivingNow = !changeNotice.shown && inNotice.shown && !ownActivityExplainsRise(txs) ? inNotice.amount : 0;
  const arrivingAmt = changeNotice.shown ? 0 : inNotice.shown && !ownActivityExplainsRise(txs) ? inNotice.amount : arrivingRest > 0.00000001 && !ownActivityExplainsRise(txs) ? arrivingRest : 0;
  const line: Line = (() => {
    if (unreachable) return down === "offline" ? { tone: "warn", text: t("status.lineOffline"), retry: true } : { tone: "warn", text: t("status.lineNotUpdating") };
    if (slowNode && !offline && !stalled) return { tone: "warn", text: t("status.lineNodeSlow") };
    if (offline || problem || stalled) return { tone: "warn", text: t("status.lineNotUpdating") };
    if (view.phase === "opening") return { tone: "busy", text: view.label };
    // Money arriving while the wallet catches up: the service previews the newest blocks above its
    // cursor, so a payment shows the moment it is mined, not when the scan gets there. That is what
    // the person is waiting for; the scan's progress stays on the right and in the bar.
    if ((view.phase === "setting-up" || view.phase === "catching-up") && arrivingNow > 0)
      return { tone: "busy", text: t("status.lineArriving", { amount: noticeAmt(arrivingNow) }), right: pctStr };
    if (view.phase === "setting-up") return { tone: "busy", text: pctStr ? t("status.lineFinding", { pct: pctStr }) : t("status.lineFindingBare"), right: view.eta };
    if (view.phase === "catching-up") return view.canSpend ? { tone: "busy", text: view.label } : { tone: "busy", text: pctStr ? t("status.lineCatchingUp", { pct: pctStr }) : view.label, right: view.eta };
    if (view.phase === "almost-ready") return { tone: "busy", text: pctStr ? t("status.lineGettingReady", { pct: pctStr }) : view.label, right: view.eta };
    if (outNotice.shown)
      return {
        tone: "ok",
        text: outConfirmed
          ? t("balanceHero.sentConfirmed", { amount: noticeAmt(outNotice.amount) })
          : pendingCount > 1
            ? t("balanceHero.sentOnWayMany", { amount: noticeAmt(outNotice.amount), n: pendingCount })
            : t("balanceHero.sentOnWay", { amount: noticeAmt(outNotice.amount) }),
      };
    if (changeNotice.shown)
      return {
        tone: "ok",
        text: settleEta != null
          ? t("balanceHero.changeReturningEta", { amount: noticeAmt(changeNotice.amount), eta: formatDuration(settleEta) })
          : ownActivityExplainsRise(txs) ? t("balanceHero.changeFromPayment", { amount: noticeAmt(changeNotice.amount) }) : t("balanceHero.changeOwnTx", { amount: noticeAmt(changeNotice.amount) }),
      };
    if (inNotice.shown && ownActivityExplainsRise(txs))
      return { tone: "ok", text: settleEta != null ? t("balanceHero.changeReturningEta", { amount: noticeAmt(inNotice.amount), eta: formatDuration(settleEta) }) : t("balanceHero.changeFromPayment", { amount: noticeAmt(inNotice.amount) }) };
    // The change of our own payment, mined and maturing: it is in the balance but not in
    // "ready", and nothing above names it. Said with the wait, so "0 ready" is not a mystery.
    if (arrivingRest > 0.00000001 && ownActivityExplainsRise(txs))
      return {
        tone: "ok",
        text: settleEta != null
          ? t("balanceHero.changeReturningEta", { amount: noticeAmt(arrivingRest), eta: formatDuration(settleEta) })
          : t("balanceHero.changeFromPayment", { amount: noticeAmt(arrivingRest) }),
      };
    if (arrivingAmt > 0)
      return {
        tone: "ok",
        text: status.maturing_eta_secs
          ? t("status.lineArrivingEta", { amount: noticeAmt(arrivingAmt), eta: formatDuration(status.maturing_eta_secs) })
          : t("status.lineArriving", { amount: noticeAmt(arrivingAmt) }),
      };
    const withWhere = (key: "status.lineReady" | "status.lineReadyToReceive" | "status.lineViewOnly" | "status.lineUpToDate", bare: string) => (where ? t(key, { where }) : bare);
    if (viewer) return { tone: "ok", text: withWhere("status.lineViewOnly", t("app.viewOnly")) };
    if (!view.canSpend && view.label === t("status.readyToReceiveLabel")) return { tone: "ok", text: withWhere("status.lineReadyToReceive", view.label) };
    if (!view.canSpend) return { tone: "ok", text: withWhere("status.lineUpToDate", view.label) };
    return { tone: "ok", text: withWhere("status.lineReady", view.label) };
  })();
  // The hairline: only while a scan with a known position runs. Its slot is always there.
  const barOn = line.tone === "busy" && pctNow != null;
  // What happened, whether the money is safe, what to do: the sheet's one paragraph.
  const detailText = unreachable
    ? down === "offline"
      ? t("status.offlineFull")
      : t("status.serviceDownFull", { where: where || t("connectionButton.walletService") })
    : offline
      ? view.detail
      : slowNode
        ? t("status.nodeSlowFull")
        : problem
        ? friendlyDaemonError(status.error ?? "")
        : stalled
          ? t("status.serviceDownFull", { where: where || t("connectionButton.walletService") })
          : view.detail;
  const technical = [
    view.progress ? t("balanceHero.blockOf", { scanned: fmtCount(view.progress.scanned), total: fmtCount(view.progress.total) }) : "",
    rebuilding && !resumeFrom ? t("balanceHero.foundSoFar", { amount: noticeAmt(partialFc) }) : "",
    resumeFrom ? t("balanceHero.resuming", { block: fmtCount(resumeFrom.scanned_blocks) }) : "",
    problem ? (status.error ?? "") : "",
    unreachable && downError ? downError : "",
  ].filter(Boolean);

  return (
    <div className={"card balance" + (settled ? "" : " unsettled") + (stale ? " stale" : "")}>
      <div className="balance-label">
        <Lock size={14} strokeWidth={2} aria-hidden="true" />
        {t("balanceHero.label")}
      </div>
      <div
        className={"amt" + (figTap ? " amt-tap" : "")}
        {...(figTap
          ? {
              role: "button",
              tabIndex: 0,
              "aria-pressed": exactBal,
              title: exactBal ? undefined : formatAmount(headline.toFixed(8)) + " ZKAS",
              onClick: toggleExact,
              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                toggleExact();
              },
            }
          : {})}
      >
        {hide ? (
          <span className="amt-hidden">{MASK}</span>
        ) : figDash ? (
          <span className="amt-num">—</span>
        ) : (
          <BalanceFigure revealKey={revealKey} text={formatAmount((rebuilding ? headline : animBal).toFixed(8), figDp)} dp={figDp} />
        )}
        <span className="unit"> ZKAS</span>
        {soFar && !hide && <span className="amt-sofar">{t("balanceHero.soFar")}</span>}
      </div>
      {/* Always rendered, so hiding the balance or losing the price cannot move the page. */}
      <div className="balance-fiat" aria-hidden={!fiat && !ageText ? true : undefined}>
        {fiat ? <FiatFigure zkas={headline} price={price} /> : null}
        {fiat && ageText ? " · " : null}
        {ageText || (fiat ? null : " ")}
      </div>
      <button type="button" className={"status-line " + line.tone} onClick={() => setSheet(true)} aria-haspopup="dialog" aria-label={t("status.sheetTitle") + ": " + line.text}>
        <span className={"status-dot" + (line.tone === "ok" ? "" : line.tone === "warn" ? " warn" : " busy")} aria-hidden="true" />
        {/* Read out when the state changes, not once a second: the percent is kept out of
            what assistive tech hears as a change (the button's label carries it on focus). */}
        <span className="status-text" role="status">
          {pctStr && line.text.includes(pctStr) ? (
            <>
              {line.text.slice(0, line.text.indexOf(pctStr))}
              <span aria-hidden="true">{pctStr}</span>
              {line.text.slice(line.text.indexOf(pctStr) + pctStr.length)}
            </>
          ) : (
            line.text
          )}
        </span>
        {line.right ? <span className="status-right">{line.right}</span> : null}
        {line.retry ? (
          <span className="status-right status-retry">{t("status.retry")}</span>
        ) : (
          <ChevronRight className="status-chev dir-icon" size={18} aria-hidden="true" />
        )}
      </button>
      <div
        className={"syncbar hairline" + (barOn ? " on" : "")}
        role={barOn ? "progressbar" : undefined}
        aria-valuenow={barOn ? Math.floor(pctNow ?? 0) : undefined}
        aria-valuemin={barOn ? 0 : undefined}
        aria-valuemax={barOn ? 100 : undefined}
        aria-label={barOn ? t("balanceHero.ariaSync") : undefined}
        aria-hidden={barOn ? undefined : true}
      >
        <div className="syncbar-fill" style={{ transform: `scaleX(${barOn ? Math.max(2, pctNow ?? 0) / 100 : 0})` }} />
      </div>
      {sheet && (
        <Sheet onClose={() => setSheet(false)} labelledBy="status-sheet-title" className="status-sheet">
          <h2 id="status-sheet-title" className="sheet-title">{t("status.sheetTitle")}</h2>
          <div className={"status-sheet-line " + line.tone}>
            <span className={"status-dot" + (line.tone === "ok" ? "" : line.tone === "warn" ? " warn" : " busy")} aria-hidden="true" />
            <b>{line.text}</b>
            {line.right ? <span className="muted">{line.right}</span> : null}
          </div>
          <p className="status-sheet-detail">{detailText}</p>
          {/* Where the scan runs decides what the wait asks of the user. */}
          {!stale && !status.synced && !browserModeChosen() && !embeddedChosen() && !isDesktop() && <p className="muted small">{t("status.hostedReading")} {t("balanceHero.keepsGoing")}</p>}
          {(stale || unreachable) && (
            <div className="status-sheet-actions">
              <button className="btn" onClick={() => { setSheet(false); onRetry?.(); }}>
                {t("setup.retry")}
              </button>
              {unreachable && embeddedChosen() && <RestartEngineButton />}
            </div>
          )}
          {status.missing_history && (
            <div className="msg warn small">
              {status.history_from_daa != null ? (
                <Trans i18nKey="balanceHero.lowerBoundFrom" values={{ block: fmtCount(status.history_from_daa) }} components={{ b: <b /> }} />
              ) : (
                <Trans i18nKey="balanceHero.lowerBound" components={{ b: <b /> }} />
              )}
            </div>
          )}
          <dl className="detail-rows">
            <div className="detail-row">
              <dt>{t("status.rowReady")}</dt>
              <dd className="mono">{t("send.zkasAmount", { amount: noticeAmt(Math.max(0, spendable)) })}</dd>
            </div>
            {maturing > 0.00000001 && (
              <div className="detail-row">
                <dt>
                  {t("status.rowArriving")}
                  <small>{settleEta != null ? formatDuration(settleEta) : !status.synced && pendingIn > 0 ? t("status.rowArrivingBehind") : t("status.rowArrivingHint")}</small>
                </dt>
                <dd className="mono">{t("send.zkasAmount", { amount: noticeAmt(maturing) })}</dd>
              </div>
            )}
            {outflow > 0.00000001 && (
              <div className="detail-row">
                <dt>{t("status.rowOnWay")}</dt>
                <dd className="mono">{t("send.zkasAmount", { amount: noticeAmt(outflow) })}</dd>
              </div>
            )}
          </dl>
          <div className="detail-nav">
            {onManageNotes && (status.note_count ?? 0) >= 2 && (
              <button type="button" className="nav-row" aria-label={t("app.notesAria")} onClick={() => { setSheet(false); onManageNotes(); }}>
                <span>{t("status.rowCoins")}</span>
                <span className="nav-row-value">{hide ? MASK : status.note_count}</span>
                <ChevronRight className="dir-icon" size={18} aria-hidden="true" />
              </button>
            )}
            <button type="button" className="nav-row" onClick={() => { setSheet(false); window.dispatchEvent(new Event("zkas-open-connection")); }}>
              <span>{t("status.rowRunsOn")}</span>
              <span className="nav-row-value">{where}</span>
              <ChevronRight className="dir-icon" size={18} aria-hidden="true" />
            </button>
          </div>
          {technical.length > 0 && (
            <details className="setup-advanced status-technical">
              <summary>{t("status.technical")}</summary>
              {technical.map((line2, i) => (
                <p key={i} className="muted small" style={{ overflowWrap: "anywhere" }}>{line2}</p>
              ))}
            </details>
          )}
        </Sheet>
      )}
    </div>
  );
}

/// Phone: the engine runs inside the app, and reloading the page does not restart it (the
/// native process survives a WebView reload). This stops and starts it in place.
function RestartEngineButton() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button
        className="btn ghost"
        disabled={busy}
        onClick={() =>
          void (async () => {
            setBusy(true);
            setError("");
            try {
              await stopEmbedded();
              const url = await ensureEmbedded();
              if (url) setBase(url);
              location.reload();
            } catch (cause) {
              setError(failureText(cause));
              setBusy(false);
            }
          })()
        }
      >
        {busy ? t("setup.checking") : t("setup.restartEngine")}
      </button>
      {error && <div className="msg err" role="alert">{error}</div>}
    </>
  );
}

/// Where the wallet runs, in one word ("Web", "This browser", "My node"): computed by
/// ConnectionButton, which owns the facts, and read by the status line.
let connLabelNow = "";
const connLabelSubs = new Set<() => void>();
function publishConnLabel(label: string): void {
  if (label === connLabelNow) return;
  connLabelNow = label;
  connLabelSubs.forEach((f) => f());
}
function useConnLabel(): string {
  return useSyncExternalStore(
    (l) => {
      connLabelSubs.add(l);
      return () => connLabelSubs.delete(l);
    },
    () => connLabelNow,
    () => connLabelNow,
  );
}

// One-time seed backup, shown right after creation. Rendered at the App level so
// the periodic status poll can't unmount it — it stays until the user dismisses it.

/// "Add another wallet" — the next ACCOUNT of the device's recovery phrase.
///
/// This is the payoff of the phrase model: the new wallet is independent and
/// unlinkable on-chain, but it needs NO new backup, because the same twelve words
/// already restore it. A device with no master phrase (only legacy wallets) keeps
/// the old behaviour: a fresh, independent wallet.
/// "Add separate wallet" — a brand-new independent wallet with its OWN recovery
/// phrase. Chosen when the user wants a wallet that is NOT covered by the backup
/// they already made (a different person, a different purpose, a different risk).
/// The new token starts empty, so onboarding runs and creates + backs up its phrase.
function addSeparateWallet(): void {
  addWallet();
  location.reload();
}

/// Persist a device seed and WAIT for it to actually land.
///
/// `setDeviceSeed` seals asynchronously when the app lock is on and returns
/// immediately, which is fine mid-session but fatal just before a reload: the
/// page can tear down before the seal completes and the new wallet comes back
/// with no key at all. Anything that reloads must await this instead.
/** `forToken` stores the key against a wallet that is not the active one — used
 *  when a new account is created in the background. The work is `persistSeedFor`
 *  (lib/deviceseed.ts): this copy wrote the plain key to the ACTIVE wallet's slot
 *  whatever `forToken` said, which is how "Add account" overwrote the first wallet's key. */
export async function persistDeviceSeed(seed: string, forToken?: string): Promise<boolean> {
  return persistSeedFor(seed, forToken);
}

/// healKeySlots has run to the end in this page / is running now (see the effect in App).
let keySlotsHealed = false;
/// The automatic phone search (lib/keyrecovery.ts) has run in this page.
let phoneSearched = false;
let keySlotsHealing = false;

/// healKeySlots, once per page to the end: from the App effect when the seeds are readable, and
/// (applock `onSeedsOpened`) inside a typed unlock under "Require PIN for payments and keys",
/// where the seeds are open only until the PIN's action is done. A run the lock cut short
/// (`complete: false`) is run again at the next chance.
async function healKeySlotsOnce(): Promise<HealReport | null> {
  if (keySlotsHealed || keySlotsHealing) return null;
  if (viewOnlySession() || (isLockEnabled() && !seedsHeld())) return null;
  keySlotsHealing = true;
  try {
    // Bounded: inside an unlock this is waited for, and a registration may hang on a slow service.
    const r = await healKeySlots((token, secret, address) =>
      Promise.race([reRegisterHere(token, secret, address), new Promise<boolean>((done) => setTimeout(() => done(false), 15_000))]),
    );
    if (r.complete) keySlotsHealed = true;
    noteHeal(r);
    if (r.refiled.length || r.reRegister.length) {
      console.info(`wallet keys: ${r.refiled.length} refiled, ${r.reRegister.length} registered again`);
      announceKeysChanged();
    }
    // A wallet the heal could not give a key (its only copy was overwritten, and it is not an
    // account of the phone's phrase): look for the old copy in this app's own storage history
    // (Android, lib/keyrecovery.ts), once per page. Counts only are logged, never a key.
    // Not inside a typed PIN ("Require PIN for payments and keys"): the search can take seconds and
    // the owner is waiting for a payment there. The button next to the no-key message runs it.
    if (r.complete && !phoneSearched && phoneSearchAvailable() && !pinPolicyOn()) {
      phoneSearched = true;
      const s = await searchPhoneForLostKeys().catch(() => null);
      if (s) {
        noteSearch(s.outcome, s.recovered.length, s.stillMissing);
        if (s.recovered.length) {
          console.info(`wallet keys: ${s.recovered.length} found again in this phone's storage`);
          announceKeysChanged();
          return { ...r, refiled: [...r.refiled, ...s.recovered] };
        }
      }
    }
    return r;
  } catch {
    return null;
  } finally {
    keySlotsHealing = false;
  }
}
onSeedsOpened(async () => {
  await healKeySlotsOnce();
});

/// healKeySlots' re-registration (lib/deviceseed.ts `ReRegister`): register `secret`'s viewing key
/// under `token` again, but ONLY on the service that already holds that wallet. `api.watch` goes to
/// the service configured NOW, so a wallet last served by another one (an own server, the hosted
/// service before a switch, a wallet the registry has no service for) is refused: its viewing key
/// must not be handed to a service that never had it. Browser mode registers in the page.
export async function reRegisterHere(token: string, secret: string, address: string): Promise<boolean> {
  const w = listAllWallets().find((x) => x.token === token);
  if (!w) return false;
  if (!browserModeChosen() && (!w.base || normBase(w.base) !== normBase(getBase()))) return false;
  const { address: got } = await api.watch(await fvkHex(secret), birthdayOfToken(token) || knownBirthday(address), token);
  return got === address;
}

/// Undo `persistDeviceSeed` for a wallet whose registration failed: the plain copy, the
/// "sealing failed" flag and, with an app lock on, the sealed copy in the lock record. Only the
/// plain copy was removed, so with a lock on the sealed seed stayed and the slot was stuck
/// ("this device already holds a key") (rc34 audit P1-3). The slot's previous key, parked as a
/// stray when the new one was stored, is never touched (it is not this attempt's key).
export function rollbackStoredKey(token: string | null): void {
  rollbackSeedFor(token || readLocal("wallet_token") || "default");
}

/// After restoring a PHRASE backup, bring back the accounts it covered (1..highest).
///
/// The backup records how many accounts the device had; each is re-derived and
/// re-registered under a fresh token exactly as "Add account" does, then the
/// active wallet is put back to the one that was restored. Before this a phrase
/// restore re-established only account 0 and every other account — and its
/// balance — simply did not appear, which reads as "my money is gone".
/// Returns the accounts it could NOT bring back.
///
/// Every failure here used to be swallowed — "best-effort: a missing account can still be
/// added by hand, in order" — which is true and also silent. A restore of a five-account
/// phrase could produce four wallets and say nothing, leaving the fifth account's funds
/// invisible until the user happened to add that account by hand, in the right order, without
/// having been told it was missing. `api.watch` is the step that fails: it allows 180s and a
/// cold load on the hosted daemon is p99 168s, so a timeout here is ordinary, not exotic.
///
/// The rest of this app reports partial success rather than hiding it — PartialSendError for a
/// payment that went out in pieces, "showing the most recent N of TOTAL" for a truncated
/// history. This brings a partial restore up to that standard.
async function recreatePhraseAccounts(phrase: string, wanted: number[], birthday: number): Promise<number[]> {
  const failed: number[] = [];
  if (!wanted.length || !isPhraseSecret(phrase)) return failed;
  const home = activeToken();
  // Accounts this device ALREADY has. Without this check a restore onto a
  // device that still holds the same phrase minted a second token for every
  // account it already had: six registry rows where there were three, three
  // pairs sharing an address, and the duplicates with no address in the
  // switcher. Reproduced by "Add separate wallet" -> "Restore from a backup
  // file" with the phrase already on the device.
  const present = new Set(
    listAllWallets()
      .map((w) => accountOf(w.token))
      .filter((n): n is number => n !== null),
  );
  for (const account of wanted) {
    if (account <= 0 || present.has(account)) continue;
    try {
      const secret = await accountSeedHex(phrase, account);
      const fvk = await fvkHex(secret);
      // Inactive: this loop used to switch the app to each account as it went,
      // so a restore walked the user through every wallet it created.
      const token = addWallet(false);
      if (!(await persistDeviceSeed(secret, token))) {
        unregisterWallet(token);
        failed.push(account);
        continue;
      }
      const { address } = await api.watch(fvk, birthday, token);
      // Labelled once it exists, which is also what spends the index.
      setAccountOf(token, account);
      rememberBirthday(birthday, address);
      // Record THIS account's own address against its own token, here, where
      // both are known for certain. Without it the row sat in "Your wallets"
      // with no address until some later poll filled one in — and that poll
      // attributed whatever it got to whichever token happened to be active,
      // which during this very loop is a different one every iteration.
      ensureRegistered(token, address);
    } catch {
      // Still best-effort — one account failing must not abandon the others — but recorded,
      // so the caller can say which are missing instead of leaving it to be noticed.
      failed.push(account);
    }
  }
  // No switch back. This used to restore `home` because the loop activated each wallet
  // as it minted it; it now mints them inactive (`addWallet(false)`), so the active
  // wallet never moves and switching to it was a no-op.
  //
  // Worth removing rather than leaving: it was the ONLY switchWallet in the app not
  // followed by a reload, and the status merge above reasons from "every path that
  // changes wallet reloads the page" when it lets a previous poll fill in an address.
  // A no-op switch did not break that, but it made the invariant look false to anyone
  // checking, and the next person to make this path actually switch would have
  // inherited a silent "new wallet shows the old one's address".
  void home;
  return failed;
}

/// How long "Add account" waits for the daemon before giving up. The watch
/// endpoint allows 180s, which is right for a background registration and
/// wrong for a button somebody is watching.
const ADD_ACCOUNT_TIMEOUT_MS = 45_000;

async function addAccountWallet(): Promise<void> {
  const phrase = masterMnemonic();
  if (!phrase) {
    // No phrase on this device (only a legacy hex wallet): a new account cannot
    // be derived. This used to silently fall back to `addSeparateWallet()`, which
    // minted a NEW wallet with a NEW recovery phrase under an "Add account" label —
    // the user believed their one existing seed covered it, so the new phrase went
    // un-backed-up. Refuse loudly instead; the honest path is "Add separate wallet",
    // which makes clear the new wallet has its own phrase to back up.
    throw new Error(i18n.t("addAccountWallet.noPhrase"));
  }
  // Everything that can fail is done BEFORE the active wallet is touched, so a
  // failure leaves the user exactly where they were.
  const account = nextFreeAccount();
  let secret: string;
  let fvk: string;
  let birthday = 0;
  try {
    secret = await accountSeedHex(phrase, account);
    fvk = await fvkHex(secret);
    // Born now: the daemon fast-syncs from the tip instead of replaying a chain
    // this account cannot have history on.
    birthday = (await api.status().catch(() => null))?.daa_score ?? 0;
    // ...and NEVER born at 0. A status that failed, or an engine that has not reached its
    // node yet, reads 0, and 0 means "scan from genesis" to the daemon: a brand-new, empty
    // account would replay the whole chain (measured 2026-10-31 on the phone engine: past
    // the public node's ~10.8-day frontier window that is ~25 min and ~2.6 GB of RAM).
    // Nothing has been minted or switched yet, so refusing here changes nothing.
    if (!(birthday > 0)) throw new Error(i18n.t("onboard.connectingWhy"));
  } catch (e) {
    // Silence here is why "Add account" looked like a dead button: the derive,
    // the viewing-key step and the status call all ended in `return` with
    // nothing on screen. Nothing was changed, but the user must be told.
    throw new Error(failureText(e));
  }

  // Built in the BACKGROUND, and only switched to once it exists.
  //
  // This used to mint the token and make it active immediately, then register
  // it with the daemon — and `watch` is allowed 180 seconds. For that whole
  // window the app was pointed at a wallet the daemon had never heard of: the
  // bar showed the new name and account number while the address and balance
  // still came from the PREVIOUS wallet, which is why a new account appeared
  // to share the old one's address. If the registration then timed out, or the
  // user reloaded while it hung, they were left on a wallet that did not
  // exist. Reported as "Wallet 5 · Account 8" stuck loading for over a minute,
  // and as the same address showing before and after.
  //
  // Nothing below touches the active wallet until the daemon has answered.
  const token = addWallet(false);
  try {
    // NOT labelled yet: `setAccountOf` spends the index, and an attempt that
    // never completes must not consume one. The label goes on below, once the
    // daemon has registered the wallet.
    // Key FIRST, and only continue if it verifiably landed. Registering a wallet
    // the device cannot sign for would leave the user able to receive coins they
    // could never spend.
    if (!(await persistDeviceSeed(secret, token))) throw new Error(i18n.t("addAccountWallet.errStore"));
    // Registered against THIS token explicitly, so it needs no switch. Bounded
    // well below the 180s default: this is blocking a button the user is
    // watching, and three minutes of spinner is indistinguishable from a hang.
    const { address } = await api.watch(fvk, birthday, token, ADD_ACCOUNT_TIMEOUT_MS);
    rememberBirthday(birthday, address);
    // The wallet exists: label it, which also spends the index.
    setAccountOf(token, account);
    // Record the address on THIS token now. `api.watch` just returned the
    // authoritative address for the key we registered, and this is the only
    // moment both are known together. Leaving the row blank for a later poll to
    // fill is what made every new account show the FIRST account's address in
    // "Your wallets": the registry was written by whichever status response
    // landed next, attributed to whatever token was active by then.
    ensureRegistered(token, address);
  } catch (e) {
    // Roll the half-made account back rather than stranding the user on an
    // onboarding screen for a wallet they did not ask to create.
    clearAccountOf(token);
    // Belt and braces: the index is no longer reserved until success, so there
    // is usually nothing to give back — but a partially-completed attempt that
    // got as far as reserving must not keep it.
    releaseAccount(account);
    wipeWalletState(token);
    forgetWalletLock(token);
    unregisterWallet(token);
    // No switchWallet: the active wallet was never changed.
    throw new Error(failureText(e));
  }
  // Now, and only now, move the user to it.
  switchWallet(token);
  location.reload();
}

/// The secret to SHOW or BACK UP for the active wallet.
///
/// For a wallet derived from the device's recovery phrase, that is the PHRASE —
/// not the per-account key cached under its token. The phrase restores this wallet
/// AND every sibling account; the derived key restores only this one, so revealing
/// or backing up the key would hand the user something that looks like a complete
/// backup and silently is not.
///
/// A legacy wallet (or a separately imported one) has no phrase behind it — its own
/// secret is the strongest thing that exists — so it is returned unchanged.
/// Run `fn` as one protected action of "Require PIN for payments and keys" (pinpolicy.ts): with
/// the policy on, the typed PIN is asked first (unless a grace period or the allowance covers it)
/// and the seeds are dropped again afterwards. A dismissed PIN prompt does nothing. Policy off:
/// exactly `fn()`.
/// The device has a master phrase, for what the screens offer: in a view-only session the phrase
/// is sealed (not readable) but still there, and the PIN opens it when an account is added.
function masterShown(): boolean {
  return hasMaster() || (viewOnlySession() && hasSealedMnemonic());
}

async function guardedRun(action: ProtectedAction, fn: () => Promise<void>): Promise<void> {
  let lease: Lease;
  try {
    lease = await protect(action);
  } catch (e) {
    if (e instanceof PinCancelled) return;
    throw e;
  }
  try {
    await fn();
  } finally {
    lease.release();
  }
}

/// Hold the seeds for as long as a screen behind an inline PIN gate is open (the backup
/// export: the PIN is typed first, the backup's own passphrase after, possibly minutes later).
function useHeldLease(): (action: ProtectedAction) => Promise<void> {
  const held = useRef<Lease | null>(null);
  useEffect(() => () => held.current?.release(), []);
  return async (action) => {
    const next = await protect(action).catch(() => null);
    held.current?.release();
    held.current = next;
  };
}

async function walletBackupSecret(expectedAddress?: string): Promise<string> {
  const account = accountOf(activeToken() ?? "");
  const master = masterMnemonic();
  // The master phrase is this wallet's backup only if some account of it derives
  // this wallet's address; an account label alone is not proof (it can be stale).
  if (account !== null && master && (!expectedAddress || (await phraseAccountFor(master, expectedAddress)) !== null)) {
    return master;
  }
  return resolveDeviceSeed(expectedAddress);
}

/// Must the recovery phrase be written down before the new wallet opens? Only in a Safari tab on
/// an iPhone, where the site's storage (the only copy of the key) can be erased after 7 days
/// unused (A2 3.3). Everywhere else the wallet opens at once and the backup is the home notice,
/// required before Receive shows the address.
function backupAtCreate(): boolean {
  return safariMayEraseStorage();
}

function SeedBackup({
  seed,
  address,
  registration,
  onDone,
  onAbandon,
  onLater,
}: {
  seed: string;
  address: string;
  /// The new wallet's registration, still running when the phrase first shows (see Onboard).
  registration?: Promise<string>;
  onDone: () => void;
  onAbandon?: () => void;
  /// Opened on purpose from the "Back up your recovery phrase" notice (B3, A2 3.3): the words
  /// show at once (the owner asked for them) and "Not now" leaves, with the notice still up.
  onLater?: () => void;
}) {
  const { t } = useTranslation();
  // The phrase is on screen: no screenshots or switcher thumbnail (Android), and
  // blurred while the window is away (everywhere). See screenprivacy.ts.
  const secureReady = useSecureScreen(true);
  const away = useConcealWhenAway() || !secureReady;
  // Where the background registration stands. The phrase never waits for it; opening does.
  const [reg, setReg] = useState<"pending" | "ok" | { error: string }>(registration ? "pending" : "ok");
  /// The user asked to open while it was still running: open the moment it lands.
  const [openWhenReady, setOpenWhenReady] = useState(false);
  useEffect(() => {
    if (!registration) return;
    let alive = true;
    registration.then(
      () => alive && setReg("ok"),
      (e: unknown) => alive && setReg({ error: failureText(e) }),
    );
    return () => {
      alive = false;
    };
  }, [registration]);
  const opened = useRef(false);
  useEffect(() => {
    if (openWhenReady && reg === "ok" && !opened.current) {
      opened.current = true;
      onDone();
    }
  }, [openWhenReady, reg, onDone]);
  /// Open the wallet now, or as soon as its registration has landed.
  const finish = () => {
    if (reg === "ok") onDone();
    else setOpenWhenReady(true);
  };
  // New wallets are phrases; wallets created before phrases existed are 64-hex.
  const isPhrase = !/^[0-9a-fA-F]{64}$/.test(seed.trim());
  const words = seed.trim().split(/\s+/);
  const [copied, setCopied] = useState(false);
  // A recovery phrase is only a backup once it is OFF this device, so a new
  // wallet walks: read the words -> confirm -> prove you have them. Skipping
  // straight into the wallet is how people discover, months later, that they
  // never wrote anything down. A legacy hex seed keeps the old single screen.
  const [step, setStep] = useState<"read" | "verify">("read");
  const [revealed, setRevealed] = useState(!!onLater);
  // Which words to ask for. Chosen once (lazy init) so they cannot reshuffle
  // under the user mid-answer.
  const [quiz] = useState<number[]>(() => {
    const idx = words.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    // Two words, chosen at random (A2 3.3): enough to catch a mis-copied phrase in the place
    // that loses wallets, one screen, no third round.
    return idx.slice(0, 2).sort((a, b) => a - b);
  });
  const [answers, setAnswers] = useState<string[]>(["", ""]);
  const [quizErr, setQuizErr] = useState("");
  // Three choices per asked position: the real word plus two decoys taken from
  // the user's OWN phrase. Same-phrase decoys are deliberate — they test that the
  // word was recorded at the RIGHT POSITION, which is the mistake that actually
  // loses wallets, and they avoid shipping the 2048-word list to the client.
  const [options] = useState<string[][]>(() =>
    quiz.map((target) => {
      const others = words.map((w, i) => ({ w, i })).filter(({ i }) => i !== target).map(({ w }) => w);
      const picks: string[] = [];
      while (picks.length < 2 && others.length) {
        const [taken] = others.splice(Math.floor(Math.random() * others.length), 1);
        if (taken !== words[target] && !picks.includes(taken)) picks.push(taken);
      }
      const all = [words[target], ...picks];
      for (let i = all.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [all[i], all[j]] = [all[j], all[i]];
      }
      return all;
    }),
  );

  const copy = async () => {
    try {
      await copyText(seed);
    } catch {
      /* clipboard may be blocked; the seed is shown to copy by hand */
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const checkQuiz = () => {
    const ok = quiz.every((w, i) => answers[i].trim().toLowerCase() === words[w].toLowerCase());
    if (!ok) {
      setQuizErr(t("seedBackup.quizErr"));
      return;
    }
    finish();
  };

  const regFailed = typeof reg === "object" ? reg.error : null;
  // The registration failed: everything this creation wrote was rolled back, so this phrase
  // belongs to no wallet. Say so plainly, instead of a quiz for a wallet that does not exist.
  if (regFailed) {
    return (
      <div className="card">
        <h2>{t("seedBackup.registerFailedTitle")}</h2>
        <div className="msg err">{t("seedBackup.registerFailed", { error: regFailed })}</div>
        <button className="btn" style={{ marginTop: 18 }} onClick={() => onAbandon?.()}>
          {t("seedBackup.startAgain")}
        </button>
      </div>
    );
  }
  // Legacy hex seed: unchanged single screen (an encrypted file is the only
  // realistic backup for 64 characters nobody can transcribe).
  if (!isPhrase) {
    return (
      <div className="card">
        <h2>{t("seedBackup.legacyTitle")}</h2>
        <div className="msg warn">
          {t("seedBackup.legacyWarn")}
        </div>
        <DeviceSeedBackup />
        <label style={{ marginTop: 16 }}>{t("seedBackup.addressLabel")}</label>
        <div className="addr">{address}</div>
        <label style={{ marginTop: 16 }}>{t("seedBackup.seedLabel")}</label>
        <div className={"addr" + (away ? " secret-concealed" : "")}>{seed}</div>
        <button className="btn ghost small" style={{ marginTop: 10 }} onClick={copy}>
          {copied ? t("seedBackup.copied") : t("seedBackup.copySeed")}
        </button>
        <button className="btn" style={{ marginTop: 18 }} disabled={openWhenReady} onClick={finish}>
          {openWhenReady ? t("seedBackup.finishingSetup") : t("seedBackup.openWallet")}
        </button>
      </div>
    );
  }

  if (step === "verify") {
    return (
      <div className="card">
        <h2>{t("seedBackup.verifyTitle")}</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("seedBackup.verifyIntro")}
        </p>
        {quiz.map((w, i) => (
          <div key={w} style={{ marginTop: 14 }}>
            <label id={`seed-q-${w}`} className="seed-q">{t("seedBackup.wordN", { n: w + 1 })}</label>
            <div className="seed-choices" role="radiogroup" aria-labelledby={`seed-q-${w}`}>
              {options[i].map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className={"seed-choice" + (answers[i] === opt ? " on" : "")}
                  role="radio"
                  aria-checked={answers[i] === opt}
                  onClick={() => {
                    const next = [...answers];
                    next[i] = opt;
                    setAnswers(next);
                    setQuizErr("");
                  }}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>
        ))}
        {quizErr && <div className="msg err">{quizErr}</div>}
        <button
          className="btn"
          style={{ marginTop: 18 }}
          disabled={answers.some((a) => !a.trim()) || openWhenReady}
          onClick={checkQuiz}
        >
          {openWhenReady ? t("seedBackup.finishingSetup") : t("seedBackup.confirmOpen")}
        </button>
        {/* Disabled with nothing said: the blanks are the reason, but on a phone
            a 0.5-opacity button and a cursor rule nobody can see is the whole
            feedback. Someone tapping it repeatedly concludes the app is broken. */}
        {answers.some((a) => !a.trim()) && (
          <div className="muted small" style={{ marginTop: 8, textAlign: "center" }}>
            {t("seedBackup.fillAllBlanks")}
          </div>
        )}
        <button className="btn ghost small" style={{ marginTop: 10 }} onClick={() => { setStep("read"); setQuizErr(""); }}>
          {t("seedBackup.showAgain")}
        </button>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>{t("seedBackup.title")}</h2>
      <div className="msg warn">
        {t("seedBackup.warn")}
      </div>

      <div className={"seed-reveal" + (revealed ? " on" : "") + (away ? " secret-concealed" : "")}>
        {/* Until "Tap to reveal" the words are not in the page at all: sealed cells stand in
            for them, so neither a screen reader nor anything that reads the page's text can
            have the phrase before its owner asked to see it. */}
        {revealed ? (
          <ol className="seed-words">
            {words.map((w, i) => (
              <li key={i}><span className="seed-num">{i + 1}</span>{w}</li>
            ))}
          </ol>
        ) : (
          <>
            <ol className="seed-words sealed" aria-hidden="true">
              {words.map((_, i) => (
                <li key={i}><span className="seed-num">{i + 1}</span>{"••••••"}</li>
              ))}
            </ol>
            <span className="sr-only" role="status">{t("seedBackup.hiddenWords", { n: words.length })}</span>
            <button className="btn small seed-reveal-btn" onClick={() => setRevealed(true)}>
              {t("seedBackup.reveal")}
            </button>
          </>
        )}
      </div>

      {/* Copying is offered only once the words are shown, and as the lesser choice: the
          clipboard is the least private place on a phone. */}
      {revealed && (
        <button type="button" className="linkbtn" style={{ marginTop: 4 }} onClick={copy}>{copied ? t("seedBackup.copied") : t("seedBackup.copyPhrase")}</button>
      )}
      <p className="muted small" style={{ marginTop: 8 }}>
        {t("seedBackup.writeOnPaper")}
      </p>

      <button className="btn" style={{ marginTop: 16 }} disabled={!revealed} onClick={() => setStep("verify")}>
        {t("seedBackup.written")}
      </button>
      {/* The encrypted backup file lives in Settings > Security > Backup file (A2 3.6 row 8). */}
      {onLater && (
        <button type="button" className="linkbtn" style={{ marginTop: 8 }} onClick={onLater}>
          {t("backupFlow.later")}
        </button>
      )}
    </div>
  );
}

/// Prove the backup was actually written down.
///
/// This used to be a checkbox. A checkbox costs one click and verifies nothing,
/// which on a chain with no recovery path means the wallet's most destructive
/// failure — a seed that was never really saved — stays invisible until the day
/// it matters. Asking for two random groups catches a bad transcription while
/// the seed is still on screen, and cannot be satisfied by clicking through.
/// The signer's network name for the daemon's chain (only mainnet/testnet exist
/// for address encoding; anything else is a devnet using the testnet HRP).
/// The daemon lost this wallet's registration and this device holds no key to
/// auto-repair with. The worst possible answer is a bare "create a new wallet"
/// — the user panic-creates over their existing wallet. Show the cached address,
/// take the seed, VERIFY it matches the address, re-register, rebuild.
export function RecoverWallet({ onRecovered, onStartOver }: { onRecovered: () => void; onStartOver: () => void }) {
  const { t } = useTranslation();
  // The recovery phrase is typed here: keep it off screenshots and the switcher (Android).
  useSecureScreen(true);
  const cached = loadStatusCache();
  const [seed, setSeed] = useState("");
  const [watching, setWatching] = useState(false);
  const [viewKey, setViewKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // The birthday to re-register with. This screen is exactly the paired/second-
  // device case, where the token's own copy is usually missing — so ask every
  // source on the device (knownBirthday), and only when none knows offer the same
  // "created around" question the importer asks instead of silently scanning
  // from genesis.
  const known = knownBirthday(cached?.address);
  const [createdDate, setCreatedDate] = useState("");
  const [height, setHeight] = useState("");
  const birthdayToUse = (): number => {
    if (known > 0) return known;
    if (height.trim()) return Math.max(0, Math.floor(Number(height.trim()))) || 0;
    if (createdDate) return birthdayFromDate(createdDate, cached?.daa_score ?? 0);
    return 0;
  };
  const recover = async () => {
    setErr("");
    const s = seed.trim();
    if (!isSecretShaped(s)) return setErr(t("recoverWallet.errNotSecret"));
    // A typed height past the chain tip would scan after every block that could hold this
    // wallet's notes and report an empty wallet (the import screen refuses it the same way).
    const ahead = known > 0 ? null : birthdayAheadOfTip(height, cached?.daa_score && cached.daa_score > 0 ? cached.daa_score : null);
    if (ahead !== null) return setErr(t("onboard.birthdayAhead", { tip: fmtCount(ahead) }));
    setBusy(true);
    try {
      // Never re-register the WRONG wallet over this token: the secret must derive
      // the address this device was showing. For a phrase that means ANY account
      // of it (a user recovering account 2 pastes the same twelve words); the key
      // kept for a non-zero account is that account's derived key.
      let keyHex = s;
      let resolved: { keyHex: string; account: number | null } | null = null;
      if (cached?.address) {
        resolved = await keyForWallet(s, cached.address);
        if (!resolved) {
          setErr(t("recoverWallet.errWrongSeed"));
          return;
        }
        keyHex = resolved.keyHex;
      }
      // DERIVE BEFORE STORING: `fvkHex` is what validates a phrase (it throws on a bad
      // checksum). It ran after the key was stored, so a mistyped word left a stored secret.
      const fvk = await fvkHex(keyHex);
      // Key first and verified, then register — a wallet registered without its
      // key can receive coins it can never spend.
      if (!(await persistDeviceSeed(keyHex))) {
        setErr(t("recoverWallet.errStore"));
        return;
      }
      const birthday = birthdayToUse();
      let address: string;
      try {
        ({ address } = await api.watch(fvk, birthday));
      } catch (e) {
        // Nothing checked this key against the wallet (no address on record): it must not stay
        // on the device for a wallet the service never registered.
        if (!resolved) rollbackStoredKey(activeToken());
        throw e;
      }
      rememberBirthday(birthday, address);
      const restoredToken = activeToken();
      if (restoredToken) {
        if (resolved) {
          await bindResolvedKey(restoredToken, s, resolved);
        } else {
          // No address to check against: this token now holds whatever was typed,
          // so any inherited "Account N" mapping is stale. A phrase becomes the
          // device's master (if there isn't one) so "add account" derives under it.
          clearAccountOf(restoredToken);
          await adoptExistingPhrase(restoredToken, s).catch(() => undefined);
        }
      }
      onRecovered();
    } catch (e) {
      // The signer throws a BARE STRING for a bad phrase: `.message` was empty and the error box
      // blank (the same bug fixed for import).
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };
  if (watching) {
    return (
      <div className="card">
        <h2>{t("recoverWallet.watchTitle")}</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("recoverWallet.watchIntro")}
        </p>
        {err && <div className="msg err">{err}</div>}
        <label>{t("recoverWallet.viewKeyLabel")}</label>
        <textarea
          value={viewKey}
          onChange={(e) => setViewKey(e.target.value)}
          placeholder={t("recoverWallet.viewKeyPlaceholder")}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn ghost" onClick={() => { setWatching(false); setErr(""); }}>{t("recoverWallet.back")}</button>
          <button
            className="btn"
            disabled={busy || !viewKey.trim()}
            onClick={async () => {
              setBusy(true);
              setErr("");
              try {
                const raw = viewKey.trim();
                const k = raw.includes("key=") ? (raw.split("key=")[1] ?? "").split("&")[0].trim() : raw;
                if (!isViewKey(k)) { setErr(t("recoverWallet.errNotViewKey")); return; }
                const b = raw.includes("b=") ? Number((raw.split("b=")[1] ?? "").split("&")[0]) || 0 : 0;
                await adoptViewKey(k, b);
                location.reload();
              } catch (e) {
                setErr(failureText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? t("recoverWallet.connecting") : t("recoverWallet.watchIt")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>{t("recoverWallet.title")}</h2>
      {/* The old wording blamed the service — "the service forgot this wallet".
          It is usually the opposite: the coins and the registration are fine, and
          THIS BROWSER lost the key it had stored. Safari clears a site's storage
          after 7 days without a visit, which is precisely the case where a person
          returns to find a wallet asking for a phrase and concludes the wallet ate
          their money. Say what happened, and how to stop it happening again. */}
      <div className="msg ok">
        <Trans i18nKey="recoverWallet.nothingLost" components={{ b: <b /> }} />
      </div>
      <SyncDestination />
      {cached?.address && (
        <>
          <label>{t("recoverWallet.addressLabel")}</label>
          <div className="addr" style={{ fontSize: 12 }}>
            {cached.address}
          </div>
        </>
      )}
      <label>{t("recoverWallet.seedLabel")}</label>
      <SecretTextarea
        value={seed}
        onChange={(e) => setSeed(e.target.value)}
        placeholder={t("recoverWallet.seedPlaceholder")}
      />
      {!known && (
        <details style={{ marginTop: 8 }}>
          <summary className="muted small">{t("recoverWallet.knowWhen")}</summary>
          <label>{t("recoverWallet.createdAround")}</label>
          <input type="date" className="control-input" value={createdDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setCreatedDate(e.target.value)} />
          <label>{t("recoverWallet.exactHeight")}</label>
          <input className="control-input mono" value={height} onChange={(e) => setHeight(e.target.value.replace(/[^0-9]/g, ""))} placeholder={t("recoverWallet.heightPlaceholder")} inputMode="numeric" />
          <p className="subtle">{t("recoverWallet.wholeChain")}</p>
        </details>
      )}
      {err && <div className="msg err">{err}</div>}
      <button className="btn" disabled={busy || !seed.trim()} onClick={recover}>
        {busy ? t("recoverWallet.reconnecting") : t("recoverWallet.reconnect")}
      </button>
      <p className="muted small">
        {t("recoverWallet.checkedLocally")}
      </p>
      {/* Not everyone in this state wants to type their phrase into a browser —
          often they only want to see the balance. A view key does that and cannot
          spend, so it is the safer answer to "did my money arrive?". */}
      <button className="linkbtn" onClick={() => setWatching(true)}>
        {t("recoverWallet.justWatch")}
      </button>
      <p className="muted small">
        {t("recoverWallet.homeScreen")}
      </p>
      <button className="linkbtn" onClick={onStartOver}>
        {t("recoverWallet.notYours")}
      </button>
    </div>
  );
}


/// Where this wallet will sync, shown BEFORE a wallet exists.
///
/// Creating or importing a wallet registers its full viewing key with a wallet
/// service. That is the moment a real disclosure happens: the service can see
/// every amount and memo this wallet ever receives, forever. It cannot spend —
/// the spending key stays on this device — but "cannot spend" is not "cannot
/// see", and a person deserves to know which service that is before they press
/// the button, not afterwards.
///
/// The first-run gate used to skip the web entirely, reasoning that the host had
/// already served the page so contacting its daemon revealed nothing new. That is
/// true of the IP address and false of the viewing key: loading a page does not
/// imply handing over your financial history. So this is shown on EVERY platform,
/// and it is shown here rather than as a boot gate, because here is where the
/// disclosure actually occurs — someone merely opening the app, or following a
/// watch link, is asked nothing.
function SyncDestination() {
  const { t } = useTranslation();
  const m = runMode();
  const where =
    m.where === "device"
      ? isDesktop()
        ? t("whereRuns.runsOnComputer")
        : embeddedAvailable()
          ? t("whereRuns.runsOnPhone")
          : t("whereRuns.runsInBrowser")
      : m.where === "service"
        ? t("whereRuns.runsOnService")
        : t("whereRuns.runsOnOwn");
  // Where the new wallet will run, said before it is created, and the one way to change it
  // (A2 3.3: the mode cards left the welcome screen; this line is the link).
  return (
    <p className="runs-on" data-runs-on={m.where}>
      <span>{m.tor ? `${where} · Tor` : where}</span>
      {" · "}
      <button type="button" className="linkbtn" onClick={() => window.dispatchEvent(new Event("zkas-open-connection"))}>
        {t("whereRuns.change")}
      </button>
    </p>
  );
}

function Onboard({
  status,
  onCreated,
  onOpened,
  onImported,
}: {
  status: Status | null;
  /** Safari tab on iPhone: the phrase screen comes first (see `backupAtCreate`). */
  onCreated: (seed: string, address: string, registration?: Promise<string>) => void;
  /** Everywhere else: the wallet is registered and opens; its backup is the home notice. */
  onOpened: (address: string) => void;
  onImported: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"choose" | "import" | "backup" | "restorefile" | "watch">("choose");
  /// "I already have a wallet": one sheet, three ways (A2 3.3).
  const [bring, setBring] = useState(false);
  const [watchInput, setWatchInput] = useState("");
  const [scanningKey, setScanningKey] = useState(false);
  const [importHex, setImportHex] = useState("");
  const [restoreJson, setRestoreJson] = useState("");
  const [restoreName, setRestoreName] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [birthday, setBirthday] = useState("");
  const [createdDate, setCreatedDate] = useState("");
  const [when, setWhen] = useState<"month" | "year" | "early" | "date" | "unsure">("unsure");
  // A whole phrase whose checksum fails says so under the field, before Restore (A4 F21).
  const [phraseBad, setPhraseBad] = useState(false);
  useEffect(() => {
    const v = importHex.trim();
    const words = v.split(/\s+/).filter(Boolean);
    if (/^[0-9a-fA-F]{64}$/.test(v) || ![12, 15, 18, 21, 24].includes(words.length)) {
      setPhraseBad(false);
      return;
    }
    let live = true;
    void isValidMnemonic(words.join(" ").toLowerCase())
      .then((ok) => live && setPhraseBad(!ok))
      .catch(() => live && setPhraseBad(false));
    return () => {
      live = false;
    };
  }, [importHex]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Switching away from a stuck engine, so the escape button can show progress. */
  const [leaving, setLeaving] = useState(false);
  // Desktop: backups the app itself wrote, offered as a shortcut beside the file
  // picker. The picker is the main path — the WebView reads a chosen file like any
  // browser and the decrypt is client-side, so desktop no longer has to type a
  // filesystem path where web and mobile get a chooser.
  const [foundBackups, setFoundBackups] = useState<string[]>([]);
  useEffect(() => {
    if (mode !== "restorefile" || !isDesktop()) return;
    listBackups().then(setFoundBackups).catch(() => {});
  }, [mode]);

  // The seed is generated HERE, in WebAssembly on this device, and never sent
  // anywhere. The daemon only gets the 96-byte full viewing key, which lets it
  // sync the wallet and build spend proofs but carries no spend authority — so it
  // cannot move the funds even if it is compromised. Spends are authorized by a
  // signature this device makes (see Send → sendNonCustodial).
  const create = async () => {
    setBusy(true);
    setError("");
    // True only when THIS creation adopts the phrase as the device master, so the
    // rollback below clears exactly what it wrote and never an existing master.
    let adoptedMaster = false;
    try {
      // Never create over a key this device still holds: creating registers a NEW
      // wallet under the SAME token and would replace the old seed in storage.
      // The switcher's "Add another wallet" mints a fresh token instead.
      if (getDeviceSeed() || hasSealedSeed()) {
        setError(t("onboard.errHasKey"));
        return;
      }
      // Born now: the daemon fast-syncs from the current tip instead of scanning
      // the whole chain for history this wallet cannot have.
      //
      // The tip is read HERE, fresh, before anything is written. `status` starts from the
      // on-disk cache (`loadStatusCache`), so on any launch after the first it is whatever
      // tip the app last saw — days or weeks old — and the Create button is live with it.
      // A wallet born that far back scans history it cannot have, and past the public
      // node's ~10.8-day frontier window that is a scan from GENESIS (measured 2026-10-31:
      // ~25 min and ~2.6 GB on the phone engine). And never 0: that is genesis outright.
      //
      // ...unless a poll read it from the service within the last few seconds: that IS fresh,
      // and asking again cost a whole round trip before the phrase could appear (5 Dec).
      const birthday = recentDaaScore(5_000) ?? (await api.status().catch(() => null))?.daa_score ?? 0;
      if (!(birthday > 0)) {
        setError(t("onboard.connectingWhy"));
        return;
      }
      // New wallets are born with a 12-word recovery phrase: it can actually be
      // written down and typed back, which a 64-hex seed cannot. The phrase is the
      // DEVICE master — every wallet added later is an account under it, so there
      // is only ever one thing to back up. Existing wallets keep their own hex seed
      // and every path below accepts either.
      const w = await generateMnemonicWallet(networkOf(status));
      const token = activeToken() ?? "";
      let secret: string;
      if (hasMaster()) {
        // A SEPARATE wallet: this device already has a master phrase, and
        // overwriting it would be silent fund loss — the existing accounts would
        // keep working locally while the app told the user their (new) phrase
        // backed them up, which it cannot. So this wallet stands alone, secured by
        // its OWN phrase, and is not an account of anything.
        secret = w.mnemonic;
        if (token) clearAccountOf(token);
      } else {
        // The device's FIRST phrase becomes the master; this wallet is account 0.
        // Cache the derived key in the per-token slot so every existing
        // (synchronous) path keeps working; the phrase is the backup, not the cache.
        // Refused rather than assumed, for the same reason persistDeviceSeed is checked
        // below: if the phrase did not land, `hasMaster()` reads false afterwards and the
        // NEXT wallet becomes a second "first" master — while this one has already been
        // recorded as account 0 of a phrase the device never stored.
        if (!(await setMasterMnemonic(w.mnemonic))) {
          throw new Error(t("onboard.errStore"));
        }
        adoptedMaster = true;
        secret = await accountSeedHex(w.mnemonic, 0);
        if (token) setAccountOf(token, 0);
      }
      // Store the key BEFORE registering the wallet, and only proceed once it is
      // verifiably on the device: the reverse order can register a wallet whose
      // key never landed, which receives coins it can never spend.
      if (!(await persistDeviceSeed(secret))) {
        throw new Error(t("onboard.errStore"));
      }
      // ROLL THE WHOLE THING BACK when registration fails. The key is written before
      // registration on purpose — a registered wallet whose key never landed can receive
      // coins it cannot spend — but when registration then fails, keeping it was worse:
      // no backup reminder survived, while `device_mnemonic` stayed on the device as this
      // device's MASTER. The next "Add account" derived a real, fundable wallet from a
      // phrase the user may never have finished backing up — one cleared browser from
      // permanent loss. And "Create new wallet" refused from then on ("this device already
      // holds a wallet key"), with no path forward on the welcome screen.
      //
      // Nothing was registered, so nothing is lost by undoing it. The token is the one this
      // creation wrote under, captured now: the user is on the backup screen while the
      // registration runs, and a rollback must never land on another wallet.
      const rollbackToken = activeToken();
      const rollback = () => {
        try {
          if (rollbackToken) {
            clearBackupPending(rollbackToken);
            clearAccountOf(rollbackToken);
            wipeWalletState(rollbackToken);
            forgetWalletLock(rollbackToken);
          }
          if (adoptedMaster) clearMasterMnemonic();
        } catch {
          /* best effort: the error is what the user acts on */
        }
      };
      let fvk: string;
      try {
        fvk = await fvkHex(secret);
      } catch (e) {
        rollback();
        throw e;
      }
      // The birthday is on record before the registration goes out: a page closed while it is
      // in flight is re-registered from the device seed on the next visit (the status poll's
      // repair), and that repair takes its birthday from here. Without it, genesis.
      rememberBirthday(birthday, w.address);
      // REGISTER IN THE BACKGROUND, SHOW THE PHRASE NOW. The registration (0.8-3.1 s measured,
      // 5 Dec) used to stand between the tap and the phrase, and the phrase does not depend on
      // it. Opening the wallet does: the backup screen's last button waits for this promise,
      // and a failure there rolls everything back as before and sends the user back to start.
      const registration = api.watch(fvk, birthday).then(
        ({ address }) => {
          rememberBirthday(birthday, address);
          return address;
        },
        (e: unknown) => {
          rollback();
          throw e;
        },
      );
      registration.catch(() => undefined); // surfaced by the backup screen, not as unhandled
      if (backupAtCreate()) {
        // Safari tab on iPhone: storage can be erased after 7 days, so the phrase comes first.
        onCreated(w.mnemonic, w.address, registration);
        return;
      }
      // ONE TAP (A2 3.3): the wallet opens as soon as it is registered. The phrase is still
      // owed: the backup is marked pending BEFORE the registration is awaited, so a page closed
      // meanwhile still shows the notice on the next visit, and Receive does not show the address
      // until it is done (no money arrives in a wallet that is not backed up). A failed
      // registration rolls this back (`rollback` clears the pending mark too).
      markBackupPending(token || "default", w.address);
      const registered = await registration;
      onOpened(registered);
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  // Import is the same deal: the seed stays here, only the viewing key is
  // registered. Birthday 0 (the default) makes the daemon scan the full chain so
  // an old wallet's historical notes are all recovered.
  //
  // The chain runs at 1 block per second, so a DAA height is (almost exactly) a
  // number of seconds — which means a plain calendar date converts straight into a
  // wallet birthday. Nobody knows their block height; everybody knows roughly when
  // they made the wallet. Two days of margin absorb timezones and fuzzy memory —
  // scanning a couple of days too much costs seconds, skipping a day too much
  // costs notes.
  /// The chain tip, when this client knows it. A restore can run before any status has
  /// arrived, so absence means "cannot check" — never zero.
  const knownTip = status?.daa_score && status.daa_score > 0 ? status.daa_score : null;
  /// A typed height AHEAD of the tip, which cannot be what anyone means.
  ///
  /// The date path below is bounded at both ends already — `Math.max(0, …)` for the floor and
  /// `ageSec > 0` for a date in the future. The typed height had no bound at all, and the
  /// consequence is the worst reading this app can give: the scan starts after every block
  /// that could hold this wallet's notes, so it finds nothing and the restored wallet reports
  /// an empty balance. Neither side clamps it — walletd has no tip check either.
  ///
  /// Refused rather than clamped. Clamping to the tip would scan from now, so the old funds
  /// would still be missing and the user would still be told there is nothing there; naming
  /// the tip lets them fix the digit they mistyped.
  const birthdayAhead = (): number | null => birthdayAheadOfTip(birthday, knownTip);
  const birthdayFromInputs = (): number => {
    if (birthday.trim()) return Number(birthday.trim()); // exact height wins
    if (createdDate) return birthdayFromDate(createdDate, status?.daa_score ?? 0);
    return 0;
  };
  const doImport = async () => {
    setBusy(true);
    setError("");
    try {
      const seed = importHex.trim();
      const ahead = birthdayAhead();
      if (ahead !== null) {
        setError(t("onboard.birthdayAhead", { tip: fmtCount(ahead) }));
        return;
      }
      const b = birthdayFromInputs();
      // DERIVE BEFORE STORING. `fvkHex` is what actually validates the phrase —
      // it throws on a bad BIP39 checksum — and it used to run one line AFTER the
      // seed had been written to this device. So a single mistyped word left a
      // stored secret for a wallet that was never registered: the app then
      // believed a wallet existed, "Create new wallet" stayed unreachable, and the
      // typed phrase sat in storage in the clear.
      const fvk = await fvkHex(seed);
      // Key first, verified — never register a wallet this device cannot sign for.
      if (!(await persistDeviceSeed(seed))) {
        throw new Error(t("onboard.errStore"));
      }
      let address: string;
      try {
        ({ address } = await api.watch(fvk, b));
      } catch (e) {
        // Registration failed: no secret (plain or sealed) for a wallet the daemon never heard of.
        try { localStorage.removeItem(`device_seed_${activeToken()}`); } catch { /* ignore */ }
        rollbackStoredKey(activeToken());
        throw e;
      }
      rememberBirthday(b, address);
      const importedToken = activeToken();
      if (importedToken) {
        // The token now holds an imported secret, so any inherited "Account N"
        // mapping is stale and would misrepresent which phrase backs it up.
        clearAccountOf(importedToken);
        // An imported PHRASE can become this device's master when there isn't one.
        await adoptExistingPhrase(importedToken, seed).catch(() => undefined);
      }
      onImported();
    } catch (e) {
      // The signer throws a BARE STRING for a bad phrase, so `.message` was
      // undefined and the screen showed an empty error box: the button stopped
      // spinning and nothing said why it had refused.
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  // Web restore: the encrypted backup .json is decrypted here with the passphrase
  // (readBackup), yielding the real 64-hex seed + the wallet's birthday. This is the
  // path a web user needs after clearing browser data — the desktop app has its own
  // folder-based restore, but the web app had none, so users wrongly pasted the
  // file's base64 ciphertext into the seed box.
  const doRestoreFile = async () => {
    setBusy(true);
    setError("");
    try {
      if (!restoreJson.trim()) throw new Error(t("onboard.errChooseBackup"));
      const { seedHex, birthday, accountList } = await readBackup(restoreJson, restorePass);
      // Derive before storing, as in doImport: a backup that decrypts to a
      // corrupt seed must not leave that seed on the device.
      const fvk = await fvkHex(seedHex);
      // Key first and verified: never register a wallet this device cannot sign for.
      if (!(await persistDeviceSeed(seedHex))) {
        throw new Error(t("onboard.errStore"));
      }
      let address: string;
      try {
        ({ address } = await api.watch(fvk, birthday));
      } catch (e) {
        try { localStorage.removeItem(`device_seed_${activeToken()}`); } catch { /* ignore */ }
        rollbackStoredKey(activeToken());
        throw e;
      }
      rememberBirthday(birthday, address);
      const tk = activeToken();
      if (tk) {
        clearAccountOf(tk);
        // A backup holding a PHRASE restores every account it covers, so make it
        // this device's master — otherwise "add account" could not bring the
        // siblings back and the backup would silently be worth less than it is.
        await adoptExistingPhrase(tk, seedHex).catch(() => undefined);
      }
      const missed = await recreatePhraseAccounts(seedHex, accountList, birthday);
      onImported();
      if (missed.length) setError(t("onboard.accountsNotRestored", { accounts: missed.join(", ") }));
    } catch (e) {
      setError(failureText(e)); // backup errors are English in backup.ts; failure.ts says them in the user's language
    } finally {
      setBusy(false);
    }
  };

  if (mode === "restorefile") {
    return (
      <div className="card">
        <h2>{t("onboard.restoreTitle")}</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          <Trans i18nKey="onboard.restoreIntro" components={{ code: <code /> }} />
        </p>
        {error && <div className="msg err">{error}</div>}
        {foundBackups.length > 0 && (
          <>
            <label>{t("onboard.backupsFound")}</label>
            <select
              value=""
              onChange={(e) => {
                const p = e.target.value;
                if (!p) return;
                readBackupFile(p)
                  .then((json) => {
                    setRestoreJson(json);
                    setRestoreName(p.split(/[/\\]/).pop() ?? p);
                    setError("");
                  })
                  .catch(() => setError(t("onboard.errReadBackup")));
              }}
            >
              <option value="">{t("onboard.chooseOne")}</option>
              {foundBackups.map((f) => (
                <option key={f} value={f}>
                  {f.split(/[/\\]/).pop()}
                </option>
              ))}
            </select>
          </>
        )}
        <label>{foundBackups.length > 0 ? t("onboard.orOpenFile") : t("onboard.backupFile")}</label>
        <input
          type="file"
          accept="application/json,.json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            setRestoreName(f.name);
            f.text().then(setRestoreJson).catch(() => setError(t("onboard.errReadFile")));
          }}
        />
        {restoreName && <div className="muted" style={{ fontSize: "0.85em" }}>{t("onboard.selected", { name: restoreName })}</div>}
        {/* Restore must accept the backup in the shape it LEFT in.
            A backup taken on a phone can leave as clipboard text — that is the fallback
            when no share sheet is available — and this screen used to accept a file and
            nothing else. Backing up on mobile and then being unable to restore is the
            worst possible outcome for a feature whose entire job is not losing a wallet. */}
        <div className="row" style={{ gap: 8, marginTop: 10, alignItems: "center" }}>
          <button
            className="btn ghost small"
            onClick={async () => {
              // Through `pasteText`, not the raw web api: this is the RESTORE path, and
              // on Android the web clipboard cannot be read at all — so restoring a
              // phone backup that left as clipboard text failed every time, which is
              // precisely the outcome the comment above says must never happen.
              const r = await pasteText();
              if (r.ok) {
                setRestoreJson(r.text);
                setRestoreName(t("onboard.pastedFromClipboard"));
                setError("");
              } else if (r.reason === "empty") {
                setError(t("onboard.errClipboardEmpty"));
              } else {
                setError(t("onboard.errClipboard"));
              }
            }}
          >
            {t("onboard.pasteBackup")}
          </button>
          <span className="muted small">{t("onboard.ifText")}</span>
        </div>
        <textarea
          value={restoreJson}
          onChange={(e) => {
            setRestoreJson(e.target.value);
            if (e.target.value.trim()) setRestoreName(t("onboard.pasted"));
          }}
          placeholder={t("onboard.restorePlaceholder")}
          rows={3}
          style={{ marginTop: 8, fontFamily: "var(--mono, monospace)", fontSize: 12 }}
        />
        <label>{t("onboard.passphraseLabel")}</label>
        <input type="password" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} placeholder={t("onboard.passphrasePlaceholder")} />
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button className="btn ghost" onClick={() => setMode("choose")}>
            {t("onboard.back")}
          </button>
          <button className="btn" disabled={busy || !restoreJson.trim() || !restorePass} onClick={() => void guardedRun("wallet", doRestoreFile)}>
            {busy ? <span className="spin" /> : t("onboard.restoreWallet")}
          </button>
        </div>
      </div>
    );
  }

  if (mode === "backup") {
    return (
      <div className="card">
        <h2>{t("onboard.restoreBackupTitle")}</h2>
        <RestoreSeedBackup onBack={() => setMode("choose")} />
      </div>
    );
  }

  // Why the Import button is dead, in the user's own terms.
  //
  // The signer already refuses a bad phrase properly — an unknown word, a typo
  // that lands on a DIFFERENT valid BIP39 word, even a word-order swap are all
  // caught on the checksum. What it cannot do is explain a button that has not
  // been pressed yet. Someone restoring a lost phone who types 11 of their 12
  // words got a greyed-out button, no counter, no hint, and the entirely
  // reasonable conclusion that their words do not work.
  const phraseHint = (): string | null => {
    const v = importHex.trim();
    if (!v) return null;
    if (/^[0-9a-fA-F]{64}$/.test(v)) return null; // a legacy raw seed, not a phrase
    const words = v.split(/\s+/).filter(Boolean);
    if (words.length < 12) return t("onboard.wordsSoFar", { n: words.length });
    if (![12, 15, 18, 21, 24].includes(words.length)) return t("onboard.wordsOddLength", { n: words.length });
    return null;
  };

  if (mode === "import") {
    return (
      <div className="card">
        <h2>{t("onboard.importTitle")}</h2>
        <label>{t("onboard.seedLabel")}</label>
        <SecretTextarea value={importHex} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} onChange={(e) => setImportHex(e.target.value)} placeholder={t("onboard.importPlaceholder")} />
        {phraseHint() && <div className="muted small" style={{ marginTop: -4, marginBottom: 6 }}>{phraseHint()}</div>}
        {!phraseHint() && phraseBad && <div className="msg warn small" role="status" style={{ marginTop: -4, marginBottom: 6 }}>{t("onboard.phraseInvalid")}</div>}
        {/* "About when did you first use it?" (A2 3.3): Not sure is preselected and safe; an
            earlier guess is safe too. "This year" maps to its first day, so a guess never starts
            after the wallet's first payment. */}
        <label id="restore-when">{t("onboard.whenTitle")}</label>
        <div className="when-choices" role="radiogroup" aria-labelledby="restore-when">
          {(["month", "year", "early", "date", "unsure"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={when === k}
              className={"chip" + (when === k ? " on" : "")}
              onClick={() => {
                setWhen(k);
                const now = new Date();
                const pad = (n: number) => String(n).padStart(2, "0");
                if (k === "month") setCreatedDate(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`);
                else if (k === "year") setCreatedDate(`${now.getFullYear()}-01-01`);
                else if (k !== "date") setCreatedDate("");
              }}
            >
              {k === "month" ? t("onboard.whenMonth") : k === "year" ? t("onboard.whenYear") : k === "early" ? t("onboard.whenEarly") : k === "date" ? t("onboard.whenDate") : t("onboard.whenUnsure")}
            </button>
          ))}
        </div>
        {when === "date" && (
          <input type="date" aria-labelledby="restore-when" value={createdDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setCreatedDate(e.target.value)} />
        )}
        <p className="muted small" style={{ marginTop: 6 }}>{t("onboard.whenHint")}</p>
        {/* "Exact block height (overrides the date)" sat on screen next to the
            date for everybody. Someone restoring a phone they no longer have
            cannot answer either question, and two unanswerable fields above a
            greyed-out button read as "you are missing something". It is a real
            option for people who know their height, so it stays — folded. */}
        <details className="setup-advanced">
          <summary>{t("onboard.advancedShort")}</summary>
          <input
            value={birthday}
            onChange={(e) => setBirthday(e.target.value.replace(/[^0-9]/g, ""))}
            placeholder={t("onboard.heightPlaceholder")}
            inputMode="numeric"
          />
        </details>
        {error && <div className="msg err">{error}</div>}
        <div className="row">
          <button className="btn ghost" onClick={() => setMode("choose")}>
            {t("onboard.back")}
          </button>
          <button className="btn" disabled={busy || !isSecretShaped(importHex)} onClick={() => void guardedRun("wallet", doImport)}>
            {busy ? <span className="spin" /> : t("onboard.import")}
          </button>
        </div>
      </div>
    );
  }

  /// Adopt a view key: this device will SEE the wallet and can never spend from
  /// it, because no spending key is stored. Accepts the key on its own or the
  /// whole sharing link, since that is what a person actually has to hand.
  const doWatch = async () => {
    setBusy(true);
    setError("");
    try {
      const raw = watchInput.trim();
      const fromLink = raw.includes("key=") ? (raw.split("key=")[1] ?? "").split("&")[0].trim() : raw;
      if (!isViewKey(fromLink)) {
        setError(t("onboard.errNotViewKey"));
        return;
      }
      const b = raw.includes("b=") ? Number((raw.split("b=")[1] ?? "").split("&")[0]) || 0 : 0;
      await adoptViewKey(fromLink, b);
      location.reload();
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  if (mode === "watch") {
    return (
      <div className="card">
        <h2>{t("onboard.watchTitle")}</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          {t("onboard.watchIntro")}
        </p>
        {/* Watching registers the view key with a service too, so the same
            disclosure applies — and here the key being registered is somebody
            else's. */}
        <SyncDestination />
        {error && <div className="msg err">{error}</div>}
        <label>{t("onboard.viewKeyLabel")}</label>
        <textarea
          value={watchInput}
          onChange={(e) => setWatchInput(e.target.value)}
          placeholder={t("onboard.viewKeyPlaceholder")}
          rows={3}
          style={{ fontFamily: "var(--mono, monospace)", fontSize: 12 }}
        />
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <button className="btn ghost small" onClick={() => setScanningKey(true)}>{t("onboard.scanQr")}</button>
          <button
            className="btn ghost small"
            onClick={async () => {
              const r = await pasteText();
              if (r.ok) { setWatchInput(r.text); setError(""); }
              else setError(t("onboard.errClipboardWatch"));
            }}
          >
            {t("onboard.paste")}
          </button>
        </div>
        <div className="msg warn" style={{ marginTop: 10 }}>
          {t("onboard.viewKeyWarn")}
        </div>
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button className="btn ghost" onClick={() => setMode("choose")}>{t("onboard.back")}</button>
          <button className="btn" disabled={busy || !watchInput.trim()} onClick={() => void doWatch()}>
            {busy ? <span className="spin" /> : t("onboard.watchThis")}
          </button>
        </div>
        {scanningKey && (
          <QrScanner
            onResult={(text) => { setWatchInput(text); setScanningKey(false); }}
            onClose={() => setScanningKey(false)}
          />
        )}
      </div>
    );
  }

  // Browser mode has no wallet service: while its engine loads the network's position the
  // button waits, and the words say what is happening there, never "your wallet service" (A4 F10).
  const inBrowser = browserModeChosen();
  return (
    <div className="card center onboard-welcome">
      {/* One decision (A2 3.3): create, or bring a wallet you already have. Where it runs is
          the line under the buttons, and that line is the way to change it. */}
      <h2 className="onboard-title">{t("onboard.welcomeLine")}</h2>
      {error && <div className="msg err">{error}</div>}
      {/* Creating before the first status answer means birthday 0 — a brand-new
          wallet would then scan ALL 850k+ blocks for history it cannot have.
          Wait for the chain tip so the birthday anchors at "now". */}
      <button className="btn" disabled={busy || !status?.daa_score} onClick={() => void guardedRun("wallet", create)}>
        {busy ? <span className="spin" /> : status?.daa_score ? t("onboard.createNew") : t("onboard.connecting")}
      </button>
      <button type="button" className="btn ghost" disabled={busy} onClick={() => setBring(true)}>
        {t("onboard.alreadyHave")}
      </button>
      {/* Why the button waits, and a way out (never the only way). */}
      {!busy && !status?.daa_score && (
        <WaitingForTip
          inBrowser={inBrowser}
          leaving={leaving}
          onLeave={async () => {
            setLeaving(true);
            try {
              const { switchRunMode } = await import("./runmode");
              const r = await switchRunMode({ where: "service", tor: false }, { timeoutMessage: t("whereRuns.timedOut") });
              if (r.reload) location.reload();
              else setLeaving(false);
            } catch (e) {
              setError(failureText(e));
              setLeaving(false);
            }
          }}
        />
      )}
      <SyncDestination />
      {/* The web wallet says once, quietly, that the apps exist (A2 3.5: no longer a bar). */}
      {!isDesktop() && !isNative() && (
        <p className="welcome-apps">
          <a href={WALLET_DOWNLOAD} target="_blank" rel="noreferrer">{t("onboard.alsoApps")}</a>
        </p>
      )}
      {bring && (
        <Sheet onClose={() => setBring(false)} label={t("onboard.bringTitle")} workspace={false}>
          <h2 className="sheet-title">{t("onboard.bringTitle")}</h2>
          <div className="srows">
            <button type="button" className="srow" onClick={() => { setBring(false); setMode("import"); }}>
              <span className="srow-text"><span className="srow-label">{t("onboard.importPhrase")}</span><span className="srow-help">{t("onboard.bringPhraseHelp")}</span></span>
              <ChevronRight className="srow-chev dir-icon" size={18} aria-hidden="true" />
            </button>
            <button type="button" className="srow" onClick={() => { setBring(false); setMode("restorefile"); }}>
              <span className="srow-text"><span className="srow-label">{t("onboard.restoreFromFile")}</span><span className="srow-help">{t("onboard.bringFileHelp")}</span></span>
              <ChevronRight className="srow-chev dir-icon" size={18} aria-hidden="true" />
            </button>
            <button type="button" className="srow" onClick={() => { setBring(false); setMode("watch"); }}>
              <span className="srow-text"><span className="srow-label">{t("onboard.watchWallet")}</span><span className="srow-help">{t("onboard.bringWatchHelp")}</span></span>
              <ChevronRight className="srow-chev dir-icon" size={18} aria-hidden="true" />
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

/// Under the Create button while it waits for the network's position. In browser mode the
/// engine is loading it (no wallet service is involved); after 15 s it says so and offers Try
/// again. The way to the ZKas wallet service is a small link, never the only button (A4 F10).
function WaitingForTip({ inBrowser, leaving, onLeave }: { inBrowser: boolean; leaving: boolean; onLeave: () => void }) {
  const { t } = useTranslation();
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(true), 15_000);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="stack waiting-tip" style={{ marginTop: 10 }}>
      <p className="muted small" style={{ margin: 0 }} role="status">
        {inBrowser ? (late ? t("onboard.browserLate") : t("onboard.browserLoading")) : t("onboard.connectingWhy")}
      </p>
      {inBrowser && late && (
        <button type="button" className="btn ghost small" onClick={() => location.reload()}>
          {t("onboard.tryAgain")}
        </button>
      )}
      <button type="button" className="linkbtn" disabled={leaving} onClick={onLeave}>
        {leaving ? t("onboard.connecting") : t("onboard.usePublicInstead")}
      </button>
    </div>
  );
}

/// One transaction, in full.
///
/// History rows used to be dead ends whose only action was opening a block
/// explorer — which, on a shielded chain, can tell the user nothing about their
/// own payment. Everything knowable lives in this wallet, so this is where it
/// belongs: amount, fee, when, the memo, the counterparty (nameable on the
/// spot), and the txid.
/// The send animation. A coin of value is drawn into a shield that seals shut
/// (privacy), then fires off along a fast light-trail (speed) — the two things
/// that make a ZKas payment worth making, shown while the proof builds so the
/// wait reads as "sealing your payment", not "hanging". The stage drives which
/// beat is emphasised; the scene loops so a long multi-note send stays alive.
function SendScene({ stage, estimateMs, progress, reassure = true }: { stage?: SendStage; estimateMs?: number | null; progress?: SendProgress | null; reassure?: boolean }) {
  const { t } = useTranslation();
  const s = stage ?? "proving";
  // Elapsed seconds on the long step. "Proving" is named for the Halo 2 proof, but
  // the proof is the FAST part (~2s): most of the wait is the daemon locating each
  // spent note's position in the chain, which on a wallet whose witnesses are cold
  // takes a minute or two. Measured live 2026-08-07: 122.0s witnessing, 2.4s proof.
  //
  // With no elapsed time and no explanation, a two-minute wait under the words
  // "Building your zero-knowledge proof" reads as a hang, and the user starts
  // wondering whether their money is stuck. It is not — nothing has been sent and
  // nothing can be lost at this stage — so say so, and keep a number moving.
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    setSecs(0);
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [s]);
  // Counts down against what THIS device measured last time, and only then. Until a
  // run has been watched to completion there is no honest number, so the elapsed
  // clock carries it alone — the first send of a wallet's life is genuinely
  // unpredictable, and inventing a figure teaches people to disbelieve the real ones
  // later. `remainingLabel` also stops predicting once it overruns, rather than
  // sitting at zero, which is the other way a countdown loses trust.
  // The estimate is a proving figure; while the engine builds its spend index the
  // daemon's own ETA (below) is the honest number, so no countdown here.
  const remaining = s === "warming" ? null : remainingLabel(estimateMs ?? null, secs * 1000);
  const slow = s === "proving" && secs >= 15;
  // "warming": the engine is building this wallet's spend index — the one-time step
  // behind "the first payment is slow" — and, unlike every other wait here, it
  // reports a real percentage and ETA. Show them: a number that moves is the
  // difference between "working" and "hung", and this step can run for a long time
  // on a laptop. The daemon keeps building even if this screen is closed.
  const warmPct = s === "warming" && typeof progress?.warmingPct === "number" ? formatPercent(progress.warmingPct, 1) : null;
  const warmEta =
    s === "warming" && typeof progress?.warmingEtaSecs === "number" && progress.warmingEtaSecs > 0
      ? t("sendScene.warmEta", { n: Math.max(1, Math.round(progress.warmingEtaSecs / 60)) })
      : null;
  const caption =
    s === "warming"
      // A wait with its own reason (the wallet finishing a background merge) says
      // that; the index build is the only other thing "warming" ever means.
      ? progress?.note
        ? progress.note
        : t("sendScene.warmingCaption", { details: `${warmPct ? ` · ${warmPct}` : ""}${warmEta ? ` · ${warmEta}` : ""}` })
      : s === "signing"
        ? t("sendScene.signingCaption")
        : s === "broadcasting"
          ? t("sendScene.broadcastingCaption")
          : slow
            ? t("sendScene.slowCaption")
            : t("sendScene.provingCaption");
  return (
    <div className={"sendscene s-" + s} role="status" aria-live="polite">
      <div className="sendscene-stage" aria-hidden="true">
        <div className="ss-track" />
        <div className="ss-streak" />
        <div className="ss-spark ss-spark-1" />
        <div className="ss-spark ss-spark-2" />
        <div className="ss-spark ss-spark-3" />
        <div className="ss-payload">
          <div className="ss-coin">
            <span className="ss-coin-z">Z</span>{/* i18n-ignore: logo glyph */}
          </div>
          <div className="ss-shield">
            <svg viewBox="0 0 40 46" width="48" height="54">
              <path
                className="ss-shield-body"
                d="M20 2 L37 9 V23 C37 34 29 42 20 45 C11 42 3 34 3 23 V9 Z"
                fill="var(--ember-soft)"
                stroke="var(--ember)"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path
                className="ss-shield-check"
                d="M13 23 L18 29 L28 16"
                fill="none"
                stroke="var(--ember)"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      </div>
      <div className="sendscene-steps" aria-hidden="true">
        <span className={"ss-step" + (s === "proving" || s === "warming" ? " on" : " done")} title={t("sendScene.stepProve")}>{t("sendScene.stepProve")}</span>
        <span className={"ss-step" + (s === "signing" ? " on" : s === "broadcasting" ? " done" : "")} title={t("sendScene.stepSign")}>{t("sendScene.stepSign")}</span>
        <span className={"ss-step" + (s === "broadcasting" ? " on" : "")} title={t("sendScene.stepSend")}>{t("sendScene.stepSend")}</span>
      </div>
      <div className="sendscene-cap">{caption}</div>
      {/* aria-hidden: the container is an aria-live region, and a counter ticking
          once a second would have a screen reader read the whole scene every
          second. The caption above changes rarely and carries the meaning. */}
      {secs >= 5 && (
        <div className="sendscene-cap sendscene-elapsed" aria-hidden="true">
          {secs < 60 ? t("sendScene.elapsedSecs", { s: secs }) : t("sendScene.elapsedMinSecs", { m: Math.floor(secs / 60), s: secs % 60 })}
          {remaining && <span className="sendscene-remaining"> · {remaining}</span>}
        </div>
      )}
      {reassure && (slow || s === "warming") && (
        <div className="sendscene-cap sendscene-reassure" aria-hidden="true">
          {t("sendScene.reassure")}
        </div>
      )}
    </div>
  );
}

/// Adapt a device-recorded send into the shape the detail modal reads. Device rows
/// are always our own sends; `confs` carries the live confirmation count so the
/// same modal can show "0-conf" or "12 confirmations" for a send the chain history
/// hasn't attributed yet. The wallet's optimistic 0-conf list is the ONLY record
/// of a send until the chain scan catches up, so it must open real details, not
/// bounce straight to the explorer.
function localTxToRow(t: LocalTx): ChainHistoryRow & { confs?: number; local?: boolean } {
  return {
    local: true,
    kind: "sent",
    txid: t.txid,
    daaScore: 0,
    timestamp: t.ts,
    amountSompi: Math.round(t.amountFc * 1e8),
    amountZkas: t.amountFc,
    feeSompi: Math.round(t.feeFc * 1e8),
    recipient: t.to,
    memo: t.memo ? safeText(t.memo) : null,
    confs: t.confs,
  };
}

/// The transaction sheet. It masks like everything else: it is opened FROM a
/// history row that reads `••••••`, and it was printing the exact figure in 30px
/// type, plus the fiat line and the network fee. The eye is a privacy control, and
/// the one screen that enlarges an amount was the one screen ignoring it.
function TxDetail({
  row,
  onClose,
  onSendAgain,
  onLabelSaved,
}: {
  row: ChainHistoryRow & { confs?: number; local?: boolean };
  onClose: () => void;
  onSendAgain?: (addr: string) => void;
  onLabelSaved?: () => void;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState("");
  const [label, setLabel] = useState(() => getTxLabel(row.txid));
  const [labelState, setLabelState] = useState("");
  const [editLabel, setEditLabel] = useState(false);
  const [proving, setProving] = useState(false);
  const price = useZkasPrice();
  const hide = useHideBalances();
  const contact = findContact(row.recipient);
  const isConsolidation = isConsolidationRow(row) && !row.voteAction;
  const kind = row.voteAction ? t(`history.vote.${row.voteAction}`) : isConsolidation ? t("txDetail.kindConsolidation") : row.kind === "coinbase" ? t("txDetail.kindMined") : row.kind === "received" ? t("txDetail.kindReceived") : t("txDetail.kindSent");
  const sign = row.kind === "sent" ? "−" : "+";
  const copy = async (what: string, value: string) => {
    // `copyText` reports whether it worked and every caller threw that away, so
    // "Copied ✓" flashed even when the clipboard was untouched — on an empty
    // address, or wherever the permission is refused.
    if (!(await copyText(value))) return;
    setCopied(what);
    setTimeout(() => setCopied(""), 1500);
  };
  const when = usableTime(row.timestamp) ? fmtTime(row.timestamp) : t("txDetail.daa", { daa: row.daaScore });
  if (row.voteAction) {
    return (
      <VoteDetail
        row={row as VoteRow}
        address={loadStatusCache()?.address ?? undefined}
        f={{ time: when, fee: formatAmount((row.feeSompi / 1e8)), hidden: hide, fiat: fmtFiat(row.feeSompi / 1e8, price) }}
        onClose={onClose}
        onOpenPoll={(id) => {
          onClose();
          location.hash = id ? `#/vote?poll=${id}` : "#/vote";
        }}
        copy={copyText}
      />
    );
  }
  // Final once it is ten blocks deep (about ten seconds); "Confirming" while younger. A row
  // the network history reports is settled by the time it is listed.
  const confs = row.confs ?? null;
  const state: "final" | "confirming" | "waiting" = confs != null ? (confs >= 10 ? "final" : confs >= 1 ? "confirming" : "waiting") : row.local ? "waiting" : "final";
  const shownZkas = row.voteAction ? row.feeSompi / 1e8 : row.amountZkas;
  return (
    <>
      <Sheet onClose={onClose} labelledBy={proving ? undefined : "tx-detail-kind"} label={proving ? t("txDetail.provePayment") : undefined} className="tx-detail">
        {proving ? (
          /* The proof step takes the sheet's place, in view, with one way back. */
          <ProvePayment row={row} onClose={() => setProving(false)} />
        ) : (
          <>
            <div id="tx-detail-kind" className="eyebrow tx-detail-kind">{kind}</div>
            <div className={`amt amt-lg${row.kind === "sent" ? "" : " pos"}`}>
              <bdi dir="ltr">
                {hide ? MASK : `${sign} ${formatAmount(shownZkas)}`}
                <span className="unit"> ZKAS</span>
              </bdi>
            </div>
            <div className="tx-detail-fiat">{!hide && fmtFiat(row.amountZkas, price) ? <FiatFigure zkas={row.amountZkas} price={price} today /> : " "}</div>
            {row.memo && !hide && <p className="tx-detail-note" dir="auto">{t("txDetail.memoQuoted", { memo: row.memo })}</p>}

            <dl className="detail-rows tx">
              <div className="detail-row">
                <dt>{t("txDetail.status")}</dt>
                <dd className="tx-status">
                  <span className={"status-dot" + (state === "final" ? "" : " busy")} aria-hidden="true" />
                  <span title={confs != null && confs >= 1 ? t("txDetail.confirmations", { count: confs }) : undefined}>
                    {state === "final" ? t("txDetail.final") : state === "confirming" ? t("history.confirming") : t("txDetail.awaitingConfirmation")}
                  </span>
                </dd>
              </div>
              <div className="detail-row">
                <dt>{t("txDetail.when")}</dt>
                <dd>{when}</dd>
              </div>
              {row.recipient && (
                <div className="detail-row wide">
                  <dt>{isConsolidation ? t("txDetail.mergedInto") : row.kind === "sent" ? t("txDetail.to") : t("txDetail.receivedAt")}</dt>
                  {/* The FULL address, grouped, never a short form. This row is what somebody
                      opens to answer "did I pay the right person?", and a truncation cannot
                      answer it: an attacker can grind an address matching both ends of a
                      target. A known contact shows its name as well. */}
                  <dd>
                    {contact && <b className="review-name">{contact.name}</b>}
                    {hide ? (
                      MASK
                    ) : (
                      <button type="button" className="addr-copy" onClick={() => copy("addr", row.recipient!)} aria-label={t("txDetail.copyAddress")} title={t("txDetail.copyAddress")}>
                        <AddressText address={row.recipient} />
                      </button>
                    )}
                    <span className="tx-row-links">
                      {!hide && (
                        <button type="button" className="linkbtn" onClick={() => copy("addr", row.recipient!)}>
                          <Copy size={16} aria-hidden="true" />
                          {copied === "addr" ? t("txDetail.copied") : t("txDetail.copyAddress")}
                        </button>
                      )}
                      {!contact && !hide && (
                        <button type="button" className="linkbtn" onClick={() => setSaving(true)}>
                          {t("txDetail.saveAsContact")}
                        </button>
                      )}
                    </span>
                  </dd>
                </div>
              )}
              {row.feeSompi > 0 && (
                <div className="detail-row">
                  <dt>{t("txDetail.networkFee")}</dt>
                  <dd className="mono">{hide ? MASK : t("txDetail.zkasAmount", { amount: formatAmount(row.feeSompi / 1e8) })}</dd>
                </div>
              )}
              <div className="detail-row tx-label-row">
                <dt><label htmlFor="tx-label">{t("txDetail.privateLabel")}</label></dt>
                <dd>
                  {editLabel ? (
                    <span className="tx-label-editor">
                      <input id="tx-label" value={label} maxLength={160} placeholder={t("txDetail.labelPlaceholder")} autoFocus onChange={(event) => { setLabel(event.target.value); setLabelState(""); }} />
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => {
                          try {
                            setTxLabel(row.txid, label);
                            setLabelState(t("txDetail.labelSaved"));
                            onLabelSaved?.();
                            setEditLabel(false);
                          } catch (error) {
                            setLabelState((error as Error).message);
                          }
                        }}
                      >
                        {t("txDetail.save")}
                      </button>
                    </span>
                  ) : (
                    <button type="button" id="tx-label" className="linkbtn" onClick={() => setEditLabel(true)}>
                      {label || t("txDetail.addLabel")}
                    </button>
                  )}
                  {labelState && <small role="status">{labelState}</small>}
                </dd>
              </div>
              <div className="detail-row">
                <dt>{t("txDetail.paymentId")}</dt>
                <dd>
                  <button type="button" className="linkbtn tx-id" onClick={() => copy("txid", row.txid)} aria-label={t("txDetail.copyTxid")} title={t("txDetail.copyTxid")}>
                    <span className="mono" dir="ltr">{copied === "txid" ? t("txDetail.copied") : `${row.txid.slice(0, 8)}…${row.txid.slice(-6)}`}</span>
                    <Copy size={16} aria-hidden="true" />
                  </button>
                </dd>
              </div>
            </dl>

            {/* No filled button here: this is a receipt, and the loudest thing on a receipt
                must not be "pay again". */}
            <div className="tx-detail-actions">
              {row.recipient && row.kind === "sent" && onSendAgain && (
                <button className="btn ghost small" onClick={() => onSendAgain(row.recipient!)}>
                  {t("txDetail.sendAgain")}
                </button>
              )}
              {/* Leaving for Explore closes the receipt: the wallet stays mounted behind Explore,
                  and coming back to it should not find this sheet still open. */}
              <a className="btn ghost small" href={`#/explore/tx/${row.txid}`} onClick={onClose}>
                {t("txDetail.viewOnExplorer")}
              </a>
            </div>
            {row.kind === "sent" && row.recipient && (
              <button type="button" className="linkbtn" onClick={() => setProving(true)}>
                {t("txDetail.provePayment")}
              </button>
            )}
            <p className="muted small" style={{ marginTop: 8 }}>
              {t("txDetail.explorerNote")}
            </p>
          </>
        )}
      </Sheet>
      {saving && row.recipient && <SaveContactDialog address={row.recipient} onClose={() => setSaving(false)} />}
    </>
  );
}

type CsvRow = ChainHistoryRow & Partial<Pick<VoteRow, "voteAction" | "votePoll" | "voteTxids">> & { voteParts?: CsvRow[] };
export function historyCsv(rows: CsvRow[]): string {
  // A memo is text from whoever paid you. A cell starting with = + - @ (or a tab / carriage
  // return) is run as a formula by Excel and LibreOffice, so it is prefixed with ' to stay text.
  const esc = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const head = ["kind", "amount_zkas", "fee_zkas", "time_utc", "daa_score", "counterparty", "memo", "private_label", "txid"];
  const address = loadStatusCache()?.address ?? undefined;
  // One line per transaction: a vote folded into one row on screen is its parts here.
  const lines = rows.flatMap((r) => r.voteParts ?? [r]).map((r) =>
    [
      // A vote is its own kind, its memo what it did ("Voted · Yes in “…”"): exported as a
      // payment of 0 to nobody, a spreadsheet read it as a send.
      r.voteAction ? "vote" : r.kind,
      r.amountZkas.toFixed(8),
      (r.feeSompi / 1e8).toFixed(8),
      r.timestamp > 0 ? new Date(r.timestamp).toISOString() : "",
      String(r.daaScore),
      displayName(r.recipient, r.recipient ?? ""),
      r.voteAction ? voteRowText(i18n.t, r as VoteRow, address) : (r.memo ?? ""),
      getTxLabel(r.txid),
      r.txid,
    ]
      .map(esc)
      .join(","),
  );
  return [head.join(","), ...lines].join("\n");
}

/// Everything that is not receiving, sending, or reading history.
///
/// Grouped and ordered by how often a person actually needs it: who you pay,
/// what protects the key, how you get the wallet back, what it talks to, and
/// the power tools last. Each section is a card so the pane reads as a list of
/// concerns rather than one wall of controls.
function walletCountLabel(): string {
  const n = listWallets().length;
  return i18n.t("walletCountLabel.wallets", { count: n });
}

// A settings row: title always visible, details revealed on tap. Collapsed by default so
// the panel scans as a short list instead of a wall of open cards. `summary` shows the
// current value/state on the right while closed, so common settings can be read without
// opening them.
function Collapsible({
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={"card setrow" + (open ? " open" : "")}>
      <button type="button" className="setrow-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="setrow-title" title={title}>{title}</span>
        <span className="setrow-right">
          {summary && !open && <span className="setrow-summary" title={typeof summary === "string" ? summary : undefined}>{summary}</span>}
          <ChevronDown className="setrow-chev" size={18} aria-hidden="true" />
        </span>
      </button>
      {open && <div className="setrow-body">{children}</div>}
    </div>
  );
}

/// How much of the memo's 512 bytes is used, once it is nearly full. The field stops taking text
/// at the limit (`clampUtf8Bytes`), and without this it just stopped, with no reason given. Bytes,
/// not characters: a letter outside ASCII takes two to four.
function MemoRoom({ memo }: { memo: string }) {
  const { t } = useTranslation();
  const used = new TextEncoder().encode(memo).length;
  if (used < MEMO_MAX_BYTES * 0.8) return null;
  return (
    <div className={"fieldhint memo-room" + (used >= MEMO_MAX_BYTES ? " full" : "")} aria-live="polite">
      {used >= MEMO_MAX_BYTES ? t("send.memoFull", { max: MEMO_MAX_BYTES }) : t("send.memoRoom", { used, max: MEMO_MAX_BYTES })}
    </div>
  );
}

/// The home screen's one notice line, under Receive and Send.
///
/// At most one, never above the balance. Ranked, highest first: a payment of this wallet's
/// that is being sent or was refused; the recovery phrase not backed up; Safari's erase rule;
/// a balance that may be incomplete; an update; an open poll; what the wallet needs while it
/// catches up; the guessed language; the Home Screen note. A notice stays at least half a
/// second before a higher one may take its place, so the line never flickers.
type HomeNoticeItem = {
  id: string;
  tone: "info" | "warn" | "busy";
  text: string;
  /** What a tap does. None: the tap opens the full text. */
  action?: () => void;
  actionLabel?: string;
  href?: string;
  dismiss?: () => void;
};

function HomeNotice({ status, viewOnly, down, sendJob, onOpenSend }: { status: Status; viewOnly: boolean; down: boolean; sendJob: SendJob | null; onOpenSend: () => void }) {
  const { t } = useTranslation();
  const hide = useHideBalances();
  const app = useAppNotices(true, true);
  const parts3 = useComponentUpdates();
  const address = status.address ?? "";
  const synced = !!status.synced;
  const hasCoins = parseFloat(status.balance_fc || "0") > 0;
  // "A poll is open", for a poll this wallet can still vote in. Nothing is asked until the
  // wallet is synced, and the list is asked at most every 30 minutes (`pollToVote`).
  const [poll, setPoll] = useState<{ id: string; title: string } | null>(null);
  useEffect(() => {
    if (!synced || !address || viewOnly) return;
    let live = true;
    const ask = () =>
      void import("./vote")
        .then((v) => v.pollToVote(address, { hasCoins, birthday: status.birthday }))
        .then((p) => live && setPoll(p ? { ...p, title: safeText(p.title) } : null))
        .catch(() => undefined);
    ask();
    const timer = window.setInterval(ask, 5 * 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [address, synced, hasCoins, status.birthday, viewOnly]);
  const [full, setFull] = useState<HomeNoticeItem | null>(null);

  const items: HomeNoticeItem[] = [];
  const sending = sendJob && sendJob.kind !== "batch" ? sendJob : null;
  if (sending && !sending.settled) items.push({ id: "sending", tone: "busy", text: t("notice.sending", { amount: hide ? MASK : formatAmount(sending.amountFc) }), action: onOpenSend });
  else if (sending?.settled && sending.error) items.push({ id: "not-sent", tone: "warn", text: t("notice.notSent"), action: onOpenSend });
  // Notice 1 (A2 3.5): cannot be dismissed; tapping it opens the backup itself.
  if (backupPending(activeToken() ?? "default")) items.push({ id: "backup", tone: "warn", text: t("notice.backup"), actionLabel: t("backupFlow.backUp"), action: () => window.dispatchEvent(new Event("zkas:backup-now")) });
  const safari = app.find((n) => n.id === "safari-erase");
  if (safari) items.push({ id: safari.id, tone: "warn", text: safari.text, dismiss: safari.dismiss });
  if (status.missing_history) items.push({ id: "incomplete", tone: "warn", text: t("notice.incomplete"), action: () => window.dispatchEvent(new Event("zkas-open-status")) });
  // Notice 3 (A2 3.5): one line for every update this computer has waiting. The app's own can be
  // dismissed per version; a node or mining-software update cannot (a node behind a consensus
  // change fails closed), so with one of those the line has no cross.
  const update = app.find((n) => n.id === "desktop-update");
  const parts = [
    ...(update ? [t("notice.updateWallet", { version: update.version ?? "" })] : []),
    ...(parts3.node !== null ? [t("notice.updateNode", { version: parts3.node })] : []),
    ...(parts3.bridge !== null ? [t("notice.updateMining")] : []),
  ];
  if (parts.length) {
    const component = parts3.node !== null || parts3.bridge !== null;
    items.push({
      id: "update",
      tone: component ? "warn" : "info",
      text: t("notice.updateReady", { what: parts.join(" · ") }),
      ...(update && !component ? { href: update.href, dismiss: update.dismiss } : { action: () => (window.location.hash = parts3.node !== null ? "#/node" : "#/mine") }),
      actionLabel: t("notice.update"),
    });
  }
  if (poll && !down)
    items.push({
      id: "poll",
      tone: "info",
      text: `${t("vote.homeOpen")}: ${poll.title}`,
      action: () => (window.location.hash = `#/vote?poll=${poll.id}`),
      actionLabel: t("vote.homeVote"),
      dismiss: () => void import("./vote").then((v) => { v.dismissHomePoll(poll.id); setPoll(null); }),
    });
  // While it catches up: what this way of running the wallet asks of its owner. The wallet
  // service asks nothing (it keeps going by itself), so it adds no line.
  // Fast sync off while catching up (a restore): say so, or a slow restore looks random (owner
  // ledger, restore audit). Off by a failed check of the chain files (the engine retries them
  // later), or off in Settings on this phone.
  if (!synced && !down) {
    if (status.chain_files?.disabled) items.push({ id: "fast-off", tone: "info", text: t("notice.fastSyncFailed"), action: () => window.dispatchEvent(new Event("zkas-open-status")) });
    else if (embeddedChosen() && !embeddedFastSync()) items.push({ id: "fast-off", tone: "info", text: t("notice.fastSyncOff") });
  }
  if (!synced && !down) {
    if (browserModeChosen()) items.push({ id: "keep-tab", tone: "info", text: t("notice.keepTab") });
    else if (embeddedChosen()) items.push({ id: "keep-app", tone: "info", text: bgSyncEnabled() ? t("notice.otherApps") : t("notice.keepApp") });
  }
  for (const n of app) if (n.id === "language" || n.id === "ios-install") items.push({ id: n.id, tone: "info", text: n.text, dismiss: n.dismiss });

  // Half a second of dwell before a higher notice may replace the one on screen.
  const top = items[0] ?? null;
  const [shown, setShown] = useState<HomeNoticeItem | null>(top);
  const since = useRef(0);
  const topKey = top ? `${top.id}:${top.text}` : "";
  useEffect(() => {
    const now = Date.now();
    const wait = shown && top && shown.id !== top.id && items.some((i) => i.id === shown.id) ? Math.max(0, 500 - (now - since.current)) : 0;
    const apply = () => {
      since.current = Date.now();
      setShown(top);
    };
    if (wait === 0) {
      apply();
      return;
    }
    const timer = window.setTimeout(apply, wait);
    return () => window.clearTimeout(timer);
    // Re-run when the top candidate changes; `items` is rebuilt every render.
  }, [topKey]);
  const n = shown && items.find((i) => i.id === shown.id) ? items.find((i) => i.id === shown.id)! : top;

  if (!n) {
    // The slot is held while the wallet catches up, so the list below does not move when a
    // notice comes and goes.
    return !synced ? <div className="home-notice-slot" aria-hidden="true" /> : null;
  }
  const Icon = n.tone === "busy" ? null : n.tone === "warn" ? TriangleAlert : Info;
  const body = (
    <>
      {Icon ? <Icon className="home-notice-icon" size={18} aria-hidden="true" /> : <span className="spin sm home-notice-icon" aria-hidden="true" />}
      <span className="home-notice-text" dir="auto">{n.text}</span>
      {n.actionLabel ? <span className="home-notice-go">{n.actionLabel}</span> : null}
      {(n.action || n.href) && <ChevronRight className="home-notice-chev dir-icon" size={18} aria-hidden="true" />}
    </>
  );
  return (
    <div className={"home-notice " + n.tone} role="note" data-notice={n.id}>
      {n.href ? (
        <a className="home-notice-main" href={n.href} target="_blank" rel="noreferrer">{body}</a>
      ) : (
        <button type="button" className="home-notice-main" onClick={n.action ?? (() => setFull(n))}>{body}</button>
      )}
      {n.dismiss && (
        <button type="button" className="topnotice-x" onClick={n.dismiss} aria-label={n.id === "poll" ? t("vote.homeDismiss") : t("topNotice.dismiss")} title={n.id === "poll" ? t("vote.homeDismiss") : t("topNotice.dismiss")}>
          <X size={18} aria-hidden="true" />
        </button>
      )}
      {full && (
        <Sheet onClose={() => setFull(null)} label={full.text} className="notice-sheet" workspace={false}>
          <p className="notice-full" dir="auto">{full.text}</p>
          <button type="button" className="btn ghost" onClick={() => setFull(null)}>{t("app.close")}</button>
        </Sheet>
      )}
    </div>
  );
}

/// Desktop: a node or mining-software (bridge) update waiting, checked every minute (the same
/// question the Node and Mine pages ask). Nothing anywhere else.
function useComponentUpdates(): { node: string | null; bridge: string | null } {
  const [u, setU] = useState<{ node: string | null; bridge: string | null }>({ node: null, bridge: null });
  useEffect(() => {
    if (!isDesktop()) return;
    let live = true;
    const check = async () => {
      const config = await desktopServices.config().catch(() => null);
      if (!live || !config) return;
      setU({
        node: config.components.zkas_node && config.components.zkas_node_update_available ? (config.zkas_release ?? "") : null,
        bridge: config.components.bridge_update_available ? (config.bridge_release ?? "") : null,
      });
    };
    void check();
    const id = window.setInterval(() => void check(), 60_000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, []);
  return u;
}

/// The eye: seals or opens every amount in the app. In the top bar, beside the wallet's name.
function EyeButton() {
  const { t } = useTranslation();
  const hide = useHideBalances();
  return (
    <button
      type="button"
      className="topbar-btn balance-eye"
      data-haptic="medium"
      onClick={() => toggleBalancesHidden()}
      aria-label={hide ? t("balanceHero.showBalance") : t("balanceHero.hideBalance")}
      aria-pressed={hide}
      title={hide ? t("balanceHero.showBalance") : t("balanceHero.hideBalance")}
    >
      {hide ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
    </button>
  );
}

/** The way back from a wallet pane opened from Settings, now that there is no tab row. */

function AccessTokenSetting() {
  const { t } = useTranslation();
  const [on, setOn] = useState(showAccessTokenField());
  return (
    <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
      <input type="checkbox" checked={on} style={{ marginTop: 3 }} onChange={(e) => { setShowAccessTokenField(e.target.checked); setOn(e.target.checked); }} />
      <span><b>{t("accessTokenSetting.title")}</b><br /><span className="muted small">{t("accessTokenSetting.detail")}</span></span>
    </label>
  );
}

/// Hand another device the ability to WATCH this wallet.
///
/// The viewing key lets a phone browser show the balance and history with no way
/// to spend — there is no spending key on it, so a signature is not merely
/// refused, it is impossible. That is the right shape for "I want to check my
/// balance on my phone" without carrying a spendable wallet around.
///
/// The disclosure has to be stated plainly, because it is permanent: the key
/// reveals every amount and memo this wallet has ever seen and ever will, and it
/// cannot be revoked without moving the coins to a new wallet.
export function WatchOnAnotherDevice({ status }: { status: Status }) {
  const { t } = useTranslation();
  // Key-first: the view key ITSELF is what another wallet or tool wants — paste it
  // into "Watch a wallet", or scan its QR. (A "watch link" was worse: it needed a
  // specific browser and hid the key inside a URL fragment.)
  const [key, setKey] = useState("");
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  // The typed app-lock secret first, when there is a lock: this key discloses every
  // amount and memo for good, so an open app (or a fingerprint) is not enough.
  const [gate, setGate] = useState(false);
  const secureReady = useSecureScreen(!!key);
  const away = useConcealWhenAway() || !secureReady;

  const reveal = async () => {
    setBusy(true);
    setError("");
    try {
      // A view-only wallet holds no seed but DOES hold the view key itself — that is
      // the thing to show. Deriving from the seed first keeps the seed-backed case
      // unchanged; only when there is none do we fall back to the stored key. Before
      // this a viewer was told "this device does not hold the key" for a key that was
      // right there in its storage, and could not share or re-scan it.
      let fvk: string;
      try {
        // Behind the typed PIN when there is a lock (the gate above); the PIN's ticket covers
        // this one derivation, and the seeds go again straight after.
        const lease = await protect("viewKey");
        try {
          fvk = await fvkHex(await resolveDeviceSeed(status.address ?? undefined));
        } finally {
          lease.release();
        }
      } catch (e) {
        if ((e as Error)?.message !== SEED_REQUIRED || !watchKey()) throw e;
        fvk = watchKey();
      }
      setKey(fvk);
      setQr(dotQrDataUrl(fvk, { size: 440, margin: 2 }));
    } catch (e) {
      setError((e as Error)?.message === SEED_REQUIRED
        ? t("watchOnAnotherDevice.noKey")
        : failureText(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    const ok = await copyText(key);
    setCopied(ok);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="stack">
      <p className="muted small">
        {t("watchOnAnotherDevice.intro")}
      </p>
      <div className="msg warn">
        {t("watchOnAnotherDevice.warn")}
      </div>
      {!key && gate && (
        <TypedLockGate
          intro={t("typedLockGate.viewKeyIntro")}
          onVerified={() => {
            setGate(false);
            void reveal();
          }}
          onCancel={() => setGate(false)}
        />
      )}
      {!key && !gate && (
        <button className="btn" disabled={busy} onClick={() => (typedGateRequired() ? setGate(true) : void reveal())}>
          {busy ? t("watchOnAnotherDevice.preparing") : t("watchOnAnotherDevice.showViewKey")}
        </button>
      )}
      {error && <div className="msg warn">{error}</div>}
      {key && (
        <>
          <div className={away ? "secret-concealed" : undefined}>
            {qr && <img className="qr" src={qr} alt={t("watchOnAnotherDevice.qrAlt")} style={{ width: "100%", maxWidth: 240 }} />}
            <div className="addr mono" style={{ wordBreak: "break-all" }}>{key}</div>
          </div>
          <button className={"btn copybtn" + (copied ? " copied" : "")} style={{ marginTop: 10 }} onClick={copy}>
            {copied ? t("watchOnAnotherDevice.copied") : t("watchOnAnotherDevice.copyViewKey")}
          </button>
          <p className="muted small">
            <Trans i18nKey="watchOnAnotherDevice.otherDevice" components={{ b: <b /> }} />
          </p>
        </>
      )}
    </div>
  );
}


/// The way out of view-only mode on this device.
///
/// Removing the key is local: it stops THIS browser watching. It does not and
/// cannot un-disclose the key to anyone else who has the link — only moving the
/// coins to a new wallet does that, which is why the wording does not pretend
/// otherwise.
function StopWatching() {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="stack">
      <p className="muted small">
        {t("stopWatching.intro")}
      </p>
      {!confirming ? (
        <button className="btn ghost" onClick={() => setConfirming(true)}>{t("stopWatching.stopWatching")}</button>
      ) : (
        <>
          <div className="msg warn">
            {t("stopWatching.warn")}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn danger"
              onClick={() => {
                // The SAME sequence "Remove wallet" uses. Clearing the watch key
                // and the registry entry left everything else behind: the token
                // stayed active, the daemon still held the FVK under it, and the
                // cached status still named the address — so the very first poll
                // after the reload called `ensureRegistered` and the stranger's
                // wallet came straight back as a fresh "Wallet N".
                //
                // Worse, `watch_fvk_<token>` was now gone while the wallet was
                // not, so `isWatchOnly()` turned FALSE: the view-only card that
                // holds the only "Stop watching" button disappeared, and the app
                // offered Send, Reveal seed, Signatures and Tools for a wallet
                // this device has no key for.
                const token = readLocal("wallet_token");
                clearWatchKey();
                if (token) {
                  wipeWalletState(token);
                  forgetWalletLock(token);
                  forgetReceipts(token);
                  unregisterWallet(token);
                }
                location.reload();
              }}
            >
              {t("stopWatching.removeIt")}
            </button>
            <button className="btn ghost" onClick={() => setConfirming(false)}>{t("stopWatching.cancel")}</button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Settings: a list that navigates (A1 2.8, A2 3.1; flattened 15 Dec) ──────────────────────
//
// The first screen IS the settings: Security and Wallets with their own rows under a heading,
// then Where it runs, Look and language, Advanced and About. One tap opens any of them; the
// rarely used ones (lock timer, history, tools, signing, combining, rescan, fast sync, node,
// token) are together on Advanced, two taps away. It used to be five group buttons, then a page
// of rows, then each group's own Advanced: the view-only key and every advanced setting were four
// taps deep (owner, 15 Dec: "too many clicks"). At 1100 px and up the list stays on the left and
// the open page is on the right. Every setting keeps its component, its stored key and its
// default (A2 3.6): this is where things are, not what they do.
//
// A page is a location (`#/settings?p=<id>`), so Android Back, the browser's Back and Escape
// leave it the way they leave any screen.

type SetSection = "security" | "wallets";
/** The headed sections of the list, in order (the rest of the list follows them unheaded). */
export const SET_SECTIONS: readonly SetSection[] = ["security", "wallets"];
/** Every page and the page it belongs to (its Back): "" is the Settings list itself. */
export const SET_PARENT: Record<string, string> = {
  lock: "", fingerprint: "", pin: "", phrase: "", backupfile: "", password: "", viewkey: "",
  walletlist: "", contacts: "", move: "",
  runs: "", look: "", advanced: "", about: "",
  lockafter: "advanced", keephistory: "advanced",
  tools: "advanced", sign: "advanced", combine: "advanced", rescan: "advanced",
  fastsync: "advanced", node: "advanced", token: "advanced",
  logs: "about",
};
/** Page ids from before 15 Dec that links may still carry: where each one is now. */
export const SET_ALIAS: Record<string, string> = {
  security: "", wallets: "", "security-adv": "advanced", "wallets-adv": "advanced", "runs-adv": "advanced",
};
/** The row of the list a page sits under (itself for a row of the list). */
const listRowOf = (page: string): string => {
  let p = page;
  for (let i = 0; i < 4 && SET_PARENT[p]; i++) p = SET_PARENT[p];
  return p;
};

/** The Settings pages visited in this stretch, newest last ("" = the list). Back walks it with
 *  the browser's own history so Android Back and the in-app back agree. */
let settingsTrail: string[] = [];
function settingsHash(page: string): string {
  return page ? `#/settings?p=${encodeURIComponent(page)}` : "#/settings";
}
export function openSettings(page: string): void {
  settingsTrail.push(page);
  window.location.hash = settingsHash(page);
}
function settingsBack(page: string): void {
  const i = settingsTrail.lastIndexOf(page);
  if (i > 0) {
    settingsTrail = settingsTrail.slice(0, i);
    history.back();
    return;
  }
  settingsTrail = [];
  window.location.replace(settingsHash(SET_PARENT[page] ?? ""));
}
/** Keep the trail true to where the history really is (a hardware Back pops it without us). */
function settleTrail(page: string): void {
  const i = settingsTrail.lastIndexOf(page);
  settingsTrail = i >= 0 ? settingsTrail.slice(0, i + 1) : [page];
}

/** One row: label (with one short line under it), value, and where it goes. `current`: the page
 *  open beside the list (wide screens). */
function SetRow({ label, help, value, onOpen, control, danger, current }: { label: string; help?: string; value?: ReactNode; onOpen?: () => void; control?: ReactNode; danger?: boolean; current?: boolean }) {
  const body = (
    <>
      <span className="srow-text">
        <span className={"srow-label" + (danger ? " warn" : "")}>{label}</span>
        {help && <span className="srow-help">{help}</span>}
      </span>
      {value !== undefined && value !== null && value !== "" && <span className="srow-value">{value}</span>}
      {control}
      {onOpen && <ChevronRight className="srow-chev dir-icon" size={18} aria-hidden="true" />}
    </>
  );
  return onOpen ? (
    <button type="button" className={"srow" + (current ? " on" : "")} aria-current={current ? "page" : undefined} onClick={onOpen}>{body}</button>
  ) : (
    <div className="srow">{body}</div>
  );
}

/** A plain switch row (role="switch"), applied on tap. */
function SwitchRow({ label, help, on, onChange, disabled }: { label: string; help?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="srow srow-switch">
      <span className="srow-text">
        <span className="srow-label">{label}</span>
        {help && <span className="srow-help">{help}</span>}
      </span>
      <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

type SetLabel = SetSection | "runs" | "look" | "about";

function groupLabel(t: TFunction, g: SetLabel): string {
  switch (g) {
    case "security":
      return t("settingsHome.security");
    case "wallets":
      return t("settingsHome.wallets");
    case "runs":
      return t("settingsHome.runs");
    case "look":
      return t("settingsHome.look");
    default:
      return t("settingsHome.about");
  }
}

function themeWord(t: TFunction): string {
  const th = currentTheme();
  return th === "light" ? t("appearanceCard.themeLight") : th === "dark" ? t("appearanceCard.themeDark") : t("appearanceCard.themeMatch");
}

/** The live summary on the list's rows that open a whole page. */
function groupSummary(t: TFunction, g: "runs" | "look" | "about", status: Status): string {
  switch (g) {
    case "runs": {
      const m = runMode();
      return placeLabel(t, m.where, m.tor);
    }
    case "look": {
      const cur = displayCurrency();
      return [languageName(currentLanguage()), themeWord(t), cur ?? t("displayCurrency.none")].join(" · ");
    }
    default:
      return status ? versionTag() : versionTag();
  }
}

/** Fingerprint hardware is known only asynchronously; its row appears where it can work. */
function useBiometricAvailable(): boolean {
  const [bio, setBio] = useState(false);
  useEffect(() => {
    let live = true;
    void isBiometricAvailable().then((v) => live && setBio(v)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return bio;
}

/** The Settings list: the settings themselves, one tap each; Advanced and About hold the rest. */
function SettingsList({ status, current }: { status: Status; current: string | null }) {
  const { t } = useTranslation();
  const viewOnly = isWatchOnly();
  const desktop = isDesktop();
  const bio = useBiometricAvailable();
  const [, bump] = useState(0);
  const token = activeToken() ?? "default";
  const on = t("settingsPane.on");
  const off = t("settingsPane.off");
  const open = (id: string) => ({ onOpen: () => openSettings(id), current: current === id });
  const heading = (s: SetSection) => {
    const I = s === "security" ? Lock : WalletCards;
    return (
      <h2 className="settings-section-head" id={`settings-sec-${s}`}>
        <I size={16} aria-hidden="true" />
        {groupLabel(t, s)}
      </h2>
    );
  };
  // A row that opens a whole page, with its icon (the old group rows' look).
  const pageRow = (id: "runs" | "look" | "advanced" | "about", I: typeof Server, label: string, value?: string) => (
    <button type="button" className={"srow srow-group" + (current === id ? " on" : "")} aria-current={current === id ? "page" : undefined} onClick={() => openSettings(id)}>
      <I className="srow-icon" size={20} aria-hidden="true" />
      <span className="srow-text">
        <span className="srow-label">{label}</span>
        {value && <span className="srow-help">{value}</span>}
      </span>
      <ChevronRight className="srow-chev dir-icon" size={18} aria-hidden="true" />
    </button>
  );
  return (
    <div className="settings-list">
      <section className="settings-section" aria-labelledby="settings-sec-security">
        {heading("security")}
        <div className="srows">
          <SetRow label={t("settingsPane.appLock")} value={isLockEnabled() ? on : off} {...open("lock")} />
          {isLockEnabled() && bio && <SetRow label={t("settingsHome.fingerprint")} value={isBiometricConfigured() ? on : off} {...open("fingerprint")} />}
          {isLockEnabled() && !viewOnly && <SetRow label={t("pinPolicy.title")} value={pinPolicyOn() ? on : off} {...open("pin")} />}
          {!viewOnly && <SetRow label={t("settingsPane.recoverySeed")} value={backupPending(token) ? t("settingsHome.notBackedUp") : t("settingsHome.backedUp")} danger={!!backupPending(token)} {...open("phrase")} />}
          {!viewOnly && <SetRow label={t("settingsHome.backupFile")} {...open("backupfile")} />}
          {desktop && <SetRow label={t("settingsPane.securityBackup")} {...open("password")} />}
          {!viewOnly && <SetRow label={t("receive.viewKeyTitle")} {...open("viewkey")} />}
          {isLockEnabled() && !desktop && (
            <SetRow
              label={t("settingsHome.lockNow")}
              onOpen={() => {
                lock();
                window.dispatchEvent(new Event("zkas:lock-now"));
              }}
            />
          )}
        </div>
      </section>
      <section className="settings-section" aria-labelledby="settings-sec-wallets">
        {heading("wallets")}
        <div className="srows">
          <SetRow label={t("walletSwitcher.title")} value={walletCountLabel()} {...open("walletlist")} />
          <SetRow label={t("settingsPane.contacts")} {...open("contacts")} />
          <SwitchRow
            label={t("receive.newEachTimeSetting")}
            help={t("receive.newEachTimeHelp")}
            on={!sameAddressEveryTime()}
            onChange={(v) => {
              setSameAddressEveryTime(!v);
              bump((n) => n + 1);
            }}
          />
          {!viewOnly && <SetRow label={t("vote.title")} onOpen={() => (window.location.hash = "#/vote")} />}
          <SwitchRow
            label={t("app.chat")}
            help={t("settingsHome.chatHelp")}
            on={chatEnabled()}
            onChange={(v) => {
              if (v) window.dispatchEvent(new Event("zkas:open-chat"));
              else {
                // Off: nothing connects any more. The chat name and the muted list are kept
                // (chatprefs' forget would wipe them; this does not call it).
                setChatEnabled(false);
                window.dispatchEvent(new Event("zkas:chat-off"));
              }
              bump((n) => n + 1);
            }}
          />
          {!viewOnly && <SetRow label={t("settingsHome.move")} {...open("move")} />}
        </div>
      </section>
      <section className="settings-section settings-section-app">
        <div className="srows">
          {pageRow("runs", Server, groupLabel(t, "runs"), groupSummary(t, "runs", status))}
          {pageRow("look", Palette, groupLabel(t, "look"), groupSummary(t, "look", status))}
          {/* Empty only for a view-only wallet in a browser with no lock: then there is nothing there. */}
          {(isLockEnabled() || !viewOnly || !browserModeChosen() || embeddedAvailable() || desktop) &&
            pageRow("advanced", SlidersHorizontal, t("settingsHome.advanced"))}
          {pageRow("about", Info, groupLabel(t, "about"), groupSummary(t, "about", status))}
        </div>
      </section>
    </div>
  );
}

function pageTitle(t: TFunction, id: string): string {
  switch (id) {
    case "runs":
      return t("whereRuns.title");
    case "look": case "about":
      return groupLabel(t, id);
    case "advanced":
      return t("settingsHome.advanced");
    case "lock": return t("settingsPane.appLock");
    case "fingerprint": return t("settingsHome.fingerprint");
    case "pin": return t("pinPolicy.title");
    case "phrase": return t("settingsPane.recoverySeed");
    case "backupfile": return t("settingsHome.backupFile");
    case "password": return t("settingsPane.securityBackup");
    case "lockafter": return t("settingsHome.lockAfter");
    case "keephistory": return t("settingsHome.keepHistory");
    case "viewkey": return t("receive.viewKeyTitle");
    case "walletlist": return t("walletSwitcher.title");
    case "contacts": return t("settingsPane.contacts");
    case "move": return t("settingsHome.move");
    case "tools": return t("settingsHome.tools");
    case "sign": return t("settingsHome.sign");
    case "combine": return t("settingsPane.autoConsolidation");
    case "rescan": return t("settingsHome.rescan");
    case "fastsync": return t("whereRuns.fastSync");
    case "node": return t("settingsPane.walletNode");
    case "token": return t("accessTokenSetting.title");
    case "logs": return t("settingsHome.logs");
    default: return t("settingsHome.title");
  }
}

/** One page: back, title, and its rows or its setting. */
function SettingsPage({ id, status, wide }: { id: string; status: Status; wide: boolean }) {
  const { t } = useTranslation();
  const viewOnly = isWatchOnly();
  const desktop = isDesktop();
  const back = SET_PARENT[id];
  // Escape leaves the page like Back, unless a sheet or dialog above it takes the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], .modalwrap')) return;
      if (wide && !back) return;
      settingsBack(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id, back, wide]);
  const head = (
    <div className="spage-head">
      {(back || !wide) && (
        <button type="button" className="linkbtn spage-back" onClick={() => settingsBack(id)}>
          <ChevronLeft className="dir-icon" size={18} aria-hidden="true" />
          {back ? pageTitle(t, back) : t("settingsHome.title")}
        </button>
      )}
      <h2 className="spage-title">{pageTitle(t, id)}</h2>
    </div>
  );
  const token = activeToken() ?? "default";
  const on = t("settingsPane.on");
  const off = t("settingsPane.off");
  let body: ReactNode = null;
  switch (id) {
    case "advanced": {
      // Everything rarely changed, on one page, under the heading of the part of the list it
      // belongs to (was three pages, each behind its group's own Advanced row).
      const sec = [
        isLockEnabled() && <SetRow key="lockafter" label={t("settingsHome.lockAfter")} value={lockAfterWord(t)} onOpen={() => openSettings("lockafter")} />,
        !viewOnly && <SetRow key="keephistory" label={t("settingsHome.keepHistory")} value={status.private_sends ? off : on} onOpen={() => openSettings("keephistory")} />,
      ].filter(Boolean);
      const wal = [
        !viewOnly && <SetRow key="tools" label={t("settingsHome.tools")} help={t("settingsHome.toolsHelp")} onOpen={() => openSettings("tools")} />,
        !viewOnly && <SetRow key="sign" label={t("settingsHome.sign")} onOpen={() => openSettings("sign")} />,
        !browserModeChosen() && (
          <SetRow
            key="combine"
            label={t("settingsPane.autoConsolidation")}
            value={isMaintenanceEnabled() ? (embeddedChosen() ? t("settingsPane.pausedOnPhone") : on) : off}
            onOpen={() => openSettings("combine")}
          />
        ),
        !browserModeChosen() && <SetRow key="rescan" label={t("settingsHome.rescan")} onOpen={() => openSettings("rescan")} />,
      ].filter(Boolean);
      const run = [
        (embeddedAvailable() || desktop) && <SetRow key="fastsync" label={t("whereRuns.fastSync")} value={fastSyncSummary(on, off)} onOpen={() => openSettings("fastsync")} />,
        desktop && <SetRow key="node" label={t("settingsPane.walletNode")} onOpen={() => openSettings("node")} />,
        embeddedAvailable() && <SetRow key="networknode" label={t("whereRuns.networkNode")} onOpen={() => openSettings("fastsync")} />,
        !browserModeChosen() && <SetRow key="token" label={t("accessTokenSetting.title")} value={showAccessTokenField() ? on : off} onOpen={() => openSettings("token")} />,
      ].filter(Boolean);
      const part = (label: string, rows: ReactNode[]) =>
        rows.length > 0 && (
          <div className="spage-part">
            <h3 className="settings-section-head">{label}</h3>
            <div className="srows">{rows}</div>
          </div>
        );
      body = (
        <>
          {part(groupLabel(t, "security"), sec)}
          {part(groupLabel(t, "wallets"), wal)}
          {part(groupLabel(t, "runs"), run)}
        </>
      );
      break;
    }
    case "lock":
      body = <AppLockSetting />;
      break;
    case "fingerprint":
      body = <BiometricToggle />;
      break;
    case "pin":
      body = <PinPaymentsSetting />;
      break;
    case "phrase":
      body = viewOnly ? null : (
        <>
          {backupPending(token) && (
            <div className="msg warn backup-owed">
              <p style={{ marginTop: 0 }}>{t("backupFlow.gateBody")}</p>
              <button type="button" className="btn" onClick={() => window.dispatchEvent(new Event("zkas:backup-now"))}>{t("backupFlow.backUp")}</button>
            </div>
          )}
          <RevealSeedCard expectedAddress={status.address ?? undefined} />
        </>
      );
      break;
    case "backupfile":
      body = desktop ? <BackupWallet /> : <DeviceSeedBackup />;
      break;
    case "password":
      body = desktop ? <VaultSetting /> : null;
      break;
    case "lockafter":
      body = <LockAfterSetting />;
      break;
    case "keephistory":
      body = viewOnly ? null : <PrivateSendsCard on={!!status.private_sends} />;
      break;
    case "viewkey":
      body = viewOnly ? null : <WatchOnAnotherDevice status={status} />;
      break;
    case "walletlist":
      body = viewOnly ? (
        <>
          <SwitchWallet />
          <StopWatching />
        </>
      ) : (
        <SwitchWallet />
      );
      break;
    case "contacts":
      body = <ContactsCard />;
      break;
    case "move":
      body = (
        <div className="stack move-device">
          <p className="spage-intro">{t("settingsHome.moveIntro")}</p>
          <ol className="move-steps">
            <li>{t("settingsHome.moveStep1")}</li>
            <li>{t("settingsHome.moveStep2")}</li>
            <li>{t("settingsHome.moveStep3")}</li>
          </ol>
          <button type="button" className="btn" onClick={() => openSettings("phrase")}>{t("settingsHome.moveShowPhrase")}</button>
        </div>
      );
      break;
    case "tools":
      body = viewOnly ? null : (
        <Suspense fallback={<SkeletonRows rows={4} label={t("app.loading")} />}>
          <WalletTools status={status} />
        </Suspense>
      );
      break;
    case "sign":
      body = viewOnly ? null : <Signatures status={status} />;
      break;
    case "combine":
      body = <AutoConsolidationCard />;
      break;
    case "rescan":
      body = <RescanButton label={t("history.somethingMissing")} hint={t("history.rescanHint")} daaScore={status.daa_score} />;
      break;
    case "runs":
      body = (
        <WhereItRuns
          titled={false}
          scanner={(onResult, onClose) => <QrScanner onResult={onResult} onClose={onClose} />}
          advanced={() => openSettings("advanced")}
          background={bgSyncAvailable() ? <BackgroundSyncRow /> : null}
        />
      );
      break;
    case "fastsync":
      body = <FastSyncSettings />;
      break;
    case "node":
      body = desktop ? <NodeSourceSetting /> : null;
      break;
    case "token":
      body = <AccessTokenSetting />;
      break;
    case "look":
      body = (
        <div className="srows">
          <div className="srow srow-block">
            <LanguagePicker />
          </div>
          <div className="srow srow-block">
            <span className="srow-label">{t("appearanceCard.title")}</span>
            <ThemePicker />
            <span className="srow-sub">{t("appearanceCard.accent")}</span>
            <AccentPicker />
          </div>
          <div className="srow srow-block">
            <DisplayCurrencySetting />
          </div>
          <SoundSetting />
          <AnimationSetting />
          <VibrationSetting />
          <NotificationSetting />
        </div>
      );
      break;
    case "about":
      body = (
        <div className="srows">
          <AboutCard />
          <SetRow label={t("settingsHome.whatsNew")} onOpen={() => window.dispatchEvent(new Event("zkas:whats-new"))} />
          {!desktop && !isNative() && <SetRow label={t("settingsHome.getApp")} onOpen={() => window.open(WALLET_DOWNLOAD, "_blank", "noreferrer")} />}
          <SetRow label={t("settingsHome.logs")} onOpen={() => openSettings("logs")} />
        </div>
      );
      break;
    case "logs":
      body = <DebugLogsCard status={status} flat />;
      break;
    default:
      body = null;
  }
  return (
    <section className={"spage spage-" + id} aria-label={pageTitle(t, id)}>
      {head}
      <div className="spage-body">{body ?? <p className="muted">{t("settingsHome.notHere")}</p>}</div>
    </section>
  );
}

function SettingsPane({ status, page }: { status: Status; page?: string | null }) {
  const { t } = useTranslation();
  const wide = useMediaQuery("(min-width: 1100px)");
  // A page id from before the list was flattened lands where its settings are now.
  const asked = page && page in SET_ALIAS ? SET_ALIAS[page] : page;
  const id = asked && asked in SET_PARENT ? asked : "";
  useEffect(() => settleTrail(id), [id]);
  // Each page is a screen in the diagnostic log.
  useScreenLog(`settings.${id || "list"}`);
  if (wide) {
    // Nothing chosen yet: the list's first row, as the first group was before.
    const shown = id || "lock";
    return (
      <div className="settings-two">
        <nav className="settings-nav" aria-label={t("settingsHome.title")}>
          <SettingsList status={status} current={listRowOf(shown)} />
        </nav>
        <div className="settings-detail">
          <SettingsPage key={shown} id={shown} status={status} wide />
        </div>
      </div>
    );
  }
  return id ? <SettingsPage key={id} id={id} status={status} wide={false} /> : <SettingsList status={status} current={null} />;
}

/// Settings > Security > Advanced > Lock after: the stored seconds in words. Any other stored
/// number reads "Custom" and is kept as it is.
function lockAfterWord(t: TFunction): string {
  const v = lockAfterSetting();
  if (v === null) return t("settingsHome.after90s");
  if (v === 0) return t("settingsHome.atOnce");
  if (v === 300) return t("settingsHome.after5m");
  if (v === 1800) return t("settingsHome.after30m");
  return t("settingsHome.custom", { n: v });
}

/// Android: "Stay up to date in the background", one switch (bgsync.ts keeps the stored value).
function BackgroundSyncRow() {
  const { t } = useTranslation();
  const [on, setOn] = useState(bgSyncEnabled());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!bgSyncAvailable()) return null;
  return (
    <>
      <SwitchRow
        label={t("whereRuns.background")}
        help={t("whereRuns.backgroundHelp")}
        on={on}
        disabled={busy}
        onChange={(v) => {
          setBusy(true);
          setErr("");
          void (v ? bgSyncEnable() : bgSyncDisable())
            .then(() => setOn(v))
            .catch((e: unknown) => setErr(failureText(e)))
            .finally(() => setBusy(false));
        }}
      />
      {err && <div className="msg err">{err}</div>}
    </>
  );
}

/// Dark (the default) / Light / Match device. The wallet is dark unless the user says otherwise.
function AppearanceCard() {
  const { t } = useTranslation();
  return (
    <div className="card">
      <h2>{t("appearanceCard.title")}</h2>
      <p className="muted small" style={{ marginTop: 0, marginBottom: 12 }}>
        {t("appearanceCard.intro")}
      </p>
      <ThemePicker />
      <label style={{ marginTop: 16 }}>{t("appearanceCard.accent")}</label>
      <AccentPicker />
      <SoundSetting />
      <NotificationSetting />
      <AnimationSetting />
      <VibrationSetting />
    </div>
  );
}

/// Vibration (see `haptics.ts`): on unless turned off here. Phones only; the web and desktop
/// builds never vibrate, so they do not show the switch.
function VibrationSetting() {
  const { t } = useTranslation();
  const [on, setOn] = useState(hapticsOn());
  if (!isNative()) return null;
  return (
    <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: "pointer", marginTop: 14 }}>
      <input
        type="checkbox"
        role="switch"
        checked={on}
        style={{ marginTop: 3 }}
        onChange={(e) => {
          setHapticsOn(e.target.checked);
          setOn(e.target.checked);
        }}
      />
      <span><b>{t("hapticSetting.title")}</b><br /><span className="muted small">{t("hapticSetting.detail")}</span></span>
    </label>
  );
}

/// The send and receive animations (see `fx.tsx`): on unless turned off here. Turning them on
/// shows the arrival effect once, so the user sees what they chose.
function AnimationSetting() {
  const { t } = useTranslation();
  const [on, setOn] = useState(animationsOn());
  return (
    <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: "pointer", marginTop: 14 }}>
      <input
        type="checkbox"
        role="switch"
        checked={on}
        style={{ marginTop: 3 }}
        onChange={(e) => {
          setAnimationsOn(e.target.checked);
          setOn(e.target.checked);
          if (e.target.checked) showFx("received");
        }}
      />
      <span><b>{t("animSetting.title")}</b><br /><span className="muted small">{t("animSetting.detail")}</span></span>
    </label>
  );
}

/// OS alerts when a payment arrives. The browser's permission prompt is asked for here, from the
/// user's own tap, and nowhere else (it used to fire from the status poll, without one). Shown
/// where the page can ask: a browser with the Notification API. Once granted or blocked, only
/// the browser's site settings can change it, and the row says which.
function NotificationSetting() {
  const { t } = useTranslation();
  const [perm, setPerm] = useState<NotificationPermission | null>(() => {
    try {
      return typeof Notification === "undefined" || isNative() ? null : Notification.permission;
    } catch {
      return null;
    }
  });
  if (perm === null) return null;
  return (
    <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: perm === "default" ? "pointer" : undefined, marginTop: 14 }}>
      <input
        type="checkbox"
        role="switch"
        checked={perm === "granted"}
        disabled={perm !== "default"}
        style={{ marginTop: 3 }}
        onChange={(e) => {
          if (!e.target.checked) return;
          void ensureNotificationPermission().then(() => {
            try {
              setPerm(Notification.permission);
            } catch {
              /* unchanged */
            }
          });
        }}
      />
      <span>
        <b>{t("notificationSetting.title")}</b>
        <br />
        <span className="muted small">{perm === "denied" ? t("notificationSetting.blocked") : t("notificationSetting.detail")}</span>
      </span>
    </label>
  );
}

/// Signing and verifying, together.
///
/// They are one subject — proving that whoever controls an address said
/// something — and a person arrives wanting one side or the other, never both at
/// once. Two tabs made each look like a separate feature and cost a slot the
/// wallet needed for money.
function Signatures({ status }: { status: Status | null }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"sign" | "verify">("sign");
  return (
    <div className="card">
      <h2>{t("signatures.title")}</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("signatures.intro")}
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        <button className={"chip" + (mode === "sign" ? " on" : "")} onClick={() => setMode("sign")}>
          {t("signatures.signMessage")}
        </button>
        <button className={"chip" + (mode === "verify" ? " on" : "")} onClick={() => setMode("verify")}>
          {t("signatures.verifySignature")}
        </button>
      </div>
      {mode === "sign" ? <Sign status={status} embedded /> : <Verify embedded />}
    </div>
  );
}

/// Message signing and verification: real capabilities, but ones a person needs
/// a handful of times ever. They used to occupy two of five primary tabs.
function AboutCard() {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="card">
      <h2>{t("aboutCard.title")}</h2>
      {/* Version and platform, copyable in one tap. This is the first thing any
          bug report needs, and it was the one thing the app never told anyone —
          the build stamp is there because the web can be redeployed ahead of a
          tagged release, so "1.0.22" alone does not identify what is running. */}
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
        <span className="version-badge">{versionTag()}</span>
        <span className="muted small">{platformName()}</span>
        <button
          className="btn ghost small"
          onClick={async () => {
            await copyText(versionLine());
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? t("aboutCard.copied") : t("aboutCard.copyVersion")}
        </button>
      </div>
      {APP_BUILT && <p className="muted small" style={{ marginTop: -4 }}>{t("aboutCard.built", { built: APP_BUILT })}</p>}
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("aboutCard.blurb")}
      </p>
      {/* The web wallet's "Get the app" is its own row in Settings > About. */}
      <a href="https://zkas.info/code/wallet" target="_blank" rel="noreferrer">
        {t("aboutCard.sourceCode")}
      </a>
      {" · "}
      <a href={EXPLORER} target="_blank" rel="noreferrer">
        {t("aboutCard.explorer")}
      </a>
    </div>
  );
}

/// Initials for a contact avatar — a face for a 79-character address.
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  // By CHARACTER, not by UTF-16 code unit. `parts[0][0]` split a surrogate pair,
  // so a contact named "🎉🚀 Party Fund" got an avatar reading "\uFFFDP".
  const first = (w?: string) => (w ? [...w][0] ?? "" : "");
  return (first(parts[0]) + first(parts[1])).toUpperCase();
}

/// Pick someone to pay from the address book.
function ContactPicker({ onPick, onClose }: { onPick: (c: Contact) => void; onClose: () => void }) {
  const { t } = useTranslation();
  useBackClose(true, onClose);
  const [q, setQ] = useState("");
  const list = sortedContacts().filter(
    (c) => !q.trim() || c.name.toLowerCase().includes(q.toLowerCase()) || c.address.toLowerCase().includes(q.toLowerCase()),
  );
  return screenPortal(
    <div className="modalwrap" onClick={onClose}>
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{t("contactPicker.title")}</h2>
        {sortedContacts().length === 0 ? (
          <p className="muted small">
            {t("contactPicker.empty")}
          </p>
        ) : (
          <>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("contactPicker.searchPlaceholder")} autoFocus />
            <div style={{ maxHeight: "46vh", overflowY: "auto", marginTop: 6 }}>
              {list.map((c) => (
                <div key={c.id} className="contact-row" style={{ cursor: "pointer" }} onClick={() => onPick(c)}>
                  <div className="avatar">{initials(c.name)}</div>
                  <div className="contact-main">
                    <div className="contact-name">{c.name}</div>
                    <div className="contact-addr">{c.address}</div>
                  </div>
                </div>
              ))}
              {list.length === 0 && <p className="muted small">{t("contactPicker.noMatch")}</p>}
            </div>
          </>
        )}
        <button className="btn ghost" onClick={onClose}>
          {t("contactPicker.close")}
        </button>
      </div>
    </div>,
    document.body,
  );
}

/// Name an address, from wherever the user just met it. `initialName` prefills a
/// SUGGESTED name (e.g. a QR's `label`) — a claim by the payee, never auto-saved:
/// the user confirms it here explicitly.
function SaveContactDialog({ address, initialName, onClose }: { address: string; initialName?: string; onClose: () => void }) {
  const { t } = useTranslation();
  useBackClose(true, onClose);
  const [name, setName] = useState(findContact(address)?.name ?? initialName ?? "");
  const [note, setNote] = useState(findContact(address)?.note ?? "");
  const toast = useToast();
  return screenPortal(
    <div className="modalwrap" onClick={onClose}>
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{t("saveContactDialog.title")}</h2>
        <label>{t("saveContactDialog.name")}</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("saveContactDialog.namePlaceholder")} autoFocus />
        <label>{t("saveContactDialog.note")}</label>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("saveContactDialog.notePlaceholder")} />
        <label>{t("saveContactDialog.address")}</label>
        <div className="addr" style={{ fontSize: 12 }}>
          {address}
        </div>
        <p className="muted small">{t("saveContactDialog.storedOnDevice")}</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="btn"
            disabled={!name.trim()}
            onClick={() => {
              addContact(name, address, note);
              toast.show("good", t("saveContactDialog.savedToast", { name: name.trim() }));
              onClose();
            }}
          >
            {t("saveContactDialog.save")}
          </button>
          <button className="btn ghost" onClick={onClose}>
            {t("saveContactDialog.cancel")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/// The address book as a settings card: rename, re-address, remove.
function ContactsCard() {
  const { t } = useTranslation();
  const [, bump] = useState(0);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [adding, setAdding] = useState(false);
  const [newAddr, setNewAddr] = useState("");
  useEffect(() => {
    const h = () => bump((n) => n + 1);
    window.addEventListener("contacts-changed", h);
    return () => window.removeEventListener("contacts-changed", h);
  }, []);
  const list = sortedContacts();
  return (
    <div className="card">
      <h2>{t("contactsCard.title")}</h2>
      {list.length === 0 ? (
        <p className="muted small" style={{ marginTop: 0 }}>
          {t("contactsCard.empty")}
        </p>
      ) : (
        <div style={{ marginBottom: 10 }}>
          {list.map((c) => (
            <div key={c.id} className="contact-row">
              <div className="avatar">{initials(c.name)}</div>
              <div className="contact-main">
                <div className="contact-name">{c.name}</div>
                <div className="contact-addr">{c.address}</div>
                {c.note && <div className="muted small">{c.note}</div>}
              </div>
              <button className="linkbtn" onClick={() => setEditing(c)}>
                {t("contactsCard.edit")}
              </button>
            </div>
          ))}
        </div>
      )}
      {adding ? (
        <>
          <label>{t("contactsCard.address")}</label>
          <input
            value={newAddr}
            onChange={(e) => setNewAddr(e.target.value)}
            placeholder={t("contactsCard.addressPlaceholder")}
            className="mono"
            autoCapitalize="off"
            spellCheck={false}
          />
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn"
              disabled={!looksLikeAddress(newAddr)}
              onClick={() => {
                // If this address is already saved, EDIT that contact rather than
                // opening a blank "New contact" form — `addContact` renames an
                // existing address rather than duplicating it, so a blank name
                // field here silently destroyed the name already stored. The
                // other entry point (SaveContactDialog) already prefills.
                const known = findContact(newAddr.trim());
                setEditing(known ?? { id: "", name: "", address: newAddr.trim(), createdUnix: 0 });
                setAdding(false);
                setNewAddr("");
              }}
            >
              {t("contactsCard.next")}
            </button>
            <button className="btn ghost" onClick={() => setAdding(false)}>
              {t("contactsCard.cancel")}
            </button>
          </div>
        </>
      ) : (
        <button className="btn ghost" onClick={() => setAdding(true)}>
          {t("contactsCard.addContact")}
        </button>
      )}
      {editing && <EditContact contact={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function EditContact({ contact, onClose }: { contact: Contact; onClose: () => void }) {
  const { t } = useTranslation();
  useBackClose(true, onClose);
  const [name, setName] = useState(contact.name);
  const [note, setNote] = useState(contact.note ?? "");
  const [confirmDel, setConfirmDel] = useState(false);
  const isNew = !contact.id;
  return screenPortal(
    <div className="modalwrap" onClick={onClose}>
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{isNew ? t("editContact.newContact") : t("editContact.editContact")}</h2>
        <label>{t("editContact.name")}</label>
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <label>{t("editContact.note")}</label>
        <input value={note} onChange={(e) => setNote(e.target.value)} />
        <label>{t("editContact.address")}</label>
        <div className="addr" style={{ fontSize: 12 }}>
          {contact.address}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="btn"
            disabled={!name.trim()}
            onClick={() => {
              if (isNew) addContact(name, contact.address, note);
              else updateContact(contact.id, { name, note });
              onClose();
            }}
          >
            {t("editContact.save")}
          </button>
          <button className="btn ghost" onClick={onClose}>
            {t("editContact.cancel")}
          </button>
          {!isNew && (
            <button className="btn ghost" style={{ color: "var(--bad)" }} onClick={() => setConfirmDel(true)}>
              {t("editContact.remove")}
            </button>
          )}
        </div>
        {confirmDel && (
          <ConfirmDialog
            title={t("editContact.removeTitle", { name: contact.name })}
            body={t("editContact.removeBody")}
            confirmLabel={t("editContact.removeConfirm")}
            danger
            onConfirm={() => {
              removeContact(contact.id);
              setConfirmDel(false);
              onClose();
            }}
            onCancel={() => setConfirmDel(false)}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}

/// Re-derive the wallet from the chain. Prominent on both Receive and History
/// because it is the answer to the two things a user panics about: "my payment
/// hasn't shown up" and "my balance/history is missing something".
function RescanButton({ label, hint, daaScore }: { label: string; hint: string; daaScore?: number }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // Set while the birthday dialog is open; the rescan starts only once the user
  // confirms in-app.
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");

  const run = async (birthday?: number) => {
    setAsk(false);
    setErr("");
    setBusy(true);
    try {
      // Pass the chosen height through: without it the daemon defaults to genesis
      // and replays millions of leaves. `birthday` is a DAA height; a wallet the
      // user knows the age of should never wait for years of chain it never saw.
      await api.rescan(birthday && birthday > 0 ? Math.floor(birthday) : undefined);
      setDone(true);
      setTimeout(() => setDone(false), 6000);
    } catch (e) {
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rescanbox">
      <div>
        <b>{label}</b>
        <div className="muted small">{done ? t("rescanButton.rescanning") : hint}</div>
      </div>
      <div className="rescanbox-actions">
        <button className="btn ghost" onClick={() => setAsk(true)} disabled={busy}>
          {busy ? t("rescanButton.starting") : t("rescanButton.rescan")}
        </button>
      </div>
      {err && <div className="msg err">{err}</div>}
      {ask && (
        <RecoverHistoryDialog
          daaScore={daaScore ?? 0}
          known={knownBirthday()}
          onConfirm={(birthday) => run(birthday)}
          onCancel={() => setAsk(false)}
        />
      )}
    </div>
  );
}

/// Request a specific amount: builds a `zkas:addr?amount=…&memo=…` payment link +
/// QR that the payer's Send screen auto-fills (parsePaymentUri consumes it). The
/// amount and note are a REQUEST — the payer can still change them.
/// Request a specific amount: builds a `zkas:addr?amount=…&memo=…` payment link +
/// QR that the payer's Send screen auto-fills (parsePaymentUri consumes it). The
/// amount and note are a REQUEST — the payer can still change them. Rendered as a
/// panel inside Receive's segmented toggle (no self-managed open state).
/// One cached address QR: each was a ~20 KB data URL kept for every address ever shown and
/// never pruned (rc34 audit P2-33). The others are dropped when one is written.
export function cacheQr(addr: string, url: string): void {
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("qr_") && k !== "qr_" + addr) stale.push(k);
    }
    stale.forEach((k) => removeLocal(k));
    writeLocal("qr_" + addr, url);
  } catch {
    /* best-effort cache */
  }
}

/// The address QR as a data URL, from the per-address cache or drawn now. Synchronous, so the
/// Receive sheet has its code in the first frame it paints.
function addressQr(addr: string): string {
  if (!addr) return "";
  const cached = readLocal("qr_" + addr);
  if (cached) return cached;
  try {
    const url = dotQrDataUrl(addr, { size: 440, margin: 2 });
    cacheQr(addr, url);
    return url;
  } catch {
    return "";
  }
}

function RequestAmount({ address, addressCode }: { address: string; addressCode: string }) {
  const { t, i18n } = useTranslation();
  const [typed, setTyped] = useState("");
  const read = parseAmountText(typed, decimalMarkFor(i18n.language));
  const amount = read.kind === "ok" ? read.value : "";
  const [memo, setMemo] = useState("");
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState(false);
  const uri = useMemo(() => {
    const p = new URLSearchParams();
    if (amount.trim()) p.set("amount", amount.trim());
    if (memo.trim()) p.set("memo", memo.trim());
    const qs = p.toString();
    return qs ? `${address}?${qs}` : address;
  }, [address, amount, memo]);
  // Drawn 150 ms after the last key, not on every key: a 440 px code cost 100+ ms per key on a
  // mid phone (A3). The first code of the sheet is drawn at once.
  const qrDrawn = qr !== "";
  useEffect(() => {
    if (!amount.trim()) return;
    const draw = () => {
      try { setQr(dotQrDataUrl(uri, { size: 440, margin: 2 })); } catch { /* an unencodable URI leaves the previous code up */ }
    };
    if (!qrDrawn) return draw();
    const timer = window.setTimeout(draw, 150);
    return () => window.clearTimeout(timer);
  }, [uri, amount, qrDrawn]);
  const copy = async () => {
    const ok = await copyText(uri);
    setCopied(ok);
    setTimeout(() => setCopied(false), 1500);
  };
  const ready = !!address && !!amount.trim() && !!qr;
  // Before an amount is typed the tile holds the plain address code, so it never jumps.
  const shown = ready ? qr : addressCode;
  return (
    <div className="request-amount">
      <label htmlFor="request-amount">{t("requestAmount.amountLabel")}</label>
      <div className={"amount-field" + (read.kind === "invalid" ? " bad" : "")}>
        <input
          id="request-amount"
          className="send-amount"
          value={typed}
          onChange={(e) => setTyped(typedAmount(e.target.value))}
          placeholder={decimalMarkFor(currentLanguage()) === "," ? "0,00" : "0.00"}
          inputMode="decimal"
          autoComplete="off"
          aria-invalid={read.kind === "invalid" ? true : undefined}
          aria-describedby={read.kind === "invalid" ? "request-amount-error" : undefined}
          autoFocus
        />
        <span className="amount-unit" aria-hidden="true">ZKAS</span>
      </div>
      {read.kind === "invalid" && <div className="fieldhint bad" id="request-amount-error" role="alert">{t("send.checkAmount")}</div>}
      <label htmlFor="request-memo">{t("requestAmount.memoLabel")}</label>
      {/* Capped by BYTES, not characters: the field is 512 bytes of UTF-8, and 400
          characters only fits inside that in ASCII. See clampUtf8Bytes. */}
      <input id="request-memo" value={memo} onChange={(e) => setMemo(clampUtf8Bytes(e.target.value, MEMO_MAX_BYTES))} placeholder={t("requestAmount.memoPlaceholder")} />
      <MemoRoom memo={memo} />
      {/* The actions sit directly under the two fields, so the keyboard never covers them. */}
      <div className="receive-actions">
        <button className={"btn copybtn" + (copied ? " copied" : "")} disabled={!ready} onClick={copy}>
          {copied ? t("requestAmount.copied") : t("requestAmount.copyLink")}
        </button>
        {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
          <button className="btn ghost" disabled={!ready} onClick={() => { void navigator.share({ text: uri }).catch(() => {}); }}>
            {t("requestAmount.share")}
          </button>
        )}
      </div>
      <div className="qr-frame small">
        <span className="qr-corner tl" aria-hidden="true" />
        <span className="qr-corner tr" aria-hidden="true" />
        <span className="qr-corner bl" aria-hidden="true" />
        <span className="qr-corner br" aria-hidden="true" />
        {shown ? <img src={shown} alt={ready ? t("requestAmount.qrAlt") : t("receive.qrAlt")} /> : <span className="skel qr-skel" />}
      </div>
      <div className="fieldhint muted" style={{ textAlign: "center" }}>{t("requestAmount.hint")}</div>
    </div>
  );
}

function Receive({ status }: { status: Status }) {
  const { t } = useTranslation();
  const main = status.address || "";
  const token = activeToken() ?? "default";
  // A new address each time Receive opens (owner, 9 Dec; lib/receiveaddrs.ts): the next one made
  // ahead, or one made now. Every one pays this wallet and is found by its scan. "Same address
  // every time" in Settings shows the main address instead.
  const rotating = !!main && !sameAddressEveryTime();
  const [fresh, setFresh] = useState<IssuedAddress | null>(() => (rotating ? takeFromPool(token, main) : null));
  // No address made ahead and none can be made now (the key is locked away): the main address.
  const [noFresh, setNoFresh] = useState(false);
  useEffect(() => {
    if (!rotating) return;
    let live = true;
    if (!fresh) {
      void freshAddress(token, main)
        .then((e) => { if (live) (e ? setFresh(e) : setNoFresh(true)); })
        .catch(() => { if (live) setNoFresh(true); });
    }
    // Make the next ones ahead, after this sheet has painted (and tie any entry an early test
    // build listed without its main address, or drop it when this key does not derive it).
    const idle = window.setTimeout(() => {
      void refillPool(token, main).catch(() => undefined);
      void bindUntied(token, main).catch(() => undefined);
    }, 400);
    return () => { live = false; window.clearTimeout(idle); };
    // Once per opening: a new address is the point of opening Receive.
  }, []);
  const addr = rotating ? (fresh?.a ?? (noFresh ? main : "")) : main;
  const [showAll, setShowAll] = useState(false);
  const [issuedCount] = useState(() => issuedAddresses(token, main).filter((e) => !e.hidden).length);
  // In the first frame: from the cache, or drawn on the spot.
  const [qr, setQr] = useState(() => addressQr(addr));
  const [copied, setCopied] = useState<"" | "ok" | "failed">("");
  const [mode, setMode] = useState<"address" | "request">("address");
  const addrRef = useRef<HTMLButtonElement>(null);
  // The spending key for this address may not be on this device. This used to surface
  // only at "Confirm & send". Somebody can fund an address this device cannot spend from
  // and learn it only when they try to move the coins, so Receive says it first.
  const [cannotSpend, setCannotSpend] = useState(false);
  useEffect(() => {
    // The key that spends from every address of this wallet is the main address's.
    if (!main) return;
    let live = true;
    void deviceCanSign(main)
      .then((can) => { if (live) setCannotSpend(can === false); })
      .catch(() => { /* undecidable: say nothing */ });
    return () => { live = false; };
  }, [main]);
  useEffect(() => {
    // Never blank an already-rendered QR on a transient empty poll.
    if (addr) setQr((prev) => addressQr(addr) || prev);
  }, [addr]);
  const copy = async () => {
    if (!addr) return;
    const ok = await copyText(addr);
    if (ok && fresh) markUsed(token, fresh.i, "copied");
    setCopied(ok ? "ok" : "failed");
    if (!ok && addrRef.current) {
      // The clipboard was refused: select the address, so the system's own Copy works.
      const range = document.createRange();
      range.selectNodeContents(addrRef.current);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    setTimeout(() => setCopied(""), ok ? 1500 : 6000);
  };
  // No money arrives in a wallet that is not backed up (owner decision, B3): until the phrase
  // of a wallet created here is written down and checked, Receive asks for that instead of
  // showing the address. Not for a view-only wallet (it has no phrase on this device).
  if (!isWatchOnly() && backupPending(activeToken() ?? "default")) {
    return (
      <div className="card receive receive-backup-gate">
        <h2>{t("backupFlow.gateTitle")}</h2>
        <p className="muted">{t("backupFlow.gateBody")}</p>
        <button type="button" className="btn" onClick={() => window.dispatchEvent(new Event("zkas:backup-now"))}>
          {t("backupFlow.backUp")}
        </button>
      </div>
    );
  }
  if (mode === "request") {
    return (
      <div className="card receive">
        <button type="button" className="linkbtn sheet-edit" onClick={() => setMode("address")}>
          <ChevronLeft className="dir-icon" size={18} aria-hidden="true" />
          {t("receive.title")}
        </button>
        <h2>{t("receive.requestLink")}</h2>
        <RequestAmount address={addr} addressCode={qr} />
      </div>
    );
  }
  return (
    <div className="card receive">
      <h2>{t("receive.title")}</h2>
      {/* Only where it is true, and before the address, because it changes whether the
          address should be used at all. Coins sent here are not lost. */}
      {cannotSpend && (
        <p className="rcv-nokey" role="status">
          <TriangleAlert size={16} aria-hidden="true" />
          <span title={t("receive.cannotSpendHere")}>{t("receive.cannotSpendShort")}</span>
        </p>
      )}
      <button type="button" className="qr-frame" onClick={copy} aria-label={t("receive.tapToCopy")} disabled={!addr}>
        <span className="qr-corner tl" aria-hidden="true" />
        <span className="qr-corner tr" aria-hidden="true" />
        <span className="qr-corner bl" aria-hidden="true" />
        <span className="qr-corner br" aria-hidden="true" />
        {qr ? <img src={qr} alt={t("receive.qrAlt")} /> : <span className="skel qr-skel" />}
      </button>
      <button type="button" ref={addrRef} className="addr-copy" onClick={copy} title={t("receive.tapToCopy")} aria-label={t("receive.yourAddress") + ": " + addr} disabled={!addr}>
        <AddressText address={addr} />
      </button>
      <div className="receive-actions">
        <button className={"btn copybtn" + (copied === "ok" ? " copied" : "")} disabled={!addr} onClick={copy}>
          {copied === "ok" ? t("receive.copied") : copied === "failed" ? t("receive.selectCopy") : t("receive.copyAddress")}
        </button>
        {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
          <button
            className="btn ghost"
            disabled={!addr}
            onClick={() => {
              if (!addr) return;
              void navigator.share({ text: addr }).catch(() => {});
              if (fresh) markUsed(token, fresh.i, "shared");
            }}
          >
            {t("receive.share")}
          </button>
        )}
        <button type="button" className="linkbtn receive-request-link" disabled={!addr} onClick={() => setMode("request")}>
          {t("receive.requestLink")}
        </button>
      </div>
      {fresh && (
        <input
          type="text"
          className="rcv-label-input"
          maxLength={60}
          defaultValue={fresh.label ?? ""}
          placeholder={t("receive.labelPlaceholder")}
          aria-label={t("receive.labelPlaceholder")}
          // Kept as it is typed: closing the sheet (a swipe, Back) unmounts the field without a blur.
          onChange={(e) => setLabel(token, fresh.i, e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        />
      )}
      {fresh && issuedCount < 5 && <p className="muted small rcv-new-note">{t("receive.newEachTime")}</p>}
      {main && (
        <button type="button" className="linkbtn rcv-all-link" onClick={() => setShowAll(true)}>
          {t("receive.yourAddresses")}
        </button>
      )}
      {showAll && (
        <ReceiveAddresses
          token={token}
          main={main}
          rows={(historyCache.get(token) ?? keptHistory(token))?.rows ?? NO_ROWS}
          qrOf={addressQr}
          onClose={() => setShowAll(false)}
        />
      )}
      <p className="privacy-line" role="note">
        <Lock size={14} aria-hidden="true" />
        {t("receive.sealed")}
      </p>
    </div>
  );
}


/// Settings card that reveals the recovery seed — deliberately, never by one
/// stray tap. It used to be a single button inside Receive; "reveal" pressed in
/// a public place put the spending key on screen for anyone behind you. Now:
/// with an app lock set, the seed shows only after re-entering the PIN /
/// passphrase (even though the app is already unlocked — this is exactly the
/// moment to re-prove it's the owner holding the phone); without one, an
/// explicit are-you-somewhere-private confirmation stands in the way instead.
function RevealSeedCard({ expectedAddress }: { expectedAddress?: string }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<"idle" | "gate" | "shown">("idle");
  const [pass, setPass] = useState("");
  const [seed, setSeed] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const locked = isLockEnabled();
  const pin = lockKind() === "pin";
  const [tries, setTries] = useState(0);
  const wait = useLockWait(tries);
  const secureReady = useSecureScreen(step === "shown");
  const away = useConcealWhenAway() || !secureReady;

  const reveal = async () => {
    setBusy(true);
    setError("");
    try {
      if (locked) {
        // Verify against the SAME sealed record the app lock uses; a wrong
        // entry reveals nothing.
        if (!(await unlock(pass, { ticket: true }))) {
          setError(pin ? t("revealSeedCard.wrongPin") : t("revealSeedCard.wrongPassphrase"));
          return;
        }
      }
      // The seed lives on this device, not on the server. The address lets a
      // seed orphaned under a stale token be found and reattached (see
      // resolveDeviceSeed) instead of wrongly claiming the key is gone.
      // With "Require PIN for payments and keys" on, the PIN just typed opens the seeds for
      // this one reveal; they are dropped again once it has been read.
      const lease = await protect("reveal");
      try {
        setSeed(await walletBackupSecret(expectedAddress));
      } finally {
        lease.release();
      }
      setStep("shown");
      setPass("");
    } catch (e) {
      // LockThrottled: nothing was checked; the countdown under the field says how long.
      if (!(e instanceof LockThrottled)) {
        setError(
          (e as Error).message === SEED_REQUIRED
            ? t("revealSeedCard.noKey")
            : failureText(e),
        );
      }
    } finally {
      setBusy(false);
      setTries((n) => n + 1);
    }
  };

  const copy = async () => {
    // "Copied" must mean copied — this is a recovery phrase. Reporting success
    // for a clipboard write that never happened is how somebody closes the
    // screen believing their phrase is safe in a password manager.
    let ok = false;
    try {
      ok = await copyText(seed);
    } catch {
      ok = false; // clipboard blocked; the words are on screen to copy by hand
    }
    setCopied(ok);
    if (ok) setTimeout(() => setCopied(false), 2000);
  };

  // A wallet derived from the device phrase shows the PHRASE (it restores every
  // account); a legacy wallet has only its raw seed. Label what is actually shown,
  // so nobody writes down 64 hex characters believing it is their phrase.
  //
  // Read off the RESOLVED value, not off the account label. `walletBackupSecret`
  // verifies that the phrase derives this wallet's address and falls back to the
  // raw seed when it does not — but this flag was computed the unverified way,
  // so a stale account label put the heading "Your recovery phrase" above 64 hex
  // characters: exactly the confusion the comment above exists to prevent.
  const showsPhrase = seed ? !/^[0-9a-fA-F]{64}$/.test(seed.trim()) : accountOf(activeToken() ?? "") !== null && !!masterMnemonic();
  return (
    <div className="card">
      <h2>{showsPhrase ? t("revealSeedCard.titlePhrase") : t("revealSeedCard.titleSeed")}</h2>
      <p className="muted small" style={{ marginTop: 4 }}>
        {showsPhrase
          ? t("revealSeedCard.introPhrase")
          : t("revealSeedCard.introSeed")}
      </p>
      {error && !(step === "gate" && locked && wait > 0) && <div className="msg err">{error}</div>}
      {step === "idle" && (
        <button
          className="btn ghost small"
          onClick={() => {
            setError("");
            setStep("gate");
          }}
        >
          {showsPhrase ? t("revealSeedCard.revealPhrase") : t("revealSeedCard.revealSeed")}
        </button>
      )}
      {step === "gate" &&
        (locked ? (
          <>
            <label>{pin ? t("revealSeedCard.enterPin") : t("revealSeedCard.enterPassphrase")}</label>
            <div className="row">
              <input
                type="password"
                inputMode={pin ? "numeric" : undefined}
                autoComplete="off"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !busy && pass && wait <= 0 && reveal()}
              />
              <button className="btn small" style={{ flex: "0 0 auto" }} disabled={busy || !pass || wait > 0} onClick={reveal}>
                {busy ? <span className="spin" /> : t("revealSeedCard.reveal")}
              </button>
            </div>
            <LockWaitNotice waitMs={wait} />
            <button className="btn ghost small" style={{ marginTop: 10 }} onClick={() => setStep("idle")}>
              {t("revealSeedCard.cancel")}
            </button>
          </>
        ) : (
          <>
            <div className="msg warn small">
              {t("revealSeedCard.privateWarn")}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn small" disabled={busy} onClick={reveal}>
                {busy ? <span className="spin" /> : t("revealSeedCard.privateReveal")}
              </button>
              <button className="btn ghost small" onClick={() => setStep("idle")}>
                {t("revealSeedCard.cancel")}
              </button>
            </div>
          </>
        ))}
      {step === "shown" && (
        <>
          <div className="msg warn small">{t("revealSeedCard.keepPrivate")}</div>
          {/* Same presentation as the first-run backup screen: a phrase is words in
              a fixed order, and reading it as one run-on line is how the order gets
              lost. A legacy hex seed stays a single blob. */}
          <div className={away ? "secret-concealed" : undefined}>
            {/^[0-9a-fA-F]{64}$/.test(seed.trim()) ? (
              <div className="addr">{seed}</div>
            ) : (
              <ol className="seed-words">
                {seed.trim().split(/\s+/).map((w, i) => (
                  <li key={i}><span className="seed-num">{i + 1}</span>{w}</li>
                ))}
              </ol>
            )}
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn ghost small" onClick={copy}>
              {copied ? t("revealSeedCard.copied") : t("revealSeedCard.copy")}
            </button>
            <button
              className="btn ghost small"
              onClick={() => {
                setSeed("");
                setStep("idle");
              }}
            >
              {t("revealSeedCard.hide")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// Network fee bounds. The daemon computes the EXACT fee per payment — the node's
// minimum is byte-proportional, so it grows with how many shielded notes the
// payment has to spend (1–2 notes ≈ 0.03, up to ~0.044 for a full 6-note tx).
// The UI validates and reserves against the worst case; the true fee comes back
// with the send result and is what gets recorded.
const FEE_FC = 0.03; // typical (1–2 note) fee — shown as the "from" figure
const FEE_MAX_FC = 0.045; // worst-case single-tx fee — used for Max & validation

// Full-screen camera QR scanner. Decodes frames in-page with jsQR — the video
// never leaves the device. Works on the web (getUserMedia) and inside the native
// WebView (the app declares CAMERA; Capacitor grants the WebView on first use).
// Fires `onResult` once with the decoded text, then the parent unmounts us and
// our cleanup stops the camera.
function QrScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  useBackClose(true, onClose);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let done = false;
    // The decoder (BarcodeDetector, else jsQR in a worker, 8 looks a second: see lib/qrscan.ts)
    // and jsQR's 130 KB load with the camera, not with the app: only this scanner uses them.
    let stopDecode: (() => void) | null = null;
    const video = videoRef.current;

    const stop = () => {
      done = true;
      stopDecode?.();
      stream?.getTracks().forEach((t) => t.stop());
      if (video) video.srcObject = null;
    };

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no-camera-api");
        // Fetched alongside the permission prompt, so it is ready by the time
        // there are frames to read.
        const [scan, cam] = await Promise.all([
          import("./lib/qrscan"),
          navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false }),
        ]);
        stream = cam;
        if (done) { stream.getTracks().forEach((t) => t.stop()); return; }
        const v = videoRef.current;
        if (!v) return;
        v.srcObject = stream;
        v.setAttribute("playsinline", "true");
        await v.play();
        if (done) return;
        stopDecode = scan.startQrDecode(v, (text) => {
          stop();
          onResult(text);
        });
      } catch (e) {
        const name = (e as Error).name || (e as Error).message;
        setErr(
          name === "NotAllowedError" || name === "SecurityError"
            ? t("qrScanner.denied")
            : name === "NotFoundError"
              ? t("qrScanner.noCamera")
              : t("qrScanner.failed"),
        );
      }
    })();

    return stop;
  }, [onResult]);

  return (
    <div className="scan-overlay" role="dialog" aria-modal="true" aria-label={t("qrScanner.dialogAria")}>
      {/* Full-bleed camera, with the dimming and the frame drawn OVER it. The old
          layout put a 320px square of video in the middle of a black screen: the
          feed was cropped to a narrow slice of a 16:9 sensor so it was hard to aim,
          and the reticle's dim-everything-outside shadow was clipped away entirely
          by the frame's `overflow: hidden`, so none of it did what it looked like
          it was meant to do. */}
      <video ref={videoRef} className="scan-video" muted playsInline />
      <div className="scan-mask" aria-hidden="true">
        <div className="scan-window">
          <span className="scan-corner tl" />
          <span className="scan-corner tr" />
          <span className="scan-corner bl" />
          <span className="scan-corner br" />
          <span className="scan-laser" />
        </div>
      </div>
      <div className="scan-ui">
        <p className="scan-hint">{err || t("qrScanner.hint")}</p>
        <button type="button" className="btn ghost scan-cancel" onClick={onClose}>
          {err ? t("qrScanner.close") : t("qrScanner.cancel")}
        </button>
      </div>
    </div>
  );
}

/// Why a send failed, in words, whatever was thrown.
///
/// `(e as Error).message` is `undefined` when the thrown value is not an Error —
/// and the on-device signer throws a BARE STRING: wasm-bindgen does
/// `throw takeFromExternrefTable0(...)`, handing back the Rust `Err(String)`
/// directly. So every refusal from `verifyAndSignPayment` set `error` to
/// undefined, `{error && ...}` rendered nothing, the confirm sheet closed, and the
/// user was dropped back on a filled-in form with NO indication of whether their
/// money had left.
///
/// That is the one failure that must never be silent: this signer is the check
/// that a malicious daemon has not redirected the payment or burned the change as
/// fee. It also carries PartialSendError, which reports money ALREADY in flight.
/// The daemon's own HTTP errors displayed correctly throughout, because those are
/// real Errors — which is precisely why this stayed invisible.
/// Thrown when the active wallet changes while a payment is being made. The
/// payment is abandoned: everything downstream resolves the wallet at the
/// moment it runs, so continuing would spend from an account the user did not
/// choose on a Confirm screen still showing the first one's figures.
const WALLET_CHANGED = "wallet-changed-mid-send";

/** How long the send form must stay valid and unchanged before browser mode proves it ahead. */
const EARLY_PROVE_PAUSE_MS = 800;

/// A payment this device started and never heard the end of (the page reloaded, the app was
/// killed, or the broadcast went unanswered). Asks walletd what became of it by its request id
/// instead of offering the form, which would build it again. A resend of the same payment
/// carries the same id anyway (noncustodial.ts keeps it), so walletd would answer "already sent";
/// this screen is so nobody has to rely on that to find out.
/// How often the "may have gone out" screen asks again by itself (rc34 audit P1-13: only "Check
/// again" did, and Back is off while the answer is pending).
export const STILL_GOING_RECHECK_MS = 5_000;
/// A payment found sent this soon after it started is recorded on this device, so the balance
/// shows it at once. Later the wallet's scan has likely counted it already, and a local row
/// would take it off twice until it ages out.
const STILL_GOING_RECORD_MS = 2 * 60_000;

type StillGoingProps = { marker: SendMarker; error?: string; onDone: (sent: boolean) => void; onHistory: () => void; onRecord?: (rows: SentRow[]) => void };
type SentRow = Omit<LocalTx, "pending">;

export function SendStillGoing({ marker, error, onDone, onHistory, onRecord }: StillGoingProps) {
  const { t } = useTranslation();
  const hide = useHideBalances();
  type View = "checking" | "in_progress" | "sent" | "none" | "unknown";
  const [view, setView] = useState<View>(marker.rid ? "checking" : "unknown");
  const recorded = useRef(false);
  const onRecordRef = useRef(onRecord);
  onRecordRef.current = onRecord;
  const check = useCallback((quiet = false) => {
    if (!marker.rid) {
      setView("unknown");
      return;
    }
    if (!quiet) setView("checking");
    api.requestStatus(marker.rid).then(
      (r) => {
        if (r.state === "sent") {
          const txids = (r.transactions ?? []).map((x) => x.txid).filter(Boolean);
          if (!recorded.current && txids.length && Date.now() - marker.at < STILL_GOING_RECORD_MS) {
            recorded.current = true;
            const amount = r.amount_sompi_exact ? Number(r.amount_sompi_exact) / 1e8 : marker.amountFc;
            const fee = r.fee_sompi_exact ? Number(r.fee_sompi_exact) / 1e8 : 0;
            const payId = `pay_${marker.at.toString(36)}_still`;
            // One row per transaction; the payment's totals on the first (the parts are not told
            // apart), so the payment's subtraction adds up to what left the wallet.
            onRecordRef.current?.(
              txids.map((txid, i) => ({ txid, to: marker.to, amountFc: i === 0 ? amount : 0, feeFc: i === 0 ? fee : 0, ts: marker.at, preFc: 0, spentFc: i === 0 ? amount + fee : 0, payId })),
            );
          }
          setView("sent");
        } else setView("in_progress");
      },
      (e) => setView((e as { httpStatus?: number })?.httpStatus === 404 ? "none" : "unknown"),
    );
  }, [marker.rid, marker.at, marker.amountFc, marker.to]);
  useEffect(() => {
    check();
  }, [check]);
  // Ask again by itself while the answer is still open.
  const open = !!marker.rid && (view === "in_progress" || view === "unknown");
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => check(true), STILL_GOING_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [open, check]);
  const sum = t("send.inFlightBody", { amount: hide ? MASK : formatAmount(marker.amountFc), to: findContact(marker.to)?.name ?? shortAddr(marker.to) });
  // One title per answer, so the title and the sentence under it never disagree.
  const title =
    view === "sent" ? t("send.inFlightSentTitle") : view === "none" ? t("send.notSentTitle") : view === "unknown" ? t("send.notConfirmedTitle") : t("send.inFlightTitle");
  return (
    <div className="card send-view send-result">
      <ResultMark kind={view === "sent" ? "ok" : view === "none" ? "refused" : "unknown"} />
      <h2 className="result-title">{title}</h2>
      <p className="send-sum">{sum}</p>
      <div className="send-reason" role="status">
        {view === "checking" && (<><span className="spin sm" /> {t("send.inFlightChecking")}</>)}
        {view === "in_progress" && t("send.inFlightPending")}
        {view === "sent" && t("send.inFlightSent")}
        {view === "none" && t("send.inFlightNotSent")}
        {view === "unknown" && (error || t("send.inFlightUnknown"))}
      </div>
      {view === "none" && <p className="send-safe">{t("send.coinsUnchanged")}</p>}
      {(view === "checking" || view === "in_progress") && <p className="send-safe">{t("send.notTwice")}</p>}
      <div className="send-foot">
        {view === "sent" && (
          <button className="btn" onClick={() => onDone(true)}>
            {t("send.inFlightDone")}
          </button>
        )}
        {view === "unknown" && (
          <button className="btn" onClick={onHistory}>
            {t("send.checkHistory")}
          </button>
        )}
        {view === "none" && (
          <button className="btn" onClick={() => onDone(false)}>
            {t("send.inFlightBack")}
          </button>
        )}
        {view !== "sent" && (
          <button className={view === "unknown" || view === "none" ? "btn ghost" : "btn"} disabled={view === "checking"} onClick={() => check()}>
            {t("send.inFlightCheckAgain")}
          </button>
        )}
        {view !== "sent" && view !== "none" && (
          <button className="btn ghost" disabled={view === "checking" || view === "in_progress"} onClick={() => onDone(false)}>
            {t("send.inFlightBack")}
          </button>
        )}
      </div>
    </div>
  );
}

/// A fee for reading at a glance: four decimals, rounded UP so the figure never understates
/// what the payment can cost.
function feeRoundUp(fc: number): string {
  return formatAmount(Math.ceil(fc * 1e4 - 1e-9) / 1e4);
}

/// The height the on-screen keyboard covers, as `--kb` on the open sheet. Phone browsers
/// shrink the visual viewport, not the layout one, so a control pinned to the bottom of the
/// sheet sat under the keyboard; `.send-cta` lifts itself by this much.
function useKeyboardInset() {
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const sheet = () => document.querySelector(".action-sheet") as HTMLElement | null;
    const update = () => {
      const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      sheet()?.style.setProperty("--kb", covered > 80 ? `${Math.round(covered)}px` : "0px");
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    update();
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      sheet()?.style.removeProperty("--kb");
    };
  }, []);
}

/// The Done view's live line: the payment is sent the moment the service took it, and this says
/// what the network is doing with it — confirming, then confirmed — or, in the rare case the
/// network never took it, that the coins came back. Read from this device's record, which the
/// App's poll keeps current; checked once a second while the view is up.
export function SentProgress({ txid }: { txid: string }) {
  const { t } = useTranslation();
  const read = useCallback(() => {
    const tx = loadTxs().find((x) => x.txid === txid);
    return tx ? sentPhase(tx) : "confirming";
  }, [txid]);
  const [phase, setPhase] = useState(read);
  useEffect(() => {
    setPhase(read());
    const id = window.setInterval(() => setPhase(read()), 1000);
    return () => window.clearInterval(id);
  }, [read]);
  return (
    <p className={"send-phase " + phase} role="status" data-phase={phase}>
      <span className={"status-dot" + (phase === "confirming" ? " busy" : phase === "returned" ? " warn" : "")} aria-hidden="true" />{" "}
      {phase === "returned" ? t("send.returnedTitle") : phase === "confirmed" ? t("send.phaseConfirmed") : t("send.phaseConfirming")}
    </p>
  );
}

export function Send({
  status,
  onSent,
  prefillTo,
  onPrefillConsumed,
  outflow,
  onLeave,
  onViewTx,
  offline = false,
}: {
  status: Status | null;
  /** The connection or the service is down: the form stays readable, Review waits. */
  offline?: boolean;
  onSent: (sent: Omit<LocalTx, "pending">[], opts?: { stay?: boolean; shown?: boolean }) => void;
  /** Close the sheet. A payment in flight keeps going (lib/sendjob); the home screen shows it. */
  onLeave: () => void;
  /** Close the sheet and open this payment's details. */
  onViewTx: (txid: string) => void;
  prefillTo?: string | null;
  onPrefillConsumed?: () => void;
  // Still-pending outgoing value the hero already subtracts from the balance —
  // the Send form must validate against the same figure, or Max/overspend allow
  // an amount the daemon will reject (two balances on one screen).
  outflow: number;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const price = useZkasPrice();
  const hide = useHideBalances();
  // The decimal mark of the UI language, used only to refuse an ambiguous "1,000" / "1.000".
  const decMark = decimalMarkFor(i18n.language);
  const initialRequest = prefillTo ? parsePaymentUri(prefillTo) : null;
  // A draft kept across a reload. A phone reclaims a backgrounded tab freely,
  // and it is likeliest to do so exactly when the user has switched to another
  // app to copy a recipient address — so coming back used to mean an empty form
  // and a lost paste. An explicit payment request in the URL still wins.
  const restoredDraft = useRef(initialRequest ? null : loadSendDraft(activeToken() ?? ""));
  const [to, setTo] = useState(initialRequest?.address ?? restoredDraft.current?.to ?? "");
  const [amount, setAmount] = useState(initialRequest?.amount !== undefined ? amountForField(initialRequest.amount, decMark) : restoredDraft.current?.amount ?? "");
  // Private note to the recipient, sealed inside their encrypted note. Supported
  // by the daemon since day one; the UI simply never offered it.
  const [memo, setMemo] = useState(clampUtf8Bytes(initialRequest?.memo ?? restoredDraft.current?.memo ?? "", MEMO_MAX_BYTES));
  const [pickContact, setPickContact] = useState(false);
  // Offered after a successful send to an unknown address — the moment the user
  // actually knows who it was.
  const [saveAddr, setSaveAddr] = useState<string | null>(null);
  /// How the payment this screen sent ended: the sheet's Done or Not sent view.
  const [result, setResult] = useState<null | { kind: "done"; amountFc: number; to: string; txid: string } | { kind: "failed"; message: string }>(null);
  /// Still mounted: a payment that ends after the sheet was left reports through the home screen.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The recipient field is open for typing (it folds to the checked address once valid).
  const [editingTo, setEditingTo] = useState(false);
  // A name SUGGESTED by a scanned QR's `label` — the payee's claim, not a contact.
  // Only ever prefills the save dialog; never auto-saved (that made the wallet
  // vouch for a stranger's address with its own anti-phishing cue).
  const [suggestedName, setSuggestedName] = useState<string | null>(initialRequest?.label ?? null);
  // Consume a "Send again" prefill exactly once — otherwise every later visit to
  // this tab silently resurrects the old recipient (a mis-send waiting to happen).
  useEffect(() => {
    if (prefillTo) onPrefillConsumed?.();
    // Mount-only by design.
  }, []);
  const contact = findContact(to);
  // Paying yourself is valid (it merges notes) but is nearly always a paste
  // mistake, and silently burning a fee for it is the kind of thing a wallet
  // should mention before it happens rather than after.
  const isSelf = !!status?.address && to.trim().toLowerCase() === status.address.toLowerCase();
  const [busy, setBusy] = useState(false);
  /// Set synchronously the moment a send starts, so a second tap landing before
  /// React re-renders the disabled button cannot broadcast the payment twice.
  /// `busy` alone cannot do this: it is state, and the button only becomes
  /// disabled on the next render.
  const sendInFlight = useRef(false);
  // "Require PIN for payments and keys": the seeds this payment was given at Review (by the
  // typed PIN, a grace period or the small-payment allowance), held until the Confirm screen
  // closes. A payment in flight keeps them past that until it settles (pinpolicy.ts).
  const reviewLease = useRef<Lease | null>(null);
  /// The payment in flight, kept OUTSIDE this component (lib/sendjob). The lock screen and the
  /// "unreachable" screen tear this screen down while a payment keeps running; the screen that
  /// comes back must show that payment, not an editable form that would send it again.
  const job = useSendJob();
  /// This instance started the job it sees (its own state handles the outcome).
  const ranHere = useRef(false);
  /// A payment a reload or a killed app left without an answer: its persisted marker.
  const [marker, setMarker] = useState<SendMarker | null>(() => (sendInProgress() ? null : freshSendMarker(activeToken() ?? "")));
  // Finished payments are recorded through whichever recorder is mounted; this screen is one.
  useEffect(() => attachSentRecorder(onSent), [onSent]);
  const [stage, setStage] = useState<SendStage | null>(null);
  // Chunk progress for a payment that spans several transactions (see SendProgress).
  const [sendProgress, setSendProgress] = useState<SendProgress | null>(null);
  const onStage = useCallback((s: SendStage, p?: SendProgress) => {
    setStage(s);
    if (p) setSendProgress(p);
  }, []);
  const [error, setError] = useState("");
  const [unlock, setUnlock] = useState("");
  /// "Is this the same payment as before?": an older payment of this figure to this address whose
  /// outcome was never learned (noncustodial.ts retryStanding). Asked at Review.
  const [sameAsk, setSameAsk] = useState<{ intent: string; at: number } | null>(null);
  const sameRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (sameAsk) sameRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [sameAsk]);
  const [needSeed, setNeedSeed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /// The PIN step after Review: open while the typed PIN is asked for this payment, holding the
  /// choice the Send button carried (send in parts, drop vote coins).
  const [pinStep, setPinStep] = useState<{ allowMultipleTransactions: boolean; spendReserved: boolean } | null>(null);
  const pinChecking = useRef(false);
  useSecureScreen(pinStep !== null);

  // Persist what is typed, so a tab the phone reclaims does not discard it.
  // Three short strings, written only when they change.
  useEffect(() => {
    // Mid-send the draft is about to be cleared. A finished payment not yet taken over by this
    // screen (the effect below) counts too: this screen's fields still hold what was typed before
    // it went out, and writing them back here restored the paid recipient, amount and note into
    // the next payment's form.
    if (confirming || busy || sendInProgress() || (job && job.kind !== "batch")) return;
    saveSendDraft(activeToken() ?? "", { to, amount, memo });
  }, [to, amount, memo, confirming, busy, job]);
  // A payment that ran while this screen was away (or mounted after it began) has finished.
  // Its starter's state died with the old screen, so this one takes over: the form as the
  // payment left it (cleared on success; the REMAINDER after a partial send), its error, and
  // the persisted marker if the outcome is unknown.
  useEffect(() => {
    if (!job?.settled) return;
    // A batch from Wallet tools: its own screen shows the outcome, not this form.
    if (job.kind === "batch") return;
    if (ranHere.current) {
      ranHere.current = false;
      acknowledgeSendJob();
      return;
    }
    const d = loadSendDraft(activeToken() ?? "");
    setTo(d?.to ?? "");
    setAmount(d?.amount ?? "");
    setMemo(clampUtf8Bytes(d?.memo ?? "", MEMO_MAX_BYTES));
    setConfirming(false);
    const left = freshSendMarker(activeToken() ?? "");
    setMarker(left);
    // Refused for a known reason: the Not sent view. An unknown outcome is the marker's view.
    if (job.error && !left) setResult({ kind: "failed", message: job.error });
    else setError(job.error ?? "");
    acknowledgeSendJob();
  }, [job]);
  const [fragmented, setFragmented] = useState(false);
  // The payment needs coins a vote depends on (src/reserve.ts). Nothing was sent; the Confirm
  // screen says so and the button then spends them with the user's consent.
  const [reservedHit, setReservedHit] = useState(false);
  const [showConsolidate, setShowConsolidate] = useState(false);
  // What the last comparable send on this device took. `null` until one has
  // finished, which is exactly when a countdown would be a guess.
  //
  // Bucketed by whether the wallet is spend-ready RIGHT NOW. A payment from a warm
  // wallet skips the witness rebuild entirely, so a cold sample predicts nothing about
  // it — that mismatch is what produced "about 3 minutes" for a 40-second send.
  const sendEstimateMs = useMemo(
    () =>
      estimateDuration(
        "prepare",
        activeToken() ?? "default",
        Math.max(1, Math.min(status?.note_count ?? 1, MAX_NOTES_PER_TX)),
        // `?? synced`, the same fallback walletCanSpend uses and for the same stated
        // reason: daemons predating `spend_ready` never send it. Reading it as a bare
        // boolean put every such daemon in the COLD bucket permanently, which reproduces
        // the mismatch described above — a warm wallet quoted a cold wallet's time.
        // Measured against a real older walletd (devnet, kaspad 2.0.1), which omits the
        // field entirely along with eleven others.
        (status?.spend_ready ?? status?.synced ?? false) && !status?.warming,
      ),
    [status?.note_count, status?.spend_ready, status?.synced, status?.warming],
  );
  const [scanning, setScanning] = useState(false);
  // Advanced: a manual fee (ZKAS). Empty = automatic. The daemon treats it as a
  // floor and still raises anything below the network's byte-proportional
  // minimum — so this can only speed a send up, never break it.
  const [showFeeCfg, setShowFeeCfg] = useState(false);
  const [customFee, setCustomFee] = useState("");
  // Most payments carry no memo, so the field starts collapsed behind a link and
  // only takes room when there's something to say (or a payment request prefilled one).
  const [showMemo, setShowMemo] = useState(!!initialRequest?.memo);

  // The confirm step is a fresh screen — align it under the tab bar so the
  // details are what the user sees, not the page header.
  useEffect(() => {
    if (confirming) scrollToPane();
  }, [confirming]);

  // Desktop: put the cursor straight into the recipient field — the first thing a
  // send needs. Not on touch devices, where autofocus pops the keyboard over the
  // form before the user has even read it.
  const toRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!confirming && window.matchMedia("(pointer: fine)").matches) toRef.current?.focus();
  }, [confirming]);

  /// Apply a scanned/pasted payment request: address plus whatever the payee
  /// asked for. Their `label` is only a SUGGESTION for this device's address
  /// book — auto-saving it made the wallet vouch for a stranger's address with
  /// its own "from your contacts" trust cue, forgeable by whoever printed the QR.
  const applyRequest = useCallback((text: string) => {
    const { address, amount: amt, memo: m, label } = parsePaymentUri(text);
    setTo(address);
    // Unconditionally, both of them. These were guarded by `if`, so scanning a
    // plain address QR after a request QR replaced the recipient and KEPT the
    // previous amount and memo: Bob's address, Alice's 10 ZKAS, and Alice's
    // invoice number sealed into Bob's encrypted note. A malformed amount, which
    // parsePaymentUri drops, did the same silently.
    setAmount(amt !== undefined ? amountForField(amt, decMark) : "");
    // Capped like typing is: a link can carry more than the 512 bytes a note holds, and the
    // payment then failed only at the end, with "memo too long".
    setMemo(clampUtf8Bytes(m ?? "", MEMO_MAX_BYTES));
    if (label && address && !findContact(address)) setSuggestedName(label);
  }, [decMark]);

  const onScan = useCallback(
    (text: string) => {
      applyRequest(text);
      setEditingTo(false);
      setScanning(false);
    },
    [applyRequest],
  );

  // A send can only draw on SPENDABLE (matured) funds, not the full balance — so
  // Max, the overspend check, and messaging all use spendable, and the total's
  // maturing remainder is surfaced separately so "you have money but can't send it"
  // is never a mystery. The pending outflow comes off too: the hero subtracts it,
  // and validating against the raw figure let Max fill an amount the daemon then
  // rejected with a raw insufficient-funds error.
  const spendable = spendableFc(status) - outflow;
  const maturing = maturingFc(status);
  // Part of the balance still settling (change from a payment, coins just received): how much
  // and for how long, so the form can say exactly what is sendable now.
  const settling = settlingFc(status);
  const settleEta = settlingEtaSecs(status, loadTxs());
  // The field holds what was typed; the value is read from the whole text, strictly
  // (parseAmountText): an ambiguous or malformed amount is refused, never guessed at.
  const amountRead = parseAmountText(amount, decMark);
  const amt = amountRead.kind === "ok" ? Number(amountRead.value) : NaN;
  const amountBad = amountRead.kind === "invalid";
  // A well-formed address of THIS wallet's network. A zkastest:/zkasdev: address on a mainnet
  // wallet is well-formed and was paid; the key it names is nobody's mainnet wallet.
  const addrShaped = looksLikeAddress(to);
  const addrOk = recipientOk(to, status?.network);
  const addrNet = addrShaped && !addrOk ? addressNetwork(to) : null;
  // The checksum, checked on this device (lib/addresscheck): a typo stops at the field.
  const addrSum = useAddressChecksum(to, addrOk);
  const addrTypo = addrOk && addrSum === false;
  const addrGood = addrOk && !addrTypo;
  // One of this wallet's own addresses (any of Receive's): paying it moves nothing but the fee.
  const [ownTo, setOwnTo] = useState(false);
  useEffect(() => {
    setOwnTo(false);
    if (!addrGood || !status?.address) return;
    let live = true;
    void isOwnAddress(activeToken() ?? "default", status.address, to)
      .then((own) => { if (live) setOwnTo(own); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [addrGood, to, status?.address]);
  const amtValid = !Number.isNaN(amt) && amt > 0;
  // Fee actually reserved for validation/Max: the worst automatic case, or the
  // user's custom fee when it's higher (a custom fee below the network minimum
  // gets raised server-side, so we still reserve the worst case then).
  const feeRead = parseAmountText(customFee, decMark);
  const feeCustom = feeRead.kind === "ok" ? Number(feeRead.value) : NaN;
  const feeCustomSet = !Number.isNaN(feeCustom) && feeCustom > 0;
  // A custom fee that does not read cleanly must stop the send. Treated as "no custom fee" it
  // would quietly pay the automatic one the user had just tried to change.
  const feeBad = feeRead.kind === "invalid" || feeRead.kind === "incomplete";
  // What to hold back so the daemon can actually pay the relay minimum.
  //
  // This was the flat FEE_MAX_FC (0.045), which is the fee for SIX spent notes.
  // The cap is 38, and the curve is steep: 7 notes already cost 0.0501 and 38
  // cost 0.2458. So "Max" on any wallet holding more than six notes produced an
  // amount the daemon refuses outright with "insufficient matured funds", and
  // tapping Max again refilled the same unpayable figure. `fees.ts` exists to
  // price this properly — ask it, for the note count this wallet actually has.
  const feeReserve = useMemo(() => {
    // `?? ` only catches undefined. A daemon reloading or evicting a wallet answers
    // note_count: 0 while the app still renders its cached balance, and 0 fell
    // through to Math.max(1, 0) = 1 — the reserve for TWO notes, 0.0186 instead of
    // 0.2458. That re-created the exact unpayable-Max failure this reserve exists
    // to prevent. Unknown means worst case.
    const reported = status?.note_count;
    const notes = reported ? Math.max(1, Math.min(reported, MAX_NOTES_PER_TX)) : MAX_NOTES_PER_TX;
    const priced = feeReserveSompi(notes) / 1e8;
    return feeCustomSet ? Math.max(feeCustom, priced) : priced;
  }, [status?.note_count, feeCustomSet, feeCustom]);
  /// What the fee actually costs, for the wallet in front of us.
  ///
  /// Everything the user READS about fees was the pair of constants FEE_FC (0.03)
  /// and FEE_MAX_FC (0.045) — the fee for one or two notes, and for six. The
  /// RESERVE was moved onto the priced curve when "Max" was found to produce
  /// unpayable amounts, and the disclosure was left behind. On a 38-note wallet
  /// the real fee is 0.2458, so the confirm screen quoted a ceiling 5.5x under the
  /// truth, Max produced a stated total ABOVE the same screen's own spendable
  /// figure, and "not enough funds" named a number smaller than the balance it was
  /// refusing. Read from the same source the reserve uses.
  const feeFloorFc = feeReserveSompi(1) / 1e8;
  const feeShown = feeCustomSet ? feeCustom : feeReserve;
  /// One fee, not a range ("+ 0.018554–0.018554 fee", test wallet, 2 Nov).
  const feeIsExact = Number(feeFloorFc.toFixed(8)) === Number(feeShown.toFixed(8));
  useKeyboardInset();
  // A CUSTOM fee larger than the payment itself.
  //
  // The floor is guarded carefully on the confirm screen — a custom fee below the node's
  // minimum is shown as a range, because the node charges its own minimum anyway. Nothing
  // guarded the other end: there is no ceiling in this app and none in walletd either, so a
  // fee typed as `10` instead of `0.001` is simply paid, and `overspend` only intervenes when
  // amount plus fee exceeds the balance — on a funded wallet it does not.
  //
  // A warning, not a block: a high fee can be deliberate when someone wants priority, and
  // this app does not get to overrule that. But "you are paying more in fees than you are
  // sending" is a fact worth putting in front of someone before they confirm.
  const feeExceedsAmount = feeCustomSet && amtValid && feeCustom > amt;
  const overspend = amtValid && amt + feeReserve > spendable + 1e-9;
  // The maturing balance would cover it — the shortfall is just not-yet-matured funds.
  const blockedByMaturing = overspend && amtValid && amt + feeReserve <= spendable + maturing + 1e-9;
  // The send is possible only once the wallet is synced (spends need a matured anchor).
  // The same predicate every other spend control uses. Reading `synced` here let the
  // button stay enabled in the one state where the daemon refuses the payment.
  const canProceed =
    addrGood && amtValid && !feeBad && !overspend && walletCanSpend({ online: !!status && !offline, synced: !!status?.synced, spendReady: status?.spend_ready , network: status?.network });

  const setMax = () => {
    const max = Math.max(0, spendable - feeReserve);
    // trimTrailingZeros, not String(Number(…)): that switches to exponential below 1e-6, so
    // on a wallet holding barely more than the fee this button wrote "1e-7" into the amount
    // field — and the field's own sanitiser turned that into "17" on the next keystroke.
    setAmount(max > 0 ? amountForField(trimTrailingZeros(max.toFixed(8)), decMark) : "0");
  };

  // In browser mode, start even earlier: once the form has been valid and unchanged for a
  // moment. A user log showed 0.6 s between Review and Confirm, so a proof started at Confirm
  // had no head start and the payment waited the whole proof (~7 s single-threaded). The pause
  // keeps half-typed amounts from being proven: the worker proves one payment at a time, and a
  // stale one would make the real send wait behind it. The send uses this proof only if it is
  // exactly the payment confirmed and its coins are still unspent.
  useEffect(() => {
    if (!browserModeChosen() || confirming || busy || fragmented || reservedHit || !canProceed) return;
    const timer = setTimeout(() => {
      void resolveDeviceSeed(status?.address ?? undefined)
        .then((seed) => browserPrepareAhead(seed.trim(), to.trim(), amt, memo))
        .catch(() => undefined);
    }, EARLY_PROVE_PAUSE_MS);
    return () => clearTimeout(timer);
    // Re-armed by any edit; status changes alone (every poll) must not restart the wait.
  }, [to, amt, memo, canProceed, confirming, busy, fragmented]);

  // Start proving the moment the Confirm screen opens. Nothing about the witness
  // lookup and Halo2 proof depends on the tap, so the seconds spent reading the
  // confirmation used to be dead time before "Building private proof…" even began.
  // The seed resolves silently from this device's storage exactly as doSend does;
  // a device that needs the phrase first simply does not speculate. Kept across
  // Back/Confirm (the daemon's work cannot be cancelled anyway) and adopted by
  // the send only when it was asked for precisely the same payment.
  const ahead = useRef<PreparedAhead | null>(null);
  useEffect(() => {
    if (!confirming || busy || fragmented || reservedHit) return;
    if (browserModeChosen()) {
      // The browser engine proves this payment while the user reads the Confirm screen.
      void resolveDeviceSeed(status?.address ?? undefined)
        .then((seed) => browserPrepareAhead(seed.trim(), to.trim(), amt, memo))
        .catch(() => undefined);
      return;
    }
    const feeSompi = feeCustomSet ? Math.round(feeCustom * 1e8) : undefined;
    if (prepareAheadUsable(ahead.current, to.trim(), amt, feeSompi, memo, false)) return;
    let live = true;
    void resolveDeviceSeed(status?.address ?? undefined)
      .then((seed) => {
        if (live) ahead.current = prepareAhead(seed.trim(), to.trim(), amt, feeSompi, memo, false);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // Only the opening of the screen starts one; the inputs cannot change while it is up.
  }, [confirming]);

  // The PIN is asked AFTER Review (A4 F32): Send on the Review screen opens the PIN step inside
  // this sheet, which names the amount and the recipient being approved. Nothing is signed before
  // the typed PIN; the early proof starts only when no PIN is needed (resolveDeviceSeed refuses a
  // view-only session). The same-payment question stays at Review, before any of it.
  // The question is about the payment on the form when Review was tapped; an edit makes it moot.
  useEffect(() => setSameAsk(null), [to, amt, memo, feeCustomSet, feeCustom]);
  const review = async (sameAnswered = false) => {
    setError("");
    setResult(null);
    // Asked again here: the field's answer may predate the signer loading.
    if ((await checkAddress(to)) === false) return;
    if (!sameAnswered && !browserModeChosen()) {
      const intent = paymentIntent(to.trim(), amt, feeCustomSet ? Math.round(feeCustom * 1e8) : undefined, memo, false);
      const standing = retryStanding(intent);
      if (standing.kind === "ask") {
        setSameAsk({ intent, at: standing.at });
        return;
      }
    }
    setSameAsk(null);
    setPinStep(null);
    setConfirming(true);
  };
  // Send on Review: the payment's lease first (grace, the small-payment allowance, or the typed
  // PIN on the PIN step), then the payment. A lease already held (a retry from Review after a
  // refused attempt) is used as it is.
  // A second tap while the first is still asking for its lease (the small-payment allowance
  // is checked asynchronously) made a second approval that was never released (rc34 P1-11).
  const approving = useRef(false);
  const [approvingNow, setApprovingNow] = useState(false);
  const approve = async (allowMultipleTransactions = false, spendReserved = false) => {
    if (sendInFlight.current) return;
    if (approving.current || busy) return;
    if (!reviewLease.current) {
      const amountSompi = BigInt(Math.round(amt * 1e8));
      if (pinWillBeAsked("send", amountSompi)) {
        setPinStep({ allowMultipleTransactions, spendReserved });
        return;
      }
      approving.current = true;
      setApprovingNow(true);
      try {
        reviewLease.current = await protect("send", { amountSompi });
      } catch (e) {
        if (!(e instanceof PinCancelled)) setError(failureText(e));
        return;
      } finally {
        approving.current = false;
        setApprovingNow(false);
      }
    }
    void doSend(allowMultipleTransactions, spendReserved);
  };
  // The PIN step's check passed (TypedLockGate typed the PIN with a ticket): the ticket is this
  // payment's lease, so protect() resolves without a second prompt.
  const pinApproved = async () => {
    const step = pinStep;
    if (!step) return;
    let lease: Lease;
    try {
      lease = await protect("send", { amountSompi: BigInt(Math.round(amt * 1e8)) });
    } catch (e) {
      setPinStep(null);
      if (!(e instanceof PinCancelled)) setError(failureText(e));
      return;
    }
    reviewLease.current?.release();
    reviewLease.current = lease;
    setPinStep(null);
    void doSend(step.allowMultipleTransactions, step.spendReserved);
  };
  useEffect(() => {
    if (!confirming && !busy) {
      reviewLease.current?.release();
      reviewLease.current = null;
      setPinStep(null);
    }
  }, [confirming, busy]);
  useEffect(() => () => reviewLease.current?.release(), []);

  const doSend = async (allowMultipleTransactions = false, spendReserved = false) => {
    // A SYNCHRONOUS guard, not just `disabled={busy}`. `busy` is React state, so
    // the button only becomes disabled on the next render — and on a slow phone
    // that render can lag a couple of hundred milliseconds behind the tap. Two
    // taps inside that window both reached this function and broadcast the
    // payment TWICE, each building its own transaction. The ref flips before any
    // await, so the second call returns immediately.
    if (sendInFlight.current) return;
    sendInFlight.current = true;
    // Rows for one payment: ONE ROW PER TRANSACTION (see the recording comment
    // below), all stamped with the payment's shared preFc and a payId, so
    // `reconcile` releases their subtractions CUMULATIVELY — the first chunk's
    // balance drop must not release every chunk's subtraction at once.
    const buildRows = (parts: SendPart[], toAddr: string, rid?: string): Omit<LocalTx, "pending">[] => {
      const now = Date.now();
      // `preFc` is the pre-send balance the optimistic subtraction is measured
      // against, so it belongs to the payment as a whole, not to each part.
      const pre = reliablePreFc(status);
      const payId = `pay_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      return parts.map((p) => {
        const partAmt = p.amount_sompi / 1e8;
        const partFee = p.fee_sompi / 1e8;
        return {
          txid: p.txid,
          to: toAddr,
          amountFc: partAmt,
          feeFc: partFee,
          ts: now,
          preFc: pre,
          spentFc: partAmt + partFee,
          payId,
          ...(rid ? { rid } : {}),
          ...(memo.trim() ? { memo: memo.trim() } : {}),
        };
      });
    };
    setBusy(true);
    setEngineBusy(true); // on-device engine is now busy proving/broadcasting — keep the status poll from crying "unreachable"
    setError("");
    // The payment's facts go OUTSIDE this component first (see lib/sendjob): if the lock screen
    // or anything else unmounts this screen now, the one that comes back shows this payment.
    ranHere.current = true;
    beginSendJob({ token: activeToken() ?? "", to: to.trim(), amountFc: amt });
    // Paid without the PIN under the small-payment allowance: counted now, before anything is
    // prepared, so a payment whose outcome turns out unknown still counts against the day.
    const allowance = reviewLease.current?.allowanceSompi ?? null;
    if (allowance !== null && reviewLease.current) {
      recordAllowanceSpend(allowance);
      reviewLease.current.allowanceSompi = null;
    }
    // Under the allowance the seed is opened here, for this payment only, and never enters the
    // session (pinpolicy.ts `spendSeed`); every other path resolves it as before.
    const allowanceSeed = reviewLease.current?.spendSeed ?? null;
    /// Unknown when the broadcast may have happened without an answer: the marker stays so the
    /// next visit asks walletd. Every other ending is definite.
    let jobDefinite = true;
    let jobError: string | undefined;
    const stageBoth = (s: SendStage, p?: SendProgress) => {
      onStage(s, p);
      updateSendJob(s, p);
    };
    // WHICH WALLET THIS PAYMENT IS FROM. Captured before anything is signed,
    // and checked again at every step below.
    //
    // Everything downstream re-reads the active wallet at the moment it runs —
    // `getToken()` per request, `resolveDeviceSeed` from current state — so a
    // switch in ANOTHER TAB while this Confirm sheet sat open silently
    // re-targeted the payment. The sheet kept showing the first wallet's amount
    // and recipient, the key check then passed against the SECOND wallet, and
    // prepare/sign/broadcast ran on an account the user never chose. Two tabs
    // on a desktop, or a phone and a desktop sharing one daemon, is enough.
    //
    // The status poll already captures its token for exactly this reason; the
    // money path did not.
    const payingFrom = activeToken();
    const stillSameWallet = () => activeToken() === payingFrom;
    try {
      // Signed on-device; the seed resolves silently from this device's storage.
      // Only a wallet restored on a NEW device has to be unlocked once.
      let seed: string;
      try {
        const leased = allowanceSeed ? await allowanceSeed() : null;
        seed = leased ?? (await resolveDeviceSeed(status?.address ?? undefined));
        if (!stillSameWallet()) throw new Error(WALLET_CHANGED);
      } catch (e) {
        if ((e as Error).message === SEED_REQUIRED) {
          if (!isSecretShaped(unlock.trim())) {
            setNeedSeed(true);
            setConfirming(false);
            setError(t("send.needSeed"));
            return;
          }
          const entered = unlock.trim();
          seed = entered;
          // Verify the secret actually belongs to THIS wallet before keeping it.
          // A user with several wallets WILL paste the wrong one eventually —
          // and without this check the payment below is driven by the pasted
          // seed's FVK, i.e. it would spend FROM THAT OTHER WALLET while the UI
          // showed this one. keyForWallet also resolves a PHRASE to whichever
          // account of it owns this address (not just account 0), and hands back
          // the derived key to sign with.
          if (status?.address) {
            const r = await keyForWallet(entered, status.address);
            if (!r) {
              setConfirming(false);
              setError(t("send.wrongSeed"));
              return;
            }
            seed = r.keyHex;
            const tk = activeToken();
            if (tk) await bindResolvedKey(tk, entered, r);
          }
          setDeviceSeed(seed);
          setUnlock("");
          setNeedSeed(false);
        } else {
          throw e;
        }
      }
      const feeSompi = feeCustomSet ? Math.round(feeCustom * 1e8) : undefined;
      // A background merge already proving holds the wallet on the daemon; a
      // /prepare now would be refused (429). Wait for it here, saying so, rather
      // than let the refusal land as an error on the form.
      const merge = mergeInFlight();
      if (merge) {
        stageBoth("warming", { part: 1, parts: 1, sentFc: 0, totalFc: amt, note: t("send.finishingMerge") });
        await merge;
      }
      // `performance.now()`, not `Date.now()`: this is a DURATION, and the wall clock moves
      // for reasons that have nothing to do with how long a proof took — an NTP correction, a
      // laptop waking with a stale RTC, a timezone fixed the wrong way. clock-skew.test
      // records three live bugs from that class. A jump BACKWARD is already rejected by
      // recordDuration's floor; a jump FORWARD was not, and it poisons the countdown for the
      // next eight sends with a number this file's own rule forbids inventing.
      const sendStartedAt = performance.now();
      // Captured at the START, not at completion: by the time the payment lands the
      // wallet is warm BECAUSE of it, so reading the flag afterwards would file every
      // cold run under "warm" and re-create the over-prediction this bucketing fixes.
      const startedWarm = !!status?.spend_ready && !status?.warming;
      // The proof that may already be running since the Confirm screen opened.
      // Taken, not borrowed: /submit pops its session single-use, so a send that
      // fails after submitting must not hand the same prepare to the retry.
      const early = ahead.current;
      ahead.current = null;
      // The last gate before anything leaves the device. `sendNonCustodial`
      // prepares, signs and broadcasts, and each of its requests re-reads the
      // active wallet — so the check belongs immediately before it, not only at
      // the top of this function.
      if (!stillSameWallet()) throw new Error(WALLET_CHANGED);
      // "Run in this browser": the payment is proven in the page and submitted through the chain
      // gateway; no wallet service takes part. Same result shape, so everything below is shared.
      if (browserModeChosen()) stageBoth("proving");
      // The confirmation lookups that follow the submit find the connection already open.
      warmChainLink();
      const r: { txid: string; fee_sompi?: number; parts?: { txid: string; amount_sompi: number; fee_sompi: number }[]; rid?: string } = browserModeChosen()
        ? await browserSend(seed.trim(), to.trim(), amt, memo, spendReserved)
        : await sendNonCustodial(
            seed.trim(),
            networkOf(status),
            to.trim(),
            amt,
            feeSompi,
            stageBoth,
            memo,
            allowMultipleTransactions,
            early,
            spendReserved,
          );
      // Remember how long that actually took, scaled by the notes it spent, so the
      // NEXT send can count down instead of only counting up. Recorded on success
      // only: a run that failed part-way measures the failure, not the work.
      const spent = r.parts?.length ? r.parts.length : 1;
      recordDuration("prepare", activeToken() ?? "default", Math.max(1, spent), performance.now() - sendStartedAt, startedWarm);
      const toAddr = to.trim();
      // The payment is away: the draft has served its purpose and a recipient
      // address should not linger in storage.
      clearSendDraft();
      setTo("");
      setAmount("");
      setMemo("");
      setConfirming(false);
      setFragmented(false);
      setReservedHit(false);
      // Record on-device so the balance drops to a 0-conf figure immediately;
      // onSent switches straight to History where the confirmations tick in live.
      // The daemon reports the fee it actually charged (byte-proportional) —
      // record that, not the UI's estimate.
      const paidFeeFc = (r.fee_sompi ?? FEE_FC * 1e8) / 1e8;
      // Record ONE ROW PER TRANSACTION. A payment whose notes don't fit a single
      // transaction is broadcast as several, and filing the whole amount under the
      // first txid was wrong twice over: the row claimed a transaction had paid far
      // more than it did, and the remaining transactions went unrecorded entirely —
      // invisible until the chain scan caught up. It also made the payment
      // disappear, since the first txid landing on-chain retired a row standing in
      // for all of them.
      const parts = r.parts?.length
        ? r.parts
        : [{ txid: r.txid, amount_sompi: Math.round(amt * 1e8), fee_sompi: Math.round(paidFeeFc * 1e8) }];
      // Through the job store, not the prop: if this screen was torn down mid-payment, the
      // prop belongs to an App that no longer exists and the record would be lost.
      // The sheet is still up: it shows Done itself. Left: the home screen says it was sent.
      deliverSent(buildRows(parts, toAddr, r.rid), alive.current ? { shown: true } : undefined);
      setResult({ kind: "done", amountFc: parts.reduce((n, part) => n + part.amount_sompi, 0) / 1e8, to: toAddr, txid: parts[0].txid });
    } catch (e) {
      errorFeedback();
      // A PartialSendError means ≥1 chunk was ALREADY broadcast — real money in
      // flight. Record those rows (History + optimistic balance) BEFORE showing
      // the error, or the balance keeps displaying funds that already left and
      // invites a double-send. `stay` keeps this screen mounted so the error —
      // and how much actually went — stays visible.
      if (e instanceof ReservedCoinsError) {
        // Refused before a signature or broadcast: the payment needs coins a vote depends on.
        // Stay on the confirmation; the button now says what sending will cost.
        setReservedHit(true);
        setError((jobError = t("send.reservedCoins")));
        setConfirming(true);
      } else if (e instanceof FragmentedWalletError) {
        // Atomic default: prepare refused before a signature or broadcast. Keep
        // the confirmation visible and let the user choose consolidation or an
        // explicitly non-atomic multi-transaction payment.
        setFragmented(true);
        setError((jobError = t("send.fragmentedNothingSent", { message: failureText(e) })));
        setConfirming(true);
      } else if (e instanceof PartialSendError && e.parts.length > 0) {
        deliverSent(buildRows(e.parts, to.trim()), { stay: true });
        // Leave the REMAINDER in the amount field, not the original total. The
        // success path clears the form; this path cleared nothing, so after a
        // 100 ZKAS payment broadcast 60 and then failed, the form still read
        // 100 and the error named no figure at all. One more tap on Review &
        // send paid 160 against a 100 invoice. The figure is already in hand.
        const sentFc = e.parts.reduce((n, part) => n + part.amount_sompi, 0) / 1e8;
        const remaining = Math.max(0, Number((amt - sentFc).toFixed(8)));
        const remainingField = remaining > 0 ? amountForField(trimFc(remaining.toFixed(8)), decMark) : "";
        setAmount(remainingField);
        // And in the saved draft, which is what a screen remounted after a lock restores: it
        // still held the ORIGINAL total, so the 100-ZKAS-paid-160 mistake above came back.
        saveSendDraft(payingFrom ?? "", { to: to.trim(), amount: remainingField, memo });
        setError((jobError = t("send.partialRecorded", {
          message: failureText(e),
          sent: formatAmount(sentFc),
          remaining: formatAmount(remaining),
        })));
        setConfirming(false);
      } else {
        if (e instanceof SubmitUnknownError) jobDefinite = false;
        jobError = (e as Error)?.message === WALLET_CHANGED ? t("send.walletChanged") : failureText(e);
        if (jobDefinite) {
          // Refused before anything could have gone out: the Not sent view says so.
          setResult({ kind: "failed", message: jobError });
        } else {
          // May have gone out: the marker's view asks the wallet service what became of it.
          setError(jobError);
          setMarker(freshSendMarker(payingFrom ?? ""));
        }
        setConfirming(false);
      }
    } finally {
      endSendJob(jobDefinite, jobError);
      sendInFlight.current = false;
      setBusy(false);
      setEngineBusy(false);
      setStage(null);
      setSendProgress(null);
    }
  };

  const canSpendNow = walletCanSpend({ online: !!status && !offline, synced: !!status?.synced, spendReady: status?.spend_ready, network: status?.network });
  // Why Review is not available yet: one line, above the button, and nothing else says it.
  // "Catching up" is right while the wallet is still scanning, and wrong when this device
  // cannot sign for the network the service is on (that never resolves by waiting), or when
  // the wallet is up to date and only its coins are not spendable yet.
  const notCaughtUp = signerCanSign(status?.network) ? t("send.waitCatchingUp") : t("send.networkNotSignable", { network: status?.network ?? "" });
  const waitReason = canSpendNow
    ? null
    : offline
      ? t("send.waitOffline")
      : signerCanSign(status?.network) && status?.synced && status?.spend_ready === false && !status?.warming
      ? noCoinsYet(status)
        ? t("send.waitNoCoins")
        : t("send.waitGettingReady")
      : notCaughtUp;
  const sumLine = (a: number, addr: string) => t("send.inFlightBody", { amount: hide ? MASK : formatAmount(a), to: findContact(addr)?.name ?? shortAddr(addr) });
  const saveDialog = saveAddr && (
    <SaveContactDialog
      address={saveAddr}
      initialName={suggestedName ?? undefined}
      onClose={() => {
        setSaveAddr(null);
        setSuggestedName(null);
      }}
    />
  );

  // A payment being sent: by this screen, or by one that is gone (the app was locked mid-send,
  // or the sheet was closed and reopened). Shown live, never as a form that could send it a
  // second time. The sheet can be left at any moment: the payment is not this screen's to stop.
  if ((job && !job.settled) || busy) {
    const live = job && !job.settled ? job : null;
    const startedHere = busy || ranHere.current;
    const liveStage = live?.stage ?? stage ?? undefined;
    const liveProgress = live?.progress ?? sendProgress;
    return (
      <div className="card send-view send-progress">
        {!startedHere && <h2>{t("send.inFlightTitle")}</h2>}
        <p className="send-sum">{live?.kind === "batch" ? t("batchSend.inFlight") : sumLine(live?.amountFc ?? amt, live?.to ?? to.trim())}</p>
        <SendScene stage={liveStage} estimateMs={sendEstimateMs} progress={liveProgress} reassure={false} />
        {liveProgress && liveProgress.parts > 1 && (
          <p className="muted small">
            {t("send.splitProgress", { parts: liveProgress.parts, sent: formatAmount(liveProgress.sentFc), total: formatAmount(liveProgress.totalFc) })}
          </p>
        )}
        <SendWait startedAt={live?.startedAt ?? Date.now()} sending={liveStage === "broadcasting"} />
        <div className="send-foot">
          <p className="muted small">{t("send.leaveNote")}</p>
          <button type="button" className="btn ghost" onClick={onLeave}>
            {t("send.leave")}
          </button>
        </div>
      </div>
    );
  }
  // A payment a reload or a killed app left without a known outcome: ask walletd what became of
  // it before offering the form (which would resend it, under the same request id).
  if (marker) {
    return (
      <SendStillGoing
        marker={marker}
        error={error}
        onHistory={onLeave}
        onRecord={(rows) => deliverSent(rows.map((r) => ({ ...r, preFc: reliablePreFc(status) })), { stay: true })}
        onDone={(sent) => {
          clearSendMarker();
          setMarker(null);
          setError("");
          if (sent) {
            clearSendDraft();
            setTo("");
            setAmount("");
            setMemo("");
          }
        }}
      />
    );
  }

  // Done: what went, to whom, and the way back. The home screen shows the row on top.
  if (result?.kind === "done") {
    return (
      <div className="card send-view send-result" role="status">
        <ResultMark kind="ok" />
        <h2 className="result-title">{t("txDetail.kindSent")}</h2>
        <p className="send-sum">{sumLine(result.amountFc, result.to)}</p>
        <SentProgress txid={result.txid} />
        <p className="send-reason">{t("send.sentNext")}</p>
        <div className="send-foot">
          <button className="btn" onClick={onLeave}>
            {t("send.inFlightDone")}
          </button>
          <button className="btn ghost" onClick={() => onViewTx(result.txid)}>
            {t("send.viewDetails")}
          </button>
          {!findContact(result.to) && (
            <button type="button" className="linkbtn" onClick={() => setSaveAddr(result.to)}>
              {t("send.saveAsContact")}
            </button>
          )}
        </div>
        {saveDialog}
      </div>
    );
  }
  // Not sent: says so, says the coins are where they were, and offers the way on.
  if (result?.kind === "failed") {
    return (
      <div className="card send-view send-result" role="alert">
        <ResultMark kind="refused" />
        <h2 className="result-title">{t("send.notSentTitle")}</h2>
        <p className="send-reason">{result.message}</p>
        <p className="send-safe">{t("send.coinsUnchanged")}</p>
        <div className="send-foot">
          <button
            className="btn"
            onClick={() => {
              setResult(null);
              if (canProceed) void review();
            }}
          >
            {t("send.tryAgain")}
          </button>
          <button className="btn ghost" onClick={() => setResult(null)}>
            {t("send.edit")}
          </button>
          <button type="button" className="linkbtn" onClick={onLeave}>
            {t("app.close")}
          </button>
        </div>
      </div>
    );
  }

  // The PIN step: the same sheet, after Review, naming what the PIN approves. Cancel (or Back)
  // returns to Review with nothing sent.
  if (confirming && pinStep) {
    return (
      <div className="card send-view send-pin">
        {/* Back goes to Review (on a desktop the panel's own link said "History" and left the
            payment). */}
        <button type="button" className="linkbtn sheet-edit" onClick={() => setPinStep(null)}>
          <ChevronLeft className="dir-icon" size={18} aria-hidden="true" />
          {t("send.back")}
        </button>
        <h2 className="sheet-title">{t("pinPolicy.ask.send")}</h2>
        <p className="send-sum send-pin-sum">{sumLine(amt, to.trim())}</p>
        <TypedLockGate intro={isBiometricConfigured() ? t("pinPolicy.explain") : ""} autoFocus busyRef={pinChecking} onVerified={() => void pinApproved()} onCancel={() => setPinStep(null)} />
      </div>
    );
  }

  // Review: exactly what will happen, before the proof is built. One number format on the
  // whole screen: every figure goes through the language's own formatter.
  if (confirming) {
    const amountText = formatAmount(amountRead.kind === "ok" ? amountRead.value : amount);
    // A custom fee BELOW the node's floor is not what gets charged: the node applies its own
    // minimum, so it is shown as "up to", never as the exact fee.
    const feeIsCustom = feeCustomSet && feeCustom >= feeFloorFc;
    const feeCeil = Math.ceil(feeReserve * 1e4 - 1e-9) / 1e4;
    const estimateSecs = sendEstimateMs ? Math.max(5, Math.round(sendEstimateMs / 5000) * 5) : 20;
    return (
      <div className="card send-view send-review">
        <button
          type="button"
          className="linkbtn sheet-edit"
          onClick={() => {
            setConfirming(false);
            setReservedHit(false);
            setError("");
          }}
        >
          <ChevronLeft className="dir-icon" size={18} aria-hidden="true" />
          {t("send.edit")}
        </button>
        <h2 className="sr-only">{t("send.confirmTitle")}</h2>
        <div className="review-hero">
          <div className="review-label">{t("send.youSend")}</div>
          <div className="amt-lg">
            <bdi dir="ltr">{amountText}<span className="unit"> ZKAS</span></bdi>
          </div>
          <div className="review-fiat">{fmtFiat(amt, price) ? withApprox(fmtFiat(amt, price)!) : " "}</div>
        </div>
        <dl className="review-rows">
          <div className="review-row to">
            <dt>{t("send.to")}</dt>
            <dd>
              {contact && <b className="review-name">{contact.name}</b>}
              <AddressText address={to.trim()} />
            </dd>
          </div>
          {memo.trim() && (
            <div className="review-row">
              <dt>{t("send.privateNote")}</dt>
              <dd className="review-note">{t("history.memoQuoted", { memo: memo.trim() })}</dd>
            </div>
          )}
          <div className="review-row">
            <dt>{t("send.networkFee")}</dt>
            <dd className="mono">
              {feeIsCustom
                ? t("send.feeCustomShort", { fee: formatAmount(feeCustom) })
                : Number(Math.max(feeCustomSet ? feeCustom : 0, feeFloorFc).toFixed(8)) === Number(feeReserve.toFixed(8))
                  ? t("send.feeAbout", { fee: formatAmount(feeReserve) })
                  : t("send.feeUpToShort", { fee: formatAmount(feeCeil) })}
            </dd>
          </div>
          {feeExceedsAmount && (
            <div className="review-warn">
              <TriangleAlert size={14} aria-hidden="true" style={{ verticalAlign: "-2px", color: "var(--warn)" }} /> {t("send.feeExceedsAmount", { fee: formatAmount(feeCustom), amount: formatAmount(amt) })}
            </div>
          )}
          <div className="review-row total">
            <dt>{t("send.total")}</dt>
            <dd className="mono">
              {feeIsCustom
                ? t("send.feeAbout", { fee: formatAmount(Number((amt + feeCustom).toFixed(8))) })
                : Number(feeFloorFc.toFixed(8)) === Number(feeReserve.toFixed(8)) && !feeCustomSet
                  ? t("send.feeAbout", { fee: formatAmount(Number((amt + feeReserve).toFixed(8))) })
                  : t("send.feeUpToShort", { fee: formatAmount(Number((amt + feeCeil).toFixed(8))) })}
            </dd>
          </div>
        </dl>
        {/* Normal payments are atomic at the transaction boundary. If this many
            notes cannot fit, prepare stops before signing and offers a choice. */}
        {(status?.note_count ?? 0) > MAX_NOTES_PER_TX && !feeCustomSet && (
          <div className="muted small" style={{ marginTop: 8 }}>
            {t("send.manyNotes", { n: status!.note_count })}
          </div>
        )}
        {needSeed && (
          <>
            <label htmlFor="send-unlock-review">{t("send.unlockLabel")}</label>
            <SecretTextarea value={unlock} id="send-unlock-review" onChange={(e) => setUnlock(e.target.value)} placeholder={t("send.unlockPlaceholder")} />
          </>
        )}
        {error && <div className="msg err" role="alert">{error}</div>}
        {offline && !error && <div className="msg warn small" role="status">{t("send.waitOffline")}</div>}
        {fragmented && (
          <div className="msg warn small">
            <Trans i18nKey="send.chooseSafely" components={{ b: <b /> }} />
          </div>
        )}
        {!error && !fragmented && (
          status?.warming ? (
            <p className="review-info warn">{t("send.firstPaymentSlow")}</p>
          ) : (
            <>
              <p className="review-info narrow-only">{t("send.signedShort", { n: estimateSecs })}</p>
              <p className="review-info wide-only">
                <Trans i18nKey="send.signedOnDevice" components={{ b: <b /> }} />
              </p>
            </>
          )
        )}
        <div className="send-cta">
          {fragmented && (
            <button className="btn" style={{ marginBottom: 10 }} onClick={() => setShowConsolidate(true)}>
              {t("send.consolidateFirst")}
            </button>
          )}
          <button className={fragmented ? "btn ghost" : reservedHit ? "btn danger" : "btn"} data-haptic="medium" disabled={busy || approvingNow || !!offline} onClick={() => void approve(fragmented, reservedHit)}>
            {fragmented ? t("send.sendInParts") : reservedHit ? t("send.sendDropVotes") : t("send.sendAmount", { amount: amountText })}
          </button>
        </div>
        {showConsolidate && status && (
          <ConsolidateDialog
            status={status}
            onClose={() => setShowConsolidate(false)}
            onDone={() => {
              setShowConsolidate(false);
              setFragmented(false);
              setConfirming(false);
              setError("");
              toast.show("good", t("send.consolidationSentTitle"), t("send.consolidationSentBody"));
            }}
          />
        )}
      </div>
    );
  }

  const paste = async () => {
    const r = await pasteText();
    if (r.ok && !/^(zkas|firecash)/i.test(parsePaymentUri(r.text).address.trim())) {
      // Nothing like an address (a word, a sentence, a txid): the form keeps what it had. Pasting
      // it used to put the text in the recipient field and empty the amount and the note. Text
      // that starts like one still goes in, so the field can point at the typo.
      toRef.current?.focus();
      toast.show("info", t("send.clipboardNoAddressTitle"), t("send.clipboardEmptyBody"));
      return;
    }
    if (r.ok) {
      applyRequest(r.text);
      setEditingTo(false);
      // A paste fills the address; the amount is next.
      if (window.matchMedia("(pointer: fine)").matches) amountRef.current?.focus();
      return;
    }
    // Never fail silently. Focusing the field is the useful part: the OS
    // paste gesture always works even where programmatic read does not, so
    // put the cursor where they need it and tell them to use it.
    toRef.current?.focus();
    if (r.reason === "empty") toast.show("info", t("send.clipboardEmptyTitle"), t("send.clipboardEmptyBody"));
    else toast.show("bad", t("send.clipboardBlockedTitle"), t("send.clipboardBlockedBody"));
  };
  // A valid address folds into a block that shows all of it, grouped, so its start and its end
  // can be read. "Change" opens the field again.
  const toFolded = addrGood && !editingTo;
  const toError = to && !addrShaped ? t("send.badAddress") : addrNet ? t("send.wrongNetworkAddress", { network: addrNet, wallet: walletNetworkName(status?.network) }) : addrTypo ? t("send.addressTypo") : "";
  const amountError = amountBad
    ? t("send.checkAmount")
    : overspend && blockedByMaturing
      ? settleEta != null
        ? t("send.maturingHintEta", { spendable: formatAmount(Math.max(0, spendable)), maturing: formatAmount(maturing), eta: formatDuration(settleEta) })
        : t("send.maturingHint", { spendable: formatAmount(spendable), maturing: formatAmount(maturing) })
      : overspend
        ? t("send.notEnough", { spendable: formatAmount(spendable), need: formatAmount(amt + feeReserve), maxFee: formatAmount(feeReserve) })
        : "";

  return (
    <form
      className="card send-view send-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (canProceed && !sameAsk) void review();
      }}
    >
      <div className="sendhead">
        <h2 style={{ margin: 0 }}>{t("send.title")}</h2>
        <span className="muted small">
          {t("balanceHero.readyOnly", { spendable: hide ? MASK : `${formatAmount(Math.max(0, spendable))} ZKAS` })}
          {!hide && fmtFiat(spendable, price) ? ` · ${withApprox(fmtFiat(spendable, price)!)}` : ""}
        </span>
      </div>
      {/* Part of the balance not spendable yet: said with the amount and the wait, so the
          figure above is not read as the whole wallet. */}
      {settling > 0.00000001 && !hide && (
        <p className="muted small send-settling" style={{ marginTop: 4 }}>
          {settleEta != null
            ? t("send.settlingEta", { amount: formatAmount(settling), eta: formatDuration(settleEta) })
            : t("send.settling", { amount: formatAmount(settling) })}
        </p>
      )}
      {/* The spendable figure includes coins kept for votes (src/reserve.ts): said here, so the
          refusal at Confirm is not a surprise. */}
      {!!status?.address && reservations(status.address).length > 0 && <p className="muted small" style={{ marginTop: 4 }}>{t("send.keptForVotes")}</p>}

      <label htmlFor="send-to">{t("send.to")}</label>
      {toFolded ? (
        <div className="recipient">
          <div className="recipient-head">
            <span className="recipient-name">{contact ? contact.name : t("send.newAddress")}</span>
            <button
              type="button"
              className="linkbtn"
              onClick={() => {
                setEditingTo(true);
                requestAnimationFrame(() => toRef.current?.focus());
              }}
            >
              {t("send.change")}
            </button>
          </div>
          <AddressText address={to.trim()} id="send-to" />
          {ownTo && <p className="fieldhint send-own-note" role="status">{t("send.ownAddress")}</p>}
        </div>
      ) : (
        <>
          <div className="inputwrap to-field">
            <input
              id="send-to"
              ref={toRef}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              // Folds to the checked address once the field is left, never under the cursor:
              // losing focus mid-tap is what dismisses a phone's paste bubble.
              onFocus={() => setEditingTo(true)}
              onBlur={() => setEditingTo(false)}
              placeholder={t("send.addrPlaceholder")}
              className="mono"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={toError ? true : undefined}
              aria-describedby={toError ? "send-to-error" : undefined}
            />
            {to ? (
              <button type="button" className="inlinebtn icon" aria-label={t("send.clear")} title={t("send.clear")} onMouseDown={(e) => e.preventDefault()} onClick={() => { setTo(""); toRef.current?.focus(); }}>
                <X size={18} aria-hidden="true" />
              </button>
            ) : (
              <button type="button" className="inlinebtn" onClick={() => void paste()}>
                {t("send.paste")}
              </button>
            )}
          </div>
          {toError && <div className="fieldhint bad" id="send-to-error" role="alert">{toError}</div>}
          <div className="to-actions">
            <button type="button" className="linkbtn" aria-label={t("send.scanAria")} onClick={() => setScanning(true)}>
              <ScanLine size={18} aria-hidden="true" />
              {t("send.scan")}
            </button>
            <button type="button" className="linkbtn" onClick={() => setPickContact(true)}>
              <UserRound size={18} aria-hidden="true" />
              {t("send.chooseContact")}
            </button>
          </div>
        </>
      )}
      {isSelf && <div className="fieldhint warnink">{t("send.selfAddress")}</div>}
      {pickContact && (
        <ContactPicker
          onPick={(c) => {
            setTo(c.address);
            setEditingTo(false);
            setPickContact(false);
          }}
          onClose={() => setPickContact(false)}
        />
      )}
      {scanning && <QrScanner onResult={onScan} onClose={() => setScanning(false)} />}

      <div className="amthead">
        <label htmlFor="send-amount" style={{ margin: 0 }}>{t("send.amount")}</label>
        <button type="button" className="linkbtn" onClick={setMax}>
          {t("send.max")}
        </button>
      </div>
      <div className={"amount-field" + (amountError ? " bad" : "")}>
        <input
          id="send-amount"
          ref={amountRef}
          className="send-amount"
          value={amount}
          onChange={(e) => setAmount(typedAmount(e.target.value))}
          placeholder={decimalMarkFor(currentLanguage()) === "," ? "0,00" : "0.00"}
          inputMode="decimal"
          enterKeyHint="next"
          autoComplete="off"
          aria-invalid={amountError ? true : undefined}
          aria-describedby={amountError ? "send-amount-error" : "send-amount-fiat"}
        />
        <span className="amount-unit" aria-hidden="true">ZKAS</span>
      </div>
      {/* The slot is always there, so a value appearing does not move the form. */}
      <div className="fieldhint muted amount-fiat" id="send-amount-fiat">{amtValid && !amountError && fmtFiat(amt, price) ? withApprox(fmtFiat(amt, price)!) : " "}</div>
      {amountError && <div className="fieldhint bad" id="send-amount-error" role="alert">{amountError}</div>}

      {!showMemo ? (
        <button type="button" className="linkbtn" onClick={() => setShowMemo(true)}>
          {t("send.addMemo")}
        </button>
      ) : (
        <>
          <label htmlFor="send-memo">{t("send.memoLabel")}</label>
          <input
            id="send-memo"
            value={memo}
            onChange={(e) => setMemo(clampUtf8Bytes(e.target.value, MEMO_MAX_BYTES))}
            placeholder={t("send.memoPlaceholder")}
            aria-describedby="send-memo-hint"
            autoFocus
          />
          <MemoRoom memo={memo} />
          <div className="fieldhint" id="send-memo-hint">
            {t("send.memoHint")}
          </div>
        </>
      )}

      {/* The fee says what it is, shows the current value, is a real touch target, and opens
          the field directly beneath itself. */}
      <button
        type="button"
        className="feerow"
        aria-expanded={showFeeCfg}
        aria-controls="fee-config"
        onClick={() => setShowFeeCfg(!showFeeCfg)}
      >
        <span className="feerow-label">{t("send.networkFee")}</span>
        <span className="feerow-value">
          {/* One number, rounded up so it never understates; the exact figure (or range,
              which depends on how many coins the payment combines) is one tap away. */}
          {feeCustomSet
            ? t("send.feeCustomShort", { fee: feeRoundUp(feeCustom) })
            : feeIsExact
              ? t("send.feeAbout", { fee: feeRoundUp(feeShown) })
              : t("send.feeUpToShort", { fee: feeRoundUp(feeShown) })}
          <span className={"feerow-chev" + (showFeeCfg ? " open" : "")} aria-hidden="true" />
        </span>
      </button>
      {showFeeCfg && (
        <div id="fee-config">
          <div className="fieldhint feeexact">
            {feeIsExact || feeCustomSet
              ? t("send.feeExactLine", { fee: formatAmount(Number(feeShown.toFixed(8))) })
              : t("send.feeRangeLine", { min: formatAmount(Number(feeFloorFc.toFixed(8))), max: formatAmount(Number(feeShown.toFixed(8))) })}
          </div>
          <input
            value={customFee}
            onChange={(e) => setCustomFee(typedAmount(e.target.value))}
            placeholder={t("send.feePlaceholder", { min: formatAmount(Number(feeFloorFc.toFixed(8))), max: formatAmount(Number(feeReserve.toFixed(8))) })}
            aria-label={t("send.networkFee")}
            aria-invalid={feeRead.kind === "invalid" ? true : undefined}
            inputMode="decimal"
            autoFocus
          />
          {feeRead.kind === "invalid" && <div className="fieldhint bad" role="alert">{t("send.checkAmount")}</div>}
          <div className="fieldhint muted">
            {t("send.feeHint")}
          </div>
        </div>
      )}

      {error && <div className="msg err" role="alert">{error}</div>}

      {/* The unlock field has to be HERE as well as on the review step.
          A device that holds no seed fails inside doSend, which sets needSeed
          AND clears `confirming` — dropping the user back to this form with
          "enter your recovery phrase once" and nowhere on screen to enter it. */}
      {needSeed && (
        <>
          <label htmlFor="send-unlock">{t("send.unlockLabel")}</label>
          <SecretTextarea value={unlock} id="send-unlock" onChange={(e) => setUnlock(e.target.value)} placeholder={t("send.unlockPlaceholder")} />
        </>
      )}

      {sameAsk && (
        <div className="msg warn same-payment" role="alertdialog" aria-labelledby="same-payment-title" ref={sameRef}>
          <b id="same-payment-title">{t("send.samePaymentTitle")}</b>
          <p>{t("send.samePaymentBody", { amount: formatAmount(amt), to: shortAddr(to.trim()), when: formatDate(sameAsk.at) })}</p>
          <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                answerSamePayment(sameAsk.intent, true);
                void review(true);
              }}
            >
              {t("send.samePaymentSame")}
            </button>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                answerSamePayment(sameAsk.intent, false);
                void review(true);
              }}
            >
              {t("send.samePaymentNew")}
            </button>
          </div>
        </div>
      )}

      {/* Pinned to the bottom of the sheet, and above the on-screen keyboard (see
          useKeyboardInset), so Review is never hidden behind the keyboard on a phone. */}
      <div className="send-cta">
        {/* One line says why the wallet cannot pay yet; the first-payment note shows only
            when Review can be pressed. Never both, never three. */}
        {waitReason ? (
          <p className="cta-note warn" role="status">{waitReason}</p>
        ) : status?.synced && status?.warming ? (
          <p className="cta-note warn">{t("send.firstPaymentSlow")}</p>
        ) : null}
        {/* While "Is this the same payment as before?" is open, its own two buttons are the way
            on; Review pinned here would cover them and only ask again. */}
        {!sameAsk && (
          <button type="submit" className="btn" disabled={!canProceed}>
            {t("send.review")}
          </button>
        )}
      </div>
    </form>
  );
}

function Sign({ status, embedded }: { status: Status | null; embedded?: boolean }) {
  const { t } = useTranslation();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ address: string; signature: string } | null>(null);

  // Signed on-device too: the daemon holds no spend/sign authority for a
  // non-custodial wallet, and message signatures prove control of the address.
  const submit = async () => {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const seed = await resolveDeviceSeed(status?.address ?? undefined);
      // networkOf, not a second mapping. This line read
      // `status?.network === "mainnet" ? "mainnet" : "testnet"` — the OPPOSITE default to the
      // one payments use, so on devnet or simnet a message was signed under the testnet
      // domain while the wallet was on another chain.
      const net: Network = networkOf(status);
      const r = await signLocal(seed, net, message);
      setResult({ address: r.address, signature: r.signatureHex });
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={embedded ? "" : "card"}>
      {!embedded && <h2>{t("sign.title")}</h2>}
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("sign.intro")}
      </p>
      {/* Disclosing the viewing key is not optional here (the verifier needs it to tie
          the signature to the address), and since every send is recoverable it now
          discloses outgoing destinations too. Say so where the decision is made. */}
      <p className="muted small warn-note">{t("sign.fvkWarning")}</p>
      <label>{t("sign.message")}</label>
      <textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t("sign.messagePlaceholder")} />
      {error && <div className="msg err">{error}</div>}
      {result && (
        <>
          <label>{t("sign.address")}</label>
          <div className="addr">{result.address}</div>
          <label>{t("sign.signatureLabel")}</label>
          <div className="addr" style={{ maxHeight: 120, overflow: "auto" }}>
            {result.signature}
          </div>
          <button
            className="btn ghost small"
            style={{ marginTop: 12 }}
            onClick={() => copyText(result.signature)}
          >
            {t("sign.copySignature")}
          </button>
        </>
      )}
      <button className="btn" disabled={busy || !message} onClick={() => void guardedRun("sign", submit)}>
        {busy ? <span className="spin" /> : t("sign.sign")}
      </button>
    </div>
  );
}

function Verify({ embedded }: { embedded?: boolean }) {
  const { t } = useTranslation();
  const [address, setAddress] = useState("");
  const [message, setMessage] = useState("");
  const [signature, setSignature] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ valid: boolean; reason: string | null } | null>(null);

  const submit = async () => {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const valid = await verifyLocal(address.trim(), message, signature.trim());
      setResult({ valid, reason: valid ? null : t("verify.reasonMismatch") });
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={embedded ? "" : "card"}>
      {!embedded && <h2>{t("verify.title")}</h2>}
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("verify.intro")}
      </p>
      <label>{t("verify.signerAddress")}</label>
      <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t("verify.addrPlaceholder")} className="mono" />
      <label>{t("verify.message")}</label>
      <textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t("verify.messagePlaceholder")} />
      <label>{t("verify.signatureLabel")}</label>
      <textarea value={signature} onChange={(e) => setSignature(e.target.value)} placeholder={t("verify.signaturePlaceholder")} />
      {error && <div className="msg err">{error}</div>}
      {result && (
        <div className={"msg " + (result.valid ? "ok" : "err")}>
          {result.valid ? t("verify.valid") : t("verify.invalid", { reason: result.reason })}
        </div>
      )}
      <button className="btn" disabled={busy || !address || !signature} onClick={submit}>
        {busy ? <span className="spin" /> : t("verify.verify")}
      </button>
    </div>
  );
}
/// shortAddr — ONE implementation, in ./lib/utils. This file carried a byte-identical
/// copy and, because it declared it locally, never imported the original: every screen ran
/// the copy. Same arrangement as looksLikeAddress and parsePaymentUri before them, and the
/// same reason it matters — this one decides how much of an address a person gets to check.


// In the UI language, not the OS locale (amounts stay as they are: they get copied).
function fmtTime(ms: number): string {
  // The year appears only once it is not the current one. Without it, a payment
  // from last October and one from this October both read "Oct 8, 11:00 AM" —
  // identical rows for transactions a year apart, in the one list people scan to
  // find a specific payment. Adding it unconditionally would put a redundant year
  // on every recent row, which is why it is conditional.
  const d = new Date(ms);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return formatDate(ms, {
    ...(thisYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/// The time of day alone: History rows sit under a day heading that already names the date.
function fmtClock(ms: number): string {
  return formatDate(ms, { hour: "2-digit", minute: "2-digit" });
}

/// A History day heading: "Today", "Yesterday", or the date (with the year once it is not this one).
function dayLabel(dayStartMs: number | null): string {
  if (dayStartMs === null) return i18n.t("history.undated");
  const rel = relativeDay(dayStartMs);
  if (rel) return rel === "today" ? i18n.t("history.today") : i18n.t("history.yesterday");
  const thisYear = new Date(dayStartMs).getFullYear() === new Date().getFullYear();
  return formatDate(dayStartMs, { weekday: "short", month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) });
}

// On-device history of sends made from this device. The daemon keeps no per-wallet
// history, so this is the record; each row links to the tx on the explorer.
// A just-broadcast send lands here directly (no separate success screen) with a
// success banner and a highlighted row whose confirmation count ticks up live.
/// Last chain history fetched, per wallet token. The tab pane is keyed on the tab
/// (so the entrance transition plays), which unmounts History on every switch —
/// without this every visit painted the skeleton and downloaded the list again.
/// Seeded from here, a remount paints the last answer at once and the poll
/// refreshes it behind. Never persisted: it lives exactly as long as the page.
const historyCache = new Map<string, ChainHistory>();

/// The newest rows, kept on the device per wallet, so History has something to show when the
/// wallet opens with no connection (the wallet must stay on screen with what it knows). The
/// same class of record as the cached status and this device's own sends, removed with the
/// wallet (walletstate.ts). A handful of rows, rewritten only when they change.
const HISTORY_KEPT_ROWS = 30;
const historyKeptKey = (token: string) => `history_cache_${token}`;
let historyKeptLast = "";
function keepHistory(token: string, h: ChainHistory): void {
  try {
    const rows = (h.rows ?? []).slice(0, HISTORY_KEPT_ROWS);
    const body = JSON.stringify({ total: h.total, rows });
    if (body === historyKeptLast) return;
    historyKeptLast = body;
    writeLocal(historyKeptKey(token), body);
  } catch {
    /* a convenience: without storage History waits for the connection */
  }
}
function keptHistory(token: string): ChainHistory | null {
  try {
    const d = JSON.parse(readLocal(historyKeptKey(token)) || "null") as { total?: number; rows?: ChainHistoryRow[] } | null;
    if (!d || !Array.isArray(d.rows) || d.rows.length === 0) return null;
    return { total: typeof d.total === "number" ? d.total : d.rows.length, rows: d.rows, pendingOutgoing: [] } as unknown as ChainHistory;
  } catch {
    return null;
  }
}
const NO_ROWS: ChainHistoryRow[] = [];

/// Is a freshly polled history the same list as the one on screen? The 15 s poll
/// answers with a new object every time; adopting it unchanged re-sorted and
/// re-rendered the whole list for nothing.
/// "Show all" keeps up by asking for the newest page only (rc34 audit P1-12: it re-downloaded up
/// to 5,000 rows every 15 s, each under the daemon's wallet lock). The newest rows replace their
/// copies at the top; the rest of the list stays. Null when the page cannot be stitched on (more
/// new rows than the page holds, rows gone after a rescan, or a count that does not add up): the
/// caller then loads the whole list again.
export function mergeHistoryHead(prev: ChainHistory, head: ChainHistory, max = HISTORY_MAX): ChainHistory | null {
  const added = head.total - prev.total;
  if (added < 0 || added > head.rows.length) return null;
  const key = (r: ChainHistoryRow) => `${r.kind}:${r.txid}:${r.amountSompi}:${r.daaScore}`;
  const inHead = new Set(head.rows.map(key));
  // The page must overlap what is already held, or rows between the two would be missing.
  if (head.rows.length > 0 && prev.rows.length > 0 && !prev.rows.some((r) => inHead.has(key(r))) && head.total > head.rows.length) return null;
  const rows = [...head.rows, ...prev.rows.filter((r) => !inHead.has(key(r)))].slice(0, max);
  if (rows.length !== Math.min(head.total, max)) return null;
  return { ...head, rows };
}

function sameHistory(a: ChainHistory, b: ChainHistory): boolean {
  if (a.total !== b.total || a.rows.length !== b.rows.length) return false;
  const ap = a.pendingOutgoing ?? [];
  const bp = b.pendingOutgoing ?? [];
  if (ap.length !== bp.length || ap.some((r, i) => r.txid !== bp[i].txid)) return false;
  return a.rows.every((r, i) => {
    const o = b.rows[i];
    return r.txid === o.txid && r.kind === o.kind && r.daaScore === o.daaScore && r.timestamp === o.timestamp && r.amountSompi === o.amountSompi;
  });
}

/// Memoised: rendered inside the 7k-line App, it otherwise re-rendered on every
/// status tick — once a second during a scan — and each render re-filtered,
/// re-sorted and re-read localStorage per row. Its props are primitives plus
/// lists whose identity the parent already preserves (`sameTxs`).
/** A confirmed payment still settling, shown at the top of History until it becomes a row. */
function ArrivingRow({ amount, behind = false }: { amount: number; behind?: boolean }) {
  const { t } = useTranslation();
  // A wallet still catching up lists the payment when its scan reaches it, not in a few minutes.
  return (
    <div className="history-arriving appear" role="status">
      <span className="status-dot busy" aria-hidden="true" />
      <span>{t(behind ? "history.arrivingRowBehind" : "history.arrivingRow", { amount: formatAmount(amount) })}</span>
    </div>
  );
}

type HistoryFilter = "all" | "received" | "sent" | "coinbase" | "votes";
/** What the History rows need from this file; one object, so the memoised list never sees it change. */
const HISTORY_FMT: HistoryFormat = { confBadge, fmtClock, dayLabel, localTxToRow };

const History = memo(function History({
  txs,
  arrivingZkas = 0,
  maturingSompi = 0,
  justSent,
  onSendAnother,
  synced,
  daaScore,
  down = false,
  address = "",
}: {
  txs: LocalTx[];
  /** The wallet's main address: the addresses its payments name are checked against its key. */
  address?: string;
  /** No connection: what is on the device is shown, and nothing pretends to load. */
  down?: boolean;
  justSent?: string | null;
  onSendAnother?: (prefillAddress?: string) => void;
  synced?: boolean;
  /// Current chain DAA height, so the rescan dialog can turn a calendar date into
  /// a birthday. Optional — without it, exact-height entry still works.
  daaScore?: number;
  /// Confirmed incoming value still settling (too near the tip to be a history row yet). A paid
  /// wallet said "Nothing yet" for minutes while the balance above already showed the money.
  arrivingZkas?: number;
  /// Value received but not yet spendable (`status.maturing_sompi`): the newest incoming rows it
  /// covers say "Arriving" until it matures (status.ts `arrivingRowKeys`).
  maturingSompi?: number;
}) {
  // Chain-derived history (mints, receives, and OVK-recovered sends): fetched
  // from the daemon, so it survives a seed restore and shows on every device.
  const { t } = useTranslation();
  const toast = useToast();
  const price = useZkasPrice();
  const hide = useHideBalances();
  const historyKey = activeToken() ?? "default";
  const [chain, setChainState] = useState<ChainHistory | null>(() => historyCache.get(historyKey) ?? keptHistory(historyKey));
  // The arriving amount, held until the history row it becomes has loaded. The row went from
  // "Arriving" to "Nothing yet" for ~12 s on a wallet whose payment had just settled: the
  // balance had it, the history list had not been fetched again yet (test wallet, 2 Nov).
  // The 30 s run from when the amount went to zero, not from the last render that showed it:
  // History is memoised and does not re-render while the amount stays the same, so that time
  // could be minutes old and the hold expired at once.
  const heldArriving = useRef<{ amount: number; rows: number; goneAt: number | null } | null>(null);
  const rowCount = chain?.rows?.length ?? 0;
  if (arrivingZkas > 0) heldArriving.current = { amount: arrivingZkas, rows: rowCount, goneAt: null };
  else if (heldArriving.current) {
    heldArriving.current.goneAt ??= Date.now();
    if (rowCount > heldArriving.current.rows || Date.now() - heldArriving.current.goneAt > 30_000) heldArriving.current = null;
  }
  arrivingZkas = arrivingZkas > 0 ? arrivingZkas : (heldArriving.current?.amount ?? 0);
  const setChain = useCallback(
    (h: ChainHistory) => {
      historyCache.set(historyKey, h);
      keepHistory(historyKey, h);
      // An address of this wallet that a payment went to and Receive's list lacks (a restore, or
      // one handed out on another device) goes back in the list, once the key derives it.
      void adoptFromHistory(historyKey, address, h.rows ?? []).catch(() => undefined);
      setChainState((prev) => (prev && sameHistory(prev, h) ? prev : h));
    },
    [historyKey, address],
  );
  const [busy, setBusy] = useState(false);
  // True from the moment a recovery rescan is started until it finishes — so the
  // tab explains the wait instead of looking empty and broken.
  const [recovering, setRecovering] = useState(false);
  const [askRecover, setAskRecover] = useState(false);
  const [err, setErr] = useState("");
  const [detail, setDetail] = useState<(ChainHistoryRow & { confs?: number }) | null>(null);
  // "View details" on the Send sheet's Done view: open the payment this device just recorded.
  useEffect(() => {
    const open = (e: Event) => {
      const txid = (e as CustomEvent<string>).detail;
      const tx = loadTxs().find((x) => x.txid === txid);
      if (tx) setDetail(localTxToRow(tx));
    };
    window.addEventListener("zkas-open-tx", open);
    return () => window.removeEventListener("zkas-open-tx", open);
  }, []);
  const [q, setQ] = useState("");
  const [kindFilter, setKindFilter] = useState<HistoryFilter>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  // Bumped when a label is saved or the address book changes: the only two events
  // after which the per-render lookup tables below need rebuilding.
  const [labelRevision, setLabelRevision] = useState(0);
  useEffect(() => {
    const h = () => setLabelRevision((value) => value + 1);
    window.addEventListener("contacts-changed", h);
    return () => window.removeEventListener("contacts-changed", h);
  }, []);
  // Contacts and labels, read from localStorage once and then answered from
  // memory. `displayName`/`getTxLabel` each parse their whole store per call,
  // and this tab called them two to four times per row on every render.
  const lookups = useMemo(() => {
    const byAddr = new Map<string, Contact>();
    for (const c of loadContacts()) byAddr.set(c.address.trim().toLowerCase(), c);
    const labels = new Map<string, string>();
    const contact = (address: string | null | undefined): Contact | null =>
      address ? byAddr.get(address.trim().toLowerCase()) ?? null : null;
    const name = (address: string | null | undefined, fallback: string): string => contact(address)?.name ?? fallback;
    const label = (txid: string): string => {
      const k = txid.toLowerCase();
      let v = labels.get(k);
      if (v === undefined) {
        v = getTxLabel(txid);
        labels.set(k, v);
      }
      return v;
    };
    // The names given on Receive to this wallet's own addresses ("for Alice").
    const ownNames = new Map<string, string>();
    for (const e of issuedAddresses(historyKey, address)) if (e.label) ownNames.set(e.a, e.label);
    const addressName = (a: string): string | null => ownNames.get(a) ?? null;
    return { contact, name, label, addressName };
  }, [labelRevision, historyKey, address]);
  // Long histories render windowed — a miner wallet accrues thousands of rows
  // and a multi-thousand-button list makes the tab unusable.
  const [older, setOlder] = useState<ChainHistoryRow[]>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // Set while the recovery scan is genuinely in flight. Recovery starts a rescan,
  // but the daemon takes a moment to report itself unsynced — so `synced` was still
  // TRUE on the very next render and the tab declared recovery finished immediately,
  // showing an empty history as if it were complete. That is the reported "recovered
  // history, received coins not there": the rows arrived seconds later and nothing
  // was watching for them any more.
  const sawUnsynced = useRef(false);
  useEffect(() => {
    if (!recovering) {
      sawUnsynced.current = false;
      return;
    }
    if (!synced) sawUnsynced.current = true;
    // Finished when rows actually arrived, or when a scan that we WATCHED START has
    // completed. A wallet that never transacted legitimately produces zero rows, so
    // rows alone cannot be the only exit.
    if ((chain?.rows?.length ?? 0) > 0 || (synced && sawUnsynced.current)) setRecovering(false);
  }, [recovering, chain, synced]);
  /// One /history request at a time. A plain object here would be recreated on every
  /// render and guard nothing — which is the shape of bug this whole audit kept finding.
  const pulling = useRef(false);
  /// "Show all" has its whole list (see the poll below).
  const fullLoaded = useRef(false);
  const chainRef = useRef(chain);
  chainRef.current = chain;
  useEffect(() => {
    let live = true;
    fullLoaded.current = false;
    const took = (h: ChainHistory, held: ChainHistory | null) => {
      if (!held) {
        if (showAll) fullLoaded.current = true;
        setChain(h);
        return;
      }
      const merged = mergeHistoryHead(held, h);
      if (merged) setChain(merged);
      else fullLoaded.current = false; // the next pull loads the whole list again
    };
    const pull = () => {
      // Nobody is reading a hidden tab; the daemon serialises the whole page under
      // the wallet lock for each of these, so don't ask for it until it is visible.
      if (typeof document !== "undefined" && document.hidden) return;
      // One at a time. The status poll has had `refreshInFlight` for this since a dead
      // request held the lock and nothing else ran; this poll had no equivalent, and it is
      // the one that fires every 2s while `recovering` — exactly when the wallet is scanning
      // and slowest to answer. With a 30s request timeout that is up to fifteen concurrent
      // /history calls from one client, and the comment above says what each costs: the
      // daemon serialises the whole page under the wallet lock.
      if (pulling.current) return;
      pulling.current = true;
      // Show all: the whole list once, then only the newest page, stitched on (took).
      const held = showAll && fullLoaded.current ? chainRef.current : null;
      void api
        .history(held ? HISTORY_PAGE : showAll ? HISTORY_MAX : HISTORY_PAGE)
        .then((h) => live && took(h, held))
        .catch(() => {})
        .finally(() => {
          pulling.current = false;
        });
    };
    pull();
    // 15s is fine for a settled wallet, but a recovery scan writes rows continuously
    // for minutes — at that cadence the tab sat empty long enough to look broken. Poll
    // hard while recovering, idle otherwise.
    const t = setInterval(pull, recovering ? 2_000 : 15_000);
    // Coming back to the foreground refreshes at once rather than at the next tick.
    const onVis = () => {
      if (!document.hidden) pull();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      live = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [recovering, setChain, showAll]);

  // The daemon always records history; rows are written as blocks are scanned, so
  // recovering means re-reading the chain from the wallet's birthday, which brings
  // back everything the keys can still derive.
  const recover = async (birthday?: number) => {
    setAskRecover(false);
    setErr("");
    setBusy(true);
    try {
      // Genesis unless the user told us when this wallet started. A full replay is
      // millions of leaves; starting at a remembered date skips the years the
      // wallet did not exist for.
      await api.rescan(birthday);
      // Mark recovery BEFORE the fetch below. The rescan is asynchronous on the
      // daemon, so that fetch returns the pre-rescan (empty) history — which is
      // correct to display, but only if the tab knows more is coming. The 2s poll
      // above then fills it in.
      setRecovering(true);
      // 180s, not the 30s default: this is the user-initiated fetch, and it can land on an
      // evicted wallet whose checkpoint has to be read first (p90 44s, p99 168s on the
      // hosted daemon). The 2s poll above fills rows in meanwhile, so the wait is visible
      // progress rather than a frozen screen — and the alternative is an error on a daemon
      // that is working.
      setChain(await api.history(showAll ? HISTORY_MAX : HISTORY_PAGE, 180_000));
    } catch (e) {
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  const fresh = justSent ? txs.find((t) => t.txid === justSent) : undefined;
  // Pages fetched BEHIND the newest one, kept separately so the 2s poll can keep replacing
  // `chain` without discarding them. Safe to accumulate: these rows are older than the newest
  // page and a confirmed transaction does not change. A wallet switch reloads the app (every
  // `switchWallet` call site does), so they cannot leak between wallets.
  const allRows = useMemo(() => {
    const rows = older.length ? [...(chain?.rows ?? NO_ROWS), ...older] : (chain?.rows ?? NO_ROWS);
    // A sent row that folds the fee into the amount (an engine that saw only compact records
    // knows what left the wallet, not how it split): "-0.53" for a payment of 0.5 + 0.03 fee
    // (test wallet, 2 Nov). This device recorded the payment itself; use its amount and fee.
    const mine = new Map(txs.map((t) => [t.txid, t]));
    return foldVoteRows(rows.map((r) => {
      const l = r.kind === "sent" ? mine.get(r.txid) : undefined;
      // Memos cleaned (a received memo is a stranger's text: bidi overrides and invisible
      // characters would reorder what is shown around it, see safeText) and a sent row
      // completed from this device's own record. Here because every view, the search and
      // the CSV read from this list.
      // A vote posted to the ballot box: its memos are the box's binary chunks and its
      // recipient one of the box's addresses. Named for what it did, never shown as text.
      const vote = voteOf(r);
      if (vote) return { ...r, memo: null, recipient: null, voteAction: vote.action, votePoll: vote.poll };
      const filled = withDeviceDetails(r, l, safeText);
      if (!l) return filled;
      if (!(l.feeFc > 0) || Math.abs(r.amountZkas - (l.amountFc + l.feeFc)) > 1e-8) return filled;
      return { ...filled, amountZkas: l.amountFc, amountSompi: Math.round(l.amountFc * 1e8), feeSompi: Math.round(l.feeFc * 1e8) };
    }));
  }, [chain?.rows, older, txs]);
  // Search covers what a person actually remembers about a payment: who, what it
  // was for, and roughly how much — not the txid they never read.
  // Deferred: the field answers each key at once and the list follows when the main thread is
  // free (a key cost 300 ms at 500 rows on a mid phone while the filter ran inside it).
  const needle = searchNeedle(useDeferredValue(q), currentLanguage());
  // The filter sheet closes in the tap's frame; the list follows it as a deferred render (filter
  // Sent at 5,000 rows held the tap 120+ ms at 4x).
  const listFilter = useDeferredValue(kindFilter);
  // What each row can be found by, lowercased once per list rather than once per row per key,
  // and only once a search starts.
  const searching = needle !== "";
  const searchText = useMemo(() => {
    if (!searching) return null;
    // Read once per list, not once per vote row (each read parses the cached status).
    const address = allRows.some((r) => r.voteAction) ? (loadStatusCache()?.address ?? undefined) : undefined;
    return new Map(
      allRows.map((r) => {
        // A vote is found by what it says (the answer, the poll, "vote") and by its fee.
        const who = r.recipient
          ? `${lookups.name(r.recipient, "")} ${r.recipient}`
          : r.voteAction
            ? `${voteRowText(t, r as VoteRow, address)} ${t("history.votes")} ${(r.feeSompi / 1e8).toFixed(8)} ${shortFee(r.feeSompi)}`
            : "";
        return [r, [who.toLowerCase(), (r.memo ?? "").toLowerCase(), lookups.label(r.txid).toLowerCase(), r.amountZkas.toFixed(8), r.txid.toLowerCase()].join("\n")];
      }),
    );
  }, [allRows, lookups, searching, t]);
  // Memoised on their real inputs so the `merged` sort below only re-runs when
  // rows, filter or search change — not on every status tick.
  const chainRows = useMemo(
    () =>
      allRows.filter((r) => {
        // "Sent" lists payments: a vote is listed under Votes, not as a payment it never was.
        if (listFilter === "votes" ? !r.voteAction : listFilter !== "all" && (r.kind !== listFilter || !!r.voteAction)) return false;
        if (!needle) return true;
        return (searchText?.get(r) ?? "").includes(needle);
      }),
    [allRows, listFilter, needle, searchText],
  );
  // Device-local sends the chain scan hasn't caught up to yet stay on top as
  // 0-conf rows; once the chain reports the same transaction AS A SEND, the chain
  // row is authoritative and the device row steps aside. See `visibleDeviceRows`
  // for why a bare txid match was wrong. Dedupe against ALL chain rows, never the
  // filtered view, or an active filter hides the chain row while still suppressing
  // the device row and the payment disappears from both lists.
  // The first page holds only the newest HISTORY_PAGE chain rows, so a device
  // send older than that window has nothing here to be matched against; it is
  // left to the full list ("Show all") rather than shown beside a page it is not
  // in, where the chain row it duplicates is simply not loaded yet.
  const notYetOnChain = useMemo(() => {
    const rows = visibleDeviceRows(txs, allRows);
    const capped = (chain?.total ?? 0) > allRows.length;
    const oldest = capped ? (allRows[allRows.length - 1]?.timestamp ?? 0) : 0;
    return oldest > 0 ? rows.filter((t) => t.ts >= oldest) : rows;
  }, [txs, allRows, chain]);
  // A device-recorded send matches the filter/search the same way whether it is
  // still pending or already confirmed.
  const deviceMatches = useCallback(
    (t: LocalTx) => {
      if (listFilter !== "all" && listFilter !== "sent") return false;
      if (!needle) return true;
      const who = `${lookups.name(t.to, "")} ${t.to}`.toLowerCase();
      return who.includes(needle) || (t.memo ?? "").toLowerCase().includes(needle) || lookups.label(t.txid).toLowerCase().includes(needle) || t.amountFc.toFixed(8).includes(needle) || t.txid.toLowerCase().includes(needle);
    },
    [listFilter, needle, lookups],
  );
  // Received rows not spendable yet, from ALL chain rows (a filter must not change which are).
  const arrivingKeys = useMemo(() => arrivingRowKeys(allRows, maturingSompi, daaScore ?? 0), [allRows, maturingSompi, daaScore]);
  // These are always SENDS, so they must honour the same filter and search the
  // chain rows do — otherwise a send shows up under "Received".
  const pending = useMemo(() => notYetOnChain.filter(deviceMatches), [notYetOnChain, deviceMatches]);

  // ONE list, in time order, out of two sources that record time differently.
  //
  // These used to be rendered as concatenated blocks — device sends, then chain
  // rows — each sorted internally and not sorted against each other. A send at
  // 12:19 was therefore listed BELOW arrivals at 12:23 and 12:12, which reads as a
  // missing payment. See `history.ts` for how undated chain rows are handled.
  const merged = useMemo(
    () =>
      byNewest([
        ...pending.map((tx) => ({ t: "device" as const, ts: tx.ts, tx })),
        ...chainRows.map((row) => ({ t: "chain" as const, ts: row.timestamp, daaScore: row.daaScore, row })),
      ]),
    [pending, chainRows],
  );

  // Notes locked by sends still awaiting chain confirmation. Their value includes
  // the change coming back, so this is shown as "held", never as an amount sent —
  // and the daemon returns it all automatically if a transaction never lands.
  const heldZkas = (chain?.pendingOutgoing ?? []).reduce((s, p) => s + p.amountZkas, 0);
  const heldTxids = new Set((chain?.pendingOutgoing ?? []).map((p) => p.txid)).size;

  const kindLabel = (k: HistoryFilter) =>
    k === "all" ? t("history.filterAll") : k === "coinbase" ? t("history.filterMined") : k === "sent" ? t("history.filterSent") : k === "votes" ? t("history.votes") : t("history.filterReceived");
  const exportCsv = () => {
    // Built on-device: exporting your own records must not mean handing them to a server.
    // Through `exportFile`, because an `<a download>` is a silent no-op inside a Capacitor
    // WebView and inside Tauri; and it says what happened.
    const name = `zkas-history-${new Date().toISOString().slice(0, 10)}.csv`;
    void (async () => {
      try {
        const how = await exportFile(name, "text/csv", historyCsv(allRows));
        toast.show(how === "cancelled" ? "info" : "good", exportMessage(how, name));
      } catch {
        toast.show("bad", t("history.exportFailed"));
      }
    })();
  };
  const nothingYet = notYetOnChain.length === 0 && allRows.length === 0;
  // The header: the title, and the two tools. Housekeeping (export, recover, rescan) lives in
  // the filter sheet, never under the list.
  const header = (
    <div className={"history-heading" + (searchOpen ? " searching" : "")}>
      <h2>{t("history.title")}</h2>
      {allRows.length > 3 && (
        <div className="history-search">
          <Search size={18} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("history.searchPlaceholder")}
            aria-label={t("history.searchAria")}
            enterKeyHint="search"
          />
          <button
            type="button"
            className="icon-btn history-search-close"
            aria-label={t("send.clear")}
            title={t("send.clear")}
            onClick={() => {
              setQ("");
              setSearchOpen(false);
            }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      )}
      {allRows.length > 3 && (
        <button
          type="button"
          className="icon-btn history-search-open"
          aria-label={t("history.searchAria")}
          title={t("history.searchAria")}
          aria-expanded={searchOpen}
          onClick={() => {
            setSearchOpen(true);
            requestAnimationFrame(() => searchRef.current?.focus());
          }}
        >
          <Search size={20} aria-hidden="true" />
        </button>
      )}
      {chain !== null && (
        <button type="button" className={"icon-btn history-filter-open" + (kindFilter !== "all" ? " on" : "")} aria-label={t("history.filterAria")} title={t("history.filterAria")} aria-haspopup="dialog" onClick={() => setFilterOpen(true)}>
          <SlidersHorizontal size={20} aria-hidden="true" />
        </button>
      )}
    </div>
  );
  const filterSheet = filterOpen && (
    <Sheet onClose={() => setFilterOpen(false)} labelledBy="history-filter-title" className="history-filter">
      <h2 id="history-filter-title" className="sheet-title">{t("history.filterAria")}</h2>
      <div className="filter-list" role="radiogroup" aria-labelledby="history-filter-title">
        {(["all", "received", "sent", "coinbase", "votes"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={kindFilter === k}
            className={"filter-opt" + (kindFilter === k ? " on" : "")}
            data-haptic="select"
            onClick={() => {
              setKindFilter(k);
              setFilterOpen(false);
            }}
          >
            <span className="filter-radio" aria-hidden="true" />
            {kindLabel(k)}
          </button>
        ))}
      </div>
      <div className="filter-links">
        {allRows.length > 0 && (
          <button type="button" className="linkbtn" onClick={exportCsv}>
            {t("history.exportCsv")}
          </button>
        )}
        {/* A browser-mode wallet already holds its whole history since its birthday, and the
            rescan this asks a wallet service for is exactly what that mode never contacts. */}
        {!recovering && !browserModeChosen() && (
          <button type="button" className="linkbtn" disabled={busy} onClick={() => { setFilterOpen(false); setAskRecover(true); }}>
            {busy ? t("history.starting") : t("history.recoverFull")}
          </button>
        )}
      </div>
      <RescanButton label={t("history.somethingMissing")} hint={t("history.rescanHint")} daaScore={daaScore} />
    </Sheet>
  );
  const recoverDialog = askRecover && (
    <RecoverHistoryDialog
      daaScore={loadStatusCache()?.daa_score ?? 0}
      known={knownBirthday()}
      onCancel={() => setAskRecover(false)}
      onConfirm={(birthday) => void recover(birthday)}
    />
  );

  // Keyed on the UNFILTERED sources: a search or filter that matches nothing is
  // reported inside the list view ("nothing matches"), not by hiding the filters.
  if (nothingYet) {
    return (
      <div className="card history">
        {header}
        <SkeletonRows loading={chain === null && !down} rows={5} label={t("app.loading")} />
        {chain === null && down ? (
          <p className="muted">{t("history.waitsForConnection")}</p>
        ) : arrivingZkas > 0 ? (
          <ArrivingRow amount={arrivingZkas} behind={!synced} />
        ) : chain !== null ? (
          <div className="history-empty">
            {/* Ghost rows: the shape of what will be here. */}
            <div className="ghost-rows" aria-hidden="true">
              <span /><span /><span />
            </div>
            <p className="muted">{recovering ? t("history.recovering") : t("history.empty")}</p>
          </div>
        ) : null}
        {err && <div className="msg err" role="alert">{err}</div>}
        {filterSheet}
        {recoverDialog}
      </div>
    );
  }
  return (
    <div className="card history">
      {header}
      {/* Wide screens have room for the filter as chips; the same state as the sheet. */}
      {allRows.length > 3 && (
        <div className="segmented history-chips" role="group" aria-label={t("history.filterAria")}>
          {(allRows.some((r) => r.voteAction) ? (["all", "received", "sent", "coinbase", "votes"] as const) : (["all", "received", "sent", "coinbase"] as const)).map((k) => (
            <button key={k} type="button" className={kindFilter === k ? "on" : ""} aria-pressed={kindFilter === k} onClick={() => setKindFilter(k)}>
              {kindLabel(k)}
            </button>
          ))}
        </div>
      )}
      {arrivingZkas > 0 && <ArrivingRow amount={arrivingZkas} behind={!synced} />}
      {recovering && (
        <p className="muted small" role="status">
          <span className="spin sm" /> {t("history.recovering")}
        </p>
      )}
      {/* ONE list, so ONE empty state. */}
      {(allRows.length > 0 || txs.length > 0) && merged.length === 0 && (
        <p className="muted small history-nomatch">
          {t("history.nothingMatches")}{" "}
          <button
            type="button"
            className="linkbtn"
            onClick={() => {
              setQ("");
              setKindFilter("all");
            }}
          >
            {t("history.showEverything")}
          </button>
        </p>
      )}
      <div className="txlist">
        {/* Device-recorded sends the chain scan has not caught up to yet sit on top;
            `notYetOnChain` keeps the two sources from showing the same payment twice. */}
        <HistoryList
          rows={merged}
          limit={showAll ? Infinity : HISTORY_PAGE}
          resetKey={`${listFilter}|${needle}`}
          foldVotes={listFilter !== "votes"}
          price={price}
          justSent={justSent}
          lookups={lookups}
          fmt={HISTORY_FMT}
          arriving={arrivingKeys}
          onOpen={setDetail}
        />
      </div>
      {/* The first page asks the daemon for HISTORY_PAGE rows, so "more" is also
          what it says it holds beyond them, not only what is on screen. */}
      {!showAll && (merged.length > HISTORY_PAGE || (chain?.total ?? 0) > allRows.length) && (
        <button type="button" className="linkbtn history-more" onClick={() => setShowAll(true)}>
          {(chain?.total ?? 0) > allRows.length ? t("history.showAllRows") : t("history.showAllN", { n: merged.length })}
        </button>
      )}
      {/* Showing everything the daemon will serve, and it still is not everything. Saying
          so beats a view that quietly stops. */}
      {showAll && (chain?.total ?? 0) > allRows.length && (
        <div style={{ marginTop: 14 }}>
          <p className="muted small">{t("history.truncated", { shown: allRows.length, total: chain?.total ?? 0 })}</p>
          {/* A real next page, via the daemon's `offset`. */}
          {loadingOlder && <SkeletonRows rows={3} label={t("history.loadingOlder")} />}
          <button
            type="button"
            className="linkbtn history-more"
            disabled={loadingOlder}
            onClick={() => {
              setLoadingOlder(true);
              void api
                .history(HISTORY_MAX, 180_000, allRows.length)
                .then((h) => setOlder((prev) => [...prev, ...(h.rows ?? [])]))
                .catch(() => {})
                .finally(() => setLoadingOlder(false));
            }}
          >
            {loadingOlder ? t("history.loadingOlder") : t("history.loadOlder")}
          </button>
        </div>
      )}
      {heldTxids > 0 && (
        <p className="muted small" style={{ marginTop: 14 }}>
          {t("history.held", { count: heldTxids, amount: hide ? MASK : formatAmount(heldZkas) })}
        </p>
      )}
      {detail && (
        <TxDetail
          row={detail}
          onClose={() => setDetail(null)}
          onLabelSaved={() => setLabelRevision((value) => value + 1)}
          onSendAgain={(addr) => {
            setDetail(null);
            onSendAnother?.(addr);
          }}
        />
      )}
      {err && <div className="msg err" role="alert">{err}</div>}
      {filterSheet}
      {recoverDialog}
    </div>
  );
});

/// The daemon this wallet talks to. Always reachable — not just when the hosted
/// service is down — because pointing it at your own `zkas-walletd` is how you
/// stop trusting ours at all, and that has to be one tap away, at any time.
/// Which wallet service (and through it, which node) this app talks to — the
/// phone/web equivalent of the desktop node picker, and titled so people
/// looking for "connect to my own node" actually find it. The URL is PROBED
/// before it is saved: saving an unreachable one used to reload the app
/// straight into "can't reach the wallet service" — the same wrong-address trap
/// the desktop app had with custom nodes, just softer.

/// Desktop only: which ZKas node the EMBEDDED wallet engine scans through.
/// The engine itself always runs in-app (seed never leaves this machine) —
/// this only picks where chain data comes from.
/// Lock the wallet without quitting the app, and nag a legacy cleartext wallet
/// into being encrypted. Locking stops the embedded daemon and drops the
/// passphrase, so what stays on disk cannot be spent.
function VaultSetting() {
  const { t } = useTranslation();
  const [state, setState] = useState<string | null>(null);
  const [askLock, setAskLock] = useState(false);
  useEffect(() => {
    vaultStatus()
      .then((v) => setState(v.state))
      .catch(() => {});
  }, []);
  if (state === null) return null;

  // Watch-only wallets hold no spending key: nothing to encrypt, nothing to back
  // up. Every other state gets the backup option — including an unencrypted
  // wallet, whose seed is exactly the one most worth getting a copy of.
  const watchOnly = state === "watchonly";

  return (
    <div className="card">
      <h2>{t("vaultSetting.title")}</h2>

      {state === "plaintext" && (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            <Trans i18nKey="vaultSetting.plaintextWarning" components={{ b: <b /> }} />
          </p>
          <button
            className="btn"
            onClick={() => {
              // Plaintext wallets boot straight into the app (they are usable and
              // we must not lock anyone out of their money), so ask for the setup
              // screen explicitly rather than relying on the boot check.
              sessionStorage.setItem("vault_setup", "1");
              location.reload();
            }}
          >
            {t("vaultSetting.setPassphrase")}
          </button>
          <div style={{ height: 1, background: "var(--border)", margin: "18px 0" }} />
        </>
      )}

      {state === "encrypted" && (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {t("vaultSetting.lockingNote")}
          </p>
          <button className="btn ghost" onClick={() => setAskLock(true)}>
            {t("vaultSetting.lockWallet")}
          </button>
          <div style={{ height: 1, background: "var(--border)", margin: "18px 0" }} />
        </>
      )}

      {watchOnly ? <DeviceSeedBackup /> : <BackupWallet />}

      {askLock && (
        <ConfirmDialog
          title={t("vaultSetting.lockTitle")}
          body={t("vaultSetting.lockBody")}
          confirmLabel={t("vaultSetting.lockConfirm")}
          onConfirm={async () => {
            await lockVault().catch(() => {});
            location.reload();
          }}
          onCancel={() => setAskLock(false)}
        />
      )}
    </div>
  );
}

/// Turn the app lock on/off: a PIN (or passphrase) that ENCRYPTS this device's
/// spending key, rather than merely hiding the screen.
///
/// This is the phone's real protection: the seed lives in this app's storage, so
/// a lock that only hid the UI would leave it readable to anyone with the
/// device's data or a backup of it. Sealed, a locked app holds nothing spendable.
/// Android only: an opt-in periodic native wake (~every 15 min) that keeps the
/// Automatic note consolidation. While on, the app occasionally merges the oldest
/// notes in the background — a device-signed self-payment over the ordinary
/// prepare/verify/sign path, never something the server can do — so the whole
/// balance keeps fitting one payment (a payment spends at most `MAX_NOTES_PER_TX`
/// notes). Each merge costs a small network fee, so a user who would rather pay
/// that on their own schedule can turn it off and consolidate manually. Default
/// on: a wallet that quietly stops being able to pay is a worse surprise than an
/// occasional background fee. The switch is the same flag `useMaintenance` reads,
/// so turning it off makes the next maintenance tick skip with `disabled`.
function AutoConsolidationCard() {
  const { t } = useTranslation();
  const [on, setOn] = useState(isMaintenanceEnabled());
  const toggle = () => {
    const next = !on;
    setMaintenanceEnabled(next);
    setOn(next);
  };
  return (
    <div className="card">
      <h2>{t("autoConsolidationCard.title")}</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        <Trans i18nKey="autoConsolidationCard.intro" components={{ b: <b /> }} />
      </p>
      <button className={"btn small" + (on ? " ghost" : "")} onClick={toggle}>
        {on ? t("autoConsolidationCard.turnOff") : t("autoConsolidationCard.turnOn")}
      </button>
      {!on && (
        <p className="muted small" style={{ marginTop: 8 }}>
          <Trans i18nKey="autoConsolidationCard.offNote" components={{ b: <b /> }} />
        </p>
      )}
    </div>
  );
}

/// Short state for the Network privacy row's collapsed summary.
function networkPrivacyLabel(): string {
  if (embeddedChosen()) return i18n.t("networkPrivacyLabel.phone");
  if (browserModeChosen()) return i18n.t("connectionButton.labelBrowser");
  const base = getBase();
  if (isOnionAddress(base)) return i18n.t("networkPrivacyLabel.tor");
  if (!base || /wallet\.zkas\.info/i.test(base) || base.endsWith("/daemon")) return i18n.t("networkPrivacyLabel.public");
  return i18n.t("networkPrivacyLabel.custom");
}

/// Explains the network-level privacy choices and how to reach each. On a shielded
/// chain your amounts and payments are already hidden on-chain; what a wallet
/// service can still learn is that SOME IP is asking about a given viewing key. The
/// choice of service is what controls that, so it belongs in plain sight.
/// One `label: value` row of the diagnostics table. Kept out of the component so the same
/// rows render on screen and serialise into the Copy text from one definition — a debug panel
/// whose copied text differs from what the reporter is looking at wastes everyone's time.
export function diagRows(status: Status | null): [string, string][] {
  const r = syncRate();
  const rows: [string, string][] = [];
  // Labels and values from diagRow.* (keys built here, so i18n-audit does not see them used).
  const say = (k: string, v?: Record<string, unknown>) => i18n.t(`diagRow.${k}`, v);
  const yesNo = (v: boolean | undefined) => (v === undefined ? say("notReported") : v ? say("yes") : say("no"));
  const base = getBase();
  rows.push([say("service"), base || say("defaultService")]);
  rows.push([say("serviceKind"), networkPrivacyLabel()]);
  if (status) {
    const tip = Math.max(status.daa_score, status.chain_len);
    rows.push([say("chainTip"), fmtCount(tip)]);
    rows.push([say("scanned"), fmtCount(status.scanned_blocks)]);
    // `behind` counts the ~200 blocks walletd never ingests until they settle (payments in
    // them show as pending at once); `lag` is the catching up actually left to do.
    rows.push([say("behind"), say("behindValue", { n: fmtCount(r.behind), held: fmtCount(Math.min(r.behind, SETTLE_MARGIN)) })]);
    rows.push([say("lag"), say("blocks", { n: fmtCount(r.lag) })]);
    // The three numbers the old view was missing entirely, and the reason it was useless
    // against a hosted daemon: whether this is moving, how fast, and when it lands.
    rows.push([say("speed"), r.stalled ? say("stalled") : fmtRate(r.blocksPerSec)]);
    rows.push([say("eta"), r.stalled ? "—" : fmtDuration(r.etaSecs)]);
    rows.push([say("measuredOver"), r.samples < 2 ? say("collecting") : say("window", { span: fmtDuration(r.windowSecs), n: fmtCount(r.samples) })]);
    rows.push([say("nodeReachable"), yesNo(status.node_connected)]);
    rows.push([say("synced"), yesNo(status.synced)]);
    if (status.spend_ready !== undefined) rows.push([say("canSend"), yesNo(status.spend_ready)]);
    if (status.loading) rows.push([say("daemonState"), say("opening")]);
    if (status.warming) {
      const pct = status.warming_pct !== undefined ? ` ${formatPercent(status.warming_pct, 1)}` : "";
      const eta = status.warming_eta_secs !== undefined ? ` · ${say("left", { time: fmtDuration(status.warming_eta_secs) })}` : "";
      rows.push([say("spendIndex"), `${say("running")}${pct}${eta}`]);
      if (status.warming_done_leaves !== undefined && status.warming_total_leaves !== undefined) {
        rows.push([`  ${say("leaves")}`, `${fmtCount(status.warming_done_leaves)} / ${fmtCount(status.warming_total_leaves)}`]);
      }
    }
    // Coins (notes) the wallet holds. Some engines report 0 here while the balance is not 0
    // (the count is not kept in that mode); "0" beside a balance reads as "my coins are gone",
    // so the row is left out rather than shown wrong.
    const bal = parseFloat(status.balance_fc || "0");
    if (status.note_count !== undefined && (status.note_count > 0 || !(bal > 0))) rows.push([say("notes"), fmtCount(status.note_count)]);
    // The engine is always handed the VIEWING key only: that is the design, not a fault. What
    // matters to the owner is where the spending key is, so the row says both.
    if (status.watch_only) rows.push([say("engineHolds"), isWatchOnly() ? say("engineHoldsViewOnly") : say("engineHoldsViewKey")]);
    if (status.missing_history) {
      rows.push([say("missingHistory"), say("missingHistoryValue", { daa: status.history_from_daa !== undefined ? fmtCount(status.history_from_daa) : "?" })]);
    }
    // The network's name in words, not the daemon's identifier ("mainnet").
    rows.push([say("network"), status.network === "mainnet" ? i18n.t("addressView.mainnet") : say("networkTest")]);
    const cf = status.chain_files;
    if (cf) {
      rows.push([say("chainFiles"), cf.disabled ? say("chainFilesOff", { source: cf.source }) : cf.source]);
      rows.push([`  ${say("servedFromFiles")}`, say("servedValue", { pages: fmtCount(cf.pages_served), segments: fmtCount(cf.segments_loaded), mb: formatNumber(cf.downloaded_mb) })]);
      if (cf.refetched_segments > 0) rows.push([`  ${say("refetched")}`, say("refetchedValue", { n: fmtCount(cf.refetched_segments) })]);
    }
    if (status.error) rows.push([say("daemonError"), failureText(status.error)]);
  } else {
    rows.push([say("status"), say("noAnswer")]);
  }
  rows.push([say("app"), `${APP_VERSION} · ${isNative() ? say("kindNative") : isDesktop() ? say("kindDesktop") : say("kindWeb")}`]);
  return rows;
}

function DebugLogsCard({ status, flat = false }: { status: Status | null; flat?: boolean }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(embeddedDebugChosen());
  const [text, setText] = useState("");
  const [shown, setShown] = useState(false);
  // Re-render on a cadence so the rate and ETA move while the card is open. The status poll
  // updates `status`, but the DERIVED rate changes between polls too (the window slides), and
  // a diagnostics panel whose numbers freeze is the thing being fixed here.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!shown) return;
    const id = globalThis.setInterval(() => tick((n) => n + 1), 1000);
    return () => globalThis.clearInterval(id);
  }, [shown]);

  // The engine section is for ANY wallet running its own engine in-process — the desktop
  // shell does, and that is the configuration whose log was a single startup line.
  const engine = embeddedAvailable() || isDesktop();
  const rows = diagRows(status);
  const rate = syncRate();
  // The summary carries the one fact worth seeing without opening the card.
  const summary = !status
    ? t("debugLogsCard.normal")
    : rate.stalled
      ? t("debugLogsCard.sumStalled")
      : rate.lag === 0 && status.synced
        ? t("debugLogsCard.sumUpToDate")
        : t("debugLogsCard.sumBehind", { lag: fmtCount(rate.lag), rate: fmtRate(rate.blocksPerSec) });

  const report = () => rows.map(([k, v]) => `${k.padEnd(24)} ${v}`).join("\n");
  const toggle = async (v: boolean) => {
    setOn(v);
    setEmbeddedDebug(v);
    // Two different engines behind the same switch: the Android/iOS plugin, and the desktop
    // shell's in-process walletd reached over a Tauri command.
    if (embeddedAvailable()) await setEngineDebugLogs(v);
    if (isDesktop()) await desktopServices.setEngineLogLevel(v).catch(() => {});
  };
  // One boundary for both engines: `engineLogs()` reads the mobile plugin or the desktop
  // bridge and scrubs wallet tokens either way. The view must not read logs by any other
  // route — see `log-token-redaction.test.ts`.
  const show = async () => { setText(await engineLogs()); setShown(true); };
  const copyAll = () => void copyText(`${report()}\n\n${text || t("diagRow.noEngineLog")}`);

  const body = (
    <>
      <div className="stack">
        <table className="mono small" style={{ width: "100%", borderCollapse: "collapse" }}>
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <td className="muted" style={{ padding: "2px 10px 2px 0", verticalAlign: "top" }}>{k}</td>
                <td style={{ padding: "2px 0", wordBreak: "break-all" }}>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button className="btn ghost small" onClick={() => void copyAll()}>{t("debugLogsCard.copy")}</button>
          <button className="btn small" data-diag="open-diagnostics" onClick={() => { location.hash = "#/diagnostics"; }}>{t("diagnostics.open")}</button>
        </div>
        <p className="muted small" style={{ margin: 0 }}>{t("diagnostics.openHint")}</p>
      </div>
      <LogPartsSection engine={engine} />
      {engine && <DebugLogsEngineSection on={on} toggle={toggle} show={show} shown={shown} text={text} />}
    </>
  );
  // Settings > About > Help and logs is a page of its own: no accordion inside a page.
  if (flat) return body;
  return (
    <Collapsible title={t("debugLogsCard.title")} summary={summary}>
      {body}
    </Collapsible>
  );
}

/// Settings → Debug logs → Log parts: switch off the parts of the logs you do not need, so the
/// ones you do are not pushed out. Warnings and errors are always kept (see diag/parts.ts).
function LogPartsSection({ engine }: { engine: boolean }) {
  const { t } = useTranslation();
  const [, bump] = useState(0);
  const label: Record<LogPart, string> = {
    sync: t("logParts.sync"),
    files: t("logParts.files"),
    send: t("logParts.send"),
    node: t("logParts.node"),
    ui: t("logParts.ui"),
    net: t("logParts.net"),
    app: t("logParts.app"),
    libs: t("logParts.libs"),
  };
  // The engine-only parts mean nothing without an engine in this app.
  const parts = LOG_PARTS.filter((p) => engine || !["files", "node", "libs"].includes(p));
  return (
    <div className="stack" style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
      <b>{t("logParts.title")}</b>
      <span className="muted small">{t("logParts.hint")}</span>
      <div className="row" style={{ gap: 14, flexWrap: "wrap" }}>
        {parts.map((p) => (
          <label key={p} className="row small" style={{ gap: 6, cursor: "pointer" }}>
            <input type="checkbox" checked={partEnabled(p)} onChange={(e) => { setPartEnabled(p, e.target.checked); bump((n) => n + 1); }} />
            {label[p]}
          </label>
        ))}
      </div>
    </div>
  );
}

/// The on-device engine half — only mounted when there IS an engine. Split out so the
/// diagnostics above render for every user, which is the whole point of the change: a desktop
/// or web wallet against a hosted daemon has no engine, and used to get an empty card.
export function DebugLogsEngineSection(props: {
  on: boolean;
  toggle: (v: boolean) => Promise<void>;
  show: () => Promise<void>;
  shown: boolean;
  text: string;
}) {
  const { t } = useTranslation();
  const { on, toggle, show, shown, text } = props;
  // Transport noise (h2/hyper/tonic DEBUG frames) collapsed by default; "Show all" restores it.
  const [showAll, setShowAll] = useState(false);
  const collapsed = useMemo(() => collapseTransportNoise(text, (n) => t("debugLogsCard.transportHidden", { n: fmtCount(n) })), [text, t]);
  const viewText = showAll ? text : collapsed.text;
  return (
    <div className="stack" style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
      <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={on} style={{ marginTop: 3 }} onChange={(e) => void toggle(e.target.checked)} />
        <span><b>{t("debugLogsCard.verboseLabel")}</b><br /><span className="muted small">{t("debugLogsCard.verboseHint")}</span></span>
      </label>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button className="btn small" onClick={() => void show()}>{t("debugLogsCard.showLogs")}</button>
        {text && <button className="btn ghost small" onClick={() => void copyText(viewText)}>{t("debugLogsCard.copy")}</button>}
      </div>
      {shown && collapsed.hidden > 0 && (
        <label className="row small" style={{ gap: 6, cursor: "pointer" }}>
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
          {t("debugLogsCard.showAllLines", { n: fmtCount(collapsed.hidden) })}
        </label>
      )}
      {shown && (
        <pre className="mono small" data-testid="engine-log" style={{ maxHeight: 320, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-all", padding: 8, borderRadius: 8, border: "1px solid var(--border)" }}>{viewText || t("debugLogsCard.noLogs")}</pre>
      )}
    </div>
  );
}

/// Private sends: strip the sender-recoverable ciphertext from this wallet's payments.
///
/// Off by default, and it must stay that way: it trades away the two things users ask
/// for most (history that survives a restore, and a payment you can prove) for one
/// thing a minority genuinely needs (a payment that nobody holding the viewing key can
/// ever read). The copy states the trade instead of selling the feature.
/// Settings > Security > Advanced > Keep sent payments in history (A2 3.6 row 9).
///
/// The same daemon flag as before, `private_sends`, with the switch worded as the positive:
/// switch On == `private_sends` false (the default, unchanged). Turning it off is the
/// permanent trade, so it says the cost and asks first; turning it back on applies at once.
function PrivateSendsCard({ on }: { on: boolean }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(on);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ask, setAsk] = useState(false);
  const set = async (privateSends: boolean) => {
    setBusy(true);
    setErr("");
    try {
      const r = await api.setPrivateSends(privateSends);
      setValue(r.privateSends);
      setAsk(false);
    } catch (e) {
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="srows keep-history">
      <SwitchRow
        label={t("settingsHome.keepHistory")}
        help={t("keepHistory.intro")}
        on={!value}
        disabled={busy}
        onChange={(keep) => {
          if (keep) void set(false);
          else setAsk(true);
        }}
      />
      {ask && (
        <div className="msg warn keep-history-ask" role="alert">
          <p style={{ marginTop: 0 }}>{t("keepHistory.cost")}</p>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn danger" disabled={busy} onClick={() => void set(true)}>
              {busy ? <span className="spin" /> : t("keepHistory.turnOff")}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setAsk(false)}>
              {t("keepHistory.cancel")}
            </button>
          </div>
        </div>
      )}
      {err && <div className="msg err">{err}</div>}
    </div>
  );
}

/// daemon-side scan warm and posts a local notification when a payment lands
/// while the app is closed (see bgsync.ts). Off by default — a convenience worth
/// a little battery is the user's to choose, not ours to take.
/**
 * Asked once per switch to "run on this phone", because that is the switch that makes it
 * matter: the wallet is now its own daemon, and Android decides when it gets to run.
 *
 * WorkManager's ~15 minute period is a request. In Doze, Android defers periodic work to
 * maintenance windows that stretch from minutes to hours, so an on-device wallet is stale
 * every time it is opened — the wait we removed on the hosted side, reappearing here. The
 * battery-optimisation exemption is the only cure and only the user can grant it.
 *
 * Deliberately NOT once-ever: the user asked to be prompted on every switch to on-device,
 * with an explicit way out. So it latches on two things only — actually holding the
 * exemption (nothing left to ask) and "Don't ask again" (they said so). "Not now" leaves
 * both alone, so the next switch asks again.
 *
 * The switch reloads the app, so the request is left as a marker and collected on boot.
 */
/**
 * Keeps the user's OTHER wallets loaded and at the tip, so switching does not pay a cold
 * restore. Renders nothing; it exists to own the lifecycle. See `prewarm.ts`.
 */
function Prewarm() {
  useEffect(() => {
    startPrewarm();
    return stopPrewarm;
  }, []);
  return null;
}

function BackgroundPermissionPrompt() {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!takeBackgroundPromptPending()) return;
    let alive = true;
    void bgShouldPromptForBackground().then((should) => {
      if (alive && should) setShow(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  if (!show) return null;
  const close = () => setShow(false);
  const allow = async () => {
    const shown = await bgRequestBackground();
    // A device with no such screen must not be told we asked for something.
    if (!shown) {
      setNote(t("backgroundPermission.noScreen"));
      return;
    }
    close();
  };
  const never = async () => {
    await bgSuppressPrompt(true);
    close();
  };
  return screenPortal(
    <div className="modalwrap" onClick={close}>
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{t("backgroundPermission.title")}</h2>
        <p className="muted small">{t("backgroundPermission.body")}</p>
        {note && <div className="msg">{note}</div>}
        <div className="dialog-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
          <button className="btn" onClick={() => void allow()}>{t("backgroundPermission.enable")}</button>
          <button className="btn ghost" onClick={close}>{t("backgroundPermission.later")}</button>
          <button className="btn ghost" onClick={() => void never()}>{t("backgroundPermission.never")}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function BackgroundSyncCard() {
  const { t } = useTranslation();
  const [on, setOn] = useState(bgSyncEnabled());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!bgSyncAvailable()) return null;
  const toggle = async () => {
    setBusy(true);
    setErr("");
    try {
      if (on) {
        await bgSyncDisable();
        setOn(false);
      } else {
        await bgSyncEnable();
        setOn(true);
      }
    } catch (e) {
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h2>{t("backgroundSyncCard.title")}</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("backgroundSyncCard.intro")}
      </p>
      <button className={"btn small" + (on ? " ghost" : "")} disabled={busy} onClick={toggle}>
        {busy ? "…" : on ? t("backgroundSyncCard.turnOff") : t("backgroundSyncCard.turnOn")}
      </button>
      {on && (
        <p className="muted small" style={{ marginTop: 8 }}>
          {t("backgroundSyncCard.onNote")}
        </p>
      )}
      {err && <div className="msg err">{err}</div>}
    </div>
  );
}

// Sits inside the "App lock is on" panel: link the lock secret to this device's
// fingerprint, or unlink it. Renders nothing when there is no usable biometric hardware
// (or on the web build), so the option only appears where it can actually work.
function BiometricToggle() {
  const { t } = useTranslation();
  const [available, setAvailable] = useState(false);
  const [on, setOn] = useState(isBiometricConfigured());
  const [mode, setMode] = useState<"idle" | "enable">("idle");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pin = lockKind() === "pin";
  const [tries, setTries] = useState(0);
  const wait = useLockWait(tries);

  useEffect(() => {
    let alive = true;
    void isBiometricAvailable().then((a) => {
      if (alive) setAvailable(a);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!available) return null;

  const enable = async () => {
    setErr("");
    setBusy(true);
    try {
      // enableBiometricUnlock verifies the secret before storing it.
      if (await enableBiometricUnlock(secret)) {
        setOn(true);
        setMode("idle");
        setSecret("");
      } else {
        setErr(pin ? t("biometricToggle.wrongPin") : t("biometricToggle.wrongPassphrase"));
      }
    } catch (e) {
      if (!(e instanceof LockThrottled)) setErr(failureText(e));
    } finally {
      setBusy(false);
      setTries((n) => n + 1);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      await disableBiometricUnlock();
      setOn(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ margin: "10px 0", paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
      {mode === "enable" ? (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {pin ? t("biometricToggle.linkIntroPin") : t("biometricToggle.linkIntroPassphrase")}
          </p>
          <input
            type="password"
            inputMode={pin ? "numeric" : "text"}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={pin ? t("biometricToggle.currentPin") : t("biometricToggle.currentPassphrase")}
          />
          {err && wait <= 0 && <div className="msg err">{err}</div>}
          <LockWaitNotice waitMs={wait} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn" onClick={enable} disabled={busy || !secret || wait > 0}>
              {busy ? t("biometricToggle.linking") : t("biometricToggle.enable")}
            </button>
            <button
              className="btn ghost"
              onClick={() => {
                setMode("idle");
                setSecret("");
                setErr("");
              }}
              disabled={busy}
            >
              {t("biometricToggle.cancel")}
            </button>
          </div>
        </>
      ) : on ? (
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="small">
            <Trans i18nKey="biometricToggle.isOn" components={{ b: <b /> }} />
          </span>
          <button className="btn ghost small" onClick={disable} disabled={busy}>
            {t("biometricToggle.turnOff")}
          </button>
        </div>
      ) : (
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="small muted">{pin ? t("biometricToggle.offerPin") : t("biometricToggle.offerPassphrase")}</span>
          <button className="btn small" onClick={() => setMode("enable")}>
            {t("biometricToggle.enable")}
          </button>
        </div>
      )}
    </div>
  );
}


export function AppLockSetting() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(isLockEnabled());
  const [kind, setKind] = useState<"pin" | "passphrase">("pin");
  const [secret, setSecret] = useState("");
  const [confirmSecret, setConfirmSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"idle" | "enable" | "disable">("idle");
  const [tries, setTries] = useState(0);
  const wait = useLockWait(tries);
  // Offer "also enable fingerprint" in the same step as setting the PIN, when the device
  // has usable biometric hardware — so a new user opts in once instead of hunting Settings.
  const [bioAvail, setBioAvail] = useState(false);
  const [alsoBio, setAlsoBio] = useState(true);
  useEffect(() => {
    let alive = true;
    void isBiometricAvailable().then((a) => {
      if (alive) setBioAvail(a);
    });
    return () => {
      alive = false;
    };
  }, []);

  // 6 digits, not 4: the seal is only as strong as what derives it, and a
  // 4-digit PIN is 10,000 guesses to anyone who copies the encrypted blob off
  // the device. Even 6 is a device-theft deterrent rather than real key
  // strength — which is why the UI says so and offers a passphrase.
  const minLen = kind === "pin" ? 6 : 8;

  const enable = async () => {
    setErr("");
    // Digits only for a PIN: one with a letter in it cannot be typed on the lock screen's pad,
    // which leaves only "Erase this device".
    if (secret.length < minLen || (kind === "pin" && !/^[0-9]+$/.test(secret))) return setErr(kind === "pin" ? t("appLockSetting.minDigits", { n: minLen }) : t("appLockSetting.minChars", { n: minLen }));
    if (secret !== confirmSecret) return setErr(t("appLockSetting.mismatch"));
    setBusy(true);
    try {
      // Seals EVERY wallet on this device, not just the active one.
      await enableLock(secret, kind);
      // If they opted into fingerprint here, bind it now with the secret in hand — a
      // failed/declined scan just leaves them PIN-only, which is a fine state to be in.
      if (bioAvail && alsoBio) await enableBiometricUnlock(secret);
      setEnabled(true);
      setMode("idle");
      setSecret("");
      setConfirmSecret("");
    } catch (e) {
      // A watch-only device holds a viewing key and no seed, so there is nothing
      // a lock could protect. Say so, rather than reporting success for a record
      // that seals nothing and that isLockEnabled correctly ignores.
      setErr(e instanceof NothingToLock ? t("appLockSetting.nothingToLock") : failureText(e));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setErr("");
    setBusy(true);
    try {
      if (!(await disableLock(secret))) {
        setErr(t("appLockSetting.wrongSecret"));
        return;
      }
      // The stored fingerprint secret unsealed the lock we just removed — drop it too,
      // or a fingerprint would keep releasing a secret that no longer protects anything.
      await disableBiometricUnlock();
      setEnabled(false);
      setMode("idle");
      setSecret("");
    } catch (e) {
      if (!(e instanceof LockThrottled)) setErr(failureText(e));
    } finally {
      setBusy(false);
      setTries((n) => n + 1);
    }
  };

  return (
    <div className="card">
      <h2>{t("appLockSetting.title")}</h2>
      {mode === "enable" ? (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            <Trans i18nKey="appLockSetting.enableIntro" components={{ b: <b /> }} />
          </p>
          <div style={{ display: "flex", gap: 14, margin: "8px 0 4px", flexWrap: "wrap" }}>
            <label className="choice" style={{ margin: 0 }}>
              <input type="radio" checked={kind === "pin"} onChange={() => setKind("pin")} /> <span>{t("appLockSetting.pin")}</span>
            </label>
            <label className="choice" style={{ margin: 0 }}>
              <input type="radio" checked={kind === "passphrase"} onChange={() => setKind("passphrase")} />{" "}
              <span>{t("appLockSetting.passphrase")}</span>
            </label>
          </div>
          <label>{kind === "pin" ? t("appLockSetting.pin") : t("appLockSetting.passphrase")}</label>
          <input
            type="password"
            inputMode={kind === "pin" ? "numeric" : "text"}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={kind === "pin" ? t("appLockSetting.atLeastDigits", { n: minLen }) : t("appLockSetting.atLeastChars", { n: minLen })}
          />
          <label>{t("appLockSetting.confirm")}</label>
          <input
            type="password"
            inputMode={kind === "pin" ? "numeric" : "text"}
            value={confirmSecret}
            onChange={(e) => setConfirmSecret(e.target.value)}
            placeholder={t("appLockSetting.enterAgain")}
          />
          {bioAvail && (
            <label className="choice" style={{ margin: "10px 0 4px", display: "flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={alsoBio} onChange={(e) => setAlsoBio(e.target.checked)} />
              <span className="small">
                {kind === "pin" ? t("appLockSetting.alsoBioPin") : t("appLockSetting.alsoBioPassphrase")}
              </span>
            </label>
          )}
          {err && <div className="msg err">{err}</div>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn" onClick={enable} disabled={busy || !secret}>
              {busy ? t("appLockSetting.encrypting") : t("appLockSetting.turnOn")}
            </button>
            <button className="btn ghost" onClick={() => setMode("idle")} disabled={busy}>
              {t("appLockSetting.cancel")}
            </button>
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>
            {kind === "pin" ? t("appLockSetting.backupFirstPin") : t("appLockSetting.backupFirstPassphrase")}
          </p>
          {kind === "pin" && (
            <p className="muted small">
              {t("appLockSetting.pinStrength")}
          </p>
          )}
        </>
      ) : mode === "disable" ? (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {lockKind() === "pin" ? t("appLockSetting.disableIntroPin") : t("appLockSetting.disableIntroPassphrase")}
          </p>
          <input
            type="password"
            inputMode={lockKind() === "pin" ? "numeric" : "text"}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={lockKind() === "pin" ? t("appLockSetting.currentPin") : t("appLockSetting.currentPassphrase")}
          />
          {err && wait <= 0 && <div className="msg err">{err}</div>}
          <LockWaitNotice waitMs={wait} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn ghost" onClick={disable} disabled={busy || !secret || wait > 0}>
              {busy ? t("appLockSetting.removing") : t("appLockSetting.turnOff")}
            </button>
            <button className="btn ghost" onClick={() => setMode("idle")} disabled={busy}>
              {t("appLockSetting.cancel")}
            </button>
          </div>
        </>
      ) : enabled ? (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {lockKind() === "pin" ? (
              <Trans i18nKey="appLockSetting.onNotePin" components={{ b: <b /> }} />
            ) : (
              <Trans i18nKey="appLockSetting.onNotePassphrase" components={{ b: <b /> }} />
            )}
          </p>
          {/* Fingerprint, PIN for payments and Lock after are rows of their own in
              Settings > Security (A2 3.6 rows 2-6). */}
          <button className="btn ghost" onClick={() => setMode("disable")}>
            {t("appLockSetting.turnOff")}
          </button>
        </>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            <Trans i18nKey="appLockSetting.offIntro" components={{ b: <b /> }} />
          </p>
          <button className="btn" onClick={() => setMode("enable")}>
            {t("appLockSetting.setSecret")}
          </button>
        </>
      )}
    </div>
  );
}

/// Settings > Security > Advanced > Lock after: four choices instead of a number (A2 C14).
/// At once = 0, 90 seconds = nothing stored (the default, `DEFAULT_LOCK_AFTER_S` away only),
/// 5 minutes = 300, 30 minutes = 1800. Any other number already stored stays as it is and shows
/// as "Custom"; nothing is rewritten unless the user picks a choice.
function LockAfterSetting() {
  const { t } = useTranslation();
  const [value, setValue] = useState<number | null>(() => lockAfterSetting());
  const choices: { v: number | null; label: string }[] = [
    { v: 0, label: t("settingsHome.atOnce") },
    { v: null, label: t("settingsHome.after90s") },
    { v: 300, label: t("settingsHome.after5m") },
    { v: 1800, label: t("settingsHome.after30m") },
  ];
  const custom = value !== null && !choices.some((c) => c.v === value);
  return (
    <div className="srows" role="radiogroup" aria-label={t("settingsHome.lockAfter")}>
      {choices.map((c) => (
        <label key={String(c.v)} className="srow srow-switch">
          <span className="srow-text"><span className="srow-label">{c.label}</span></span>
          <input
            type="radio"
            name="lock-after"
            checked={value === c.v}
            onChange={() => {
              setLockAfterSetting(c.v);
              setValue(lockAfterSetting());
            }}
          />
        </label>
      ))}
      {custom && (
        <label className="srow srow-switch">
          <span className="srow-text"><span className="srow-label">{t("settingsHome.custom", { n: value })}</span></span>
          <input type="radio" name="lock-after" checked readOnly />
        </label>
      )}
    </div>
  );
}

/// Forget this device's wallet so the app offers onboarding again — create a new
/// one, restore a backup, or import a seed.
///
/// Exists because the wallet is remembered across launches (by design: nobody
/// wants to re-import every morning), which also means a user who wants a
/// DIFFERENT wallet has no way out — their old one is simply loaded again every
/// start. Guarded hard: without a backup or seed phrase, the funds in the
/// forgotten wallet are unreachable from this machine.
/// Set when "Remove wallet" could not delete the wallet on its service; said once after the reload.
const REMOVE_NOTICE_KEY = "zkas_remove_service_failed";

export function SwitchWallet() {
  const { t } = useTranslation();
  const [, bump] = useState(0);
  const [askRemove, setAskRemove] = useState<WalletRef | null>(null);
  /// The wallet to remove once the typed PIN has been given (an app lock is on).
  const [removeGate, setRemoveGate] = useState<WalletRef | null>(null);
  /// "Remove" was refused: this wallet's phrase was never backed up.
  const [removeNeedsBackup, setRemoveNeedsBackup] = useState(false);
  const [renaming, setRenaming] = useState<WalletRef | null>(null);
  const [err, setErr] = useState("");
  /// Which add is in flight, so a second tap is refused. Each one mints a
  /// wallet, and nothing else on this card says work is happening.
  const [adding, setAdding] = useState<null | "account">(null);
  useEffect(() => {
    const h = () => bump((n) => n + 1);
    window.addEventListener("wallets-changed", h);
    return () => window.removeEventListener("wallets-changed", h);
  }, []);

  const removeWallet = async (w: WalletRef) => {
    try {
      const rest = listWallets().filter((x) => x.token !== w.token);
      // The key this wallet is held by, read while it is still here (after the typed PIN when a
      // lock is on): the seed, or a view-only wallet's viewing key.
      const seed = w.token === activeToken() ? getDeviceSeed() : readLocal(`device_seed_${w.token}`) ?? "";
      const viewKey = w.token === activeToken() ? watchKey() : "";
      // Before anything is deleted: a key parked under this wallet that is not provably its own
      // (another wallet's, or a lost one) is kept (lib/strayrescue.ts).
      await keepUnprovenStrays(w.token, w.address ?? "").catch(() => 0);
      // The wallet service keeps this wallet's viewing key, scan and history under its token
      // until told to delete them (owner ledger: the app never called the delete route, so
      // "Remove wallet" left them on the server). Hosted or an own server only: the phone and
      // desktop engines' files are this device's, and the browser engine talks to no service.
      // A failure does not stop the removal here; it is said after the reload.
      if (!browserModeChosen() && !embeddedChosen() && !(isDesktop() && localEngine())) {
        try {
          const fvk = seed ? await fvkHex(seed) : viewKey;
          if (fvk) await api.deleteWallet(fvk, w.token);
        } catch (e) {
          writeLocal(REMOVE_NOTICE_KEY, failureText(e));
        }
      }
      // Desktop owns its daemon, so delete the wallet file there too.
      if (isDesktop()) await forgetWallet(w.token);
      // The private messages this wallet's chat identity holds, BEFORE the seed goes: the
      // identity is derived from it, so once wipeWalletState removes the seed there is no way to
      // name the rows to delete.
      try {
        if (seed) {
          // Loaded here, not with the wallet screen: chat's client is its own chunk.
          const [{ ensureChatEngine }, { forgetDmsFor }] = await Promise.all([import("./chatclient"), import("./lib/chatstore")]);
          const engine = await ensureChatEngine();
          const id = await engine.chatIdentity(seed, 0);
          await forgetDmsFor(id.pubkey_hex);
        }
      } catch {
        /* no seed, no engine, or a watch-only wallet: nothing keyed to drop */
      }
      wipeWalletState(w.token);
      forgetWalletLock(w.token);
      // Its balance baseline and arrival records go too: a new wallet under a
      // recycled token must not inherit another wallet's income.
      forgetReceipts(w.token);
      unregisterWallet(w.token);
      // The master phrase IS the key of every account derived from it. It must survive while
      // sibling accounts remain; once the last phrase-derived wallet is removed it goes too
      // (plaintext, fallback flag, and sealed). removeLocal: a blocked store must not stop this
      // halfway.
      if (!listAllWallets().some((x) => accountOf(x.token) !== null)) {
        removeLocal("device_mnemonic");
        removeLocal("mnemonic_unsealed");
        forgetMnemonicLock();
      }
      // Fall back to another wallet if one exists, rather than dumping the
      // user into onboarding when they still have wallets left.
      if (rest.length > 0) switchWallet(rest[0].token);
      location.reload();
    } catch (e) {
      setErr(failureText(e));
    }
  };

  const active = activeToken();
  const wallets = listWallets();

  return (
    <div className="card">
      <h2>{t("switchWallet.title")}</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("switchWallet.intro")}
      </p>

      {wallets.map((w) => (
        <div key={w.token} className="contact-row">
          <div className="avatar" style={w.token === active ? undefined : { opacity: 0.45 }}>
            {(w.label.match(/\d+/)?.[0] ?? w.label.slice(0, 1)).toString()}
          </div>
          <div className="contact-main">
            <div className="contact-name">
              {w.label} {w.token === active && <span className="muted small">{t("switchWallet.active")}</span>}
            </div>
            {accountOf(w.token) !== null && (
                <div className="muted small">{t("switchWallet.account", { n: accountOf(w.token)! + 1 })}</div>
              )}
              {w.address && <div className="contact-addr">{w.address}</div>}
          </div>
          {w.token === active ? (
            <button className="linkbtn" onClick={() => setRenaming(w)}>
              {t("switchWallet.rename")}
            </button>
          ) : (
            <button
              className="linkbtn"
              onClick={() => {
                switchWallet(w.token);
                location.reload();
              }}
            >
              {t("switchWallet.switch")}
            </button>
          )}
        </div>
      ))}

      {err && <div className="msg err">{err}</div>}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
        {/* Only offer an ACCOUNT when this device actually has a recovery phrase to
            derive it from. Without that gate (it existed on the other switcher but
            not here) a hex-seed device showed "Add account", which silently created a
            SEPARATE wallet with a brand-new phrase — reported as "I added an account
            with one seed and now I see a different seed". The user was told it was
            covered by their existing backup; it was not. */}
        {masterShown() && (
          <button
            className="btn"
            disabled={!!adding}
            onClick={() => {
              // An ACCOUNT of the device's phrase: independent and unlinkable
              // on-chain, but covered by the backup already made.
              //
              // Guarded like the modal switcher's copy of this button. This one
              // had no `disabled` and no spinner, and nothing on screen changes
              // while the work runs — deriving a key and registering a viewing
              // key is seconds on a phone — so a second tap was invited and
              // accepted. Each tap mints a wallet.
              setErr("");
              setAdding("account");
              guardedRun("wallet", addAccountWallet)
                .catch((e) => setErr(failureText(e)))
                .finally(() => setAdding(null));
            }}
          >
            {adding === "account" ? <span className="spin" /> : t("switchWallet.addAccount")}
          </button>
        )}
        <button className={masterShown() ? "btn ghost" : "btn"} onClick={() => void addSeparateWallet()}>
          {t("switchWallet.addSeparate")}
        </button>
        {wallets.length > 0 && (
          <button
            className="btn ghost"
            style={{ color: "var(--bad)" }}
            onClick={() => {
              setErr("");
              // A phrase never written down is the only copy of the wallet: removing it loses
              // the coins for good, so the backup comes first (rc34 audit P1-1).
              if (active && backupPending(active)) {
                setRemoveNeedsBackup(true);
                return;
              }
              setAskRemove(wallets.find((w) => w.token === active) ?? null);
            }}
          >
            {t("switchWallet.removeThis")}
          </button>
        )}
      </div>
      {removeNeedsBackup && (
        <div className="msg warn" role="alert">
          {t("switchWallet.removeBackupFirst")}
          <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setRemoveNeedsBackup(false);
                window.dispatchEvent(new Event("zkas:backup-now"));
              }}
            >
              {t("backupFlow.backUp")}
            </button>
          </div>
        </div>
      )}

      {renaming && (
        <RenameWallet
          wallet={renaming}
          onClose={() => {
            setRenaming(null);
            bump((n) => n + 1);
          }}
        />
      )}

      {askRemove && (
        <ConfirmDialog
          title={t("switchWallet.removeTitle", { label: askRemove.label })}
          body={t("switchWallet.removeBody")}
          confirmLabel={t("switchWallet.removeConfirm")}
          danger
          onConfirm={() => {
            const w = askRemove;
            setAskRemove(null);
            // With an app lock on, removing the key takes the typed PIN, like showing it.
            if (isLockEnabled()) setRemoveGate(w);
            else void removeWallet(w);
          }}
          onCancel={() => setAskRemove(null)}
        />
      )}
      {removeGate && (
        <Sheet onClose={() => setRemoveGate(null)} label={t("switchWallet.removeTitle", { label: removeGate.label })}>
          <TypedLockGate
            intro={t("typedLockGate.removeIntro")}
            autoFocus
            onVerified={() => {
              const w = removeGate;
              setRemoveGate(null);
              void removeWallet(w);
            }}
            onCancel={() => setRemoveGate(null)}
          />
        </Sheet>
      )}
    </div>
  );
}

function RenameWallet({ wallet, onClose }: { wallet: WalletRef; onClose: () => void }) {
  const { t } = useTranslation();
  useBackClose(true, onClose);
  const [name, setName] = useState(wallet.label);
  return screenPortal(
    <div className="modalwrap" onClick={onClose}>
      <div className="card modalcard" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{t("renameWallet.title")}</h2>
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <div className="row" style={{ gap: 8 }}>
          <button
            className="btn"
            disabled={!name.trim()}
            onClick={() => {
              renameWallet(wallet.token, name);
              onClose();
            }}
          >
            {t("renameWallet.save")}
          </button>
          <button className="btn ghost" onClick={onClose}>
            {t("renameWallet.cancel")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
/// Backup for the NON-CUSTODIAL case — which is the default.
///
/// The wallet generates its seed in the app and registers only the viewing key
/// with the daemon, so the daemon correctly reports "watch-only: nothing to back
/// up" while the app holds the one secret that matters, in this device's
/// storage. The encryption therefore has to happen here (see `backup.ts`), not
/// in walletd.
export function DeviceSeedBackup() {
  const { t } = useTranslation();
  const [pass, setPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ path: string; folder: string } | null>(null);
  const [mode, setMode] = useState<"backup" | "restore">("backup");
  // Exporting the wallet asks for the TYPED app-lock secret, like showing the recovery
  // phrase does. An open app, or a fingerprint, is not enough to hand the whole wallet
  // away under a password of the holder's choosing. No lock set: unchanged.
  const [gateOk, setGateOk] = useState(false);
  // The PIN typed at the gate keeps the seeds open while this screen is up (policy on), so the
  // backup passphrase can take its time without a second PIN prompt.
  const holdSeeds = useHeldLease();
  // The backup document (the wallet, encrypted) passes through this screen.
  useSecureScreen(true);
  // The last backup document, kept so the native (clipboard) path can offer
  // "copy again" without re-encrypting.
  const [lastDoc, setLastDoc] = useState("");
  // The file must hold a COMPLETE backup — the phrase when there is one, so it
  // restores every account, not just this one.
  //
  // Resolved by `walletBackupSecret`, not recomputed here. The local version
  // took the master phrase whenever an account label existed, WITHOUT checking
  // that the phrase derives this wallet's address — and the label can be stale
  // while the phrase is a different one adopted later. The file was then
  // encrypted with a phrase that cannot restore the wallet it is labelled for,
  // carrying that wallet's birthday and account count. The reveal screen on the
  // same page does verify, so the two disagreed about the same wallet.
  const derivedAccount = accountOf(activeToken() ?? "");
  // Bumped when a key is filed again (the start-up heal, the phone search, a typed key): the
  // secret below was read once on mount and kept saying "no key" after the heal had fixed it.
  const [keysVersion, setKeysVersion] = useState(0);
  useEffect(() => {
    const bump = () => setKeysVersion((n) => n + 1);
    window.addEventListener(KEYS_CHANGED, bump);
    return () => window.removeEventListener(KEYS_CHANGED, bump);
  }, []);
  const [seed, setSeed] = useState("");
  const [isPhraseBackup, setIsPhraseBackup] = useState(false);
  useEffect(() => {
    let alive = true;
    const address = loadStatusCache()?.address;
    void walletBackupSecret(address ?? undefined)
      .then((secret) => {
        if (!alive) return;
        setSeed(secret);
        // A phrase backup is one that actually restores every account: the
        // secret has to BE the master phrase, not merely coexist with it.
        setIsPhraseBackup(!!secret && secret === masterMnemonic() && derivedAccount !== null);
      })
      .catch(() => { if (alive) { setSeed(""); setIsPhraseBackup(false); } });
    return () => { alive = false; };
    // gateOk: in a view-only session the seed opens only once the PIN is typed at the gate.
  }, [derivedAccount, gateOk, keysVersion]);
  // A phrase backup restores EVERY account, so it must carry (a) the EARLIEST
  // birthday among them — the active account's own birthday could be later than
  // account 0's first funds, and a restore scanning from there would silently
  // miss those notes — and (b) how many accounts existed, so the restore can
  // bring them all back instead of only account 0.
  // Each account's birthday from BOTH its copies (token and address): a copy that
  // is missing under the token would otherwise write a permanent 0 into the file.
  const phraseTokens = isPhraseBackup ? listAllWallets().filter((w) => accountOf(w.token) !== null) : [];
  const backupBirthday = isPhraseBackup
    ? phraseTokens.reduce((min, w) => {
        for (const b of [birthdayOfToken(w.token), w.address ? addressBirthday(w.address) : 0]) {
          if (b > 0 && (min === 0 || b < min)) min = b;
        }
        return min;
      }, 0)
    : knownBirthday(loadStatusCache()?.address);
  const backupAccounts = isPhraseBackup ? phraseTokens.reduce((m, w) => Math.max(m, accountOf(w.token) ?? 0), 0) : 0;
  // The indices that actually exist, not just the largest. A device holding
  // accounts 0 and 5 restored as 0,1,2,3,4,5 — four accounts that never existed,
  // each registered with the daemon, with the funded wallet labelled "Wallet 6".
  const backupAccountList = isPhraseBackup
    ? phraseTokens.map((w) => accountOf(w.token) ?? 0).filter((n) => n > 0)
    : [];
  const backupNetwork = (() => {
    const a = loadStatusCache()?.address;
    return a ? networkOfAddress(a) : "mainnet";
  })();

  // A view-only session holds the seed sealed: the gate below opens it, so "no key" is not true.
  if (!seed && !(viewOnlySession() && hasSealedSeed())) {
    // The truth, and the ways back: the phrase or key, a backup file, the phone's own storage
    // history (Android), plus the read-only Key check. KeylessHelp.tsx.
    return <KeylessHelp backupRestore={(back) => <RestoreSeedBackup onBack={back} />} onKeyBack={() => setKeysVersion((n) => n + 1)} />;
  }

  const run = async () => {
    setErr("");
    if (pass.length < 8) return setErr(t("deviceSeedBackup.minChars"));
    if (pass !== confirmPass) return setErr(t("deviceSeedBackup.mismatch"));
    setBusy(true);
    try {
      // Carry the wallet's real scan birthday (remembered at watch/restore time):
      // a backup saying 0 makes every restore rescan from GENESIS — minutes to an
      // hour — even for a wallet born yesterday.
      const doc = await makeBackup(seed, pass, backupNetwork, backupBirthday, backupAccounts, backupAccountList);
      setLastDoc(doc);
      if (isDesktop()) {
        setDone(await writeBackupFile(doc));
      } else if (isNative()) {
        // A Capacitor WebView has NO download manager: the browser path below
        // silently saves NOTHING on a phone while the confirmation claims a
        // file exists — the classic "I made a backup" that is nowhere, which
        // is how wallets end up unbacked-up.
        //
        // The native branch used to copy to the clipboard, which was the best available
        // then. `exportFile` tries the real share sheet first — a backup the user can
        // file away in Drive or mail to themselves is a backup that survives losing the
        // phone, which a clipboard entry does not — and still falls back to the
        // clipboard where sharing is unavailable.
        const name = `zkas-wallet-backup-${Math.floor(Date.now() / 1000)}.json`;
        const how = await exportFile(name, "application/json", doc);
        // Backing out of the share sheet wrote nothing: the form stays open and says so.
        if (how === "cancelled") return setErr(exportMessage(how, name));
        setDone({ path: how === "copied" ? "" : name, folder: "" });
      } else {
        const name = `zkas-wallet-backup-${Math.floor(Date.now() / 1000)}.json`;
        const how = await exportFile(name, "application/json", doc);
        if (how === "cancelled") return setErr(exportMessage(how, name));
        setDone({ path: how === "copied" ? "" : name, folder: "" });
      }
      setPass("");
      setConfirmPass("");
    } catch (e) {
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    // Native clipboard path: no file was written (a WebView can't); the backup
    // only exists on the clipboard until the user pastes it somewhere.
    if (!done.path && !done.folder) {
      return (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            <Trans i18nKey="deviceSeedBackup.copied" components={{ b: <b /> }} />
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            <button className="btn small" onClick={() => void copyText(lastDoc)}>
              {t("deviceSeedBackup.copyAgain")}
            </button>
            <button className="btn ghost small" onClick={() => setDone(null)}>
              {t("deviceSeedBackup.done")}
            </button>
          </div>
        </>
      );
    }
    return (
      <>
        <p className="muted small" style={{ marginTop: 0 }}>
          <Trans i18nKey="deviceSeedBackup.written" components={{ b: <b /> }} />
          </p>
        <div className="addr" style={{ fontSize: 12 }}>
          {done.path}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          {done.folder && (
            <button className="btn ghost small" onClick={() => openPath(done.folder).catch(() => {})}>
              {t("deviceSeedBackup.openFolder")}
            </button>
          )}
          <button className="btn ghost small" onClick={() => setDone(null)}>
            {t("deviceSeedBackup.done")}
          </button>
        </div>
      </>
    );
  }

  if (mode === "restore") return <RestoreSeedBackup onBack={() => setMode("backup")} />;

  if (typedGateRequired() && !gateOk) {
    return <TypedLockGate intro={t("typedLockGate.backupIntro")} onVerified={() => void holdSeeds("backup").then(() => setGateOk(true))} />;
  }

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        <Trans i18nKey="deviceSeedBackup.intro" components={{ b: <b /> }} />
          </p>
      <label>{t("deviceSeedBackup.passLabel")}</label>
      <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={t("deviceSeedBackup.passPlaceholder")} />
      <label>{t("deviceSeedBackup.confirmLabel")}</label>
      <input type="password" value={confirmPass} onChange={(e) => setConfirmPass(e.target.value)} placeholder={t("deviceSeedBackup.confirmPlaceholder")} />
      {err && <div className="msg err">{err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn" onClick={run} disabled={busy || !pass}>
          {busy ? t("deviceSeedBackup.encrypting") : isNative() ? t("deviceSeedBackup.copyEncrypted") : t("deviceSeedBackup.createFile")}
        </button>
        {isDesktop() && (
          <button className="btn ghost" onClick={() => setMode("restore")} disabled={busy}>
            {t("deviceSeedBackup.restore")}
          </button>
        )}
      </div>
      <p className="muted small" style={{ marginTop: 10 }}>
        {t("deviceSeedBackup.loseWarning")}
      </p>
    </>
  );
}

/// Restore the device's spending key from an encrypted backup file.
function RestoreSeedBackup({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const [found, setFound] = useState<string[]>([]);
  const [path, setPath] = useState("");
  // A file chosen through the OS picker: read by the WebView like any browser
  // would, and used instead of the path box. Typing a path was the only way in.
  const [fileJson, setFileJson] = useState("");
  const [fileName, setFileName] = useState("");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(false);

  useEffect(() => {
    listBackups()
      .then((b) => {
        setFound(b);
        if (b.length > 0) setPath(b[0]);
      })
      .catch(() => {});
  }, []);

  const run = async () => {
    setErr("");
    if (!fileJson && !path.trim()) return setErr(t("restoreSeedBackup.chooseFile"));
    setBusy(true);
    try {
      const json = fileJson || (await readBackupFile(path.trim()));
      const { seedHex, birthday, accountList } = await readBackup(json, pass);
      // This restores INTO the active wallet's slot. That slot already holds a
      // key (this screen is only offered when it does), so a backup of a
      // DIFFERENT wallet would silently overwrite the key of the one on screen —
      // its coins unreachable from this device unless it was backed up elsewhere.
      // Refuse unless the backup's secret derives this wallet's address (for a
      // phrase: any account of it).
      const expected = loadStatusCache()?.address;
      let keyHex = seedHex;
      let resolved: { keyHex: string; account: number | null } | null = null;
      if (expected) {
        resolved = await keyForWallet(seedHex, expected);
        if (!resolved) {
          throw new Error(t("restoreSeedBackup.wrongWallet"));
        }
        keyHex = resolved.keyHex;
      }
      // Keep the seed on-device FIRST (and prove it landed), then register the
      // viewing key — the same shape as a freshly created wallet, so spending
      // works after this and no wallet is ever registered without its key.
      if (!(await persistDeviceSeed(keyHex))) {
        throw new Error(t("restoreSeedBackup.storeFailed"));
      }
      const { address } = await api.watch(await fvkHex(keyHex), birthday);
      rememberBirthday(birthday, address);
      const tk = activeToken();
      if (tk) {
        if (resolved) await bindResolvedKey(tk, seedHex, resolved);
        else {
          clearAccountOf(tk);
          await adoptExistingPhrase(tk, seedHex).catch(() => undefined);
        }
      }
      const missed = await recreatePhraseAccounts(seedHex, accountList, birthday);
      setOk(true);
      if (missed.length) setErr(t("onboard.accountsNotRestored", { accounts: missed.join(", ") }));
    } catch (e) {
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  if (ok) {
    return (
      <>
        <p className="muted small" style={{ marginTop: 0 }}>
          <Trans i18nKey="restoreSeedBackup.restored" components={{ b: <b /> }} />
        </p>
        <button className="btn" onClick={() => location.reload()}>
          {t("restoreSeedBackup.reload")}
        </button>
      </>
    );
  }

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        <Trans i18nKey="restoreSeedBackup.intro" components={{ b: <b /> }} />
      </p>
      {found.length > 0 && (
        <>
          <label>{t("restoreSeedBackup.foundLabel")}</label>
          <select value={path} onChange={(e) => { setPath(e.target.value); setFileJson(""); setFileName(""); }}>
            {found.map((f) => (
              <option key={f} value={f}>
                {f.split(/[/\\]/).pop()}
              </option>
            ))}
          </select>
        </>
      )}
      <label>{found.length > 0 ? t("restoreSeedBackup.orOpenFile") : t("restoreSeedBackup.fileLabel")}</label>
      <input
        type="file"
        accept="application/json,.json"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          f.text()
            .then((text) => {
              setFileJson(text);
              setFileName(f.name);
              setErr("");
            })
            .catch(() => setErr(t("restoreSeedBackup.readFailed")));
        }}
      />
      {fileName && <div className="muted" style={{ fontSize: "0.85em" }}>{t("restoreSeedBackup.selected", { name: fileName })}</div>}
      <label>{t("restoreSeedBackup.orPastePath")}</label>
      <input value={path} onChange={(e) => { setPath(e.target.value); setFileJson(""); setFileName(""); }} placeholder={t("restoreSeedBackup.pathPlaceholder")} />
      <label>{t("restoreSeedBackup.passLabel")}</label>
      <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={t("restoreSeedBackup.passPlaceholder")} />
      {err && <div className="msg err">{err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn" onClick={() => void guardedRun("wallet", run)} disabled={busy || !pass}>
          {busy ? t("restoreSeedBackup.restoring") : t("restoreSeedBackup.restoreWallet")}
        </button>
        <button className="btn ghost" onClick={onBack} disabled={busy}>
          {t("restoreSeedBackup.back")}
        </button>
      </div>
    </>
  );
}

/// Write an encrypted backup file the user can store off this machine.
///
/// The file gets its OWN passphrase: it is meant to travel (USB stick, cloud
/// drive, password manager), and reusing the daily unlock secret on something
/// that leaves the machine turns one compromise into two. The file is useless
/// without that passphrase, so it is safe to keep where the seed phrase alone
/// would not be.
function BackupWallet() {
  const { t } = useTranslation();
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ path: string; folder: string } | null>(null);

  const run = async () => {
    setErr("");
    if (pass.length < 8) return setErr(t("backupWallet.minChars"));
    if (pass !== confirm) return setErr(t("backupWallet.mismatch"));
    setBusy(true);
    try {
      const info = await backupWallet(pass);
      setDone(info);
      setPass("");
      setConfirm("");
    } catch (e) {
      setErr(failureText(e));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <>
        <p className="muted small" style={{ marginTop: 0 }}>
          <Trans i18nKey="backupWallet.written" components={{ b: <b /> }} />
          </p>
        <div className="addr" style={{ fontSize: 12 }}>
          {done.path}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          <button className="btn ghost small" onClick={() => openPath(done.folder).catch(() => {})}>
            {t("backupWallet.openFolder")}
          </button>
          <button className="btn ghost small" onClick={() => setDone(null)}>
            {t("backupWallet.makeAnother")}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        <Trans i18nKey="backupWallet.intro" components={{ b: <b /> }} />
      </p>
      <label>{t("backupWallet.passLabel")}</label>
      <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={t("backupWallet.passPlaceholder")} />
      <label>{t("backupWallet.confirmLabel")}</label>
      <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={t("backupWallet.confirmPlaceholder")} />
      {err && <div className="msg err">{err}</div>}
      <button className="btn ghost" onClick={() => void guardedRun("backup", run)} disabled={busy || !pass}>
        {busy ? t("backupWallet.writing") : t("backupWallet.createFile")}
      </button>
      <p className="muted small" style={{ marginTop: 10 }}>
        {t("backupWallet.loseWarning")}
      </p>
    </>
  );
}

function NodeSourceSetting() {
  const { t } = useTranslation();
  const [cfg, setCfg] = useState<DesktopConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    initDesktop().then(setCfg).catch((e) => setErr(failureText(e)));
  }, []);
  if (!cfg) return null;
  const switchToPublic = async () => {
    setBusy(true);
    setErr("");
    try {
      await switchRunMode({ where: "device" }, { timeoutMessage: t("whereRuns.timedOut") });
      location.reload();
    } catch (e) {
      setErr(failureText(e));
      setBusy(false);
    }
  };
  const source = cfg.mode === "local" ? t("nodeSourceSetting.sourceLocal") : cfg.mode === "custom" ? t("nodeSourceSetting.sourceCustom") : t("nodeSourceSetting.sourcePublic");
  return (
    <div className="card">
      <h2>{t("nodeSourceSetting.title")}</h2>
      <div className="detail-row"><span className="k">{t("nodeSourceSetting.connectedThrough")}</span><span className="v">{source}</span></div>
      <div className="detail-row"><span className="k">{t("nodeSourceSetting.grpc")}</span><span className="v mono">{cfg.node_addr}</span></div>
      <p className="muted small">{t("nodeSourceSetting.intro")}</p>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        <button className="btn small" onClick={() => { location.hash = "#/node"; }}>{t("nodeSourceSetting.manageLocal")}</button>
        {cfg.mode !== "remote" && <button className="btn small ghost" disabled={busy} onClick={() => void switchToPublic()}>{busy ? t("nodeSourceSetting.checking") : t("nodeSourceSetting.usePublic")}</button>}
      </div>
      {err && <div className="msg warn">{err}</div>}
    </div>
  );
}

/// Desktop with a genuinely dead embedded engine. Node outages no longer reach
/// this screen: walletd serves cached wallet state while it reconnects. Keep an
/// escape hatch here for local bind/config/runtime failures, but never claim the
/// public node is guaranteed to repair an unrelated engine problem.
export function DesktopEngineDown({ requestError }: { requestError?: string | null }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(requestError ?? null);
  const [errDetail, setErrDetail] = useState<string | null>(null);
  const [engineAlive, setEngineAlive] = useState<boolean | null>(null);
  const [starting, setStarting] = useState(false);
  const [waited, setWaited] = useState(0);
  const [showLogs, setShowLogs] = useState(false);
  // Keep watching instead of asking once. A cold wallet takes MINUTES to load
  // its scan state, and this screen used to freeze the first refused connection
  // into "the engine didn't start" — then every remedy on offer restarted the
  // engine and lost the progress. Now it waits, and leaves by itself when the
  // engine answers.
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const status = await desktopServices.walletdStatus();
        if (!live) return;
        if (status.running) {
          location.reload();
          return;
        }
        setEngineAlive(status.running);
        setStarting(status.starting);
        // While it is starting there is nothing wrong to report, and showing the
        // last transport error next to "Starting" reads as a failure.
        setErr(status.starting ? null : status.error ? failureText(status.error) : requestError ?? null);
        // The engine's own words stay under the sentence: on this screen they are the clue
        // (which port, which file) someone helping will ask for.
        setErrDetail(!status.starting && status.error && failureText(status.error) !== status.error ? status.error : null);
      } catch {
        /* keep waiting */
      }
    };
    void tick();
    const poll = setInterval(tick, 2000);
    const clock = setInterval(() => setWaited((n) => n + 1), 1000);
    return () => { live = false; clearInterval(poll); clearInterval(clock); };
  }, [requestError]);
  if (starting) {
    return (
      <div className="card setup">
        <h2>{t("desktopEngineDown.startingTitle")}</h2>
        <div className="msg">
          {t("desktopEngineDown.startingBody")}
        </div>
        <p className="muted small">{t("desktopEngineDown.waiting", { m: Math.floor(waited / 60), s: waited % 60 })}</p>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button className="btn ghost" onClick={() => setShowLogs(true)}>{t("desktopEngineDown.viewLogs")}</button>
        </div>
        <ServiceLogsDialog open={showLogs} onClose={() => setShowLogs(false)} service="wallet-engine" title={t("desktopEngineDown.logsTitle")} />
      </div>
    );
  }
  return (
    <div className="card setup">
      <h2>{engineAlive ? t("desktopEngineDown.lostTitle") : t("desktopEngineDown.notStartedTitle")}</h2>
      <div className="msg warn">
        {engineAlive
          ? t("desktopEngineDown.lostBody")
          : t("desktopEngineDown.notStartedBody")}
      </div>
      <p className="muted small">
        {t("desktopEngineDown.publicHint")}
      </p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        {/* The remedy used to be "switch the node source", which RESTARTS the
            engine — the one thing guaranteed to keep it from ever finishing.
            Moving to the public service needs no local engine at all. */}
        <button
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              // The one switch (runmode.ts): the scan is asked for on the way out, every key is
              // put back if the service does not answer.
              await switchRunMode({ where: "service", tor: false }, { timeoutMessage: t("whereRuns.timedOut") });
              location.reload();
            } catch (e) {
              setErr(failureText(e));
              setBusy(false);
            }
          }}
        >
          {busy ? t("desktopEngineDown.connecting") : t("desktopEngineDown.usePublic")}
        </button>
        {/* A plain retry first: the engine also fails for transient reasons, and
            the only remedy used to discard the user's custom-node config just to
            find out. */}
        <button className="btn ghost" disabled={busy} onClick={() => location.reload()}>
          {t("desktopEngineDown.retry")}
        </button>
        <button className="btn ghost" onClick={() => setShowLogs(true)}>
          {t("desktopEngineDown.viewLogs")}
        </button>
      </div>
      {err && (
        <div className="msg warn">
          {err}
          {errDetail && <div className="mono small muted" style={{ marginTop: 4, wordBreak: "break-all" }}>{errDetail}</div>}
        </div>
      )}
      <p className="muted small">
        {t("desktopEngineDown.retryHint")}
      </p>
      <ServiceLogsDialog
        open={showLogs}
        onClose={() => setShowLogs(false)}
        service="wallet-engine"
        title={t("desktopEngineDown.logsTitle")}
      />
    </div>
  );
}

function Setup({ error: requestError, tokenRejected }: { error?: string | null; tokenRejected?: boolean }) {
  const { t } = useTranslation();
  const [base, setB] = useState(getBase());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Desktop runs the wallet engine INSIDE the app, so "the hosted service is
  // down" is both wrong and unactionable there — and the URL box is meaningless,
  // since the shell hands the UI its own loopback port and token.
  if (isDesktop()) {
    return <DesktopEngineDown requestError={requestError} />;
  }

  // What this screen used to do: replace the whole wallet — balance, Receive,
  // Send, history — with a server form headed "Can't reach the wallet service",
  // ten seconds after a blip, with a `Daemon URL` text box as the only control
  // and no retry. To the person holding the phone that is indistinguishable
  // from "my money is gone", and the only thing offered is a URL they could not
  // possibly know. The sibling string for native users already says "your funds
  // are safe on-chain"; the hosted one, which is what most people hit, dropped
  // exactly that sentence.
  //
  // So: the last confirmed balance stays on screen, the first words are that the
  // coins are safe, retrying is one obvious tap, and the daemon field moves
  // behind a disclosure for the people who actually run their own.
  const lastSeen = loadStatusCache();
  return (
    <div className="card setup">
      <h2>{t(tokenRejected ? "setup.titleTokenRejected" : "setup.title")}</h2>
      {lastSeen?.balance_fc && (
        <div className="setup-lastbalance">
          <span className="muted small">{t("setup.lastBalance")}</span>
          {/* The balance card's figure: two decimals, cut (balanceDecimals). */}
          <strong>{formatAmount(lastSeen.balance_fc, balanceDecimals(parseFloat(lastSeen.balance_fc) || 0))} ZKAS</strong>{/* i18n-ignore: ticker */}
        </div>
      )}
      {/* "Your money is safe" once on this screen (A2 3.5). */}
      {isNative() ? (
        <>
          <div className="msg warn">{t("setup.safeOnChain")}</div>
          <p className="muted small">{t("setup.nativeDown")}</p>
        </>
      ) : (
        <div className="msg warn">{t("setup.hostedDown")}</div>
      )}
      {error && <div className="msg err">{error}</div>}
      <button className="btn" disabled={busy} onClick={() => location.reload()}>
        {busy ? t("setup.checking") : t("setup.retry")}
      </button>
      {/* Reported: "the wallet gets stuck, I force-stop the app and it works."
          On a phone the engine runs INSIDE this app, so killing the app is just a
          clumsy way of restarting the engine — and it is the only way anyone was
          given. Reloading the page does not do it: the native process survives a
          WebView reload, which is exactly why a reload "does nothing" and a
          force-stop "fixes it". This stops and starts the engine in place. */}
      {embeddedChosen() && (
        <button
          className="btn ghost"
          style={{ marginTop: 8 }}
          disabled={busy}
          onClick={() => void (async () => {
            setBusy(true);
            setError("");
            try {
              await stopEmbedded();
              const url = await ensureEmbedded();
              if (url) setBase(url);
              location.reload();
            } catch (cause) {
              setError(failureText(cause));
              setBusy(false);
            }
          })()}
        >
          {t("setup.restartEngine")}
        </button>
      )}
      {/* The one way to change where the wallet runs (A2 3.2): the same screen as Settings,
          not a URL box of its own. */}
      <button type="button" className="linkbtn setup-change" onClick={() => window.dispatchEvent(new Event("zkas-open-connection"))}>
        {t("setup.advanced")}
      </button>
    </div>
  );
}
function trimFc(fc: string): string {
  // "12.34500000" -> "12.345"; "12.00000000" -> "12"
  if (!fc.includes(".")) return fc;
  const [w, f] = fc.split(".");
  const trimmed = f.replace(/0+$/, "");
  return trimmed ? `${w}.${trimmed}` : w;
}
