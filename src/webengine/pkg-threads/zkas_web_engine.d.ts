/* tslint:disable */
/* eslint-disable */
/**
 * Build the Halo 2 proving key now (a few seconds, once per page): called when the wallet is
 * idle at the tip, so the first payment does not pay for it. Later calls return at once.
 * Where a gateway page ends, read before it is ingested: `{last, count, reorged}` with `last` the
 * page's final block in the form `Engine::low` uses (null for an empty page). Lets the browser
 * ask for the next page while this one is ingested, instead of leaving the network idle.
 * The index of block `hash_hex` in a gateway page, or -1.
 */
export function page_index_of(bytes: Uint8Array, hash_hex: string): number;
export function page_cursor(bytes: Uint8Array): string;
/**
 * The page's entry point for [`verify_light_manifest_str`].
 */
export function verify_light_manifest(json: string): string;
/**
 * Does a downloaded segment match its manifest entry (size and SHA-256)?
 */
export function segment_matches(bytes: Uint8Array, sha256_hex: string, size: bigint): boolean;
export function warm_prover(): void;
/**
 * [`Engine::pool_weight`] without a synced wallet: a vote from a roll's pool needs the seed (for
 * the vote key), the poll and the pool's records, and nothing of the wallet's chain state. A
 * wallet that reads the chain through a wallet service builds its private votes with this, on
 * the device, so the service never sees the vote key.
 */
export function pool_weight_with_key(sk_hex: string, poll_hex: string, records_hex: string, exclude_json: string): string;
/**
 * The pool notes a registration of `value_sompi` (a decimal string) is split into when the
 * wallet hides its amount: standard sizes first, the remainder last
 * (`vote_roll::standard_parts`). JSON array of decimal strings.
 */
export function registration_parts(value_sompi: string, max_notes: number): string;
/**
 * A delegation: a transfer of this wallet's pool notes on a roll (up to four, the largest, each
 * to a note of its own size) to another holder's vote address (`to_hex`, 43 bytes: what their wallet shows as its vote address
 * for the roll), built and signed with the vote key on this device. `records_hex` is the roll's
 * pool as of now (the vote service's `/rolls/:id/pool`). `exclude_json` lists pool positions to
 * leave alone: notes a transfer posted moments ago already moves, which the records do not show
 * yet. Returns `{roll_id, weight_sompi, notes, positions, left, transfer_hex}`; `left` counts the
 * pool notes a further delegation would move.
 *
 * There is no function here that pays for posting it: a payment of this wallet beside the
 * transfer would show anyone who holds the wallet's viewing key which pool notes were its, and
 * with them its votes on the roll. A vote service's relay posts it.
 */
export function pool_transfer_with_key(sk_hex: string, roll_hex: string, records_hex: string, to_hex: string, exclude_json: string): string;
/**
 * [`Engine::prepare_pool_ballot`] without a synced wallet (see [`pool_weight_with_key`]).
 */
export function pool_ballot_with_key(sk_hex: string, poll_hex: string, records_hex: string, choice: number, positions_json: string): string;
export function address_of_fvk(fvk_hex: string): string;
/**
 * The page's entry point for [`verify_manifest_str`].
 */
export function verify_manifest(json: string): string;
/**
 * The page's entry point for [`verify_details_manifest_str`].
 */
export function verify_details_manifest(json: string): string;
/**
 * r" Deferred promise - an object that has `resolve()` and `reject()`
 * r" functions that can be called outside of the promise body.
 * r" WARNING: This function uses `eval` and can not be used in environments
 * r" where dynamically-created code can not be executed such as web browser
 * r" extensions.
 * r" @category General
 */
export function defer(): Promise<any>;
/**
 * Initialize Rust panic handler in console mode.
 *
 * This will output additional debug information during a panic to the console.
 * This function should be called right after loading WASM libraries.
 * @category General
 */
export function initConsolePanicHook(): void;
/**
 * Initialize Rust panic handler in browser mode.
 *
 * This will output additional debug information during a panic in the browser
 * by creating a full-screen `DIV`. This is useful on mobile devices or where
 * the user otherwise has no access to console/developer tools. Use
 * {@link presentPanicHookLogs} to activate the panic logs in the
 * browser environment.
 * @see {@link presentPanicHookLogs}
 * @category General
 */
export function initBrowserPanicHook(): void;
/**
 * Present panic logs to the user in the browser.
 *
 * This function should be called after a panic has occurred and the
 * browser-based panic hook has been activated. It will present the
 * collected panic logs in a full-screen `DIV` in the browser.
 * @see {@link initBrowserPanicHook}
 * @category General
 */
export function presentPanicHookLogs(): void;
/**
 * Configuration for the WASM32 bindings runtime interface.
 * @see {@link IWASM32BindingsConfig}
 * @category General
 */
export function initWASM32Bindings(config: IWASM32BindingsConfig): void;
/**
 * Set the logger log level using a string representation.
 * Available variants are: 'off', 'error', 'warn', 'info', 'debug', 'trace'
 * @category General
 */
export function setLogLevel(level: "off" | "error" | "warn" | "info" | "debug" | "trace"): void;
export function initThreadPool(num_threads: number): Promise<any>;
export function wbg_rayon_start_worker(receiver: number): void;
/**
 *
 *  Kaspa `Address` version (`PubKey`, `PubKey ECDSA`, `ScriptHash`)
 *
 * @category Address
 */
export enum AddressVersion {
  /**
   * PubKey addresses always have the version byte set to 0
   */
  PubKey = 0,
  /**
   * PubKey ECDSA addresses always have the version byte set to 1
   */
  PubKeyECDSA = 1,
  /**
   * ScriptHash addresses always have the version byte set to 8
   */
  ScriptHash = 8,
  /**
   * ZKas shielded (Orchard) addresses have the version byte set to 9.
   * The payload is the 43-byte raw Orchard address (diversifier ‖ pk_d). Such
   * an address is never spent through a transparent script — it is the
   * recipient of a shielded (Orchard) output — so it maps to no standard
   * script class (PLAN §2.10).
   */
  ShieldedOrchard = 9,
}
/**
 * @category Consensus
 */
export enum NetworkType {
  Mainnet = 0,
  Testnet = 1,
  Devnet = 2,
  Simnet = 3,
}

/**
 * Interface defines the structure of a Script Public Key.
 * 
 * @category Consensus
 */
export interface IScriptPublicKey {
    version : number;
    script: HexString;
}



    /**
     * Generic network address representation.
     * 
     * @category General
     */
    export interface INetworkAddress {
        /**
         * IPv4 or IPv6 address.
         */
        ip: string;
        /**
         * Optional port number.
         */
        port?: number;
    }



/**
 * Interface for configuring workflow-rs WASM32 bindings.
 * 
 * @category General
 */
export interface IWASM32BindingsConfig {
    /**
     * This option can be used to disable the validation of class names
     * for instances of classes exported by Rust WASM32 when passing
     * these classes to WASM32 functions.
     * 
     * This can be useful to programmatically disable checks when using
     * a bundler that mangles class symbol names.
     */
    validateClassNames : boolean;
}


/**
 *
 * Abortable trigger wraps an `Arc<AtomicBool>`, which can be cloned
 * to signal task terminating using an atomic bool.
 *
 * ```text
 * let abortable = Abortable::default();
 * let result = my_task(abortable).await?;
 * // ... elsewhere
 * abortable.abort();
 * ```
 *
 * @category General
 */
export class Abortable {
  free(): void;
  isAborted(): boolean;
  constructor();
  abort(): void;
  check(): void;
  reset(): void;
}
/**
 * Error emitted by [`Abortable`].
 * @category General
 */
export class Aborted {
  private constructor();
  free(): void;
}
/**
 * Kaspa [`Address`] struct that serializes to and from an address format string: `kaspa:qz0s...t8cv`.
 *
 * @category Address
 */
export class Address {
/**
** Return copy of self without private attributes.
*/
  toJSON(): Object;
/**
* Return stringified version of self.
*/
  toString(): string;
  free(): void;
  constructor(address: string);
  /**
   * Convert an address to a string.
   */
  toString(): string;
  static validate(address: string): boolean;
  readonly prefix: string;
  readonly payload: string;
  readonly version: string;
  set setPrefix(value: string);
}
export class Engine {
  free(): void;
  /**
   * Everything needed to resume: kept by the page (IndexedDB) and given to `restore`.
   */
  checkpoint(): Uint8Array;
  /**
   * Restore what [`Engine::known_bytes`] returned (after `restore`).
   */
  load_known(bytes: Uint8Array): void;
  /**
   * The matured anchor: the node's tree frontier at a chain block deep enough that a spend
   * rooted there is final when mined (the gateway's `/tree?below=<tip - margin>`). Notes
   * below its leaf count are spendable; the rest are maturing. Witnesses are advanced to it
   * here, a little at a time, so a send is a lookup.
   * Take `boundary_json` as the matured anchor. Returns why not, if not: "ahead" (beyond what
   * this wallet has ingested) or "below_base" (below the leaves it holds); the last anchor stays.
   */
  set_anchor(boundary_json: string): string | undefined;
  ingest_page(bytes: Uint8Array): string;
  /**
   * Known transaction details not yet applied, for the page to keep beside the checkpoint.
   */
  known_bytes(): Uint8Array;
  /**
   * This wallet's pool notes for a poll voted from a roll's pool, in groups of up to four,
   * leaving out the positions in `exclude_json` (pool notes already voted with). The weight
   * and count cover every pool note.
   * `records_hex` is the pool's records (the vote service's `/polls/:id/pool`); they must lead
   * to the poll's pool root, so a wrong set yields nothing. The pool notes are found with the
   * vote key derived from the seed, so this needs the spending key.
   */
  pool_weight(sk_hex: string, poll_hex: string, records_hex: string, exclude_json: string): string;
  /**
   * This wallet's coins at a voter roll's snapshot, in groups of up to four (one registration
   * each), largest first; `exclude_json` lists positions already registered.
   */
  roll_weight(roll_hex: string, exclude_json: string): string;
  /**
   * The mempool's shielded bundles (hex payloads, from the gateway's `/mempool`): what they
   * would do to this wallet once mined. Bundles already counted from the unsettled blocks
   * are skipped, so a payment crossing from mempool to block is counted once.
   */
  set_mempool(payloads_json: string): void;
  /**
   * What this wallet can vote with in the poll `poll_hex` (`kaspa_shielded_core::vote`): the
   * notes it still holds that were in the tree at the poll's snapshot. A note spent after the
   * snapshot still counts in the poll, but is no longer in this wallet and is not included.
   * Returns `{poll_id, weight_sompi, notes, groups: [{positions, weight_sompi}]}`: one group
   * (up to 4 notes, largest first) per ballot, to pass to [`Engine::prepare_ballot`].
   * `exclude_json` is a list of positions to leave out of the groups (notes already voted
   * with): the grouping shifts when the wallet spends a note, so a caller names what it has
   * used instead of remembering old groups. `weight_sompi` and `notes` cover every note.
   * `carriers_json` lists the transaction ids (hex) of the payments this wallet made to post
   * its own ballots in this poll: they spend coins that had voted, so they are not what
   * `spent_since_snapshot` warns about.
   */
  vote_weight(poll_hex: string, exclude_json: string, carriers_json: string): string;
  /**
   * Counts only, for the diagnostic log: where the tree, its base and the anchor are, and how
   * many leaves the oldest coin not yet under the anchor still needs (0: all spendable).
   */
  anchor_debug(): string;
  /**
   * Build and prove a payment of `amount` sompi to `to` (a `zkas:` address) from this
   * wallet's matured notes, rooted at the matured anchor. `sk_hex` is the wallet's 32-byte
   * spending key; it is used for this call only. Returns the bundle to submit, the leaf
   * positions it spends and the fee. Nothing is marked spent until [`Engine::mark_sent`].
   */
  prepare_send(sk_hex: string, to: string, amount: bigint, memo: string): string;
  /**
   * Tell the engine which coins a vote depends on: a ballot in a poll that holds its coins, or
   * a registration on a voter roll, stops counting when one of its coins is spent.
   * `reserved_json` = `[{position, until_daa}]` (`until_daa` null: until the page releases it).
   * Payments, merges and the fees of vote transactions then leave these coins alone;
   * a payment that cannot be made without them fails with an error that starts with
   * [`RESERVED_ERROR`], and is made anyway when its options say `spend_reserved`.
   */
  set_reserved(reserved_json: string): void;
  /**
   * This wallet's tree frontier at `low()`, as the gateway's /tree answers it — for the
   * check against the node. Undefined while the wallet holds no tree of its own.
   */
  tip_frontier(): string | undefined;
  /**
   * A wallet adopted from a wallet service's scan receipt (see [`Engine::from_receipt`]).
   */
  static adopt_receipt(fvk_hex: string, receipt: Uint8Array, node_boundary_json: string, birthday: bigint): Engine;
  /**
   * History rows still missing what only the full transaction holds (received memos, own
   * sends' recipient, memo and fee), as `[{"txid", "daa"}]`, oldest first: what the page
   * should fetch the detail chunks for.
   */
  details_wanted(): string;
  /**
   * This wallet's scan receipt (see [`Engine::scan_receipt`]), JSON as walletd answers it.
   */
  export_receipt(): string;
  /**
   * See [`Engine::segment`].
   */
  ingest_segment(bytes: Uint8Array, index: bigint, from_block_hex: string, to_boundary_json: string): string;
  /**
   * A gateway page read for the look at the tip (see [`Engine::look_page`]).
   */
  lookahead_page(bytes: Uint8Array, after_hex: string, tip_daa: bigint): string;
  /**
   * Build, prove and sign one ballot for `choice` (an index into the poll's choices) with the
   * notes at `positions_json` (one group from [`Engine::vote_weight`]; positions never change,
   * so ballots from different groups never share a note). `sk_hex` is used for this call only.
   * Nothing is spent and nothing is submitted: the result's `ballot_hex` is posted to the
   * ballot box by a relay, or by this wallet with [`Engine::prepare_carrier`].
   *
   * The ballot reveals its weight, its choice and the nullifiers of the notes it votes with,
   * so a later spend of those notes can be linked to it.
   *
   * A sealed poll's ballot does not show its choice; the result then also has `reveal_hex`,
   * which opens it once published after the close. Its salt comes from the seed
   * ([`kaspa_shielded_core::vote::derive_salt`]), so the same call makes the same reveal again.
   * A poll that takes ballots anchored after its snapshot is voted here at the snapshot.
   */
  prepare_ballot(sk_hex: string, poll_hex: string, choice: number, positions_json: string): string;
  lookahead_clear(): void;
  /**
   * Build the ordinary payment that posts `ballot_hex` to the poll's ballot box, paid from
   * one settled coin of this wallet (the fee only; the rest returns as change). Returns the
   * shape of [`Engine::prepare_payment`], to submit and then [`Engine::mark_sent`]. The
   * ballot is checked first, so the fee is never paid for one that cannot count.
   *
   * `voted_json` lists the positions of this wallet's coins that have already voted in this
   * poll, including the ballot being posted. The fee is paid only with a coin received after
   * the snapshot or one of those: a snapshot coin that has not voted yet would leave the wallet,
   * and with it that coin's weight in every later ballot of this poll.
   */
  prepare_carrier(sk_hex: string, poll_hex: string, ballot_hex: string, voted_json: string): string;
  /**
   * The general form of [`Engine::prepare_send`]: several payees in one transaction
   * (`payees_json` = `[{to, amount_sompi, memo}]`), or a consolidation (`opts.consolidate`:
   * no payees; the wallet's settled coins merged into one, paid to itself), with
   * `opts.recoverable` (default true) choosing whether the payment can be read back from
   * the seed (false = the wallet's "private sends"). Returns the same shape as prepare_send,
   * plus `merged` (coins merged) for a consolidation.
   */
  prepare_payment(sk_hex: string, payees_json: string, opts_json: string): string;
  /**
   * [`Engine::remember_anchor_json`].
   */
  remember_anchor(boundary_json: string): void;
  /**
   * [`Engine::slice_roots_from`].
   */
  set_slice_roots(manifest_json: string, newest_to_json: string): number;
  /**
   * Where the next look resumes (see [`Engine::look_resume`]).
   */
  lookahead_resume(): string | undefined;
  /**
   * [`Engine::ingest_page`] up to and including block `stop_hex` (the whole page when absent).
   */
  ingest_page_until(bytes: Uint8Array, stop_hex: string): string;
  /**
   * Complete history rows from one published detail chunk (`det-*.zkd`, already checked by
   * the page against the signed details manifest: `segment_matches`). Returns how many rows
   * were filled. A chunk only ADDS details to rows this wallet's own scan found; see
   * `WalletDb::recover_received_from_bundle`.
   */
  apply_detail_chunk(bytes: Uint8Array, segment: bigint, chunk: number): number;
  /**
   * Build a ballot from pool notes (positions from [`Engine::pool_weight`]), signed with the
   * vote key. Same result shape as [`Engine::prepare_ballot`]. Post it through a relay: paying
   * the carrier from this wallet would show one of its coins beside the vote.
   */
  prepare_pool_ballot(sk_hex: string, poll_hex: string, records_hex: string, choice: number, positions_json: string): string;
  /**
   * [`Engine::segment_light`]: a light segment, or `{"needs_full": true}`.
   */
  ingest_light_segment(bytes: Uint8Array, index: bigint, from_block_hex: string, to_boundary_json: string): string;
  /**
   * See [`Engine::page`].
   * [`Engine::probe_segment`].
   */
  ingest_probe_segment(bytes: Uint8Array, index: bigint, from_block_hex: string, to_boundary_json: string): string;
  /**
   * Build a registration on a roll: the coins at `positions_json` (one group from
   * [`Engine::roll_weight`]) paid whole into the roll's pool, to this wallet's vote key for the
   * roll, as `notes` pool notes of standard sizes (1 to 4). Nothing is spent; post the result's
   * `registration_hex` with [`Engine::prepare_registration_carrier`] (or a relay). Until the
   * roll's lock ends these coins must not move, or the registration is dropped.
   */
  prepare_registration(sk_hex: string, roll_hex: string, positions_json: string, notes: number): string;
  /**
   * The payment that publishes a poll's proposal text (`text_hex`), which must be the text
   * whose hash the poll carries.
   */
  prepare_text_carrier(sk_hex: string, poll_hex: string, text_hex: string): string;
  /**
   * [`Engine::snapshot_block_needed`].
   */
  snapshot_needs_state(def_hex: string): string | undefined;
  /**
   * Build (or extend) the wallet's spend index, the subtree cache, for at most `budget_ms`;
   * returns true once it covers the anchor. With it a payment's witnesses are O(tree depth)
   * lookups: without it the first payment after time away rebuilt every coin's witness
   * over every leaf since (69 s of proving in the browser after two days away, 3 Nov). One
   * hash per leaf, resumable, so it runs in slices between tip polls and never holds the
   * worker for long. A wallet with no coins has nothing to index.
   */
  build_spend_index_step(budget_ms: number): boolean;
  /**
   * The payment that publishes reveals of this wallet's sealed ballots (`reveals_json`: hex of
   * each), after the poll's close, many per carrier (up to the limit of one message).
   */
  prepare_reveal_carrier(sk_hex: string, poll_hex: string, reveals_json: string): string;
  /**
   * The payment that announces a poll on chain (its definition, for any service that lists
   * announced polls), paying a fee of at least `fee_sompi`: such a service takes only
   * announcements that paid its price. The poll must be valid and of this network.
   */
  prepare_announce_carrier(sk_hex: string, poll_hex: string, fee_sompi: string): string;
  /**
   * The payment that posts a registration, paid from one settled coin that is not registered
   * (`registered_json`: every position this wallet has registered on the roll): paying with a
   * registered coin would move it and drop its registration.
   */
  prepare_registration_carrier(sk_hex: string, roll_hex: string, registration_hex: string, registered_json: string): string;
  low(): string;
  /**
   * A new wallet watching `fvk_hex`, starting at a manifest segment boundary (`from` of the
   * segment the birthday falls in: its frontier and block). `birthday` is kept for status.
   */
  constructor(fvk_hex: string, boundary_json: string, birthday: bigint);
  status(): string;
  /**
   * This wallet's history in walletd's `/api/wallet/history` shape, newest first, so the app's
   * history view reads it unchanged, recipients and per-address breakdown included.
   */
  history(limit: number, offset: number): string;
  /**
   * A wallet restored from `checkpoint()` bytes.
   */
  static restore(fvk_hex: string, bytes: Uint8Array): Engine;
  scanned(): bigint;
  /**
   * Are all of these leaf positions still unspent notes of this wallet (none spent or parked
   * since)? A payment proven ahead of the user's confirmation is submitted only if so.
   */
  unspent(positions_json: string): boolean;
  /**
   * The payment `txid` was accepted by the node: park its notes (they leave the balance, and
   * return on their own if the payment is never mined) and record the change coming back.
   */
  mark_sent(positions_json: string, txid_hex: string, outflow: bigint): void;
}
/**
 * @category General
 */
export class Hash {
  free(): void;
  constructor(hex_str: string);
  toString(): string;
}
/**
 *
 * NetworkId is a unique identifier for a kaspa network instance.
 * It is composed of a network type and an optional suffix.
 *
 * @category Consensus
 */
export class NetworkId {
/**
** Return copy of self without private attributes.
*/
  toJSON(): Object;
/**
* Return stringified version of self.
*/
  toString(): string;
  free(): void;
  toString(): string;
  addressPrefix(): string;
  constructor(value: any);
  type: NetworkType;
  get suffix(): number | undefined;
  set suffix(value: number | null | undefined);
  readonly id: string;
}
/**
 * Represents a Kaspad ScriptPublicKey
 * @category Consensus
 */
export class ScriptPublicKey {
/**
** Return copy of self without private attributes.
*/
  toJSON(): Object;
/**
* Return stringified version of self.
*/
  toString(): string;
  free(): void;
  constructor(version: number, script: any);
  version: number;
  readonly script: string;
}
export class SigHashType {
  private constructor();
  free(): void;
}
/**
 * Holds details about an individual transaction output in a utxo
 * set such as whether or not it was contained in a coinbase tx, the daa
 * score of the block that accepts the tx, its public key script, and how
 * much it pays.
 * @category Consensus
 */
export class TransactionUtxoEntry {
  private constructor();
/**
** Return copy of self without private attributes.
*/
  toJSON(): Object;
/**
* Return stringified version of self.
*/
  toString(): string;
  free(): void;
  amount: bigint;
  scriptPublicKey: ScriptPublicKey;
  blockDaaScore: bigint;
  isCoinbase: boolean;
  get covenantId(): Hash | undefined;
  set covenantId(value: Hash | null | undefined);
}
export class wbg_rayon_PoolBuilder {
  private constructor();
  free(): void;
  numThreads(): number;
  build(): void;
  receiver(): number;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly __wbg_engine_free: (a: number, b: number) => void;
  readonly address_of_fvk: (a: number, b: number, c: number) => void;
  readonly engine_adopt_receipt: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: bigint) => void;
  readonly engine_anchor_debug: (a: number, b: number) => void;
  readonly engine_apply_detail_chunk: (a: number, b: number, c: number, d: number, e: bigint, f: number) => void;
  readonly engine_build_spend_index_step: (a: number, b: number) => number;
  readonly engine_checkpoint: (a: number, b: number) => void;
  readonly engine_details_wanted: (a: number, b: number) => void;
  readonly engine_export_receipt: (a: number, b: number) => void;
  readonly engine_history: (a: number, b: number, c: number, d: number) => void;
  readonly engine_ingest_light_segment: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: number) => void;
  readonly engine_ingest_page: (a: number, b: number, c: number, d: number) => void;
  readonly engine_ingest_page_until: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
  readonly engine_ingest_probe_segment: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: number) => void;
  readonly engine_ingest_segment: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: number) => void;
  readonly engine_known_bytes: (a: number, b: number) => void;
  readonly engine_load_known: (a: number, b: number, c: number) => void;
  readonly engine_lookahead_clear: (a: number) => void;
  readonly engine_lookahead_page: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint) => void;
  readonly engine_lookahead_resume: (a: number, b: number) => void;
  readonly engine_low: (a: number, b: number) => void;
  readonly engine_mark_sent: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint) => void;
  readonly engine_new: (a: number, b: number, c: number, d: number, e: number, f: bigint) => void;
  readonly engine_pool_weight: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
  readonly engine_prepare_announce_carrier: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
  readonly engine_prepare_ballot: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
  readonly engine_prepare_carrier: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
  readonly engine_prepare_payment: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
  readonly engine_prepare_pool_ballot: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
  readonly engine_prepare_registration: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
  readonly engine_prepare_registration_carrier: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
  readonly engine_prepare_reveal_carrier: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
  readonly engine_prepare_send: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint, h: number, i: number) => void;
  readonly engine_prepare_text_carrier: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
  readonly engine_remember_anchor: (a: number, b: number, c: number, d: number) => void;
  readonly engine_restore: (a: number, b: number, c: number, d: number, e: number) => void;
  readonly engine_roll_weight: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
  readonly engine_scanned: (a: number) => bigint;
  readonly engine_set_anchor: (a: number, b: number, c: number, d: number) => void;
  readonly engine_set_mempool: (a: number, b: number, c: number, d: number) => void;
  readonly engine_set_reserved: (a: number, b: number, c: number, d: number) => void;
  readonly engine_set_slice_roots: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
  readonly engine_snapshot_needs_state: (a: number, b: number, c: number, d: number) => void;
  readonly engine_status: (a: number, b: number) => void;
  readonly engine_tip_frontier: (a: number, b: number) => void;
  readonly engine_unspent: (a: number, b: number, c: number) => number;
  readonly engine_vote_weight: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
  readonly page_cursor: (a: number, b: number, c: number) => void;
  readonly page_index_of: (a: number, b: number, c: number, d: number, e: number) => void;
  readonly pool_ballot_with_key: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
  readonly pool_transfer_with_key: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
  readonly pool_weight_with_key: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
  readonly registration_parts: (a: number, b: number, c: number, d: number) => void;
  readonly segment_matches: (a: number, b: number, c: number, d: number, e: bigint) => number;
  readonly verify_details_manifest: (a: number, b: number, c: number) => void;
  readonly verify_light_manifest: (a: number, b: number, c: number) => void;
  readonly verify_manifest: (a: number, b: number, c: number) => void;
  readonly warm_prover: () => void;
  readonly __wbg_get_networkid_suffix: (a: number) => number;
  readonly __wbg_get_networkid_type: (a: number) => number;
  readonly __wbg_networkid_free: (a: number, b: number) => void;
  readonly __wbg_set_networkid_suffix: (a: number, b: number) => void;
  readonly __wbg_set_networkid_type: (a: number, b: number) => void;
  readonly networkid_addressPrefix: (a: number, b: number) => void;
  readonly networkid_ctor: (a: number, b: number) => void;
  readonly networkid_id: (a: number, b: number) => void;
  readonly networkid_toString: (a: number, b: number) => void;
  readonly __wbg_get_scriptpublickey_version: (a: number) => number;
  readonly __wbg_get_transactionutxoentry_amount: (a: number) => bigint;
  readonly __wbg_get_transactionutxoentry_blockDaaScore: (a: number) => bigint;
  readonly __wbg_get_transactionutxoentry_covenantId: (a: number) => number;
  readonly __wbg_get_transactionutxoentry_isCoinbase: (a: number) => number;
  readonly __wbg_get_transactionutxoentry_scriptPublicKey: (a: number) => number;
  readonly __wbg_scriptpublickey_free: (a: number, b: number) => void;
  readonly __wbg_set_scriptpublickey_version: (a: number, b: number) => void;
  readonly __wbg_set_transactionutxoentry_amount: (a: number, b: bigint) => void;
  readonly __wbg_set_transactionutxoentry_blockDaaScore: (a: number, b: bigint) => void;
  readonly __wbg_set_transactionutxoentry_covenantId: (a: number, b: number) => void;
  readonly __wbg_set_transactionutxoentry_isCoinbase: (a: number, b: number) => void;
  readonly __wbg_set_transactionutxoentry_scriptPublicKey: (a: number, b: number) => void;
  readonly __wbg_transactionutxoentry_free: (a: number, b: number) => void;
  readonly scriptpublickey_constructor: (a: number, b: number, c: number) => void;
  readonly scriptpublickey_script_as_hex: (a: number, b: number) => void;
  readonly __wbg_sighashtype_free: (a: number, b: number) => void;
  readonly rustsecp256k1_v0_10_0_context_create: (a: number) => number;
  readonly rustsecp256k1_v0_10_0_default_error_callback_fn: (a: number, b: number) => void;
  readonly rustsecp256k1_v0_10_0_default_illegal_callback_fn: (a: number, b: number) => void;
  readonly rustsecp256k1_v0_10_0_context_destroy: (a: number) => void;
  readonly __wbg_wbg_rayon_poolbuilder_free: (a: number, b: number) => void;
  readonly initThreadPool: (a: number) => number;
  readonly wbg_rayon_poolbuilder_build: (a: number) => void;
  readonly wbg_rayon_poolbuilder_numThreads: (a: number) => number;
  readonly wbg_rayon_poolbuilder_receiver: (a: number) => number;
  readonly wbg_rayon_start_worker: (a: number) => void;
  readonly __wbg_hash_free: (a: number, b: number) => void;
  readonly hash_constructor: (a: number, b: number) => number;
  readonly hash_toString: (a: number, b: number) => void;
  readonly address_constructor: (a: number, b: number) => number;
  readonly address_payload: (a: number, b: number) => void;
  readonly address_prefix: (a: number, b: number) => void;
  readonly address_set_setPrefix: (a: number, b: number, c: number) => void;
  readonly address_toString: (a: number, b: number) => void;
  readonly address_validate: (a: number, b: number) => number;
  readonly address_version: (a: number, b: number) => void;
  readonly __wbg_address_free: (a: number, b: number) => void;
  readonly defer: () => number;
  readonly initBrowserPanicHook: () => void;
  readonly initConsolePanicHook: () => void;
  readonly presentPanicHookLogs: () => void;
  readonly initWASM32Bindings: (a: number, b: number) => void;
  readonly __wbg_abortable_free: (a: number, b: number) => void;
  readonly __wbg_aborted_free: (a: number, b: number) => void;
  readonly abortable_abort: (a: number) => void;
  readonly abortable_check: (a: number, b: number) => void;
  readonly abortable_isAborted: (a: number) => number;
  readonly abortable_new: () => number;
  readonly abortable_reset: (a: number) => void;
  readonly setLogLevel: (a: number) => void;
  readonly __wbindgen_export_0: (a: number) => void;
  readonly memory: WebAssembly.Memory;
  readonly __wbindgen_export_2: (a: number, b: number, c: number) => void;
  readonly __wbindgen_export_3: (a: number, b: number) => number;
  readonly __wbindgen_export_4: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
  readonly __wbindgen_thread_destroy: (a?: number, b?: number, c?: number) => void;
  readonly __wbindgen_start: (a: number) => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput, memory?: WebAssembly.Memory, thread_stack_size?: number }} module - Passing `SyncInitInput` directly is deprecated.
* @param {WebAssembly.Memory} memory - Deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput, memory?: WebAssembly.Memory, thread_stack_size?: number } | SyncInitInput, memory?: WebAssembly.Memory): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput>, memory?: WebAssembly.Memory, thread_stack_size?: number }} module_or_path - Passing `InitInput` directly is deprecated.
* @param {WebAssembly.Memory} memory - Deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput>, memory?: WebAssembly.Memory, thread_stack_size?: number } | InitInput | Promise<InitInput>, memory?: WebAssembly.Memory): Promise<InitOutput>;
