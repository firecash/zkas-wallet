// keyaudit harness: drives the REAL app builds (release APKs; WebView devtools are open on the userdebug
// emulator image) over CDP, against mockd.js. Throwaway secrets only; secrets are never printed, only the
// addresses they derive. Usage: STEPS="fresh:rc33,launch,create,check,addAccount,check,switch:1,check" node --experimental-websocket ka.js
const { execSync } = require("child_process"); const fs = require("fs"); const path = require("path");
const ADB = "/root/zkas/android-sdk/platform-tools/adb -s emulator-5596";
const MOCK = "http://127.0.0.1:8810";
const APKS = { rc32: process.env.RC32 || "/root/zkas/keyaudit/apk/ZKas-Wallet-1.0.52-rc32-android.apk", rc33: process.env.RC33 || "/root/zkas/keyaudit/apk/ZKas-Wallet-1.0.52-rc33-android.apk", b2: process.env.B2 || "/root/zkas/rc34core/old-b2.apk", b3: process.env.B3 || "/root/zkas/keyaudit/apk/b3.apk", fix: process.env.FIXAPK || "/root/zkas/keyaudit/apk/fix.apk" };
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
let c = null; let lastAddErr = null;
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
async function clickText(texts, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { const ok = await ev((ts) => { const b = [...document.querySelectorAll("button,a,[role=button]")].find((e) => ts.includes(e.textContent.trim()) && e.offsetParent !== null && !e.disabled); if (!b) return false; b.click(); return true; }, texts); if (ok) return true; await wait(300); } return false; }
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
  if (pin) { await ev((p) => { const i = document.querySelector('.card input[type=password],.card input[inputmode=numeric]'); if (i) { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, p); i.dispatchEvent(new Event("input", { bubbles: true })); } }, pin); await wait(500); }
  await clickText(["Reveal"]); await wait(6000);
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
  if (cmd === "addAccount") { feeder(); await ev(() => { location.hash = "#/"; }); await wait(1000); await ev(() => document.querySelector(".walletbar")?.click()); await wait(1200); const ok = await clickText(["Add account"]); c = null; await wait(9000); let err = null; try { err = await ev(() => [...document.querySelectorAll(".msg.err,.err")].map((e) => e.textContent.trim()).filter(Boolean).join(" | ")); } catch (e) {} cap("after-add-account"); lastAddErr = err; rec("add account: button found", ok, { err }); await home(30000); return; }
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
    for (const w of st.wallets) {
      const derives = (w.slot && w.slot.derives) || (st.lock && st.lock.sealedDerives && st.lock.sealedDerives[w.t]) || null;
      rec(`${w.label}: its own key is under its own token`, !!w.address && derives === w.address, { address: w.address, slotDerives: derives });
    }
    return;
  }
  if (cmd === "wait") { await wait(+arg * 1000); return; }
  if (cmd === "shot") { cap(arg); return; }
  throw new Error("unknown step " + s);
}
(async () => {
  for (const s of (process.env.STEPS || "").split(",").filter(Boolean)) { try { await step(s); } catch (e) { console.log("STEP ERROR", s, String(e).slice(0, 300)); cap("error"); } }
  feeding = false; fs.writeFileSync(OUT + "/results.json", JSON.stringify(RES, null, 1)); console.log("DONE", RES.filter((r) => !r.ok).length, "failing"); process.exit(0);
})();
