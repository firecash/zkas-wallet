// What a screen actually SAYS, read off the rendered DOM, checked for English.
//
// The i18n audit (scripts/i18n-audit.mjs) reads source code: JSX text and a few attributes.
// It cannot see a sentence built in code (`${n} blocks`, `ok ? "growing" : …`), a unit glued
// onto a number, a word that came from a server's JSON, or the words of a page in a frame,
// and the 7 Dec sweep that reported "0 English left" missed exactly those. This reads the
// finished screen instead: every text node and every attribute a person or a screen reader
// meets (aria-label, title, placeholder, alt, aria-valuetext, aria-description), rendered in a
// language written in another script, where any English word stands out by its letters alone.
//
// A Latin-letter word is allowed when the language's own catalogue writes it (names and codes
// a translator kept: ZKAS, Zcash, Tor, PIN, …), when it is one of the names below, or when it
// is inside an element marked translate="no" (log lines, endpoints: data, the same in every
// language). Everything else is reported with the text it was found in.
import { readFileSync } from "node:fs";
import i18n from "../../src/i18n";

const ATTRS = ["aria-label", "title", "placeholder", "alt", "aria-valuetext", "aria-description", "aria-roledescription"];

/// Names that are names in every language and may come from data rather than the catalogue.
const NAMES = new Set([
  "ZKAS", "ZKas", "zkas", "Zcash", "ZEC", "Ironwood", "Kaspa", "KAS", "Tor", "Orbot", "Halo", "Orchard",
  "Android", "iOS", "iPhone", "Windows", "Linux", "macOS", "Chrome", "Safari", "Firefox", "Nostr",
]);

/// Text that is not words: links, addresses, ids, file names, versions, units of measure.
const NOT_WORDS: RegExp[] = [
  /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, // URLs
  /\bzkas(test|dev|sim)?:[0-9a-z]+/gi, // addresses
  /\b[0-9a-f]{8,}\b/gi, // hashes, txids, keys
  /\b\S+\.(json|jsonl|csv|log|png|txt|apk|exe|dmg)\b/gi, // file names
  /\b[\w.-]+@[\w.-]+\.[a-z]{2,}\b/gi, // e-mail
  /\bv?\d+(\.\d+)+(-rc\d+)?\b/gi, // versions
  /\b[kMGTPE]?H\/s\b/g, // hash rate units
];

/// A unit glued to a number ("13x", "72h", "5min", "30s") is a word too, however short.
const SUFFIX = /(?<![A-Za-z0-9.,])\d+(?:[.,]\d+)?([A-Za-z]+)\b/g;
/// Symbols for units that are written the same in every language.
const UNITS = new Set(["KB", "MB", "GB", "TB", "kB", "B", "K", "M", "T", "PH", "TH", "GH", "MH", "kH", "EH", "H"]);

function flat(obj: unknown, out: string[] = []): string[] {
  for (const v of Object.values(obj as Record<string, unknown>)) {
    if (v && typeof v === "object") flat(v, out);
    else if (typeof v === "string") out.push(v);
  }
  return out;
}

/// The words of a text: `units` are letters glued to a number (any length counts), `words`
/// the rest (three letters or more count; "of", "in" alone are too short to call).
function words(text: string): { units: string[]; words: string[] } {
  let s = text.replace(/\{\{[^}]*\}\}/g, " ");
  for (const re of NOT_WORDS) s = s.replace(re, " ");
  const units: string[] = [];
  s = s.replace(SUFFIX, (_m, unit: string) => {
    if (!UNITS.has(unit)) units.push(unit);
    return " ";
  });
  // Whatever else mixes letters and digits is an id or a code (rc34, x86_64, 0x1f).
  s = s.replace(/\b\w*\d\w*\b/g, " ");
  return { units, words: s.match(/[A-Za-z]{2,}/g) ?? [] };
}

/// The Latin-letter words a language's catalogue itself uses (what its translators kept).
export function keptWords(lang: string): Set<string> {
  const tree = JSON.parse(readFileSync(`src/i18n/locales/${lang}.json`, "utf8"));
  const out = new Set<string>(NAMES);
  for (const v of flat(tree)) {
    const w = words(v);
    for (const x of [...w.units, ...w.words]) out.add(x);
  }
  return out;
}

/// Out of scope: data marked translate="no", and text marked as being in another language on
/// purpose (`lang="de"` on "Deutsch" in the language list).
function skipped(el: Element | null): boolean {
  if (!el) return false;
  if (el.closest('[translate="no"], script, style, noscript, template')) return true;
  const marked = el.closest("[lang]");
  return !!marked && marked !== el.ownerDocument.documentElement && marked.getAttribute("lang") !== el.ownerDocument.documentElement.lang;
}

/// Codes in capitals (USD, BTC, QR, PIN) are codes in every language.
const CODE = /^[A-Z]{2,5}$/;

/// Every English word on screen under `root`, as "word — in: «text»" lines (empty when none).
export function englishOnScreen(root: ParentNode, allowed: Set<string>): string[] {
  const found = new Set<string>();
  // An unrecognised failure is said as "That did not work. Details: <the raw message>" on purpose
  // (lib/failure.ts): the headline is translated, the raw detail is what support needs. Only the
  // part before the detail is checked.
  const [detailLead] = i18n.t("failure.withDetail", { detail: "\u0001" }).split("\u0001");
  const check = (raw: string, where: string) => {
    const at = detailLead ? raw.indexOf(detailLead) : -1;
    const text = at >= 0 ? raw.slice(0, at + detailLead.length) : raw;
    const w = words(text);
    const bad = [...w.units, ...w.words.filter((x) => x.length >= 3)].filter((x) => !CODE.test(x) && !allowed.has(x) && !allowed.has(x.toUpperCase()));
    if (bad.length) found.add(`${bad.join(", ")} — ${where}: «${raw.trim().replace(/\s+/g, " ").slice(0, 120)}»`);
  };
  const doc = (root as Node).ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root as Node, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue?.trim() || skipped(n.parentElement)) continue;
    check(n.nodeValue, "text");
  }
  const els = (root as Element).querySelectorAll ? (root as Element).querySelectorAll("*") : [];
  for (const el of Array.from(els)) {
    if (skipped(el)) continue;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v) check(v, a);
    }
    // A button or a field's visible value (<input type="button" value="…">, a filled-in field).
    if (el.tagName === "INPUT" && /^(button|submit|reset)$/i.test((el as HTMLInputElement).type)) check((el as HTMLInputElement).value, "value");
  }
  return [...found].sort();
}
