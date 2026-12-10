// Client-side ZKas key primitives, powered by the `firecash-signer` crate
// compiled to WebAssembly (no proving circuit). Everything here runs entirely in
// the browser / device — no server, no key material ever leaves the page. Used for
// on-device wallet generation, address derivation, and message signing/verifying.
//
// The wasm is inlined as base64 (see ./wasm-base64.js), so there is no separate
// asset to fetch and it works identically in the hosted web app and the Capacitor
// native build.

import init, {
  new_wallet,
  new_wallet_mnemonic,
  is_valid_mnemonic,
  account_seed_hex,
  account_address,
  address_from_seed,
  sign as _sign,
  verify as _verify,
  fvk_hex as _fvk_hex,
  address_at as _address_at,
  address_index as _address_index,
  sign_spend_auth as _sign_spend_auth,
  verify_and_sign_payment as _verify_and_sign_payment,
  verify_and_sign_payment_with_memo as _verify_and_sign_payment_with_memo,
  poll_info as _poll_info,
  poll_text_hash as _poll_text_hash,
  sign_ballot as _sign_ballot,
  sign_sealed_ballot as _sign_sealed_ballot,
  ballot_salt as _ballot_salt,
  vote_address as _vote_address,
  sign_registration as _sign_registration,
  registration_parts as _registration_parts,
  make_poll as _make_poll,
  roll_info as _roll_info,
} from "./firecash_signer.js";
import { error as diagError, event as diagEvent } from "../diag/log";

export type Network = "mainnet" | "testnet";

export interface LocalWallet {
  seedHex: string;
  address: string;
}
export interface LocalSignature {
  address: string;
  signatureHex: string;
}

let ready: Promise<void> | null = null;

function wasmBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Initialise the wasm module exactly once. Safe to await repeatedly.
 * The ~665KB base64 wasm blob is loaded via dynamic import so it lives in its
 * own lazily-fetched chunk — keeping it out of the main bundle cuts the JS the
 * device must download+parse before first paint by more than half. It's only
 * needed once the user actually signs/derives something. */
export function ensureSigner(): Promise<void> {
  if (!ready) {
    // Timed in three parts for the diagnostic log: fetching the chunk, decoding the base64,
    // instantiating the module. The first payment of a session used to pay all three.
    const t0 = performance.now();
    ready = import("./wasm-base64.js").then(({ WASM_B64 }) => {
      const t1 = performance.now();
      const bytes = wasmBytes(WASM_B64);
      const t2 = performance.now();
      return init({ module_or_path: bytes }).then(
        () => {
          const t3 = performance.now();
          diagEvent("signer", "load", { chunk_ms: Math.round(t1 - t0), decode_ms: Math.round(t2 - t1), instantiate_ms: Math.round(t3 - t2), kb: Math.round(bytes.length / 1024) }, { dur: t3 - t0, withAction: false });
        },
        (e: unknown) => {
          diagError("signer", "load_failed", e);
          throw e;
        },
      );
    });
  }
  return ready;
}

// ---- Derivation off the main thread -------------------------------------------------------
//
// Address derivation (a phrase's account, a seed's address) is the slow part of the signer:
// ~160 ms per call on a mid phone, and Review needed one, twenty when the stored phrase did not
// own the address (3.3 s frozen, A3 6 Dec). It runs in a worker that loads its own copy of the
// signer from the same inlined bytes. Where workers are missing or the worker fails to start
// (an old WebView, a CSP without worker-src, tests), the same call runs here as before.
type WorkerCall = { type: "account_address"; mnemonic: string; network: string; account: number } | { type: "address_from_seed"; seed: string; network: string };
let deriveWorker: Promise<Worker | null> | null = null;
let deriveSeq = 0;
const derivePending = new Map<number, { resolve: (v: string) => void; reject: (e: unknown) => void }>();

function startDeriveWorker(): Promise<Worker | null> {
  if (deriveWorker) return deriveWorker;
  deriveWorker = (async () => {
    if (typeof Worker === "undefined") return null;
    try {
      const { WASM_B64 } = await import("./wasm-base64.js");
      const w = new Worker(new URL("./derive-worker.ts", import.meta.url), { type: "module" });
      const broken = () => {
        // Every call still waiting is answered here instead, and later calls stay here.
        deriveWorker = Promise.resolve(null);
        w.terminate();
        for (const p of derivePending.values()) p.reject(WORKER_DOWN);
        derivePending.clear();
      };
      w.onerror = broken;
      w.onmessage = (e: MessageEvent<{ id: number; value?: string; error?: string }>) => {
        const p = derivePending.get(e.data.id);
        if (!p) return;
        derivePending.delete(e.data.id);
        if (e.data.error !== undefined) p.reject(e.data.error);
        else p.resolve(e.data.value ?? "");
      };
      // A worker that never answers (a shell that loads module workers but cannot run this one)
      // must not hold a payment: after 15 s it is dropped and the work runs here.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await new Promise<string>((resolve, reject) => {
          const id = ++deriveSeq;
          derivePending.set(id, { resolve, reject });
          timer = setTimeout(() => broken(), 15_000);
          w.postMessage({ id, type: "init", b64: WASM_B64 });
        });
      } finally {
        clearTimeout(timer);
      }
      return w;
    } catch {
      deriveWorker = Promise.resolve(null);
      return null;
    }
  })();
  return deriveWorker;
}

const WORKER_DOWN = Symbol("derive-worker-down");

/** Run `call` in the derivation worker, or `here()` on this thread when there is none. */
async function offMain(call: WorkerCall, here: () => string): Promise<string> {
  const w = await startDeriveWorker();
  if (w) {
    try {
      return await new Promise<string>((resolve, reject) => {
        const id = ++deriveSeq;
        derivePending.set(id, { resolve, reject });
        w.postMessage({ id, ...call });
      });
    } catch (e) {
      if (e !== WORKER_DOWN) throw e; // the signer's own answer (a bad phrase): same as here
    }
  }
  await ensureSigner();
  return here();
}

/** Generate a brand-new wallet (random seed + address) entirely on-device. */
export async function generateWallet(network: Network): Promise<LocalWallet> {
  await ensureSigner();
  const w = new_wallet(network);
  return { seedHex: w.seed_hex, address: w.address };
}

/// A wallet backed by a 12-word recovery phrase. The phrase IS the secret — it
/// restores the wallet on any device, forever.
export interface MnemonicWallet {
  mnemonic: string;
  address: string;
}

/**
 * Generate a new wallet as a 12-word recovery phrase, entirely on-device.
 *
 * This is the default for new wallets: a phrase can actually be written down and
 * typed back, which a 64-character hex seed cannot. Twelve words carries 128 bits
 * of entropy — the same effective strength as a longer phrase, because an Orchard
 * key's security is capped by the Pallas curve at ~128 bits.
 *
 * Everything downstream (`addressFromSeed`, `fvkHex`, signing) accepts either this
 * phrase or a legacy hex seed, so existing wallets keep working unchanged.
 */
export async function generateMnemonicWallet(network: Network): Promise<MnemonicWallet> {
  await ensureSigner();
  const w = new_wallet_mnemonic(network);
  return { mnemonic: w.mnemonic, address: w.address };
}

/** True if `secret` is a well-formed recovery phrase (correct words + checksum). */
export async function isValidMnemonic(secret: string): Promise<boolean> {
  await ensureSigner();
  return is_valid_mnemonic(secret);
}

/// A wallet secret is either a recovery phrase or a legacy 64-hex seed. Used to
/// validate user input and to label what a device is holding.
export function looksLikeHexSeed(secret: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(secret.trim());
}

/** Derive the `firecash:` address for an existing seed, on-device. */
export async function addressFromSeed(seedHex: string, network: Network): Promise<string> {
  return offMain({ type: "address_from_seed", seed: seedHex.trim(), network }, () => address_from_seed(seedHex.trim(), network));
}

/** Sign a message on-device. The seed never leaves this page. */
export async function signLocal(seedHex: string, network: Network, message: string): Promise<LocalSignature> {
  await ensureSigner();
  const s = _sign(seedHex.trim(), network, message);
  return { address: s.address, signatureHex: s.signature_hex };
}

/** Verify a signature on-device (no server involved). */
export async function verifyLocal(address: string, message: string, signatureHex: string): Promise<boolean> {
  await ensureSigner();
  return _verify(address.trim(), message, signatureHex.trim());
}

/**
 * The wallet's 96-byte full viewing key (hex), derived on-device. Sent to the
 * daemon's non-custodial `/prepare` so it can scan watch-only and build the proof.
 * Grants viewing, not spend — the seed stays on this device.
 */
export async function fvkHex(seedHex: string): Promise<string> {
  await ensureSigner();
  const fvk = _fvk_hex(seedHex.trim());
  // Remember which (public) mainnet address this viewing key belongs to, once per key. Browser
  // mode registers a wallet by its viewing key and needs the address; deriving it here, from the
  // seed this module already holds, spares the page the 6.4 MB scanning engine it otherwise
  // loads only to answer that one question. Addresses only: no secret is kept.
  if (!addressByFvk.has(fvk.toLowerCase())) {
    try {
      addressByFvk.set(fvk.toLowerCase(), address_from_seed(seedHex.trim(), "mainnet"));
    } catch {
      /* not derivable here: the caller falls back to the engine */
    }
  }
  return fvk;
}

const addressByFvk = new Map<string, string>();

/**
 * The wallet's address at `index` (decimal text, below 2^64) from its viewing key. Every such
 * address pays the same wallet and is found by its one scan; index 0 is the main address.
 * Receive hands out a random index each time it opens (lib/receiveaddrs.ts).
 */
export async function addressAt(fvk: string, network: Network, index: string): Promise<string> {
  await ensureSigner();
  return _address_at(fvk.trim(), network, index);
}

/** The index (decimal) at which this viewing key derives `address`, or null when it is not this wallet's. */
export async function addressIndexOf(fvk: string, network: Network, address: string): Promise<string | null> {
  await ensureSigner();
  return _address_index(fvk.trim(), network, address.trim()) ?? null;
}

/** The mainnet address of a viewing key this page derived from a seed (see `fvkHex`), or null. */
export function knownAddressOfFvk(fvk: string): string | null {
  return addressByFvk.get(fvk.trim().toLowerCase()) ?? null;
}

/**
 * Device half of a non-custodial payment: sign one spend's `alpha` randomizer over
 * the payment `sighash` (both hex, from `/prepare`), returning the 64-byte RedPallas
 * spend-auth signature (hex). The seed never leaves the device.
 */
/**
 * UNSAFE — blind spend-authorization: signs whatever sighash it is handed, with
 * no bundle verification. The whole point of `verifyAndSignPayment` is to NEVER
 * do this on real funds. There is deliberately no caller in the app. Kept only
 * for signer-parity tests; a production call site must use `verifyAndSignPayment`.
 * @internal test-only — do not call from app code (OB-ZKW-05).
 */
export async function signSpendAuth(seedHex: string, alphaHex: string, sighashHex: string): Promise<string> {
  await ensureSigner();
  return _sign_spend_auth(seedHex.trim(), alphaHex.trim(), sighashHex.trim());
}

export interface DeviceSig {
  index: number;
  sig: string;
}

/**
 * Verify a prepared payment on-device and, only if it checks out, sign it. The device
 * reconstructs the bundle, confirms it pays exactly `toRecipientHex` the amount asked
 * (everything else change back to this wallet), that the fee the bundle ACTUALLY pays
 * (read from the bundle itself, never from the daemon's response) is at most
 * `maxFeeSompi`, recomputes the sighash itself, and signs that — so a malicious daemon
 * can neither redirect the payment nor burn the wallet's change as an inflated fee.
 * Throws with the reason if the payment does not match. The seed never leaves the device.
 *
 * With `memo` (the memo text the payment was prepared with, byte for byte; "" for none) the
 * device also rebuilds the recipient's encrypted note and requires the bundle to carry exactly
 * that: otherwise a daemon could write a ciphertext the recipient never decrypts (the amount is
 * gone), or another memo. Every payment this app prepares passes it.
 */
export async function verifyAndSignPayment(
  seedHex: string,
  network: Network,
  toRecipientHex: string,
  amountSompi: bigint,
  maxFeeSompi: bigint,
  bundleHex: string,
  disclosureJson: string,
  alphasJson: string,
  memo?: string,
): Promise<DeviceSig[]> {
  await ensureSigner();
  const out =
    memo === undefined
      ? _verify_and_sign_payment(seedHex.trim(), network, toRecipientHex, amountSompi, maxFeeSompi, bundleHex, disclosureJson, alphasJson)
      : _verify_and_sign_payment_with_memo(seedHex.trim(), network, toRecipientHex, amountSompi, maxFeeSompi, memo, bundleHex, disclosureJson, alphasJson);
  return JSON.parse(out) as DeviceSig[];
}

/** A poll definition as decoded ON THE DEVICE: what the user is shown and what a ballot is signed for. */
export interface PollInfo {
  id: string;
  title: string;
  choices: string[];
  text_hash: string;
  snapshot_block: string;
  snapshot_daa: number;
  open_daa: number;
  close_daa: number;
  min_weight_sompi: string;
  /** False for a poll of any other chain; the signer refuses those. */
  mainnet: boolean;
  /** The poll never closes: its count keeps moving for as long as it is counted. */
  never_closes?: boolean;
  /** A later ballot of the same coins replaces the earlier one. */
  revote?: boolean;
  /** How long voted coins must stay unspent: "none", "close", "unspent", or a DAA score. */
  hold?: "none" | "close" | "unspent" | number;
  /** Ballots may be anchored after the snapshot: coins received later vote too. */
  any_anchor?: boolean;
  /** Choices stay hidden until reveals, which count up to `reveal_until`. */
  sealed?: boolean;
  reveal_until?: number | null;
  /** Weight (sompi) that must be counted for the result to stand; absent when the poll sets none. */
  quorum_sompi?: string | null;
  /** Voted from this voter roll's pool (its id), not with coins. */
  roll?: string | null;
}

/** A voter roll as decoded on the device. */
export interface RollInfo {
  id: string;
  title: string;
  snapshot_daa: number;
  register_open: number;
  register_close: number;
  lock_until: number;
  has_lock: boolean;
  freeze_daa: number;
  /** Each poll counts only registrations whose coins are still unspent (the lock never ends). */
  standing?: boolean;
  /** Pool notes may be passed on (delegation); only with a fixed pool. */
  delegation?: boolean;
  mainnet: boolean;
}

/** Decode a voter roll on-device. */
export async function rollInfo(rollHex: string): Promise<RollInfo> {
  await ensureSigner();
  return JSON.parse(_roll_info(rollHex.trim())) as RollInfo;
}

/** This wallet's vote address on a roll (raw hex): another holder delegates to it. The vote key
 *  behind it is derived from the seed on this device and never leaves it. */
export async function voteAddress(seedHex: string, rollHex: string): Promise<string> {
  await ensureSigner();
  return _vote_address(seedHex.trim(), rollHex.trim());
}

/**
 * Device half of a voter-roll registration a wallet service prepared: checked on this device
 * (the whole value goes into one pool note of the vote key derived here for this roll, and that
 * key can read it; the bundle is anchored at the roll's snapshot and moves nothing) and signed.
 * A registration is signed under the roll's own domain, which no chain takes as a payment.
 */
export async function signRegistration(
  seedHex: string,
  network: Network,
  rollHex: string,
  /** The pool notes this device asked for (sompi, decimal strings): the signer refuses any others. */
  parts: string[],
  bundleHex: string,
  disclosureJson: string,
  alphasJson: string,
): Promise<{ weightSompi: bigint; sigs: DeviceSig[] }> {
  await ensureSigner();
  const out = JSON.parse(_sign_registration(seedHex.trim(), network, rollHex.trim(), JSON.stringify(parts), bundleHex, disclosureJson, alphasJson)) as { weight_sompi: string; sigs: DeviceSig[] };
  return { weightSompi: BigInt(out.weight_sompi), sigs: out.sigs };
}

/** The pool notes a registration of `valueSompi` is split into when the wallet hides its amount:
 *  standard sizes (1, 2 or 5 times a power of ten) first, the remainder last; at most `maxNotes`. */
export async function registrationParts(valueSompi: string, maxNotes: number): Promise<string[]> {
  await ensureSigner();
  return JSON.parse(_registration_parts(valueSompi, maxNotes)) as string[];
}

/** The salt that seals this wallet's ballot of these coins in a sealed poll. Derived from the
 *  seed, so the reveal can always be made again from the seed alone. */
export async function ballotSalt(seedHex: string, pollHex: string, positions: number[]): Promise<string> {
  await ensureSigner();
  return _ballot_salt(seedHex.trim(), pollHex.trim(), JSON.stringify(positions));
}

/**
 * Decode a poll definition on-device. Show the user THIS result, never a title or a list of
 * choices that arrived beside the definition: the id here is the one `signBallot` signs for.
 */
/** The hash a poll carries of its proposal text, computed on-device from the text's bytes (hex). */
export async function pollTextHash(textHex: string): Promise<string> {
  await ensureSigner();
  return _poll_text_hash(textHex);
}

/** What a poll's maker typed, with the snapshot a vote service offered ([`makePoll`]). */
export interface PollSpec {
  snapshot: { block: string; daa: number; leaves: number; root: string; nullifiers: number; spent_hash: string };
  title: string;
  choices: string[];
  open_daa: number;
  /** `null`: the poll never closes. */
  close_daa: number | null;
  min_weight_sompi: string;
  text_hex?: string;
  revote: boolean;
  hold: "none" | "close" | "unspent" | number;
  any_anchor: boolean;
  reveal_until?: number | null;
  quorum_sompi?: string | null;
  /** A voter roll's id: the poll is voted from that roll's pool, and `snapshot` is the pool's. */
  roll?: string | null;
}

/** Make a poll definition on the device; throws with the poll's own rule when one is broken. */
export async function makePoll(network: string, spec: PollSpec): Promise<string> {
  await ensureSigner();
  return _make_poll(network, JSON.stringify(spec));
}

export async function pollInfo(pollHex: string): Promise<PollInfo> {
  await ensureSigner();
  return JSON.parse(_poll_info(pollHex.trim())) as PollInfo;
}

/**
 * Device half of a coin-holder vote: sign the unsigned ballot `bundleHex` a prover built, for
 * the poll `pollHex` and the choice index the user approved. The device recomputes the hash
 * from the poll definition under the poll's own domain, which no chain accepts as a payment, so
 * this cannot move funds; it refuses a ballot for another poll, another choice or another
 * snapshot. Returns the signatures and the weight the ballot declares.
 *
 * A posted ballot is public: its weight, its choice and the notes it votes with.
 */
export async function signBallot(
  seedHex: string,
  network: Network,
  pollHex: string,
  choice: number,
  bundleHex: string,
  alphasJson: string,
): Promise<{ weightSompi: bigint; sigs: DeviceSig[] }> {
  await ensureSigner();
  const out = JSON.parse(_sign_ballot(seedHex.trim(), network, pollHex.trim(), choice, bundleHex, alphasJson)) as {
    weight_sompi: string;
    sigs: DeviceSig[];
  };
  return { weightSompi: BigInt(out.weight_sompi), sigs: out.sigs };
}

/** [`signBallot`] for a sealed poll: the signatures cover the choice and `saltHex` (from
 *  [`ballotSalt`]), neither of which is in the posted ballot. */
export async function signSealedBallot(
  seedHex: string,
  network: Network,
  pollHex: string,
  choice: number,
  saltHex: string,
  bundleHex: string,
  alphasJson: string,
): Promise<{ weightSompi: bigint; sigs: DeviceSig[] }> {
  await ensureSigner();
  const out = JSON.parse(_sign_sealed_ballot(seedHex.trim(), network, pollHex.trim(), choice, saltHex.trim(), bundleHex, alphasJson)) as {
    weight_sompi: string;
    sigs: DeviceSig[];
  };
  return { weightSompi: BigInt(out.weight_sompi), sigs: out.sigs };
}

/**
 * The spending key of ONE ACCOUNT of a recovery phrase, as 64-hex.
 *
 * This is what lets a single phrase back up many wallets: ZIP-32 gives every
 * account index an independent, on-chain-unlinkable key, and the result is a plain
 * 32-byte secret that every existing path (address, viewing key, signing) already
 * accepts. Account 0 is the wallet the phrase creates by default.
 */
export async function accountSeedHex(mnemonic: string, account: number): Promise<string> {
  await ensureSigner();
  return account_seed_hex(mnemonic, account);
}

/** The `zkas:` address of one account of a phrase — for previews and discovery. */
export async function accountAddress(mnemonic: string, network: Network, account: number): Promise<string> {
  return offMain({ type: "account_address", mnemonic, network, account }, () => account_address(mnemonic, network, account));
}
