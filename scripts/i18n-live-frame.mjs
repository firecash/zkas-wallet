#!/usr/bin/env node
// The page the Explore tab frames (explorer.zkas.info/live?embed=pools&lang=<code>), rendered in
// every language the wallet ships, checked for English.
//
// That page is not in this repo, so no check here ever read its words: the 7 Dec sweep said "0
// English left" while the ZKas vs Zcash pool card under Explore said "13×", "bigger crowd" and
// "faster growing" in English in all 24 languages (rc34). The page is loaded in jsdom with its
// own scripts running, fed fixed API answers, once per language, and what it shows (text, the
// attributes a screen reader reads, the words it draws on its canvases, the tab title) is read
// back:
//   · in a language written in another script, any word in Latin letters that is not a name
//     the wallet's own translation of that language also uses fails;
//   · in a Latin-script language, any word the English rendering of the page uses that the
//     wallet's translation of that language never uses fails ("bigger", "crowd", "growing").
//
//   node scripts/i18n-live-frame.mjs                       # the deployed page
//   node scripts/i18n-live-frame.mjs ../explorer/public/live.html   # a local copy, before deploying
//   node scripts/i18n-live-frame.mjs --lang ru,de           # some languages only
//
// Exit 1 on any finding. Needs the network only for the deployed page.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";

const ROOT = new URL("..", import.meta.url).pathname;
const args = process.argv.slice(2);
const langArg = args.includes("--lang") ? args[args.indexOf("--lang") + 1] : null;
const target = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--lang") ?? "https://explorer.zkas.info/live";
const PAGE_URL = "https://explorer.zkas.info/live";

// The wallet's languages, read from the one list the app uses.
const indexSrc = readFileSync(join(ROOT, "src/i18n/index.ts"), "utf8");
const ALL = [...indexSrc.matchAll(/\{ code: "([A-Za-z-]+)", name:/g)].map((m) => m[1]);
const RTL_OR_OTHER_SCRIPT = new Set(["ar", "bn", "fa", "hi", "ja", "ko", "ru", "th", "uk", "ur", "zh-CN", "zh-TW"]);
const LANGS = (langArg ? langArg.split(",") : ALL).filter((l) => l !== "en");

const NAMES = ["ZKAS", "ZKas", "Zcash", "ZEC", "Ironwood", "Kaspa", "Tor", "LIVE", "Orchard", "Sapling"];
const NOT_WORDS = [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, /\b[0-9a-f]{8,}\b/gi, /\b[kMGTPE]?H\/s\b/g];
const SUFFIX = /(?<![A-Za-z0-9.,])\d+(?:[.,]\d+)?([A-Za-z]+)\b/g;
// Symbols written the same in every language: sizes, hash rates, and Intl's compact "11.68M".
const UNITS = new Set(["KB", "MB", "GB", "TB", "kB", "B", "K", "M", "T", "PH", "TH", "GH", "MH", "kH", "EH", "H"]);
function words(text) {
  let s = String(text).replace(/\{\{[^}]*\}\}/g, " ").replace(/<[^>]+>/g, " ");
  for (const re of NOT_WORDS) s = s.replace(re, " ");
  const units = [];
  s = s.replace(SUFFIX, (_m, u) => (UNITS.has(u) || units.push(u), " "));
  s = s.replace(/\b\w*\d\w*\b/g, " ");
  return { units, words: (s.match(/[A-Za-z]{2,}/g) ?? []).filter((w) => w.length >= 3) };
}
function catalogueWords(lang) {
  const file = lang === "en" ? null : join(ROOT, "src/i18n/locales", `${lang}.json`);
  const out = new Set(NAMES);
  const add = (o) => {
    for (const v of Object.values(o)) {
      if (v && typeof v === "object") add(v);
      else if (typeof v === "string") for (const w of words(v).words) out.add(w), out.add(w.toLowerCase());
    }
  };
  if (file) add(JSON.parse(readFileSync(file, "utf8")));
  else for (const f of readdirSync(join(ROOT, "src/i18n/en"))) add(JSON.parse(readFileSync(join(ROOT, "src/i18n/en", f), "utf8")));
  return out;
}

// What the page's API calls answer: the live shapes (7 Dec), trimmed.
function answers() {
  const now = Date.now();
  const hex = (c) => c.repeat(64);
  const blocks = Array.from({ length: 24 }, (_, i) => ({
    block_hash: (i.toString(16).padStart(2, "0") + "ab").repeat(16), difficulty: 2.7e16, daaScore: String(11651825 - i), blueScore: String(11612294 - i),
    timestamp: String(now - i * 1000), txCount: 2,
    txs: [{ txId: hex("1").slice(0, 62) + i.toString(16).padStart(2, "0"), outputs: [["2247460615", "shielded"]] }, { txId: hex("2").slice(0, 62) + i.toString(16).padStart(2, "0"), outputs: [["2", "shielded"]] }],
  }));
  return {
    "/api/blocks/recent": blocks,
    "/api/info/shielded": { anchor: hex("3"), blueScore: "11630582", emissionPerBlock: 22.47460615, noteCount: 11676125, nullifierCount: 20331, turnstileIn: "45024765134225535", turnstileOut: "0" },
    "/api/info/pulse": { averageBlockTime15m: 0.9708, blocks15m: 927, bps15m: 1.03, blockBins: [], difficultyBins: [] },
    "/api/payments/recent": { inWindow: 131, lastHour: 82, payments: [] },
    "/api/info/blockdag": { blockCount: "121124", difficulty: 2.77e16, headerCount: "121124", networkName: "mainnet", virtualDaaScore: "11651825", tipHashes: [], pruningPointHash: [], sink: hex("e") },
    "/api/info/nodes": { totals: { nodes: 52, peers: 80, countries: 14, located: 50, inbound: 10, outbound: 40 }, countries: [{ code: "US", name: "United States", count: 18, share: 0.35, lat: 37, lon: -95 }], nodes: [], updatedAt: now },
    "/vote/snapshot": { leaves: 11676125, daa: 11651000, tip_daa: 11651825 },
    "/vote/polls": [{ snapshot_leaves: 9_000_000, snapshot_daa: 10_000_000 }],
    "/zcash-pools.json": { asOf: now - 20 * 60_000, height: 3654909, pools: { ironwood: { notes: 1598823, perDay: 6261, zec: 4347452 }, orchard: { notes: 50488295, perDay: 178, zec: 310414 }, sapling: { notes: 74010533, perDay: 405, zec: 256093 } }, shieldedZec: 4926184, supplyZec: 17084237, shieldedShare: 0.2883, source: "Zcash node block data via api.blockchair.com" },
  };
}

async function pageHtml() {
  if (existsSync(target)) return readFileSync(target, "utf8");
  const r = await fetch(target, { headers: { "Cache-Control": "no-cache" } });
  if (!r.ok) throw new Error(`${target}: HTTP ${r.status}`);
  return r.text();
}

/// Render the page in `lang` (framed as Explore frames it, or full) and return what it says.
async function render(html, lang, embed) {
  const drawn = [];
  const data = answers();
  const vc = new VirtualConsole(); // the page's own console noise stays out of the report
  const url = `${PAGE_URL}?${embed ? "embed=pools&" : ""}lang=${encodeURIComponent(lang)}`;
  const dom = new JSDOM(html, {
    url, runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      Object.defineProperty(w.navigator, "languages", { value: [] });
      w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
      w.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(el) { this.cb([{ isIntersecting: true, target: el }]); } disconnect() {} unobserve() {} };
      w.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
      w.fetch = async (u) => {
        const path = new URL(String(u), url).pathname.replace(/^\/live\b/, "");
        const body = data[path];
        return body === undefined
          ? { ok: false, status: 404, json: async () => ({ error: "Not Found" }), text: async () => "Not Found" }
          : { ok: true, status: 200, json: async () => structuredClone(body), text: async () => JSON.stringify(body) };
      };
      // A 2D context that draws nothing but remembers the words it was asked to draw.
      const noop = () => {};
      const ctx = new Proxy({}, {
        get(t, k) {
          if (k in t) return t[k];
          if (k === "fillText" || k === "strokeText") return (s) => drawn.push(String(s));
          if (k === "measureText") return (s) => ({ width: String(s).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
          if (/^create(Linear|Radial|Conic)Gradient$|^createPattern$/.test(k)) return () => ({ addColorStop: noop });
          if (k === "getImageData") return () => ({ data: new Uint8ClampedArray(4) });
          if (k === "canvas") return undefined;
          return noop;
        },
        set(t, k, v) { t[k] = v; return true; },
      });
      w.HTMLCanvasElement.prototype.getContext = function () { return ctx; };
      w.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 });
    },
  });
  await new Promise((r) => setTimeout(r, 2500));
  const doc = dom.window.document;
  const texts = [];
  const walker = doc.createTreeWalker(doc.body, 4);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue.trim() || n.parentElement?.closest("script, style")) continue;
    texts.push(["text", n.nodeValue]);
  }
  for (const el of doc.querySelectorAll("[aria-label], [title], [alt], [placeholder]")) {
    for (const a of ["aria-label", "title", "alt", "placeholder"]) if (el.getAttribute(a)) texts.push([a, el.getAttribute(a)]);
  }
  texts.push(["tab title", doc.title]);
  for (const d of drawn) texts.push(["canvas", d]);
  const lang0 = doc.documentElement.lang;
  dom.window.close();
  return { texts, lang: lang0 };
}

const html = await pageHtml();
console.log(`live frame i18n: ${existsSync(target) ? target : target + " (deployed)"}, ${LANGS.length} languages`);
const english = new Set();
for (const embed of [true, false]) {
  const en = await render(html, "en", embed);
  for (const [, t] of en.texts) for (const w of words(t).words) english.add(w), english.add(w.toLowerCase());
  for (const [, t] of en.texts) for (const u of words(t).units) english.add(u);
}
let problems = 0;
for (const lang of LANGS) {
  const kept = catalogueWords(lang);
  const otherScript = RTL_OR_OTHER_SCRIPT.has(lang);
  const found = new Map();
  for (const embed of [true, false]) {
    const { texts, lang: pageLang } = await render(html, lang, embed);
    if (pageLang !== lang) found.set(`the page does not take ?lang=${lang} (its <html lang> is "${pageLang}")`, "");
    for (const [where, t] of texts) {
      const w = words(t);
      const bad = [...w.units, ...w.words].filter((x) =>
        otherScript ? !kept.has(x) && !kept.has(x.toLowerCase()) : english.has(x) && !kept.has(x) && !kept.has(x.toLowerCase()),
      );
      if (bad.length) found.set(`${[...new Set(bad)].join(", ")} — ${embed ? "framed" : "full page"}, ${where}: «${t.trim().replace(/\s+/g, " ").slice(0, 100)}»`, "");
    }
  }
  if (found.size) {
    problems += found.size;
    console.log(`  ${lang}: ${found.size} English text(s)`);
    for (const k of [...found.keys()].slice(0, 12)) console.log(`    ${k}`);
    if (found.size > 12) console.log(`    … ${found.size - 12} more`);
  }
}
console.log(problems ? `  ${problems} finding(s)` : "  no English in any language");
process.exit(problems ? 1 : 0);
