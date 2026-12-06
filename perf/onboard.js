// Base profile: a wallet created through the real first run against the mock (current main: one tap).
const { OUT, launch, ctl, ORIGIN } = require("./lib"); const fs = require("fs");
(async () => {
  const dir = require("path").join(OUT, "profile-base"); fs.rmSync(dir, { recursive: true, force: true });
  await ctl("has=false&mode=ok&rows=7");
  const L = await launch({ profile: null, dir, keep: true }); const p = L.page; const log = [];
  await p.goto(ORIGIN + "/", { waitUntil: "load" }); await p.waitForTimeout(5000);
  await p.screenshot({ path: OUT + "/ob-01.png" });
  for (const re of [/^Create a wallet$|Create a new wallet|Create wallet/i]) { try { await p.getByText(re).first().click({ timeout: 8000 }); } catch (e) { log.push("noclick " + re); } }
  await p.waitForTimeout(9000);
  await p.screenshot({ path: OUT + "/ob-02.png" });
  for (let i = 0; i < 3 && !(await p.locator(".qa-send").count()); i++) {
    const b = p.getByRole("button", { name: /Continue|Open wallet|Done|Not now|Later/i }).first();
    if (await b.count()) { await b.click().catch(() => {}); await p.waitForTimeout(3000); }
  }
  await p.screenshot({ path: OUT + "/ob-03-home.png" });
  log.push("qa-send " + await p.locator(".qa-send").count());
  log.push("body: " + (await p.evaluate(() => document.body.innerText)).slice(0, 300).replace(/\n+/g, " | "));
  console.log(log.join("\n")); console.log("errors", L.errors.slice(0, 10));
  await L.close();
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
