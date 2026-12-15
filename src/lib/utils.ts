import { api, type ChainHistoryRow } from "../api";
import { displayName } from "../contacts";
import type { Network } from "../signer";
import type { Status } from "../api";
import { safeText } from "./safetext";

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

// A zkas: shielded address is bech32 with an "orchard" version byte; a full
// decode happens on-device at send time, but this catches the obvious typo/paste
// mistakes instantly so the user gets a red/green cue while typing.
/// The same test for a KASPA address, for the dual-mining payout field.
///
/// That field was gated on `startsWith("kaspa:")` — a prefix check, which is exactly the
/// shape that left 1,650 KAS parked for ten hours when an address carrying a SPACE passed a
/// prefix test on the OTC desk. The charset class is what catches it: bech32 omits `b`, `i`,
/// `o` and `1` precisely because they are confusable in transcription, and a space is not in
/// it either, so internal whitespace fails here rather than being silently stripped.
///
/// Ends are trimmed because that is what a paste carries; the body is then tested whole.
export function looksLikeKaspaAddress(a: string): boolean {
  return /^kaspa(test|sim|dev)?:[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,80}$/.test(a.trim());
}

export function looksLikeAddress(a: string): boolean {
  const s = a.trim();
  return /^(zkas|firecash)(test|sim|dev)?:[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{60,80}$/.test(s);
}

export type AddressNetwork = "mainnet" | "testnet" | "devnet" | "simnet";

/// The network an address is for, from its prefix (zkas: mainnet, zkastest: testnet, zkasdev:
/// devnet, zkassim: simnet; the legacy firecash prefixes likewise), or null when it is not one.
///
/// `looksLikeAddress` accepts all four families, and nothing compared the family with the
/// wallet's: a zkastest: address pasted into a mainnet wallet passed every check here and was
/// paid. The on-chain payment is to a key, not a prefix, so the money went to whoever holds
/// that key on mainnet, which is usually nobody's wallet that is watching.
export function addressNetwork(a: string): AddressNetwork | null {
  const m = /^(?:zkas|firecash)(test|sim|dev)?:/.exec(a.trim());
  if (!m) return null;
  return m[1] === "test" ? "testnet" : m[1] === "dev" ? "devnet" : m[1] === "sim" ? "simnet" : "mainnet";
}

/// The wallet's network as walletd reports it ("mainnet", "testnet-10", …), reduced to the
/// address families above. Absent means mainnet, the chain everything actually runs on.
export function walletNetworkName(network: string | null | undefined): AddressNetwork {
  const n = (network ?? "mainnet").toLowerCase();
  if (n.startsWith("testnet")) return "testnet";
  if (n.startsWith("devnet")) return "devnet";
  if (n.startsWith("simnet")) return "simnet";
  return "mainnet";
}

/// A recipient this wallet can pay: a well-formed address of the wallet's own network.
export function recipientOk(a: string, network: string | null | undefined): boolean {
  return looksLikeAddress(a) && addressNetwork(a) === walletNetworkName(network);
}

// A scanned QR may be a bare address ("zkas:pxvt…") or a payment URI carrying
// an amount ("zkas:pxvt…?amount=1.5"). Split off the address and, if present,
// a numeric amount the caller can prefill.
export function parsePaymentUri(text: string): { address: string; amount?: string; memo?: string; label?: string } {
  const s = text.trim();
  const q = s.indexOf("?");
  if (q === -1) return { address: s };
  const address = s.slice(0, q);
  const p = new URLSearchParams(s.slice(q + 1));
  const amount = p.get("amount");
  return {
    address,
    amount: amount && /^\d*\.?\d+$/.test(amount) ? amount : undefined,
    // Both come off a QR or a link a stranger supplied and are shown next to the amount
    // and the address, so they get the same treatment as a contact name.
    memo: safeText(p.get("memo") ?? "") || undefined,
    label: safeText(p.get("label") ?? "") || undefined,
  };
}

export type PasteResult = { ok: true; text: string } | { ok: false; reason: "unavailable" | "denied" | "empty" };

export async function pasteText(): Promise<PasteResult> {
  // Android's WebView does not implement the async clipboard READ api at all — writing
  // works, reading is simply absent — so Paste could never work in the installed app and
  // told users "this browser won't share the clipboard" while they stood in a wallet,
  // not a browser. The native shell has to be asked through the platform plugin instead.
  //
  // Tried first, and only on the native shell, so browsers keep the standard path.
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) {
    try {
      const { Clipboard } = await import("@capacitor/clipboard");
      const { value } = await Clipboard.read();
      const native = (value ?? "").trim();
      return native ? { ok: true, text: native } : { ok: false, reason: "empty" };
    } catch (e) {
      // The plugin's answer is final on the native app. It REJECTS on an empty clipboard
      // ("There is no data on the clipboard"); falling through to the web path then asked the
      // WebView, which never shares the clipboard, and an empty clipboard was reported as "this
      // browser won't share the clipboard", in an app. Only a shell without the plugin goes on.
      const code = (e as { code?: string } | null)?.code;
      const msg = String((e as { message?: string } | null)?.message ?? e ?? "");
      if (code !== "UNIMPLEMENTED" && !/not implemented/i.test(msg)) return { ok: false, reason: "empty" };
    }
  }
  if (!navigator.clipboard?.readText) return { ok: false, reason: "unavailable" };
  let text: string;
  try {
    text = (await navigator.clipboard.readText()).trim();
  } catch {
    return { ok: false, reason: "denied" };
  }
  return text ? { ok: true, text } : { ok: false, reason: "empty" };
}

// Keep a money field to something that can actually be a number: digits, one
// decimal point, at most 8 places (a sompi is 1e-8 ZKAS — more digits are not
// representable and silently round).
/// A plain decimal, never exponential notation.
///
/// `String(Number(x))` switches to exponential below 1e-6, which is how the Max button put
/// "1e-7" into the amount field. Amounts are shown to people and re-parsed by the field's
/// own sanitiser, and neither handles an exponent the way a reader would.
export function trimTrailingZeros(fixed: string): string {
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

/// What the amount FIELD shows: exactly what was typed, with Arabic-Indic and Persian digits and
/// the Arabic decimal/thousands marks mapped to their ASCII forms (an Arabic or Farsi keyboard
/// would otherwise produce a field nothing can read). Nothing is removed or reordered.
///
/// The field used to hold `sanitizeAmountInput(previous + keystroke)` — the sanitiser applied
/// to its OWN earlier output, one keystroke at a time. Each step was right for the string it
/// saw and the sequence was wrong: typing "1,000.50" went "1," -> "1." -> "1.0" -> "1.00" ->
/// "1.000" -> "1.000." (two dots: grouping, so "1000") -> ... -> 100050, a hundred times the
/// amount on screen moments earlier. "12..5" became 125 and "1.5." became 15. So the field now
/// keeps the text and the VALUE is read from the whole string, once, by `parseAmountText`.
export function typedAmount(raw: string): string {
  return raw
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u066b\u066c]/g, (m) => (m === "\u066b" ? "." : ","));
}

export type AmountText =
  | { kind: "empty" }
  /// A plain ASCII decimal: digits, at most one ".", at most 8 places.
  | { kind: "ok"; value: string }
  /// Half-typed but heading somewhere valid ("1." / "1,"): not an amount yet, nothing to warn about.
  | { kind: "incomplete" }
  /// Malformed or ambiguous: the user must fix it. Never guessed at.
  | { kind: "invalid" };

/// The decimal mark the given UI language writes ("," for de/fr/ru/…, "." for en/zh/ja/…), or
/// undefined when the platform cannot say. Used ONLY to refuse an ambiguous "1,000" / "1.000":
/// a single mark followed by exactly three digits is a thousands separator to one reader and a
/// decimal point to another, and the two readings differ a thousand-fold.
export function decimalMarkFor(lang?: string): "." | "," | undefined {
  try {
    const mark = new Intl.NumberFormat(lang).formatToParts(1.5).find((p) => p.type === "decimal")?.value;
    if (mark === ",") return ",";
    if (mark === "." || mark === "\u066b") return ".";
  } catch {
    /* an unknown tag: no locale rule, the plain reading applies */
  }
  return undefined;
}

const GROUP_SPACES = /[ \u00a0\u202f\u2009'\u2019]/;

/// History search text, lowercased and trimmed; a figure typed the way the UI language writes
/// numbers ("1,5" in German, "1.000" for a thousand there, "1,000" in English) becomes the form
/// the rows are searched by ("1.5", "1000"). Search for "1,5" in a comma language found nothing.
export function searchNeedle(text: string, lang?: string): string {
  const t = text.trim().toLowerCase();
  if (!/\d/.test(t) || !/^[0-9.,\s\u00a0\u202f'\u2019]+$/.test(t)) return t;
  const mark = decimalMarkFor(lang) ?? ".";
  const group = mark === "," ? /[.\s\u00a0\u202f'\u2019]/g : /[,\s\u00a0\u202f'\u2019]/g;
  const plain = t.replace(group, "");
  return mark === "," ? plain.replace(/,/g, ".") : plain;
}

/// Read an amount from the WHOLE text of a money field, strictly.
///
/// - One decimal separator. With both "." and "," present, the LAST mark is the decimal and the
///   other kind is grouping ("1.000,50", "1,000.50"). One kind repeated is grouping only
///   ("1.234.567"). One kind once is the decimal ("1,5", "0.5") — unless it is followed by
///   exactly three digits after a 1-3 digit whole part that does not start with 0 AND it is
///   not `localeDecimal`: "1,000" for an English reader, "1.000" for a German one. That is
///   ambiguous and refused.
/// - Grouping (".", ",", or a space/apostrophe) is accepted only if it is ONE kind throughout,
///   the first group has 1-3 digits and every later group exactly 3.
/// - Two separators in a row, a separator at the start of a grouped number, a stray character,
///   more than 8 decimals (a sompi is 1e-8; more would be silently cut) -> invalid.
/// - A trailing decimal mark ("1.") -> incomplete: no value, no warning.
/// - Exponents keep their expansion rule: "1e-7" is 0.0000001, negative or >= 1e21 refused.
/** An exponent amount ("1.5e3", "1e-8") as an exact decimal, refused past 8 decimals, below
 *  zero, or at 1e21 and above. */
function expandExponent(s: string): AmountText {
  const m = s.match(/^([+-]?)(\d*)\.?(\d*)[eE]([+-]?\d+)$/);
  if (!m) return { kind: "invalid" };
  const [, sign, intPart, fracPart, expText] = m;
  const exp = Number(expText);
  const digits = (intPart + fracPart).replace(/^0+(?=\d)/, "");
  const allZero = /^0*$/.test(digits);
  if (sign === "-" && !allZero) return { kind: "invalid" };
  if (allZero) return { kind: "ok", value: "0" };
  if (!Number.isFinite(exp) || Math.abs(exp) > 64) return { kind: "invalid" };
  // The decimal point sits after intPart's digits; the exponent moves it.
  const all = intPart + fracPart;
  let point = intPart.length + exp;
  let body = all;
  if (point < 0) {
    body = "0".repeat(-point) + body;
    point = 0;
  } else if (point > body.length) {
    body = body + "0".repeat(point - body.length);
  }
  const whole = body.slice(0, point).replace(/^0+(?=\d)/, "") || "0";
  const frac = body.slice(point).replace(/0+$/, "");
  if (frac.length > 8) return { kind: "invalid" };
  if (whole.length > 21) return { kind: "invalid" }; // 1e21 and above, as before
  return { kind: "ok", value: frac ? `${whole}.${frac}` : whole };
}

export function parseAmountText(raw: string, localeDecimal?: "." | ","): AmountText {
  const s = typedAmount(raw).trim();
  if (s === "") return { kind: "empty" };
  // An EXPONENT first. `1e-7` once reached the old sanitiser and came back as "17" — the digits
  // concatenated, the exponent thrown away: 170 million times what was written. It is expanded,
  // because someone who writes 1e-7 means 1e-7. Eight decimals is the chain's whole precision,
  // so toFixed(8) loses nothing; at or above 1e21 toFixed itself turns exponential and no
  // balance reaches it, so it is refused.
  // Expanded EXACTLY, in decimal digits, not through a float: toFixed(8) rounded, so
  // "9.999999999e0" became 10 and "1e-9" became 0 instead of being refused like the plain
  // "9.999999999" and "0.000000001" are (more than the chain's 8 decimals).
  if (/^[+-]?(\d+\.?\d*|\.\d+)[eE][+-]?\d+$/.test(s)) return expandExponent(s);
  if (!/^[0-9., \u00a0\u202f\u2009'\u2019]+$/.test(s)) return { kind: "invalid" };
  // Two marks in a row ("12..5", "1,.5") are a slip, not a number.
  if (/[^0-9][^0-9]/.test(s)) return { kind: "invalid" };
  const marks: { c: string; i: number }[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c < "0" || c > "9") marks.push({ c: GROUP_SPACES.test(c) ? " " : c, i });
  }
  const pointLike = marks.filter((m) => m.c === "." || m.c === ",");
  const kinds = new Set(pointLike.map((m) => m.c));
  let decimalAt = -1;
  if (kinds.size === 2) decimalAt = pointLike[pointLike.length - 1].i;
  else if (pointLike.length === 1) decimalAt = pointLike[0].i;
  // else: none, or one kind repeated — all grouping.
  if (decimalAt === s.length - 1) {
    // "1." / "1,000." — heading for a decimal: incomplete if one more digit would make it a
    // valid amount ("1,000." is unambiguous once the "." is there, though "1,000" alone is not).
    return parseAmountText(s + "0", localeDecimal).kind === "ok" ? { kind: "incomplete" } : { kind: "invalid" };
  }
  const whole = decimalAt === -1 ? s : s.slice(0, decimalAt);
  const frac = decimalAt === -1 ? "" : s.slice(decimalAt + 1);
  if (!/^\d*$/.test(frac) || frac.length > 8) return { kind: "invalid" };
  const groupMarks = new Set([...whole].filter((c) => c < "0" || c > "9").map((c) => (GROUP_SPACES.test(c) ? " " : c)));
  if (groupMarks.size > 1) return { kind: "invalid" };
  let digits = whole;
  if (groupMarks.size === 1) {
    const g = [...groupMarks][0];
    if (decimalAt !== -1 && g === s[decimalAt]) return { kind: "invalid" };
    const groups = whole.split(/[^0-9]/);
    if (!/^\d{1,3}$/.test(groups[0]) || groups.slice(1).some((x) => !/^\d{3}$/.test(x))) return { kind: "invalid" };
    digits = groups.join("");
  } else if (decimalAt !== -1 && kinds.size === 1 && frac.length === 3 && /^[1-9]\d*$/.test(whole) && localeDecimal !== undefined && localeDecimal !== s[decimalAt]) {
    // "1,000" to someone whose decimal mark is "." (or "1.000" with ","): a thousand, or one?
    // And "1234,567" to the same reader: a grouping mark in the wrong place, not a decimal
    // comma, so it is refused rather than read as 1234.567. A whole part of 0 ("0,125") or none
    // cannot be a group: that stays a decimal.
    return { kind: "invalid" };
  }
  if (digits === "" && frac === "") return { kind: "invalid" };
  return { kind: "ok", value: frac ? `${digits}.${frac}` : digits };
}

/// A plain ASCII amount ("1.234", from Max, a payment link or a QR) written the way the field
/// will read it back. For a reader whose decimal mark is "," the "." becomes ",": "1.234" is
/// otherwise a thousands-grouped 1234 to them, and the field refuses it as ambiguous.
export function amountForField(ascii: string, localeDecimal?: "." | ","): string {
  return localeDecimal === "," ? ascii.replace(".", ",") : ascii;
}

/// The VALUE of a money field as a plain ASCII decimal, or "" when it is empty, half-typed or
/// not a clean amount (see `parseAmountText`). Never a reinterpretation of what was typed.
export function sanitizeAmountInput(raw: string, localeDecimal?: "." | ","): string {
  const r = parseAmountText(raw, localeDecimal);
  return r.kind === "ok" ? r.value : "";
}

// "12.34500000" or "12.345" -> 12.345 (number); NaN if not a clean amount.
export function parseAmount(s: string): number {
  if (!/^\d*\.?\d*$/.test(s.trim()) || s.trim() === "" || s.trim() === ".") return NaN;
  return parseFloat(s);
}

export function trimFc(fc: string): string {
  if (!fc.includes(".")) return fc;
  const [w, f] = fc.split(".");
  const trimmed = f.replace(/0+$/, "");
  return trimmed ? `${w}.${trimmed}` : w;
}

/// How many decimals the balance card prints for `v` ZKAS.
///
/// Two, so the figure reads at a glance: "3,549.76", not "3,549.76786369" (owner, 9 and 15 Dec:
/// the eight-decimal figure read as a fault). The caller CUTS to this many places and never
/// rounds, so the card cannot show more than the wallet holds. Every decimal is kept when the
/// balance has no more than two, when two places would print money that is there as zero
/// (under 0.01), and when the owner asked for the exact amount (a tap on the figure).
export function balanceDecimals(v: number, exact = false): number {
  const all = (trimFc(v.toFixed(8)).split(".")[1] ?? "").length;
  if (exact || all <= 2) return all;
  return v >= 0.01 ? 2 : all;
}

export function shortAddr(a: string): string {
  const body = a.replace(/^(zkas|firecash)(test)?:/, "");
  return body.length > 20 ? `${a.slice(0, 16)}…${a.slice(-6)}` : a;
}




/// Which network the SIGNER should be told about.
///
/// Default MAINNET on anything unexpected: the on-device signer only signs mainnet, so a
/// missing or odd network string must fail toward the chain everything actually runs on,
/// not toward a testnet that cannot sign.
///
/// One function, used everywhere, because the two sites that derived this independently
/// disagreed: payments took not-testnet to mean mainnet, while message signing took
/// not-mainnet to mean testnet. On mainnet and testnet they agreed; on devnet or simnet they
/// did not, so a message would have been signed under the testnet domain while the wallet was
/// on another chain. The reasoning above only holds if it is applied once.
export function networkOf(status: Status | null): Network {
  return status?.network === "testnet" ? "testnet" : "mainnet";
}
