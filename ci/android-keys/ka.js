// keyaudit harness: drives the REAL app builds (release APKs; WebView devtools are open on the userdebug
// emulator image) over CDP, against mockd.js. Throwaway secrets only; secrets are never printed, only the
// addresses they derive. Usage: STEPS="fresh:rc33,launch,create,check,addAccount,check,switch:1,check" node --experimental-websocket ka.js
const { execSync } = require("child_process"); const fs = require("fs"); const path = require("path");
const ADB = "/root/zkas/android-sdk/platform-tools/adb -s emulator-5596";
const MOCK = "http://127.0.0.1:8810";
const APKS = { rc32: process.env.RC32 || "/root/zkas/keyaudit/apk/ZKas-Wallet-1.0.52-rc32-android.apk", rc33: process.env.RC33 || "/root/zkas/keyaudit/apk/ZKas-Wallet-1.0.52-rc33-android.apk", b2: process.env.B2 || "/root/zkas/rc34core/old-b2.apk", b3: process.env.B3 || "/root/zkas/keyaudit/apk/b3.apk", fix: process.env.FIXAPK || "/root/zkas/keyaudit/apk/fix.apk", rv: process.env.RVAPK || "/root/zkas/keyaudit/apk/review.apk", b4: process.env.B4 || "/root/zkas/keyaudit/apk/b4.apk", b5: process.env.B5 || "/root/zkas/keyaudit/apk/b5.apk" };
const OUT = process.env.OUT || (process.env.KA_DIR || "/root/zkas/keyaudit") + "/out/" + (process.env.TAG || "x"); fs.mkdirSync(OUT, { recursive: true });
const sh = (c) => execSync(`${ADB} ${c}`, { encoding: "utf8", maxBuffer: 64 << 20 }).trim();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let shotN = 0; const cap = (n) => { try { execSync(`${ADB} exec-out screencap -p > ${OUT}/${String(++shotN).padStart(2, "0")}-${n}.png`); } catch (e) {} };
const RES = []; const rec = (name, ok, d) => { RES.push({ name, ok, d }); console.log(ok ? "PASS" : "FAIL", name, d ? JSON.stringify(d).slice(0, 1500) : ""); };
let S; async function signer() { if (S) return S; S = await import(path.join(__dirname, "firecash_signer.mjs")); await S.default({ module_or_path: fs.readFileSync(path.join(__dirname, "firecash_signer_bg.wasm")) }); return S; }
const postSecret = (secret) => fetch(MOCK + "/__secret", { method: "POST", body: JSON.stringify({ secret }) }).catch(() => {});

const wc = globalThis.crypto.subtle; const b64 = (u) => Buffer.from(u).toString("base64"); const unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));
async function pbk(pin, salt) { const m = await wc.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]); return wc.deriveKey({ name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" }, m, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]); }
async function nseal(plain, pin) { const salt = globalThis.crypto.getRandomValues(new Uint8Array(16)); const iv = globalThis.crypto.getRandomValues(new Uint8Array(12)); const ct = await wc.encrypt({ name: "AES-GCM", iv }, await pbk(pin, salt), new TextEncoder().encode(plain)); return { saltB64: b64(salt), ivB64: b64(iv), ciphertextB64: b64(ct) }; }
async function nunseal(e, pin) { if (e.kdf) return null; try { return new TextDecoder().decode(await wc.decrypt({ name: "AES-GCM", iv: unb64(e.ivB64) }, await pbk(pin, unb64(e.saltB64)), unb64(e.ciphertextB64))); } catch (x) { return null; } }
let c = null; let lastAddErr = null; const GEN = {};
// A PIN prompt (the app's gate for a protected action, or the policy's own): type it and submit.
async function typePinIfAsked(pin) {
  for (let i = 0; i < 10; i++) {
    const done = await ev((p) => { const pad = document.querySelector(".pin-key[data-key='1']"); if (pad) { for (const ch of p) document.querySelector(`.pin-key[data-key='${ch}']`)?.click(); const f = pad.closest("form"); setTimeout(() => { const b = f && f.querySelector("button[type=submit]"); if (b) b.click(); else if (f) f.requestSubmit(); }, 300); return true; }
      const i2 = [...document.querySelectorAll("input[type=password],input[inputmode=numeric]")].find((e) => e.offsetParent !== null); if (!i2) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i2, p); i2.dispatchEvent(new Event("input", { bubbles: true })); const f = i2.closest("form"); setTimeout(() => { const b = (f && f.querySelector("button[type=submit]")) || [...(i2.closest(".card,.sheet,[role=dialog]") || document).querySelectorAll("button.btn:not(.ghost)")].find((e) => !e.disabled); if (b) b.click(); }, 300); return true; }, pin).catch(() => false);
    if (done) { await wait(2500); return true; } await wait(500);
  }
  return false;
}
async function connect() {
  let pid = ""; for (let i = 0; i < 40 && !pid; i++) { try { pid = sh("shell pidof com.firecash.wallet"); } catch (e) {} if (!pid) await wait(500); }
  try { execSync(`${ADB} forward --remove tcp:9396`); } catch (e) {}
  sh(`forward tcp:9396 localabstract:webview_devtools_remote_${pid}`);
  let t; for (let i = 0; i < 60 && !t; i++) { try { const list = await (await fetch("http://127.0.0.1:9396/json")).json(); t = list.find((x) => x.type === "page"); } catch (e) {} if (!t) await wait(500); }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (fn, arg) => { const d = await send("Runtime.evaluate", { expression: `(${fn.toString()})(${JSON.stringify(arg ?? null)})`, awaitPromise: true, returnByValue: true }); if (d.result && d.result.exceptionDetails) throw new Error(JSON.stringify(d.result.exceptionDetails).slice(0, 400)); return d.result && d.result.result ? d.result.result.value : undefined; };
  ws.onclose = () => { c = null; };
  return { ws, send, ev };
}
async function ev(fn, arg) { for (let i = 0; i < 3; i++) { try { if (!c) c = await connect(); return await c.ev(fn, arg); } catch (e) { if (i === 2) throw e; c = null; await wait(1500); } } }
const dump = () => ev(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; });
// Feed every secret the page stores in the clear to the mock (so /watch answers with the real address).
let feeding = false; async function feeder() { feeding = true; while (feeding) { try { const d = await dump(); for (const [k, v] of Object.entries(d || {})) if (/^device_seed_|^device_mnemonic$/.test(k) && v) await postSecret(v); } catch (e) {} await wait(250); } }
for (const p of (process.env.PHRASES || "").split("|").filter(Boolean)) postSecret(p);
async function addrOf(secret) { const s = await signer(); const v = secret.trim(); try { return /^[0-9a-fA-F]{64}$/.test(v) ? s.address_from_seed(v, "mainnet") : s.account_address(v, "mainnet", 0); } catch (e) { return "?" + e; } }
const short = (a) => (a ? a.slice(5, 15) : a);
async function state(label) {
  const d = await dump(); const reg = JSON.parse(d.wallets_v1 || "[]"); const active = d.wallet_token;
  const master = d.device_mnemonic ? await addrOf(d.device_mnemonic) : null;
  const slots = {}; for (const [k, v] of Object.entries(d)) if (k.startsWith("device_seed_")) slots[k.slice(12, 20)] = { kind: /^[0-9a-f]{64}$/i.test(v.trim()) ? "hex" : "phrase", derives: short(await addrOf(v)) };
  let lock = null; const sealedDer = {}; if (d.app_lock_v2) { const r = JSON.parse(d.app_lock_v2); lock = { kind: r.kind, sealed: Object.keys(r.wallets).map((t) => t.slice(0, 8)), mnemonic: !!r.mnemonic };
    if (process.env.PIN) { for (const [t, e] of Object.entries(r.wallets)) { const v = await nunseal(e, process.env.PIN); sealedDer[t.slice(0, 8)] = v ? short(await addrOf(v)) : "NOT-OPENING"; } if (r.mnemonic) { const v = await nunseal(r.mnemonic, process.env.PIN); lock.mnemonic0 = v ? short(await addrOf(v)) : "NOT-OPENING"; } lock.sealedDerives = sealedDer; } }
  const wallets = reg.map((w) => ({ label: w.label, t: w.token.slice(0, 8), active: w.token === active, address: short(w.address), account: d["wallet_account_" + w.token] ?? null, slot: slots[w.token.slice(0, 8)] || null, sealed: !!(lock && lock.sealed.includes(w.token.slice(0, 8))) }));
  const s = { label, active: active && active.slice(0, 8), master0: short(master), wallets, strays: Object.keys(slots).filter((t) => t.startsWith("stray")), lock, view: !!d.app_lock_view_v1, keys: Object.keys(d).filter((k) => /seed|mnemonic|lock|account|wallet_token|unsealed|stray/.test(k)).map((k) => k.replace(/[0-9a-f]{16,}/, "<t>")).sort() };
  console.log("STATE", label, JSON.stringify(s)); fs.appendFileSync(OUT + "/state.jsonl", JSON.stringify(s) + "\n"); return { s, d };
}
async function clickText(texts, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const ok = await ev((ts) => { const b = [...document.querySelectorAll("button,a,[role=button]")].find((e) => ts.includes(e.textContent.trim()) && e.getClientRects().length > 0 && !e.disabled) || [...document.querySelectorAll("button,a,[role=button]")].find((e) => ts.some((x) => e.textContent.trim().startsWith(x)) && e.getClientRects().length > 0 && !e.disabled); if (!b) return false; b.click(); return true; }, texts); if (ok) return true; await wait(300); } return false; }
async function waitSel(sel, ms) { const end = Date.now() + ms; while (Date.now() < end) { try { if (await ev((s) => !!document.querySelector(s), sel)) return true; } catch (e) {} await wait(400); } return false; }
async function bodyText() { return ev(() => document.body.innerText); }
async function launch() {
  sh("shell am force-stop com.firecash.wallet"); sh("shell am start -n com.firecash.wallet/.MainActivity"); c = null; await wait(4000);
  const conf = await ev(() => ({ base: localStorage.getItem("walletd_base"), choice: localStorage.getItem("node_choice_made") }));
  if (!conf.base || !conf.base.includes("10.0.2.2")) { await ev(() => { localStorage.setItem("walletd_base", "http://10.0.2.2:8810/daemon"); localStorage.setItem("node_choice_made", "1"); localStorage.setItem("lang", "en"); localStorage.setItem("i18nextLng", "en"); }); await ev(() => location.reload()); c = null; await wait(5000); }
  await wait(3000);
}
async function reloadPage() { try { await ev(() => location.reload()); } catch (e) {} c = null; await wait(7000); }
async function home(ms = 30000) { return waitSel(".qa-send,.qa-receive", ms); }
async function receiveCheck(label) {
  await ev(() => { location.hash = "#/"; }); await wait(1500);
  await ev(() => document.querySelector(".qa-receive")?.click()); await wait(4000);
  const t = await bodyText(); cap("receive-" + label);
  const cannot = /cannot spend from this address|can't spend from this address/i.test(t);
  const gate = /back up|Back up/.test(t) && !/zkas:/.test(t);
  await ev(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }); await wait(800);
  return { cannot, gate };
}
async function revealCheck(label, pin) {
  // Settings -> Recovery phrase -> reveal; returns which kind of message appears (never the words).
  await ev(() => { location.hash = "#/settings?p=phrase"; }); await wait(2500);
  let t = await bodyText();
  if (!/Recovery phrase|Recovery code/.test(t)) { await ev(() => { location.hash = "#/settings"; }); await wait(1500); await clickText(["Recovery phrase", "Security"]); await wait(1500); await clickText(["Recovery phrase"]); await wait(1500); }
  await clickText(["Reveal recovery phrase…", "Reveal recovery code…", "Reveal recovery phrase...", "Reveal recovery code..."]); await wait(1500);
  if (pin) { await typePinIfAsked(pin); await wait(500); }
  await clickText(["Reveal"]); if (pin) { await wait(1500); await typePinIfAsked(pin); } await wait(6000);
  t = await bodyText(); cap("reveal-" + label);
  const noKey = /doesn't hold this wallet's key|does not hold the key/i.test(t);
  const shown = await ev(() => { const g = document.querySelector(".seed-grid,.seed-words,.mnemonic,.seed,.seed-box,code,pre"); return g ? g.textContent.trim().split(/\s+/).length : 0; }); const words = shown;
  return { noKey, snippet: noKey ? "noKey" : t.slice(0, 0), wordsOnScreen: words };
}
async function switchTo(n) {
  await ev(() => { location.hash = "#/"; }); await wait(1000);
  await ev(() => document.querySelector(".walletbar")?.click()); await wait(1500);
  const ok = await ev((label) => { const row = [...document.querySelectorAll(".contact-name")].find((e) => e.textContent.trim().startsWith(label)); if (!row) return false; (row.closest("[style*=cursor]") || row.parentElement.parentElement).click(); return true; }, "Wallet " + n);
  c = null; await wait(8000); await home(30000); return ok;
}
async function step(s) {
  const [cmd, arg] = s.split(":"); console.log("== step", s);
  if (cmd === "fresh") { try { sh("uninstall com.firecash.wallet"); } catch (e) {} console.log(sh(`install ${APKS[arg]}`).split("\n").pop()); return launch(); }
  if (cmd === "install") { console.log(sh(`install -r ${APKS[arg]}`).split("\n").pop()); return launch(); }
  if (cmd === "launch") return launch();
  if (cmd === "reload") return reloadPage();
  if (cmd === "create") { feeder(); if (await waitSel(".onboard-welcome .btn", 15000)) await ev(() => document.querySelector(".onboard-welcome .btn").click()); else await clickText(["Create new wallet", "Create a wallet"]); const ok = await home(60000); cap("created"); await ev(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("backup_pending_")) localStorage.removeItem(k); }); rec("create: home reached", ok); return; }
  if (cmd === "addAccount") { feeder(); await ev(() => { location.hash = "#/"; }); await wait(1000); await ev(() => document.querySelector(".walletbar")?.click()); await wait(1200); const ok = await clickText(["Add account"]); if (process.env.PIN && (await ev(() => !!localStorage.getItem("app_lock_view_v1")).catch(() => false))) { await wait(1500); await typePinIfAsked(process.env.PIN); } c = null; await wait(9000); let err = null; try { err = await ev(() => [...document.querySelectorAll(".msg.err,.err")].map((e) => e.textContent.trim()).filter(Boolean).join(" | ")); } catch (e) {} cap("after-add-account"); lastAddErr = err; rec("add account: button found", ok, { err }); await home(30000); return; }
  if (cmd === "switch") { const ok = await switchTo(+arg); rec("switch to Wallet " + arg, ok); return; }
  if (cmd === "check") { const { s: st } = await state(arg || "check"); const r = await receiveCheck(arg || "c"); const act = st.wallets.find((w) => w.active); console.log("RECEIVE", arg, JSON.stringify(r)); RES.push({ name: "receive " + (arg || ""), ok: !r.cannot, d: { wallet: act && act.label, ...r } }); console.log(r.cannot ? "FAIL" : "PASS", "receive on", act && act.label, "says", r.cannot ? "'This device cannot spend from this address'" : "nothing wrong"); return; }
  if (cmd === "state") { await state(arg || "state"); return; }
  if (cmd === "reveal") { const r = await revealCheck(arg || "r", process.env.PIN); console.log("REVEAL", JSON.stringify(r)); rec("reveal recovery phrase on active wallet", !r.noKey, r); return; }

  if (cmd === "lockon") { // what enableLock does: seal every cleartext seed and the phrase under the PIN, drop the cleartext
    const d = await dump(); const rec = { version: 2, kind: "pin", wallets: {} };
    for (const [k, v] of Object.entries(d)) if (k.startsWith("device_seed_")) rec.wallets[k.slice(12)] = await nseal(v, arg);
    if (d.device_mnemonic) rec.mnemonic = await nseal(d.device_mnemonic, arg);
    await ev((r) => { localStorage.setItem("app_lock_v2", JSON.stringify(r)); for (const k of Object.keys(localStorage)) if (k.startsWith("device_seed_") || k.startsWith("seed_unsealed_") || k === "device_mnemonic" || k === "mnemonic_unsealed") localStorage.removeItem(k); }, rec);
    await reloadPage(); return;
  }
  if (cmd === "unlock") {
    const end = Date.now() + 20000; let done = false;
    while (!done && Date.now() < end) {
      done = await ev((pin) => { const pad = document.querySelector(".pin-key[data-key='1']"); const form = document.querySelector("form.lockform"); if (!form) return false;
        if (pad) { for (const ch of pin) document.querySelector(`.pin-key[data-key='${ch}']`).click(); }
        else { const i = form.querySelector("input"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, pin); i.dispatchEvent(new Event("input", { bubbles: true })); }
        setTimeout(() => { const b = form.querySelector("button[type=submit]"); if (b) b.click(); else form.requestSubmit(); }, 300); return true; }, arg).catch(() => false);
      if (!done) await wait(500);
    }
    const ok = await home(60000); cap("unlocked"); rec("unlock with PIN", ok); return;
  }

  if (cmd === "addSeparate") { feeder(); await ev(() => { location.hash = "#/"; }); await wait(1000); await ev(() => document.querySelector(".walletbar")?.click()); await wait(1200); const ok = await clickText(["Add separate wallet"]); c = null; await wait(8000); rec("add separate: button found", ok); return; }

  if (cmd === "expect" && arg === "noerror") { rec("add account: no error shown", !lastAddErr, { err: lastAddErr }); return; }
  if (cmd === "expect" && arg === "slots") {
    // Every wallet that is not view-only holds a key (plain, or sealed with PIN) that derives ITS OWN address.
    const { s: st } = await state("expect-slots");
    const dd = await dump();
    for (const w of st.wallets) {
      const full = JSON.parse(dd.wallets_v1 || "[]").find((x) => x.token.startsWith(w.t));
      if (full && dd["watch_fvk_" + full.token]) continue; // view-only: checked by expect:distinct
      const derives = (w.slot && w.slot.derives) || (st.lock && st.lock.sealedDerives && st.lock.sealedDerives[w.t]) || null;
      rec(`${w.label}: its own key is under its own token`, !!w.address && derives === w.address, { address: w.address, slotDerives: derives });
    }
    return;
  }
  // ---- review steps (independent review of 80298db) -----------------------------------------
  // gen:N            a fresh throwaway phrase N (kept in memory, posted to the mock, never printed)
  // restorePhrase:N  Add separate wallet -> I already have a wallet -> Recovery phrase N
  // watchonly:N      Add separate wallet -> I already have a wallet -> View-only key of phrase N, account 0
  // backupRestore:N  (onboarding) I already have a wallet -> Backup file: phrase N with accounts 1..BACKUP_ACCOUNTS
  // removeActive     wallet switcher -> Remove this wallet -> Remove wallet (PIN when asked)
  // lockoff:PIN      Settings -> App lock -> Turn off app lock
  // pinpay:PIN       Settings -> PIN for payments -> Turn on
  // kill:MS          start the app and kill it MS ms later (a start-up heal cut short)
  // expect:distinct  every wallet's registry address is the one the service holds for its token,
  //                  no two wallets share one, and a view-only wallet holds no key
  // ---- key-origin matrix + leveldb survival (December 2026) -----------------------------------
  // genhex:N        a fresh throwaway 64-hex key N (never printed)
  // importFirst:N   onboarding: I already have a wallet -> Recovery phrase -> secret N (phrase or hex)
  // ldb:N[/label]   pull the app's localStorage leveldb and count where secret N (and the sealed
  //                 entries ever filed for it) still sits: per file, raw bytes only (counts, never values)
  if (cmd === "genhex") { const b = globalThis.crypto.getRandomValues(new Uint8Array(32)); GEN[arg] = Buffer.from(b).toString("hex"); await postSecret(GEN[arg]); return; }
  if (cmd === "importFirst") {
    feeder(); let ok = await clickText(["I already have a wallet"], 20000); await wait(1200);
    ok = ok && (await clickText(["Recovery phrase"])); await wait(1200);
    await ev((v) => { const ta = [...document.querySelectorAll("textarea")].find((e) => e.getClientRects().length > 0); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(ta, v); ta.dispatchEvent(new Event("input", { bubbles: true })); }, GEN[arg]);
    await wait(800); ok = ok && (await clickText(["Restore"]));
    const h2 = await home(90000); cap("importFirst"); rec("import first wallet " + arg + ": home reached", ok && h2); return;
  }
  if (cmd === "ldb") {
    const [n, label] = arg.split("/"); const dir = `${OUT}/ldb-${label || n}-${Date.now()}`; fs.mkdirSync(dir, { recursive: true });
    execSync(`${ADB} exec-out "tar -C '/data/data/com.firecash.wallet/app_webview/Default/Local Storage' -cf - leveldb" > ${dir}/l.tar && tar -C ${dir} -xf ${dir}/l.tar && rm ${dir}/l.tar`);
    const needle = Buffer.from(GEN[n] || "", "latin1"); const files = fs.readdirSync(`${dir}/leveldb`); const hits = {};
    for (const f of files) { const b = fs.readFileSync(`${dir}/leveldb/${f}`); let c = 0, i = -1; while (needle.length && (i = b.indexOf(needle, i + 1)) >= 0) c++; hits[f] = { size: b.length, hits: c }; }
    const total = Object.values(hits).reduce((a, h) => a + h.hits, 0);
    console.log("STEP LDB", label || n, JSON.stringify({ total, hits, dir }));
    fs.writeFileSync(`${dir}/which`, n); RES.push({ name: "ldb " + (label || n), ok: true, d: { total, hits } }); return;
  }
  // svcfail:1|0     the wallet service fails every /watch (1) or answers again (0)
  if (cmd === "svcfail") { await fetch(MOCK + "/__failwatch", { method: "POST", body: JSON.stringify({ on: arg === "1" }) }); return; }
  // churn:MB      write (and then remove) MB of junk localStorage values: months of status-cache writes in
  //                a minute, to see when LevelDB compacts an overwritten value away
  if (cmd === "churn") { const n = Math.round((+arg || 1) * 32); const tag = Date.now().toString(36); for (let i = 0; i < n; i++) { await ev((k) => { localStorage.setItem(k, k.padEnd(32768, "x")); }, `__churn_${tag}_${i}`); await wait(1500); } await wait(8000); await ev((t) => { for (const k of Object.keys(localStorage)) if (k.startsWith("__churn_" + t)) localStorage.removeItem(k); }, tag); await wait(8000); return; }
  if (cmd === "gen") { const sg = await signer(); const w = sg.new_wallet_mnemonic("mainnet"); GEN[arg] = w.mnemonic; await postSecret(w.mnemonic); return; }
  if (cmd === "restorePhrase" || cmd === "watchonly") {
    feeder(); await ev(() => { location.hash = "#/"; }); await wait(1000); await ev(() => document.querySelector(".walletbar")?.click()); await wait(1200);
    let ok = await clickText(["Add separate wallet"]); c = null; await wait(8000);
    ok = ok && (await clickText(["I already have a wallet"], 20000)); await wait(1200);
    ok = ok && (await clickText([cmd === "watchonly" ? "View-only key" : "Recovery phrase"])); await wait(1200);
    let value = GEN[arg];
    if (cmd === "watchonly") { const sg = await signer(); value = sg.fvk_hex(sg.account_seed_hex(GEN[arg], 0)); }
    await ev((v) => { const ta = [...document.querySelectorAll("textarea")].find((e) => e.getClientRects().length > 0); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(ta, v); ta.dispatchEvent(new Event("input", { bubbles: true })); }, value);
    await wait(800);
    ok = ok && (await clickText([cmd === "watchonly" ? "Watch this wallet" : "Restore"]));
    if (process.env.PIN) { await wait(1500); await typePinIfAsked(process.env.PIN); }
    const home2 = await home(90000); let err = null; try { err = await ev(() => [...document.querySelectorAll(".msg.err")].map((e) => e.textContent.trim()).join(" | ")); } catch (e) {}
    cap(cmd); rec(cmd + " " + arg + ": home reached", ok && home2, { err }); return;
  }
  if (cmd === "backupRestore") {
    feeder(); const n = +(process.env.BACKUP_ACCOUNTS || 2);
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16)); const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await wc.encrypt({ name: "AES-GCM", iv }, await pbk("backup-pass-1", salt), new TextEncoder().encode(GEN[arg]));
    const doc = JSON.stringify({ magic: "zkas-wallet-backup", version: 3, kind: "device-seed", network: "mainnet", birthday: 10792000, accounts: n, accountList: Array.from({ length: n }, (_, i) => i + 1), saltB64: b64(salt), ivB64: b64(iv), ciphertextB64: b64(ct), createdUnix: Math.floor(Date.now() / 1000) });
    let ok = await clickText(["I already have a wallet"], 20000); await wait(1200); ok = ok && (await clickText(["Backup file"])); await wait(1200);
    await ev((v) => { const ta = [...document.querySelectorAll("textarea")].find((e) => e.getClientRects().length > 0); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(ta, v); ta.dispatchEvent(new Event("input", { bubbles: true })); const pw = [...document.querySelectorAll("input[type=password]")].find((e) => e.getClientRects().length > 0); const s2 = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; s2.call(pw, "backup-pass-1"); pw.dispatchEvent(new Event("input", { bubbles: true })); }, doc);
    await wait(800); ok = ok && (await clickText(["Restore wallet"]));
    const home2 = await home(180000); await wait(15000); cap("backup-restored"); rec("backup restore of " + n + " accounts: home reached", ok && home2); return;
  }
  if (cmd === "removeActive") {
    // Settings -> Your wallets. A phrase never backed up blocks the removal (backup first); these are test wallets.
    await ev(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("backup_pending_")) localStorage.removeItem(k); location.hash = "#/settings?p=walletlist"; }); await wait(2500);
    let ok = await clickText(["Remove this wallet"]); await wait(1000); ok = ok && (await clickText(["Remove wallet"]));
    if (process.env.PIN) { await wait(1500); await typePinIfAsked(process.env.PIN); }
    c = null; await wait(9000); await home(30000); rec("remove active wallet", ok); return;
  }
  if (cmd === "lockoff") {
    await ev(() => { location.hash = "#/settings?p=lock"; }); await wait(2000);
    let ok = await clickText(["Turn off app lock"]); await wait(800);
    await ev((p) => { const i = [...document.querySelectorAll("input[type=password]")].find((e) => e.offsetParent !== null); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, p); i.dispatchEvent(new Event("input", { bubbles: true })); }, arg);
    await wait(500); ok = ok && (await clickText(["Turn off app lock"])); await wait(8000);
    const off = await ev(() => !localStorage.getItem("app_lock_v2")); rec("app lock turned off", ok && off); delete process.env.PIN; return;
  }
  if (cmd === "pinpay") {
    await ev(() => { location.hash = "#/settings?p=pin"; }); await wait(2000);
    let ok = await clickText(["Turn on"]); await wait(1500); await typePinIfAsked(arg); await wait(6000);
    const on = await ev(() => !!localStorage.getItem("app_lock_view_v1")); rec("PIN for payments turned on", ok && on); return;
  }
  // svcforget:N  the wallet service forgets Wallet N (the state in which the old app's status-poll repair
  //              re-registered it from whatever key its slot held)
  if (cmd === "svcforget") { const d = await dump(); const w = JSON.parse(d.wallets_v1 || "[]").find((x) => x.label === "Wallet " + arg); const r = await fetch(MOCK + "/daemon/api/wallet/delete", { method: "POST", headers: { "x-wallet-token": w.token } }); rec("service forgot Wallet " + arg, r.ok); return; }
  if (cmd === "kill") { sh("shell am start -n com.firecash.wallet/.MainActivity"); await wait(+arg); sh("shell am force-stop com.firecash.wallet"); c = null; await wait(1000); return; }
  if (cmd === "expect" && arg === "distinct") {
    const { s: st, d } = await state("expect-distinct"); const svc = await (await fetch(MOCK + "/__state")).json();
    const seen = new Map();
    for (const w of st.wallets) {
      const full = JSON.parse(d.wallets_v1).find((x) => x.token.startsWith(w.t)); const reg = svc.wallets.find((x) => x.t === w.t);
      rec(`${w.label}: registry address is what the service holds for it`, !!reg && reg.address && short(reg.address) === w.address, { registry: w.address, service: reg && short(reg.address) });
      if (seen.has(w.address)) rec(`${w.label}: address not shared with ${seen.get(w.address)}`, false, { address: w.address }); seen.set(w.address, w.label);
      if (d["watch_fvk_" + full.token]) rec(`${w.label}: view-only wallet holds no key`, !w.slot && !w.sealed, { slot: w.slot, sealed: w.sealed });
    }
    return;
  }
  // ui: the visible buttons and inputs (labels and types only, never field values or page text)
  if (cmd === "ui") { const u = await ev(() => ({ hash: location.hash, buttons: [...document.querySelectorAll("button")].filter((e) => e.getClientRects().length).map((e) => e.textContent.trim().slice(0, 40)), inputs: [...document.querySelectorAll("input,textarea")].filter((e) => e.getClientRects().length).map((e) => e.type || e.tagName), pinpad: !!document.querySelector(".pin-key") })); console.log("STEP UI", arg, JSON.stringify(u)); return; }
  if (cmd === "goto") { await ev((h) => { location.hash = h; }, decodeURIComponent(arg)); await wait(2500); return; }
  if (cmd === "click") { const ok = await clickText([decodeURIComponent(arg)]); console.log("STEP CLICK", arg, ok); await wait(1500); return; }
  if (cmd === "pin") { const ok = await typePinIfAsked(arg); console.log("STEP PIN", ok); return; }
  if (cmd === "wait") { await wait(+arg * 1000); return; }
  if (cmd === "shot") { cap(arg); return; }
  throw new Error("unknown step " + s);
}
(async () => {
  for (const s of (process.env.STEPS || "").split(",").filter(Boolean)) { try { await step(s); } catch (e) { console.log("STEP ERROR", s, String(e).slice(0, 300)); cap("error"); } }
  feeding = false; fs.writeFileSync(OUT + "/results.json", JSON.stringify(RES, null, 1)); console.log("DONE", RES.filter((r) => !r.ok).length, "failing"); process.exit(0);
})();
