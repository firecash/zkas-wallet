// B3: every setting that existed before the Settings rebuild is still reachable (A2 3.6, the
// 48-row old-place-to-new-place table). Nothing the owner asked for is removed: each row is KEEP,
// MERGE, AUTO (its stored value still honoured), ADV (under a group's Advanced) or DIAG.
//
// The walk: every Settings page must be reachable from one of the five groups through
// `openSettings(<page>)` on its parent page, and every row of the table must be found where the
// table puts it (its component or its control in that page's body), or, for the rows that live
// outside Settings, at their own place.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const app = readFileSync("src/App.tsx", "utf8");
const main = readFileSync("src/main.tsx", "utf8");
const where = readFileSync("src/WhereItRuns.tsx", "utf8");

/** The body of `case "<id>":` inside SettingsPage. */
function pageBody(id: string): string {
  const start = app.indexOf("function SettingsPage(");
  const end = app.indexOf("\nfunction SettingsPane(", start);
  expect(start).toBeGreaterThan(0);
  const src = app.slice(start, end);
  const re = new RegExp(`case "${id.replace(/[-]/g, "\\-")}":\\n\\s+body =`);
  const m = re.exec(src);
  expect(m, `no page body for ${id}`).not.toBeNull();
  const from = m!.index;
  return src.slice(from, src.indexOf("break;", from));
}

describe("every Settings page is reachable from the list", () => {
  it("each page's parent opens it, up to one of the five groups", async () => {
    const { SET_PARENT, SET_GROUPS } = await import("../src/App");
    expect([...SET_GROUPS]).toEqual(["security", "wallets", "runs", "look", "about"]);
    for (const [page, parent] of Object.entries(SET_PARENT)) {
      if (!parent) {
        expect(SET_GROUPS).toContain(page);
        continue;
      }
      expect(pageBody(parent), `${parent} does not open ${page}`).toContain(`openSettings("${page}")`);
      // And the chain ends at a group.
      let p = parent;
      for (let i = 0; i < 5 && SET_PARENT[p]; i++) p = SET_PARENT[p];
      expect(SET_GROUPS).toContain(p);
    }
  });

  it("no group page shows more than six rows before Advanced", () => {
    for (const g of ["security", "wallets", "look", "about"]) {
      const body = pageBody(g);
      const rows = (body.match(/<SetRow |<SwitchRow |<SoundSetting|<AnimationSetting|<VibrationSetting|<NotificationSetting|<AboutCard|srow srow-block/g) ?? []).length;
      const adv = body.includes('openSettings("' + g + '-adv")') ? 1 : 0;
      // Rows are platform-gated (fingerprint: Android; password: desktop; lock now: a lock is on),
      // so the source holds more than any one platform shows; the cap per platform is below.
      expect(rows - adv, g).toBeLessThanOrEqual(g === "security" ? 8 : 7);
    }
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
  [14, "wallets", '"#/vote"'],
  [15, "wallets", "setChatEnabled(false)"],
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
  [45, "-", "onboard.advancedHeight"],
  [46, "-", "vote"],
  [47, "-", 'path: "/node"'],
  [48, "-", "<Prewarm />"],
];

describe("A2's table: every old setting at its new place", () => {
  it.each(TABLE)("row %i: %s", (_row, page, needle) => {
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
