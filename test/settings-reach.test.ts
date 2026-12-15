// B3: every setting that existed before the Settings rebuild is still reachable (A2 3.6, the
// 48-row old-place-to-new-place table). Nothing the owner asked for is removed: each row is KEEP,
// MERGE, AUTO (its stored value still honoured), ADV (on Advanced) or DIAG.
//
// 15 Dec (owner: "too many clicks"): the list is the settings themselves. The walk: every page is
// opened by its parent, and every parent is the list or a row of it, so nothing is more than two
// taps from Settings; every row of the table is found where the table puts it ("list" = the
// first screen), or, for the rows that live outside Settings, at their own place.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const app = readFileSync("src/App.tsx", "utf8");
const main = readFileSync("src/main.tsx", "utf8");
const where = readFileSync("src/WhereItRuns.tsx", "utf8");

/** The body of `case "<id>":` inside SettingsPage, up to its `break;`. */
function pageBody(id: string): string {
  const start = app.indexOf("function SettingsPage(");
  const end = app.indexOf("\nfunction SettingsPane(", start);
  expect(start).toBeGreaterThan(0);
  const src = app.slice(start, end);
  const from = src.indexOf(`case "${id}":`);
  expect(from, `no page body for ${id}`).toBeGreaterThan(0);
  return src.slice(from, src.indexOf("break;", from));
}

/** The Settings list, the first screen. */
function listBody(): string {
  const start = app.indexOf("function SettingsList(");
  const end = app.indexOf("\nfunction pageTitle(", start);
  expect(start).toBeGreaterThan(0);
  return app.slice(start, end);
}

describe("every Settings page is reachable, two taps at most", () => {
  it("each page is opened by its parent, and every parent is the list or a row of it", async () => {
    const { SET_PARENT } = await import("../src/App");
    for (const [page, parent] of Object.entries(SET_PARENT)) {
      const opened = parent
        ? pageBody(parent).includes(`openSettings("${page}")`)
        : listBody().includes(`open("${page}")`) || listBody().includes(`pageRow("${page}"`);
      expect(opened, `${parent || "the list"} does not open ${page}`).toBe(true);
      expect(parent === "" || SET_PARENT[parent] === "", `${page} is more than two taps away`).toBe(true);
    }
  });

  it("one tap to the settings themselves, the view-only key too; two to Advanced's", async () => {
    const { SET_PARENT } = await import("../src/App");
    for (const p of ["lock", "fingerprint", "pin", "phrase", "backupfile", "password", "viewkey", "walletlist", "contacts", "move", "runs", "look", "advanced", "about"]) {
      expect(SET_PARENT[p], p).toBe("");
    }
    for (const p of ["lockafter", "keephistory", "tools", "sign", "combine", "rescan", "fastsync", "node", "token"]) expect(SET_PARENT[p], p).toBe("advanced");
  });

  it("page ids from before keep working, landing where their settings are now", async () => {
    const { SET_ALIAS, SET_PARENT } = await import("../src/App");
    expect(Object.keys(SET_ALIAS).sort()).toEqual(["runs-adv", "security", "security-adv", "wallets", "wallets-adv"]);
    for (const [old, now] of Object.entries(SET_ALIAS)) expect(now === "" || now in SET_PARENT, old).toBe(true);
    // Where it runs > Advanced, from the sheet and from the page, opens the one Advanced page.
    expect(app).not.toContain('openSettings("runs-adv")');
    expect(app).toContain('openSettings("advanced")');
  });
});

// [A2 row, page (or "-" for a place outside Settings), what must be found there]
const TABLE: [number, string, string][] = [
  [1, "lock", "<AppLockSetting />"],
  [2, "fingerprint", "<BiometricToggle />"],
  [3, "lockafter", "<LockAfterSetting />"],
  [4, "pin", "<PinPaymentsSetting />"],
  [5, "pin", "<PinPaymentsSetting />"],
  [6, "pin", "<PinPaymentsSetting />"],
  [7, "phrase", "<RevealSeedCard"],
  [8, "backupfile", "<DeviceSeedBackup />"],
  [9, "keephistory", "<PrivateSendsCard"],
  [10, "walletlist", "<StopWatching />"],
  [11, "viewkey", "<WatchOnAnotherDevice"],
  [12, "walletlist", "<SwitchWallet />"],
  [13, "contacts", "<ContactsCard />"],
  [14, "list", '"#/vote"'],
  [15, "list", "setChatEnabled(false)"],
  [16, "tools", "<WalletTools"],
  [17, "tools", "<WalletTools"],
  [18, "tools", "<WalletTools"],
  [19, "combine", "<AutoConsolidationCard />"],
  [20, "tools", "<WalletTools"],
  [21, "sign", "<Signatures"],
  [22, "rescan", "<RescanButton"],
  [23, "-", "historyCsv("],
  [24, "password", "<VaultSetting />"],
  [25, "node", "<NodeSourceSetting />"],
  [26, "-", "zkas-open-connection"],
  [27, "runs", "<WhereItRuns"],
  [28, "fastsync", "<FastSyncSettings />"],
  [29, "-", "whereRuns.torTitle"],
  [30, "fastsync", "<FastSyncSettings />"],
  [31, "-", "walletdProfiles"],
  [32, "token", "<AccessTokenSetting />"],
  [33, "runs", "<BackgroundSyncRow />"],
  [34, "look", "<ThemePicker />"],
  [35, "look", "<SoundSetting />"],
  [36, "look", "<AnimationSetting />"],
  [37, "look", "<NotificationSetting />"],
  [38, "look", "<LanguagePicker />"],
  [39, "look", "<DisplayCurrencySetting />"],
  [40, "-", "<EyeButton />"],
  [41, "logs", "<DebugLogsCard"],
  [42, "about", "<AboutCard />"],
  [43, "-", "requestAmount"],
  [44, "-", "send.feeCustomShort"],
  [45, "-", "onboard.advancedShort"],
  [46, "-", "vote"],
  [47, "-", 'path: "/node"'],
  [48, "-", "<Prewarm />"],
];

describe("A2's table: every old setting at its new place", () => {
  it.each(TABLE)("row %i: %s", (_row, page, needle) => {
    if (page === "list") {
      expect(listBody()).toContain(needle);
      return;
    }
    if (page !== "-") {
      expect(pageBody(page)).toContain(needle);
      return;
    }
    expect(app + main + where).toContain(needle);
  });

  it("vibration and the accent colour (added after A2) stay in Look and language", () => {
    expect(pageBody("look")).toContain("<VibrationSetting />");
    expect(pageBody("look")).toContain("<AccentPicker />");
  });

  it("the stored keys behind the moved settings are read where they were (no migration)", () => {
    const runmode = readFileSync("src/runmode.ts", "utf8");
    for (const k of ["walletd_base", "walletd_bearer", "wallet_service_embedded", "wallet_browser_engine", "desktop_remote_base"]) expect(runmode).toContain(k);
  });
});

describe("Keep sent payments in history: the same flag, worded as the positive (A2 C11)", () => {
  it("switch On == private_sends false; Off asks first; the default is untouched", () => {
    const i = app.indexOf("function PrivateSendsCard(");
    const card = app.slice(i, app.indexOf("\n}\n", i));
    // `value` is the daemon's private_sends.
    expect(card).toContain("setValue(r.privateSends)");
    expect(card).toMatch(/label=\{t\("settingsHome\.keepHistory"\)\}[\s\S]*on=\{!value\}/);
    // Turning history on writes private_sends=false at once; turning it off only asks.
    expect(card).toMatch(/if \(keep\) void set\(false\);\s*else setAsk\(true\);/);
    expect(card).toMatch(/onClick=\{\(\) => void set\(true\)\}/);
    // The row's value reads the inverse of the flag.
    expect(app).toContain('label={t("settingsHome.keepHistory")} value={status.private_sends ? off : on}');
  });
});
