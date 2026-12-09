#!/usr/bin/env node
// Layout check: the built web app in headless Chrome, on phone widths, in a left-to-right, a long-word
// and a right-to-left language, on the main screens and states. Fails when:
//   - any element is wider than the screen (or the page scrolls sideways),
//   - any text sticks out of the column it sits in,
//   - the balance figure, or the status dot's halo, is outside the balance card's text column.
// Text cut off on purpose (an address ending in "…") is listed as information, never a failure.
//
// Every service is mocked inside the browser (wallet service, price feed, vote service, the
// explorer's live frame); nothing leaves the machine. The wallet is made the way a person makes
// one: "Create a new wallet" on the first screen, then each scene starts from that device's storage.
//
// Run (on the build host, never on a live node):
//   npm run build
//   node scripts/layout-check.mjs                      # all scenes, 320 and 360 px, en ru ar
//   node scripts/layout-check.mjs --only home-normal,send-review --widths 320 --langs ar
//   node scripts/layout-check.mjs --shots /tmp/layout  # also save a screenshot per render
// Needs playwright-core and a Chrome/Chromium binary:
//   PW_CORE=/path/to/node_modules/playwright-core   (else the repo's own, else /root/zkas/e2e's)
//   CHROME=/path/to/chrome-headless-shell             (else Playwright's downloaded browser)
// Exit codes: 0 clean, 1 layout problems found, 2 the app did not render, 3 no Chrome or no
// playwright-core (scripts/release.sh treats 3 as a warning).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const arg = (name, dflt) => { const i = process.argv.indexOf("--" + name); return i > 0 ? process.argv[i + 1] : dflt; };
const DIST = path.resolve(arg("dist", path.join(ROOT, "dist")));
const SHOTS = arg("shots", "");
const WIDTHS = arg("widths", "320,360").split(",").map(Number);
const LANGS = arg("langs", "en,ru,ar").split(",");
const ONLY = arg("only", "");

function loadPlaywright() {
  for (const p of [process.env.PW_CORE, path.join(ROOT, "node_modules/playwright-core"), "/root/zkas/e2e/node_modules/playwright-core"]) {
    if (!p) continue;
    try { return require(p); } catch { /* next */ }
  }
  return null;
}
const pw = loadPlaywright();
if (!pw) { console.error("layout-check: playwright-core not found (set PW_CORE)"); process.exit(3); }
function findChrome() {
  const list = [process.env.CHROME];
  try { list.push(pw.chromium.executablePath()); } catch { /* none downloaded */ }
  list.push("/root/.cache/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell", "/usr/bin/chromium", "/usr/bin/google-chrome");
  return list.find((p) => p && fs.existsSync(p)) || null;
}
const CHROME = findChrome();
if (!CHROME) { console.error("layout-check: no Chrome binary (set CHROME)"); process.exit(3); }
if (!fs.existsSync(path.join(DIST, "index.html"))) { console.error(`layout-check: no build at ${DIST} (npm run build first)`); process.exit(2); }

// English strings, to find the onboarding button by what it says.
const EN = {};
const flat = (o, p = "") => { for (const [k, v] of Object.entries(o)) { const q = p ? p + "." + k : k; if (v && typeof v === "object") flat(v, q); else EN[q] = String(v); } };
for (const f of fs.readdirSync(path.join(ROOT, "src/i18n/en"))) flat(JSON.parse(fs.readFileSync(path.join(ROOT, "src/i18n/en", f), "utf8")));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".wasm": "application/wasm", ".txt": "text/plain", ".ico": "image/x-icon", ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".wav": "audio/wav" };
const TIP = 11434000;
const OTHER = "zkas:p8xrvcqetysnk6cvmwt2whqhcwnx32tlp44gch8pvjj3365m4xjsaf63j87cvxc07y8x9vqla2vf9df";
const fc = (n) => n.toFixed(8);
const sompi = (n) => String(Math.round(n * 1e8));
const LIVE_STUB = `<!doctype html><meta name=viewport content="width=device-width"><body style="margin:0;background:#0b1512;color:#7fe3c9;font:14px sans-serif;display:grid;place-items:center;height:100vh">live view</body>`;

let ADDR = "";
function status(bal, extra = {}) {
  return {
    has_wallet: true, address: ADDR, network: "mainnet", node_connected: true, daa_score: TIP, synced: true, warming: false, spend_ready: true, loading: false, watch_only: false,
    birthday: TIP - 600000, scanned_blocks: TIP - 20, chain_len: TIP, blocks_behind: 0,
    balance_fc: fc(bal), balance_sompi: sompi(bal), spendable_fc: fc(bal), spendable_sompi: sompi(bal), maturing_fc: "0", maturing_sompi: "0",
    pending_in_fc: "0", pending_in_sompi: "0", pending_out_fc: "0", pending_out_sompi: "0", pending_change_fc: "0", pending_change_sompi: "0",
    note_count: 4, updated_unix: Math.floor(Date.now() / 1000), error: null, private_sends: true, ...extra,
  };
}
function history() {
  const T = Date.now(); let i = 0;
  const id = () => (i++).toString(16).padStart(2, "0").repeat(32);
  const R = (kind, z, ago, extra) => ({ kind, txid: id(), daaScore: TIP - ago, timestamp: T - ago * 1000, amountSompi: Math.round(z * 1e8), amountZkas: z, feeSompi: kind === "sent" ? 3000000 : 0, ...extra });
  return [
    R("received", 1500, 95, { memo: "Thanks for dinner — a long memo that has to wrap onto a second line" }),
    R("sent", 0, 600, { recipient: ADDR, feeSompi: 13217000, vote: { kind: "ballot", poll: "a1b2c3d4e5f60708" } }),
    R("sent", 0, 660, { recipient: ADDR, feeSompi: 13217000, vote: { kind: "ballot", poll: "a1b2c3d4e5f60708" } }),
    R("sent", 425.5, 1500, { recipient: OTHER, memo: "Coffee beans" }),
    R("coinbase", 12.34567891, 2000),
    R("sent", 0, 2600, { recipient: ADDR, feeSompi: 6000000 }),
    R("received", 80000, 90000),
    R("sent", 1234567.12345678, 300000, { recipient: OTHER }),
  ];
}

// Hero states: what the wallet service answers and what the device holds.
function state(name, token) {
  const now = Date.now();
  const bal = name === "large" ? 1234567.12345678 : 125.5;
  const sent = (extra) => ({ txid: "ab".repeat(32), to: OTHER, amountFc: 10, feeFc: 0.0003, ts: now - 20_000, preFc: bal, spentFc: 10.0003, pending: true, ...extra });
  let s = status(bal), txs = [], snapTs = now - 60_000;
  const ls = {};
  switch (name) {
    case "catching": s = status(bal, { synced: false, spend_ready: false, blocks_behind: 26000, scanned_blocks: TIP - 26000 }); break;
    case "arriving": s = status(bal, { pending_in_fc: "12.5", pending_in_sompi: sompi(12.5) }); break;
    case "senton": txs = [sent()]; break;
    case "change":
      s = status(bal, { balance_fc: fc(bal - 47.5), balance_sompi: sompi(bal - 47.5), spendable_fc: "0", spendable_sompi: "0", pending_change_fc: "37.49970000", pending_change_sompi: sompi(37.4997), next_spendable_eta_secs: 540 });
      txs = [sent({ pending: false, confs: 3, confAt: now - 20_000, ts: now - 60_000 })]; break;
    case "returned": txs = [sent({ pending: false, returned: true, returnedAt: now - 30_000, ts: now - 3600_000 })]; break;
    case "stale": s = status(bal, { error: "node unreachable: the wallet service could not reach a ZKas node", node_connected: false }); snapTs = now - 3 * 3600_000; break;
    case "hidden": ls.hide_balances = "1"; break;
    case "switcher": ls.wallets_v1 = JSON.stringify([{ token, label: "Wallet 1", address: ADDR }, { token: "fedcba9876543210fedcba9876543210", label: "Savings for the long winter months", address: OTHER }]); break;
    default: break;
  }
  ls["last_known_" + token] = JSON.stringify({ balanceFc: bal, spendableFc: bal, maturingFc: 0, noteCount: 4, ts: snapTs });
  if (txs.length) ls["local_txs_" + token] = JSON.stringify(txs);
  return { s, ls };
}

const openSend = async (p) => { await p.locator(".qa-send").first().click({ timeout: 8000 }); await p.waitForTimeout(1200); };
const fillSend = async (p) => {
  await openSend(p);
  await p.locator(".action-sheet input").first().fill(OTHER);
  await p.locator('.action-sheet input[inputmode="decimal"]').first().fill("42.5");
  await p.waitForTimeout(700);
};
const toHistory = async (p) => { await p.evaluate(() => document.querySelector(".txlist, .history, .tabs")?.scrollIntoView()); await p.waitForTimeout(500); };
const SCENES = {
  ...Object.fromEntries(["normal", "catching", "arriving", "senton", "change", "returned", "stale", "hidden", "large"].map((n) => ["home-" + n, { state: n }])),
  "home-switcher": { state: "switcher", act: async (p) => { await p.locator(".walletbar").click(); await p.waitForTimeout(900); } },
  "send-empty": { act: openSend },
  "send-filled": { act: fillSend },
  "send-review": { act: async (p) => { await fillSend(p); await p.locator(".action-sheet .send-cta button").last().click({ timeout: 6000 }); await p.waitForTimeout(1500); } },
  "send-error": { act: async (p) => { await fillSend(p); await p.locator(".action-sheet .send-cta button").last().click({ timeout: 6000 }); await p.waitForTimeout(1500); await p.locator(".action-sheet .send-cta button").last().click({ timeout: 6000 }); await p.waitForTimeout(6000); } },
  "receive": { act: async (p) => { await p.locator(".qa-receive").first().click({ timeout: 8000 }); await p.waitForTimeout(1500); } },
  "history": { state: "returned", act: toHistory },
  "txdetail": { act: async (p) => { await toHistory(p); await p.locator(".txrow").first().click({ timeout: 5000 }); await p.waitForTimeout(1200); } },
  "settings": { hash: "#/settings" },
  "settings-security": { hash: "#/settings?p=security" },
  "settings-about": { hash: "#/settings?p=about" },
  "settings-logs": { hash: "#/settings?p=logs" },
  "diagnostics": { hash: "#/diagnostics" },
  "explore": { hash: "#/explore", wait: 5000 },
  "vote": { hash: "#/vote", wait: 4000 },
  "chat": { act: async (p) => { await p.locator(".chat-chip").first().click({ timeout: 6000 }); await p.waitForTimeout(2000); } },
};

// In the page: what is wrong with the layout as drawn.
function measure() {
  const vw = document.documentElement.clientWidth;
  const out = { scrollW: document.documentElement.scrollWidth, bad: [], cut: [] };
  const name = (el) => el.tagName.toLowerCase() + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
  const shown = (el) => { for (let n = el; n && n !== document.documentElement; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return false; } return true; };
  // Fine past the screen edge when an ancestor that is itself on screen clips or scrolls it.
  const clippedIn = (el) => { for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) { const cs = getComputedStyle(p); if (/(hidden|clip|auto|scroll)/.test(cs.overflowX)) { const r = p.getBoundingClientRect(); if (r.left >= -0.5 && r.right <= vw + 0.5) return true; } if (cs.position === "fixed") break; } return false; };
  const contentBox = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return { l: r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft), r: r.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight) }; };
  const skip = "svg, iframe, script, style, .sr-only, .visually-hidden, [data-layout-ignore]";
  if (out.scrollW > vw) out.bad.push(`the page scrolls sideways (${out.scrollW} px on a ${vw} px screen)`);
  let wide = 0;
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest(skip)) continue;
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) continue;
    if ((b.right > vw + 1 || b.left < -1) && getComputedStyle(el).position !== "fixed" && shown(el) && !clippedIn(el) && wide++ < 5)
      out.bad.push(`wider than the screen: ${name(el)} [${Math.round(b.left)}, ${Math.round(b.right)}] "${(el.innerText || "").trim().slice(0, 40)}"`);
  }
  // Each run of text against the content box of the nearest block it lives in.
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.trim();
    const el = n.parentElement;
    if (!text || !el || el.closest(skip + ", option, textarea, input, select") || !shown(el)) continue;
    const rg = document.createRange(); rg.selectNodeContents(n); const tr = rg.getBoundingClientRect();
    if (tr.width < 1) continue;
    let col = el; while (col.parentElement && getComputedStyle(col).display.startsWith("inline")) col = col.parentElement;
    let cutBy = null;
    for (let p = el; p; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.textOverflow === "ellipsis" || /(hidden|clip)/.test(cs.overflowX)) { cutBy = p; break; } if (p === col) break; }
    const key = name(el) + "|" + text.slice(0, 30);
    if (seen.has(key)) continue;
    if (cutBy) { const cr = cutBy.getBoundingClientRect(); if (tr.right > cr.right + 1 || tr.left < cr.left - 1) { seen.add(key); out.cut.push(`${name(el)} "${text.slice(0, 40)}"`); } continue; }
    const cb = contentBox(col);
    const over = Math.max(tr.right - cb.r, cb.l - tr.left);
    if (over > 1.5 && !clippedIn(el)) { seen.add(key); out.bad.push(`text out of its column by ${Math.round(over)} px: ${name(el)} in ${name(col)} "${text.slice(0, 40)}"`); }
  }
  const card = document.querySelector(".card.balance");
  if (card && shown(card)) {
    const cb = contentBox(card);
    const amt = card.querySelector(".amt");
    if (amt) {
      const rg = document.createRange(); rg.selectNodeContents(amt); const nb = rg.getBoundingClientRect();
      if (nb.left < cb.l - 0.5 || nb.right > cb.r + 0.5) out.bad.push(`the balance figure is outside its column: [${nb.left.toFixed(1)}, ${nb.right.toFixed(1)}] vs [${cb.l.toFixed(1)}, ${cb.r.toFixed(1)}]`);
    }
    const dot = card.querySelector(".status-line .status-dot");
    if (dot) {
      const d = dot.getBoundingClientRect();
      const halo = parseFloat((getComputedStyle(dot).boxShadow.match(/0px 0px 0px (\d+(?:\.\d+)?)px/) || [0, 0])[1]);
      if (d.left - halo < cb.l - 0.5 || d.right + halo > cb.r + 0.5) out.bad.push("the status dot's halo pokes out of the text column");
    }
  }
  return out;
}

function serve(ctx, st) {
  return ctx.route("**/*", async (route) => {
    const r = route.request(), u = new URL(r.url());
    const J = (o, code = 200) => route.fulfill({ status: code, contentType: "application/json", headers: { "access-control-allow-origin": "*", "cache-control": "no-store" }, body: JSON.stringify(o) });
    if (u.host === "wallet.zkas.info" && u.pathname.startsWith("/daemon/")) {
      const p = u.pathname.slice("/daemon".length);
      if (p === "/api/status") return J({ ...st.s(), updated_unix: Math.floor(Date.now() / 1000) });
      if (p === "/health") return J({ ok: true });
      if (/\/api\/wallet\/(create|import|watch)$/.test(p)) { st.has = true; return J({ address: ADDR }); }
      if (p === "/api/wallet/history") { const rows = st.has && ADDR ? history() : []; return J({ recoverableHistory: true, total: rows.length, rows, pendingOutgoing: [] }); }
      if (p === "/api/wallet/address") return J({ address: ADDR });
      if (p.startsWith("/api/wallet/prepare") || p.startsWith("/api/vote/")) return J({ error: "node unreachable: the wallet service could not reach a ZKas node" }, 503);
      return J({});
    }
    if (u.host === "wallet.zkas.info" && u.pathname.startsWith("/vote/")) return r.method() === "GET" ? J([]) : J({ error: "no" }, 409);
    if (u.host === "wallet.zkas.info" && u.pathname.startsWith("/chain/")) return J({ error: "not found" }, 404);
    if (u.host === "mining-pool.zkas.info" && u.pathname === "/api/otc/price") {
      const iso = new Date(Date.now() - 60000).toISOString();
      return J({ asOf: iso, zkasUsd: 0.0020329, kasUsd: 0.0205119, stale: false, mid: { usd: "$0.00203", kas: "0.0991" }, fx: { base: "USD", asOf: iso, rates: { EUR: 0.9213, RUB: 92.4 }, stale: false, staleCurrencies: [], sources: {} } });
    }
    if (u.host === "explorer.zkas.info") return route.fulfill({ status: 200, contentType: "text/html", body: LIVE_STUB });
    if (u.host === "wallet.zkas.info") {
      let f = path.join(DIST, decodeURIComponent(u.pathname));
      if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, "index.html");
      return route.fulfill({ status: 200, headers: { "content-type": MIME[path.extname(f)] || "application/octet-stream", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "credentialless" }, body: fs.readFileSync(f) });
    }
    return route.abort();
  });
}
const ctxOpts = (width, lang) => ({
  viewport: { width, height: 800 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, locale: lang, colorScheme: "dark",
  serviceWorkers: "block", reducedMotion: "reduce", userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
});

// One device made the way a person makes it: "Create a new wallet" on the first screen.
async function makeDevice(browser) {
  const ctx = await browser.newContext(ctxOpts(390, "en"));
  const st = { has: false, s: () => status(0, { has_wallet: st.has, address: st.has ? ADDR : null, balance_fc: "0", note_count: 0 }) };
  ADDR = OTHER;
  await serve(ctx, st);
  const p = await ctx.newPage();
  await p.goto("https://wallet.zkas.info/", { waitUntil: "load" });
  await p.waitForTimeout(5000);
  await p.getByText(new RegExp(esc(EN["onboard.createNew"]).slice(0, 60), "i")).first().click({ timeout: 15000 });
  await p.waitForSelector(".card.balance .amt", { timeout: 30000 });
  await p.waitForTimeout(3000);
  const ls = await p.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
  await ctx.close();
  for (const k of Object.keys(ls)) if (/^(history_cache_|status_cache_|last_known_|last_final_balance_|backup_pending_)/.test(k)) delete ls[k];
  return ls;
}

async function render(browser, device, scene, width, lang) {
  const sc = SCENES[scene];
  const token = device.wallet_token;
  const hero = state(sc.state || "normal", token);
  const ctx = await browser.newContext(ctxOpts(width, lang));
  const ls = { ...device, lang, app_last_seen_version: "9.9.9", ...hero.ls };
  await ctx.addInitScript((kv) => { try { if (!sessionStorage.getItem("__seeded")) { localStorage.clear(); for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v); sessionStorage.setItem("__seeded", "1"); } } catch { /* storage blocked */ } }, ls);
  await serve(ctx, { has: true, s: () => hero.s });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  let rendered = true, actErr = null;
  try {
    await page.goto("https://wallet.zkas.info/" + (sc.hash || ""), { waitUntil: "load" });
    if (!sc.hash) await page.waitForSelector(".card.balance .amt", { timeout: 20000 }).catch(() => { rendered = false; });
    await page.waitForTimeout(sc.wait ?? 2500);
    if (sc.act) await sc.act(page).catch((e) => { actErr = String(e.message || e).split("\n")[0].slice(0, 120); });
    await page.waitForTimeout(400);
  } catch (e) { rendered = false; actErr = String(e).slice(0, 120); }
  const m = await page.evaluate(measure).catch((e) => ({ bad: ["measure failed: " + e], cut: [] }));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${scene}_${lang}_${width}.png`) }).catch(() => {});
  await ctx.close();
  return { ...m, rendered, actErr, errors };
}

const browser = await pw.chromium.launch({ executablePath: CHROME, args: ["--no-sandbox", "--font-render-hinting=none"] });
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
let device;
try { device = await makeDevice(browser); } catch (e) { console.error("layout-check: could not create a wallet in the app: " + e); await browser.close(); process.exit(2); }
const sig = await import(path.join(ROOT, "src/signer/firecash_signer.js")).catch(() => null);
if (sig && device.device_mnemonic) { sig.initSync({ module: fs.readFileSync(path.join(ROOT, "src/signer/firecash_signer_bg.wasm")) }); ADDR = sig.account_address(device.device_mnemonic.trim(), "mainnet", 0); }

const jobs = [];
for (const scene of ONLY ? ONLY.split(",") : Object.keys(SCENES)) for (const lang of LANGS) for (const width of WIDTHS) jobs.push({ scene, lang, width });
let failed = 0, broken = 0, next = 0;
const worker = async () => {
  while (next < jobs.length) {
    const j = jobs[next++];
    const r = await render(browser, device, j.scene, j.width, j.lang);
    const tag = `${j.scene} ${j.lang} ${j.width}px`;
    if (!r.rendered) { broken++; console.log(`BROKEN ${tag}: the app did not render ${r.actErr || ""}`); continue; }
    if (r.actErr) console.log(`note   ${tag}: could not reach the state (${r.actErr})`);
    if (r.bad.length) { failed++; for (const b of r.bad) console.log(`FAIL   ${tag}: ${b}`); }
    else console.log(`ok     ${tag}${r.cut.length ? `  (cut on purpose: ${r.cut.length})` : ""}`);
  }
};
await Promise.all([worker(), worker(), worker()]);
await browser.close();
console.log(`\nlayout-check: ${jobs.length} renders, ${failed} with layout problems, ${broken} that did not render`);
process.exit(broken ? 2 : failed ? 1 : 0);
