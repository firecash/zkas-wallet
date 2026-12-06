// A3 perf harness server. HTTPS on 127.0.0.1:PORT; Chromium maps EVERY host to it
// (--host-resolver-rules), so nothing in a test run reaches production.
// wallet.zkas.info: static DIST (gzip, prod cache headers, CSP + COOP/COEP), /daemon/* mocked.
// mining-pool.zkas.info/api/otc/price mocked. Any other GET: record once from the real public
// host (RECORD=1) into CACHE, replay afterwards. Non-GET to unknown paths: 403.
const https = require("https"), fs = require("fs"), path = require("path"), zlib = require("zlib"), crypto = require("crypto");
const DIST = path.resolve(process.argv[2]), PORT = +(process.argv[3] || 8443);
const CACHE = process.env.CACHE || path.join(__dirname, "..", "perf-out", "replay"); fs.mkdirSync(CACHE, { recursive: true });
const conf = fs.readFileSync(path.join(__dirname, "..", "deploy", "wallet-sec.conf"), "utf8");
const CSP = conf.match(/add_header Content-Security-Policy "([^"]+)"/)[1];
const TYPES = { ".js": "application/javascript", ".wasm": "application/wasm", ".html": "text/html", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const ADDR = "zkas:p8xrvcqetysnk6cvmwt2whqhcwnx32tlp44gch8pvjj3365m4xjsaf63j87cvxc07y8x9vqla2vf9df";
const S = { has: false, mode: "ok", rows: 7, polls: 0, statusDelay: 0, tick: 0 };
const LOG = [];
const now = () => Math.floor(Date.now() / 1000);
function status() {
  const base = { has_wallet: S.has, address: S.has ? ADDR : null, network: "mainnet", node_connected: true, daa_score: 10792073 + (S.tick ? Math.floor(Date.now() / 1000) % 100000 : 0), synced: true, warming: false, spend_ready: true, loading: false, watch_only: false, birthday: 10700000, scanned_blocks: 10752843, chain_len: 10752843, blocks_behind: 0,
    balance_sompi: "12500000000000", balance_fc: "125000.00000000", spendable_fc: "125000.00000000", spendable_sompi: "12500000000000", maturing_fc: "0", maturing_sompi: "0", pending_in_fc: "0", pending_in_sompi: "0", pending_out_fc: "0", pending_out_sompi: "0", pending_change_fc: "0", pending_change_sompi: "0", note_count: 4, updated_unix: now(), error: null, private_sends: true };
  if (S.mode === "sync") { const done = 10726421 + (Math.floor(Date.now() / 250) % 60000); Object.assign(base, { synced: false, spend_ready: false, scanned_blocks: done, chain_len: 10792073, blocks_behind: 10792073 - done }); }
  if (S.mode === "empty") Object.assign(base, { balance_sompi: "0", balance_fc: "0.00000000", spendable_fc: "0.00000000", spendable_sompi: "0", note_count: 0 });
  return base;
}
let HIST = null, HISTN = -1;
function history(limit, offset) {
  if (HISTN !== S.rows) {
    const T = +(process.env.FIXED_T || Date.now()); const rows = [];
    for (let i = 0; i < S.rows; i++) {
      const ago = 95 + i * 3700; const kind = i % 3 === 1 ? "sent" : "received"; const z = ((i * 7919) % 100000) / 8 + 0.5;
      const r = { kind, txid: crypto.createHash("sha256").update(String(i)).digest("hex"), daaScore: 10792073 - ago, timestamp: T - ago * 1000, amountSompi: Math.round(z * 1e8), amountZkas: z, feeSompi: kind === "sent" ? 3000000 : 0 };
      if (kind === "sent") r.recipient = ADDR; if (i % 4 === 0) r.memo = "Invoice " + (200 + i);
      rows.push(r);
    }
    HIST = rows; HISTN = S.rows;
  }
  const off = offset || 0; const rows = limit ? HIST.slice(off, off + limit) : HIST.slice(off);
  return { recoverableHistory: true, total: HIST.length, rows, pendingOutgoing: [] };
}
const gz = new Map();
function staticFile(req, res, u) {
  let f = path.join(DIST, decodeURIComponent(u.pathname));
  let fallback = false;
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { f = path.join(DIST, "index.html"); fallback = true; }
  const ext = path.extname(f); const st = fs.statSync(f); const key = f + ":" + st.mtimeMs;
  const h = { "content-type": TYPES[ext] || "application/octet-stream", "content-security-policy": CSP, "x-content-type-options": "nosniff", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin" };
  const hashed = /\/assets\//.test(f);
  h["cache-control"] = hashed ? "public, max-age=31536000, immutable" : "no-cache";
  const etag = '"' + st.size.toString(16) + "-" + Math.floor(st.mtimeMs).toString(16) + '"'; h.etag = etag;
  if (!hashed && req.headers["if-none-match"] === etag) { res.writeHead(304, h); return res.end(); }
  let body = fs.readFileSync(f);
  if (/\.(js|css|html|json|svg|webmanifest|wasm)$/.test(ext) && /gzip/.test(req.headers["accept-encoding"] || "")) {
    if (!gz.has(key)) gz.set(key, zlib.gzipSync(body, { level: 6 }));
    body = gz.get(key); h["content-encoding"] = "gzip";
  }
  h["content-length"] = body.length; res.writeHead(200, h); res.end(body);
}
function replay(req, res, u, host) {
  const key = crypto.createHash("sha1").update(host + u.pathname + u.search.replace(/[?&](t|_|ts|cb)=\d+/g, "")).digest("hex");
  const f = path.join(CACHE, key);
  const send = () => { const m = JSON.parse(fs.readFileSync(f + ".json")); const hh = Object.assign({}, m.headers); delete hh["content-encoding"]; delete hh["transfer-encoding"]; delete hh["content-length"]; delete hh["connection"]; delete hh["strict-transport-security"];
    hh["cross-origin-resource-policy"] = hh["cross-origin-resource-policy"] || "cross-origin";
    let body = fs.readFileSync(f + ".body"); if (/gzip/.test(req.headers["accept-encoding"] || "") && body.length > 500 && /text|json|javascript|svg/.test(hh["content-type"] || "")) { body = zlib.gzipSync(body); hh["content-encoding"] = "gzip"; }
    hh["content-length"] = body.length; res.writeHead(m.status, hh); res.end(body); };
  if (fs.existsSync(f + ".json")) return send();
  if (!process.env.RECORD || !/(^|\.)zkas\.info$/.test(host)) { res.writeHead(404, { "content-type": "text/plain", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" }); return res.end("not recorded"); }
  const rq = https.request({ host, path: u.pathname + u.search, method: "GET", headers: { "user-agent": "Mozilla/5.0 a3-perf-recorder", accept: req.headers.accept || "*/*", "accept-encoding": "identity" } }, (r) => {
    const ch = []; r.on("data", (c) => ch.push(c)); r.on("end", () => { fs.writeFileSync(f + ".body", Buffer.concat(ch)); fs.writeFileSync(f + ".json", JSON.stringify({ url: host + u.pathname + u.search, status: r.statusCode, headers: r.headers })); send(); });
  });
  rq.on("error", (e) => { res.writeHead(502); res.end(String(e)); }); rq.end();
}
https.createServer({ key: fs.readFileSync(process.env.TLS_KEY), cert: fs.readFileSync(process.env.TLS_CERT) }, (req, res) => {
  const host = (req.headers.host || "").replace(/:\d+$/, ""); const u = new URL(req.url, "https://" + host);
  const J = (o, c = 200, d = 0) => setTimeout(() => { const b = JSON.stringify(o); res.writeHead(c, { "content-type": "application/json", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cache-control": "no-store" }); res.end(b); }, d);
  if (u.pathname === "/__ctl") { for (const [k, v] of u.searchParams) S[k] = /^\d+$/.test(v) ? +v : v === "true" ? true : v === "false" ? false : v; return J(S); }
  if (u.pathname === "/__log") { const o = LOG.splice(0); return J(o); }
  LOG.push([Date.now(), req.method, host + u.pathname]);
  if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }); return res.end(); }
  if (host === "wallet.zkas.info" && u.pathname.startsWith("/daemon/")) {
    const p = u.pathname.replace("/daemon", "");
    if (p === "/api/status") return J(status(), 200, S.statusDelay);
    if (p === "/health") return J({ ok: true });
    if (/^\/api\/wallet\/(watch|create|import)$/.test(p)) { S.has = true; return J({ address: ADDR }); }
    if (p === "/api/wallet/history") return J(history(+u.searchParams.get("limit") || 0, +u.searchParams.get("offset") || 0));
    if (p === "/api/wallet/balance") { const st = status(); return J({ balance_sompi: st.balance_sompi, balance_fc: st.balance_fc, synced: st.synced, scanned_blocks: st.scanned_blocks, chain_len: st.chain_len, note_count: st.note_count, notes: [], updated_unix: now(), error: null }); }
    if (p === "/api/wallet/address") return J({ address: ADDR });
    if (p === "/api/wallet/prepare") return J({ error: "node unreachable: the wallet service could not reach a ZKas node" }, 503);
    return J({});
  }
  if (host === "mining-pool.zkas.info" && u.pathname === "/api/otc/price") { const iso = new Date(Date.now() - 60000).toISOString();
    return J({ asOf: iso, zkasUsd: 0.0020329, kasUsd: 0.0205119, stale: false, mid: { usd: "$0.00203", kas: "0.0991" }, fx: { base: "USD", asOf: iso, rates: { EUR: 0.9213, GBP: 0.7862, JPY: 150.12, RUB: 92.4, BTC: 0.0000102, KAS: 48.75, CHF: 0.88, INR: 84.1 }, stale: false, staleCurrencies: [], sources: { ecb: iso } } }); }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(403); return res.end(); }
  if (host === "wallet.zkas.info" && !u.pathname.startsWith("/chain") && !u.pathname.startsWith("/shielded-chain")) return staticFile(req, res, u);
  if (S.polls && u.pathname === "/vote/polls") { const key = crypto.createHash("sha1").update(host + u.pathname).digest("hex"); const f = path.join(CACHE, key + ".body");
    if (fs.existsSync(f)) { const base = JSON.parse(fs.readFileSync(f)); const one = base[0]; const out = []; for (let i = 0; i < S.polls; i++) { const o = JSON.parse(JSON.stringify(one)); if (i) o.id = crypto.createHash("sha256").update("poll" + i).digest("hex"); out.push(o); } return J(out); } }
  if (S.polls && /^\/vote\/polls\/[0-9a-f]{64}$/.test(u.pathname)) { const key = crypto.createHash("sha1").update("zkas.info/vote/polls").digest("hex"); const f = path.join(CACHE, key + ".body"); if (fs.existsSync(f)) { const o = JSON.parse(fs.readFileSync(f))[0]; o.id = u.pathname.split("/").pop(); return J(o); } }
  return replay(req, res, u, host);
}).listen(PORT, "127.0.0.1", () => console.log("mock on", PORT, DIST));
