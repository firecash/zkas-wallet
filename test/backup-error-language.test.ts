import { describe, it, expect, afterAll } from "vitest";
import { applyLanguage } from "../src/i18n";
import { failureText } from "../src/lib/failure";

// Restoring a backup showed backup.ts's English sentences in every language.
describe("backup restore errors in the user's language", () => {
  afterAll(() => applyLanguage("en"));
  it("says each backup failure in German", async () => {
    await applyLanguage("de");
    expect(failureText(new Error("Wrong passphrase for this backup file."))).toBe("Falsche Passphrase für diese Backup-Datei.");
    expect(failureText(new Error("That file is not a ZKas wallet backup."))).toBe("Diese Datei ist kein ZKas-Wallet-Backup.");
    expect(failureText(new Error("This backup was written by a newer wallet. Update the app first."))).toMatch(/^Dieses Backup/);
    expect(failureText(new Error("Backup decrypted but does not contain a valid seed."))).toMatch(/gültigen Wallet-Schlüssel/);
  });
});
