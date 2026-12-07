// "Erase this device & start over" (the lock screen, PIN forgotten).
//
// The screen says every wallet's data is erased from this device. It used to clear only the
// wallet keys in local storage: the chat database, the phone engine's wallet files (viewing
// keys, scan checkpoints, history), the desktop engine's wallet files and the browser engine's
// saved scan all stayed (rc34 audit P1-6). App preferences (language, theme, chosen node) are
// about the app, not a wallet, and stay.
import { forgetWallet, isDesktop } from "./desktop";
import { wipeEmbedded } from "./embedded";
import { removeLocal } from "./lib/safestore";
import { listWallets } from "./wallets";
import { knownWalletTokens } from "./walletstate";

/// IndexedDB databases that hold wallet or chat data: the chat history (lib/chatstore.ts) and
/// the in-browser engine's scan (webengine/store.ts).
export const WALLET_DATABASES = ["zkas-chat", "zkas-web-engine"];
/// Local-storage keys outside the per-wallet sweep: the chat identity, nickname, rooms and read
/// marks all start with this.
const CHAT_PREFIX = "zkas_chat_";

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve();
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      // Another tab holds it open: the delete completes once that tab lets go.
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/// Everything "Erase this device" must clear beyond the local-storage sweep in AppLockScreen:
/// the desktop and phone engines' wallet files, the chat keys and both browser databases.
export async function eraseWalletFiles(): Promise<void> {
  const tokens = new Set<string>();
  try {
    for (const w of listWallets()) tokens.add(w.token);
    for (const t of knownWalletTokens()) tokens.add(t);
  } catch {
    /* an unreadable list: nothing more to name */
  }
  if (isDesktop()) {
    for (const t of tokens) await forgetWallet(t).catch(() => undefined);
  }
  await wipeEmbedded().catch(() => undefined);
  try {
    const chat: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CHAT_PREFIX)) chat.push(k);
    }
    chat.forEach((k) => removeLocal(k));
  } catch {
    /* storage unavailable */
  }
  await Promise.all(WALLET_DATABASES.map(deleteDatabase));
}
