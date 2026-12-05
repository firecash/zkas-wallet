// The Services tab: the same directory as services.zkas.info, from the same source.
//
// That site is one hand-edited index.html. scripts/services-sync.mjs reads it and writes
// src/services-directory.json (bundled here, so the tab works offline and on Tor without an
// onion) and the document published next to the site as services.v2.json, which the wallet
// fetches to pick up a new listing between releases. Both are the SAME shape, validated the
// same way: remote data can change wording and links, never add markup or app routes.
//
// (services.v1.json, the older flat list, stopped being updated on 27 Oct; it is not read.)
import { publicEndpoint } from "./lib/privacy";
import BUNDLED_JSON from "./services-directory.json";

export type IconShape =
  | { tag: "path"; d: string }
  | { tag: "rect"; x?: string; y?: string; width?: string; height?: string; rx?: string }
  | { tag: "circle"; cx?: string; cy?: string; r?: string };

export type ServiceLink = { label: string; href: string; primary?: boolean };
export type ServiceRow = { name: string; sub: string; href: string; logo?: string };

export type ServiceCard = {
  id: string;
  title: string;
  text: string;
  badge?: string;
  badgeTone?: "mint" | "amber";
  logo?: string;
  icon?: IconShape[];
  wide?: boolean;
  links: ServiceLink[];
  rows?: ServiceRow[];
};

export type ServiceCategory = { id: string; label: string; lead: string; icon: IconShape[]; cards: ServiceCard[] };

export type ServicesDocument = {
  schema_version: 2;
  source: string;
  intro: string;
  listing?: { prompt: string; label: string; href: string };
  categories: ServiceCategory[];
};

export const SERVICES_DIRECTORY_URL =
  import.meta.env.VITE_SERVICES_DIRECTORY_URL || "https://services.zkas.info/services.v2.json";

/// The URL to fetch now, or `null` when it must not be fetched (Tor on, no onion: the
/// bundled and cached copies render the tab, and a directory refresh is not worth an IP).
function servicesDirectoryUrl(): string | null {
  try {
    return publicEndpoint("/services.v2.json", SERVICES_DIRECTORY_URL);
  } catch {
    return SERVICES_DIRECTORY_URL;
  }
}

const CACHE_KEY = "zkas_services_directory_v2";
const MAX_DOCUMENT_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 5_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, max: number, allowEmpty = false): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return (allowEmpty || v.length > 0) && v.length <= max ? v : null;
}

function httpsUrl(value: unknown): string | null {
  const href = str(value, 2_048);
  if (!href) return null;
  try {
    const url = new URL(href);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LOGO = /^[a-z0-9-]+\.webp$/;
// SVG geometry only: numbers, separators and path commands. Nothing that could be a URL or script.
const GEOMETRY = /^[0-9MmLlHhVvCcSsQqTtAaZz .,-]{1,600}$/;
const SHAPE_ATTRS: Record<string, string[]> = { path: ["d"], rect: ["x", "y", "width", "height", "rx"], circle: ["cx", "cy", "r"] };

function shapes(value: unknown): IconShape[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) return null;
  const out: IconShape[] = [];
  for (const s of value) {
    if (!isRecord(s) || typeof s.tag !== "string" || !(s.tag in SHAPE_ATTRS)) return null;
    const shape: Record<string, string> = { tag: s.tag };
    for (const a of SHAPE_ATTRS[s.tag]) {
      if (s[a] === undefined) continue;
      if (typeof s[a] !== "string" || !GEOMETRY.test(s[a] as string)) return null;
      shape[a] = s[a] as string;
    }
    if (s.tag === "path" && !shape.d) return null;
    out.push(shape as IconShape);
  }
  return out;
}

function links(value: unknown): ServiceLink[] | null {
  if (!Array.isArray(value) || value.length > 4) return null;
  const out: ServiceLink[] = [];
  for (const l of value) {
    if (!isRecord(l)) return null;
    const label = str(l.label, 60);
    const href = httpsUrl(l.href);
    if (!label || !href) return null;
    out.push({ label, href, ...(l.primary === true ? { primary: true } : {}) });
  }
  return out;
}

function rows(value: unknown): ServiceRow[] | null {
  if (!Array.isArray(value) || value.length > 12) return null;
  const out: ServiceRow[] = [];
  for (const r of value) {
    if (!isRecord(r)) return null;
    const name = str(r.name, 60);
    const sub = str(r.sub, 80, true);
    const href = httpsUrl(r.href);
    if (!name || sub === null || !href) return null;
    if (r.logo !== undefined && (typeof r.logo !== "string" || !LOGO.test(r.logo))) return null;
    out.push({ name, sub, href, ...(typeof r.logo === "string" ? { logo: r.logo } : {}) });
  }
  return out;
}

function card(value: unknown): ServiceCard | null {
  if (!isRecord(value)) return null;
  const id = str(value.id, 64);
  const title = str(value.title, 80);
  const text = str(value.text, 320);
  if (!id || !ID.test(id) || !title || !text) return null;
  const l = links(value.links);
  if (!l) return null;
  const r = value.rows === undefined ? undefined : rows(value.rows);
  if (r === null || (!l.length && !r?.length)) return null;
  const out: ServiceCard = { id, title, text, links: l, ...(r?.length ? { rows: r } : {}) };
  if (value.badge !== undefined) {
    const badge = str(value.badge, 40);
    if (!badge) return null;
    out.badge = badge;
    out.badgeTone = value.badgeTone === "amber" ? "amber" : "mint";
  }
  if (value.logo !== undefined) {
    if (typeof value.logo !== "string" || !LOGO.test(value.logo)) return null;
    out.logo = value.logo;
  } else if (value.icon !== undefined) {
    const icon = shapes(value.icon);
    if (!icon) return null;
    out.icon = icon;
  }
  if (value.wide === true) out.wide = true;
  return out;
}

export function parseServicesDocument(value: unknown): ServicesDocument | null {
  if (!isRecord(value) || value.schema_version !== 2 || !Array.isArray(value.categories)) return null;
  if (value.categories.length === 0 || value.categories.length > 8) return null;
  const intro = str(value.intro, 240, true);
  const source = httpsUrl(value.source);
  if (intro === null || !source) return null;
  const categories: ServiceCategory[] = [];
  const catIds = new Set<string>();
  const cardIds = new Set<string>();
  for (const c of value.categories) {
    if (!isRecord(c)) return null;
    const id = str(c.id, 24);
    const label = str(c.label, 40);
    const lead = str(c.lead, 200, true);
    const icon = shapes(c.icon);
    if (!id || !ID.test(id) || catIds.has(id) || !label || lead === null || !icon || !Array.isArray(c.cards) || c.cards.length > 40) return null;
    catIds.add(id);
    const cards: ServiceCard[] = [];
    for (const k of c.cards) {
      const parsed = card(k);
      if (!parsed || cardIds.has(parsed.id)) return null;
      cardIds.add(parsed.id);
      cards.push(parsed);
    }
    categories.push({ id, label, lead, icon, cards });
  }
  let listing: ServicesDocument["listing"];
  if (value.listing !== undefined) {
    const l = value.listing;
    if (!isRecord(l)) return null;
    const prompt = str(l.prompt, 80);
    const label = str(l.label, 40);
    const href = httpsUrl(l.href);
    if (!prompt || !label || !href) return null;
    listing = { prompt, label, href };
  }
  return { schema_version: 2, source, intro, ...(listing ? { listing } : {}), categories };
}

/// The copy that ships with this build. Validated like a remote one, so a bad regeneration
/// fails the tests instead of shipping.
export const BUNDLED_DIRECTORY: ServicesDocument = (() => {
  const doc = parseServicesDocument(BUNDLED_JSON);
  if (!doc) throw new Error("bundled services directory failed validation");
  return doc;
})();

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readCachedDirectory(storage: Storage | null = browserStorage()): ServicesDocument | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CACHE_KEY);
    if (!raw || raw.length > MAX_DOCUMENT_BYTES) return null;
    return parseServicesDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function cacheDocument(document: ServicesDocument, storage: Storage | null) {
  if (!storage) return;
  try {
    storage.setItem(CACHE_KEY, JSON.stringify(document));
  } catch {
    // Private browsing and full storage must never stop the directory rendering.
  }
}

export async function refreshServicesDirectory(
  fetcher: typeof fetch = fetch,
  storage: Storage | null = browserStorage(),
): Promise<ServicesDocument> {
  const url = servicesDirectoryUrl();
  if (!url) throw new Error("services directory is unreachable without clearnet");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-cache",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`services directory returned HTTP ${response.status}`);
    const declaredLength = Number(response.headers.get("content-length") || "0");
    if (declaredLength > MAX_DOCUMENT_BYTES) throw new Error("services directory is too large");
    const body = await response.text();
    if (body.length > MAX_DOCUMENT_BYTES) throw new Error("services directory is too large");
    const document = parseServicesDocument(JSON.parse(body));
    if (!document) throw new Error("services directory failed validation");
    cacheDocument(document, storage);
    return document;
  } finally {
    clearTimeout(timer);
  }
}
