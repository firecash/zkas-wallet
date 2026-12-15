#!/usr/bin/env node
// The wallet's Services tab shows the same directory as services.zkas.info, from the same
// source: that site's index.html, which is hand-edited and has no other data file. This
// script reads it and writes
//
//   src/services-directory.json          the bundled copy the wallet renders offline
//   src/i18n/en/services-site.json       the English strings, keyed by card, for translation
//   src/assets/services/*.webp           the logos (the wallet's CSP allows only its own images)
//   [--out FILE]                         the same document, for publishing as
//                                        services.zkas.info/services.v2.json
//
// Usage:
//   node scripts/services-sync.mjs                         # fetch https://services.zkas.info/
//   node scripts/services-sync.mjs /var/www/services.zkas.info/html   # a local copy of the site
//   node scripts/services-sync.mjs <src> --out services.v2.json
//
// The parser is deliberately strict: an article it cannot read stops the run instead of
// silently dropping a service from the wallet.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
// Without --out, outIdx + 1 is 0: the source given first was skipped and the live site fetched.
const source = args.find((a, i) => !a.startsWith("--") && (outIdx < 0 || i !== outIdx + 1)) || "https://services.zkas.info/";
const SITE = "https://services.zkas.info/";

async function readSite() {
  if (/^https?:/.test(source)) {
    const r = await fetch(source);
    if (!r.ok) throw new Error(`${source}: HTTP ${r.status}`);
    return { html: await r.text(), imgDir: null, base: source };
  }
  const file = source.endsWith(".html") ? source : join(source, "index.html");
  return { html: readFileSync(file, "utf8"), imgDir: join(dirname(file), "img"), base: SITE };
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", hellip: "…", middot: "·" };
const text = (s) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m))
    .replace(/\s+/g, " ")
    .trim();
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? m[1] : null;
};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const abs = (href, base) => new URL(href.replace(/&amp;/g, "&"), base).toString();

/// An inline SVG icon, reduced to the shapes it draws. Only these tags and attributes survive,
/// so the wallet can draw it with plain React elements and never inject markup.
const SHAPES = { path: ["d"], rect: ["x", "y", "width", "height", "rx"], circle: ["cx", "cy", "r"] };
function svgShapes(svg) {
  const out = [];
  for (const m of svg.matchAll(/<(path|rect|circle)\b([^>]*)\/?>/g)) {
    const shape = { tag: m[1] };
    for (const a of SHAPES[m[1]]) {
      const v = attr(m[2], a);
      if (v != null) shape[a] = v;
    }
    out.push(shape);
  }
  if (!out.length) throw new Error("an icon with no shapes");
  return out;
}

function parse(html, base) {
  const tabs = [...html.matchAll(/<button class="tab"[^>]*data-k="([a-z]+)"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => ({
    id: m[1],
    label: text(m[2].replace(/<svg[\s\S]*?<\/svg>/, "").replace(/<b>[\s\S]*?<\/b>/, "")),
    shapes: svgShapes(m[2].match(/<svg[\s\S]*?<\/svg>/)[0]),
  }));
  if (!tabs.length) throw new Error("no category tabs found");
  const categories = [];
  for (const tab of tabs) {
    const sec = html.match(new RegExp(`<section id="p-${tab.id}"[\\s\\S]*?</section>`));
    if (!sec) throw new Error(`no panel for ${tab.id}`);
    const lead = sec[0].match(/<p class="lead">([\s\S]*?)<\/p>/);
    const cards = [];
    for (const a of sec[0].matchAll(/<article class="card( wide)?">([\s\S]*?)<\/article>/g)) {
      const body = a[2];
      const title = text(body.match(/<h3>([\s\S]*?)<\/h3>/)?.[1] ?? "");
      if (!title) throw new Error(`a card without a title in ${tab.id}`);
      const badge = body.match(/<span class="badge( c)?">([\s\S]*?)<\/span>/);
      const logoBox = body.match(/<div class="logo">([\s\S]*?)<\/div>/)?.[1] ?? "";
      const img = logoBox.match(/<img[^>]*>/);
      const para = body.match(/<p>([\s\S]*?)<\/p>/);
      if (!para) throw new Error(`card "${title}" has no description`);
      const links = [...body.matchAll(/<a class="btn( p)?"([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
        label: text(m[3].replace(/<i>[\s\S]*?<\/i>/, "")),
        href: abs(attr(m[2], "href"), base),
        ...(m[1] ? { primary: true } : {}),
      }));
      const rows = [...body.matchAll(/<a class="row"([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
        name: text(m[2].match(/<b>([\s\S]*?)<\/b>/)[1]),
        sub: text(m[2].match(/<small>([\s\S]*?)<\/small>/)?.[1] ?? ""),
        href: abs(attr(m[1], "href"), base),
        logo: (attr(m[2].match(/<img[^>]*>/)?.[0] ?? "", "src") ?? "").split("/").pop() || undefined,
      }));
      if (!links.length && !rows.length) throw new Error(`card "${title}" has no links`);
      cards.push({
        id: slug(title),
        title,
        ...(badge ? { badge: text(badge[2]), badgeTone: badge[1] ? "amber" : "mint" } : {}),
        ...(img ? { logo: attr(img[0], "src").split("/").pop() } : { icon: svgShapes(logoBox) }),
        text: text(para[1]),
        ...(a[1] ? { wide: true } : {}),
        links,
        ...(rows.length ? { rows } : {}),
      });
    }
    categories.push({ id: tab.id, label: tab.label, lead: lead ? text(lead[1]) : "", icon: tab.shapes, cards });
  }
  const listed = html.match(/<span class="sp">([\s\S]*?)<a href="([^"]+)">([\s\S]*?)<\/a>/);
  const desc = html.match(/<meta name="description" content="([^"]*)"/);
  return {
    schema_version: 2,
    source: SITE,
    intro: desc ? text(desc[1]) : "",
    ...(listed ? { listing: { prompt: text(listed[1]), label: text(listed[3]), href: abs(listed[2], base) } } : {}),
    categories,
  };
}

/// The English strings, keyed by card id, so translators work on stable keys and the wallet
/// can tell when the site's wording has moved on (it then shows the site's English).
function catalogue(doc) {
  const site = { intro: doc.intro, cat: {}, card: {}, row: {} };
  if (doc.listing) Object.assign(site, { listPrompt: doc.listing.prompt, listLabel: doc.listing.label });
  for (const c of doc.categories) {
    site.cat[c.id] = { label: c.label, lead: c.lead };
    for (const k of c.cards) {
      const e = { title: k.title, text: k.text };
      if (k.badge) e.badge = k.badge;
      k.links.forEach((l, i) => (e[`link${i}`] = l.label));
      site.card[k.id] = e;
      for (const r of k.rows ?? []) if (r.sub) site.row[slug(r.name)] = r.sub;
      // A row named with plain words ("Earnings calculator") rather than a service's own name.
      for (const r of k.rows ?? []) if (/\s[a-z]/.test(r.name)) (site.rowName ??= {})[slug(r.name)] = r.name;
    }
  }
  return { servicesSite: site };
}

const { html, imgDir, base } = await readSite();
const doc = parse(html, base);
const stamped = { ...doc, updated_at: new Date().toISOString() };
writeFileSync(join(ROOT, "src/services-directory.json"), JSON.stringify(doc, null, 1) + "\n");
writeFileSync(join(ROOT, "src/i18n/en/services-site.json"), JSON.stringify(catalogue(doc), null, 2) + "\n");
if (outFile) writeFileSync(outFile, JSON.stringify(stamped) + "\n");

const logos = new Set(doc.categories.flatMap((c) => c.cards.flatMap((k) => [k.logo, ...(k.rows ?? []).map((r) => r.logo)])).filter(Boolean));
const assetDir = join(ROOT, "src/assets/services");
mkdirSync(assetDir, { recursive: true });
for (const name of logos) {
  if (!/^[a-z0-9-]+\.webp$/.test(name)) throw new Error(`unexpected logo name ${name}`);
  const dst = join(assetDir, name);
  if (imgDir && existsSync(join(imgDir, name))) copyFileSync(join(imgDir, name), dst);
  else if (!existsSync(dst)) {
    const r = await fetch(new URL(`img/${name}`, SITE));
    if (!r.ok) throw new Error(`logo ${name}: HTTP ${r.status}`);
    writeFileSync(dst, Buffer.from(await r.arrayBuffer()));
  }
}
const n = doc.categories.reduce((s, c) => s + c.cards.length, 0);
console.log(`services: ${doc.categories.length} categories, ${n} cards, ${logos.size} logos${outFile ? `, published copy ${outFile}` : ""}`);
