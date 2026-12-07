// Touch-scroll and status-bar check (rc33: no screen scrolled on a phone; sheet close buttons sat
// in the status bar). Real touch input (CDP Input.dispatchTouchEvent) in Chromium with a phone
// profile; WebKit (iPhone profile) has no touch-drag API in Playwright, so there it scrolls with
// the wheel. Every screen and sheet, before and after visiting other tabs and closing sheets.
// INSET=32 rewrites env(safe-area-inset-top) to 32 px and fails on any control drawn under it.
// Every request goes to the mock server (perf/mock-server.js DIST PORT). Exit 1 on any failure.
// Usage: PW=.../playwright-core CHROME=.../chrome ENGINE=chromium|webkit W=360 H=780 [INSET=32] [LANG2=ar] [MOTION=0] PORT=8443 node perf/touchscroll.js
const pw = require(process.env.PW || "playwright-core");
const https = require("https"), fs = require("fs"), path = require("path");
const ENGINE = process.env.ENGINE || "chromium", W = +(process.env.W || 360), H = +(process.env.H || 780);
const PORT = +(process.env.PORT || 8471), LANG = process.env.LANG2 || "en", MOTION = process.env.MOTION !== "0";
const INSET = +(process.env.INSET || 0);
const OUT = path.join(process.env.OUT || path.join(__dirname, "..", "perf-out", "touch"), `${ENGINE}-${W}-${LANG}${MOTION ? "" : "-rm"}${INSET ? "-i" + INSET : ""}`);
fs.mkdirSync(OUT, { recursive: true });
const ORIGIN = "https://wallet.zkas.info";
const ctl = (q) => new Promise((res, rej) => https.get({ host: "127.0.0.1", port: PORT, path: "/__ctl?" + q, rejectUnauthorized: false, headers: { host: "wallet.zkas.info" } }, (r) => { r.resume(); r.on("end", res); }).on("error", rej));
function forward(route) {
  const req = route.request(); const u = new URL(req.url());
  if (u.protocol !== "https:" && u.protocol !== "http:") return route.continue();
  const headers = { ...req.headers(), host: u.host }; delete headers["accept-encoding"];
  return new Promise((resolve) => {
    const r = https.request({ host: "127.0.0.1", port: PORT, path: u.pathname + u.search, method: req.method(), headers, rejectUnauthorized: false }, (res) => {
      const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const h = { ...res.headers }; delete h["content-length"]; delete h["transfer-encoding"]; route.fulfill({ status: res.statusCode, headers: h, body: Buffer.concat(ch) }).then(resolve, resolve); });
    });
    r.on("error", () => route.abort().then(resolve, resolve));
    const body = req.postDataBuffer(); if (body) r.write(body); r.end();
  });
}
const UA = {
  chromium: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  webkit: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
};
// The simulated status bar: env(safe-area-inset-*) cannot be set from Playwright, so every
// env(safe-area-inset-top) in the app's CSS is rewritten to INSET px (bottom to INSET/2), and a
// red band is drawn over the top INSET px so a screenshot shows what would sit under it.
const INSET_SCRIPT = (inset) => {
  if (!inset) return;
  const fix = () => {
    for (const sh of document.styleSheets) {
      let rules; try { rules = sh.cssRules; } catch (e) { continue; }
      const walk = (rs) => { for (const r of rs) { if (r.cssRules) walk(r.cssRules); if (r.style && !r.__ins) { r.__ins = 1; const c = r.style.cssText; /* shorthands with env() leave their longhands empty in CSSOM: rewrite the whole text */ if (/safe-area-inset/.test(c)) r.style.cssText = c.replace(/env\(\s*safe-area-inset-top\s*(,[^)]*)?\)/g, inset + "px").replace(/env\(\s*safe-area-inset-bottom\s*(,[^)]*)?\)/g, Math.round(inset / 2) + "px"); } } };
      walk(rules);
    }
    for (const e of document.querySelectorAll("[style*='safe-area-inset']")) e.setAttribute("style", e.getAttribute("style").replace(/env\(\s*safe-area-inset-top\s*(,[^)]*)?\)/g, inset + "px").replace(/env\(\s*safe-area-inset-bottom\s*(,[^)]*)?\)/g, Math.round(inset / 2) + "px"));
    if (!document.getElementById("__sb") && document.body) { const d = document.createElement("div"); d.id = "__sb"; d.style.cssText = `position:fixed;left:0;right:0;top:0;height:${inset}px;background:rgba(255,0,0,.35);z-index:2147483647;pointer-events:none`; document.body.appendChild(d); }
  };
  document.addEventListener("DOMContentLoaded", fix); setInterval(fix, 200);
};
const STATE = () => {
  const se = document.scrollingElement; const cs = (e) => getComputedStyle(e);
  const scrolled = [];
  for (const e of document.querySelectorAll("*")) if (e.scrollTop > 0) scrolled.push((e.className && typeof e.className === "string" ? "." + e.className.split(" ").slice(0, 2).join(".") : e.tagName) + "=" + Math.round(e.scrollTop));
  const at = document.elementFromPoint(innerWidth / 2, innerHeight * 0.6);
  return { y: Math.round(scrollY), sh: se.scrollHeight, ch: se.clientHeight, vh: innerHeight, htmlCls: document.documentElement.className, htmlOv: cs(document.documentElement).overflowY, bodyOv: cs(document.body).overflowY, bodyH: Math.round(document.body.getBoundingClientRect().height),
    sheets: document.querySelectorAll(".action-sheet-wrap,.modalwrap").length, vt: document.documentElement.getAttribute("data-vt"), at: at ? (at.className && typeof at.className === "string" ? at.className.split(" ")[0] : at.tagName) : null, scrolled: scrolled.slice(0, 6), hash: location.hash };
};
(async () => {
  const B = pw[ENGINE];
  const b = await B.launch(ENGINE === "chromium" ? { executablePath: process.env.CHROME || undefined, args: ["--no-sandbox"] } : {});
  const locale = { en: "en-US", de: "de-DE", ru: "ru-RU", ar: "ar-SA" }[LANG] || LANG;
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, isMobile: ENGINE === "chromium", hasTouch: true, userAgent: UA[ENGINE], locale, ignoreHTTPSErrors: true, colorScheme: "dark", reducedMotion: MOTION ? "no-preference" : "reduce", serviceWorkers: "block" });
  await ctx.addInitScript(INSET_SCRIPT, INSET);
  await ctl("has=false&mode=ok&rows=40&polls=0");
  await ctx.route("**/*", forward);
  const p = await ctx.newPage();
  const errors = []; p.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  const cdp = ENGINE === "chromium" ? await ctx.newCDPSession(p) : null;
  const res = { engine: ENGINE, W, H, motion: MOTION, lang: LANG, steps: [] };
  const swipe = async (y0, y1) => {
    if (cdp) {
      const x = Math.round(W / 2), n = 14;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
      for (let i = 1; i <= n; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: Math.round(y0 + ((y1 - y0) * i) / n) }] }); await p.waitForTimeout(16); }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await p.mouse.move(W / 2, y0); await p.mouse.wheel(0, y0 - y1);
    }
    await p.waitForTimeout(700);
  };
  const shot = async (name) => { try { await p.screenshot({ path: path.join(OUT, name + ".png") }); } catch (e) {} };
  const check = async (name) => {
    await p.waitForTimeout(900);
    const before = await p.evaluate(STATE);
    await swipe(Math.round(H * 0.72), Math.round(H * 0.3));
    const after = await p.evaluate(STATE);
    await shot(name);
    await p.evaluate(() => scrollTo(0, 0)); await statusCheck(name);
    const canScroll = before.sh > before.ch + 4 || before.scrolled.length > 0;
    const moved = after.y !== before.y || JSON.stringify(after.scrolled) !== JSON.stringify(before.scrolled);
    const ok = !canScroll || moved;
    res.steps.push({ name, ok, canScroll, moved, before, after });
    console.log(`${ok ? "OK  " : "FAIL"} ${name} y ${before.y}->${after.y} sh ${before.sh}/${before.ch} html=${before.htmlCls}|${before.htmlOv} body=${before.bodyOv} sheets=${before.sheets} at=${after.at} ${after.scrolled.join(",")}`);
    await p.evaluate(() => scrollTo(0, 0));
  };
  const under = [];
  const statusCheck = async (name) => {
    if (!INSET) return;
    const u = await p.evaluate((inset) => { const out = []; for (const e of document.querySelectorAll("button, a[href], input, textarea, h1, h2, [role=tab]")) { const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); if (b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && b.top < inset - 1 && b.bottom > 2) { let hidden = false; for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n); if (c.display === "none" || +c.opacity < 0.05) { hidden = true; break; } } if (!hidden) out.push(((e.getAttribute("aria-label") || e.innerText || e.tagName) + "").trim().slice(0, 30) + "@" + Math.round(b.top)); } } return out; }, INSET);
    if (u.length) { under.push({ name, u }); console.log("UNDER-STATUS", name, u.join(" | ")); }
  };
  const nav = async (k) => { await p.locator(`[data-diag="nav-${k}"]`).first().click(); await p.waitForTimeout(1200); };
  const closeX = async () => { await p.locator("[data-sheet-close]").last().click().catch(() => {}); await p.waitForTimeout(800); };

  await p.goto(ORIGIN + "/", { waitUntil: "load", timeout: 120000 }); await p.waitForTimeout(5000);
  await shot("00-welcome");
  await p.locator(".onboard-welcome button.btn, .onboard-welcome .btn").first().click({ timeout: 15000 }).catch(async () => { await p.getByText(/^Create a wallet$/).first().click({ timeout: 10000 }); });
  // Some engines get the recovery phrase first (mandatory backup): reveal, read, answer the quiz.
  for (let i = 0; i < 40 && !(await p.locator(".qa-send").count()); i++) {
    if (await p.locator("button.seed-choice").count()) break;
    const reveal = p.locator(".btn").filter({ hasText: /^Tap to reveal$/ });
    if (await reveal.count()) {
      await reveal.first().click(); await p.waitForTimeout(900);
      const words = await p.evaluate(() => { const tt = document.body.innerText.split(/\n+/).map((x) => x.trim()).filter(Boolean); const w = []; for (let i = 0; i < tt.length - 1; i++) { if (/^\d{1,2}$/.test(tt[i]) && +tt[i] === w.length + 1 && /^[a-z]+$/.test(tt[i + 1])) w.push(tt[i + 1]); } return w; });
      await p.getByText(/^I wrote them down$/).first().click(); await p.waitForTimeout(1200);
      const ks = await p.evaluate(() => [...document.querySelectorAll("*")].filter((e) => e.children.length === 0 && /^Word (\d+)$/.test((e.textContent || "").trim())).map((e) => +e.textContent.trim().match(/^Word (\d+)$/)[1]));
      const qb = p.locator("button.seed-choice");
      for (let g = 0; g < ks.length; g++) for (let j = 0; j < 3; j++) { const bt = qb.nth(g * 3 + j); if ((await bt.innerText().catch(() => "")).trim() === words[ks[g] - 1]) { await bt.click(); break; } }
      await p.waitForTimeout(500);
      await p.getByRole("button", { name: "Done", exact: true }).first().click().catch(() => console.log("no Done"));
      await p.waitForTimeout(3000);
      break;
    }
    await p.waitForTimeout(500);
  }
  await p.waitForSelector(".qa-send", { timeout: 60000 }).catch(() => console.log("NO HOME"));
  await ctl("has=true&mode=ok&rows=40&polls=0");
  await p.waitForTimeout(3000);
  await check("01-home");
  await nav("explore"); await check("02-explore");
  await nav("services"); await check("03-services");
  await nav("settings"); await check("04-settings");
  await nav("wallet"); await check("05-home-again");
  await nav("explore"); await check("06-explore-again");
  await nav("services"); await check("07-services-again");
  await nav("wallet");
  await p.locator(".qa-receive").first().click().catch(() => {}); await p.waitForTimeout(1200); await shot("08a-receive-open"); await statusCheck("08a-receive-open"); await closeX();
  await check("08-home-after-receive");
  await p.locator(".qa-send").first().click().catch(() => {}); await p.waitForTimeout(1200); await shot("09a-send-open"); await statusCheck("09a-send-open"); await closeX();
  await check("10-home-after-send");
  await nav("services"); await check("11-services-after-sheets");
  await nav("explore"); await check("12-explore-after-sheets");
  // a payment's details, then its "View on explorer" link while the sheet is open
  await nav("wallet"); await p.locator(".txrow").first().click().catch(() => {}); await p.waitForTimeout(1000); await shot("13a-tx-open"); await statusCheck("13a-tx-open");
  await p.locator(".tx-detail-actions a").first().click().catch(() => console.log("no explorer link")); await p.waitForTimeout(1800);
  await check("13-explore-tx-from-sheet");
  await nav("explore"); await check("13b-explore-after-tx");
  await nav("wallet"); await check("13c-home-after-tx-link");
  await nav("services"); await check("13d-services-after-tx-link");
  await p.goto(ORIGIN + "/#/vote"); await p.waitForTimeout(2500); await check("14-vote");
  await p.goto(ORIGIN + "/#/settings?p=security"); await p.waitForTimeout(1500); await check("15-settings-security");
  // the recovery phrase sheet (full screen, its own top)
  await nav("wallet"); await p.locator(".home-notice-main").first().click().catch(() => {}); await p.waitForTimeout(1500); await shot("16-backup-sheet"); await statusCheck("16-backup-sheet"); await closeX();
  await p.goto(ORIGIN + "/#/settings"); await p.waitForTimeout(1500); await p.evaluate(() => window.dispatchEvent(new Event("zkas-open-connection"))); await p.waitForTimeout(1200); await shot("17-where-sheet"); await statusCheck("17-where-sheet"); await closeX();
  res.under = under;
  res.errors = errors;
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(res, null, 1));
  console.log("FAILS", res.steps.filter((s) => !s.ok).length, "UNDER", under.length, "errors", errors.length);
  await b.close();
  if (res.steps.some((x) => !x.ok) || under.length) process.exit(1);
})().catch((e) => { console.log("FATAL", e.message); process.exit(1); });
