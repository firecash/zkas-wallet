// keyaudit mock wallet daemon: plain HTTP + CORS on 127.0.0.1:PORT (emulator reaches it as 10.0.2.2:PORT/daemon).
// Per-token wallets. /api/wallet/watch maps the FVK to its REAL address: secrets the harness posts to
// /__secret are expanded with the real signer (accounts 0..15 of a phrase, or a 64-hex seed).
// Throwaway test secrets only. Nothing here reaches any live service.
const http = require("http"), fs = require("fs"), path = require("path");
const PORT = +(process.argv[2] || 8810);
let S = null;
const FVK2ADDR = new Map(); const SECRETS = new Set();
const WALLETS = new Map(); // token -> {address, birthday, fvk}
const LOG = []; let FAILWATCH = false;
const TIP = 10792073;
async function signer() { if (S) return S; S = await import(path.join(__dirname, "firecash_signer.js")); await S.default({ module_or_path: fs.readFileSync(path.join(__dirname, "firecash_signer_bg.wasm")) }); return S; }
async function learn(secret) {
  secret = secret.trim(); if (!secret || SECRETS.has(secret)) return 0; SECRETS.add(secret);
  const s = await signer(); let n = 0;
  if (/^[0-9a-fA-F]{64}$/.test(secret)) { FVK2ADDR.set(s.fvk_hex(secret), s.address_from_seed(secret, "mainnet")); return 1; }
  for (let i = 0; i < 16; i++) { try { const hex = s.account_seed_hex(secret, i); FVK2ADDR.set(s.fvk_hex(hex), s.account_address(secret, "mainnet", i)); n++; } catch (e) { break; } }
  return n;
}
const now = () => Math.floor(Date.now() / 1000);
function status(token) {
  const w = WALLETS.get(token);
  return { has_wallet: !!w, address: w ? w.address : null, network: "mainnet", node_connected: true, daa_score: TIP, synced: true, warming: false, spend_ready: true, loading: false, watch_only: false,
    birthday: w ? w.birthday : 0, scanned_blocks: TIP, chain_len: TIP, blocks_behind: 0, balance_sompi: "0", balance_fc: "0.00000000", spendable_fc: "0.00000000", spendable_sompi: "0",
    maturing_fc: "0", maturing_sompi: "0", pending_in_fc: "0", pending_in_sompi: "0", pending_out_fc: "0", pending_out_sompi: "0", pending_change_fc: "0", pending_change_sompi: "0", note_count: 0, updated_unix: now(), error: null, private_sends: true };
}
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"); const token = req.headers["x-wallet-token"] || "";
  const cors = { "access-control-allow-origin": req.headers.origin || "*", "access-control-allow-headers": req.headers["access-control-request-headers"] || "*", "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS", "access-control-allow-private-network": "true" };
  const J = (o, c = 200) => { res.writeHead(c, { "content-type": "application/json", "cache-control": "no-store", ...cors }); res.end(JSON.stringify(o)); };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", async () => {
    let j = {}; try { j = body ? JSON.parse(body) : {}; } catch (e) {}
    if (u.pathname === "/__secret") { const n = await learn(j.secret || ""); return J({ n, known: FVK2ADDR.size }); }
    if (u.pathname === "/__state") return J({ wallets: [...WALLETS.entries()].map(([t, w]) => ({ t: t.slice(0, 8), address: w.address, birthday: w.birthday })), known: FVK2ADDR.size });
    if (u.pathname === "/__failwatch") { FAILWATCH = !!j.on; return J({ failwatch: FAILWATCH }); }
    if (u.pathname === "/__log") return J(LOG.splice(0));
    const p = u.pathname.replace(/^\/daemon/, "");
    LOG.push([Date.now(), req.method, p, token.slice(0, 8)]);
    if (p === "/health") return J({ ok: true });
    if (p === "/api/status") return J(status(token));
    if (p === "/api/wallet/watch") {
      if (FAILWATCH) { await new Promise((r) => setTimeout(r, 3000)); return J({ error: "mock: service unavailable" }, 503); }
      const fvk = (j.fvk_hex || "").toLowerCase(); let addr = FVK2ADDR.get(fvk);
      for (let i = 0; !addr && i < 40; i++) { await new Promise((r) => setTimeout(r, 250)); addr = FVK2ADDR.get(fvk); }
      if (!addr) { LOG.push([Date.now(), "UNKNOWN-FVK", fvk.slice(0, 16)]); return J({ error: "mock: unknown viewing key (harness did not post its secret)" }, 500); }
      WALLETS.set(token, { address: addr, birthday: j.birthday || 0, fvk }); return J({ address: addr });
    }
    if (p === "/api/wallet/delete") { WALLETS.delete(token); return J({ ok: true }); }
    if (p === "/api/wallet/history") return J({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] });
    if (p === "/api/wallet/balance") { const st = status(token); return J({ balance_sompi: "0", balance_fc: "0.00000000", synced: true, scanned_blocks: TIP, chain_len: TIP, note_count: 0, notes: [], updated_unix: now(), error: null, has_wallet: st.has_wallet }); }
    if (p === "/api/wallet/address") { const w = WALLETS.get(token); return w ? J({ address: w.address }) : J({ error: "no wallet" }, 404); }
    if (p === "/api/wallet/prepare") return J({ error: "mock: sends are not modelled" }, 503);
    return J({});
  });
}).listen(PORT, "127.0.0.1", () => console.log("mockd on", PORT));
