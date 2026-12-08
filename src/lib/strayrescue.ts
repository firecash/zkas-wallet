import { secretOwnsAddress, isSecretShaped } from "./deviceseed";
import { sealedStraysOf, renameSealedEntry, unlockedSeedOf, hasSealedSeed } from "../applock";
import { freeStrayName } from "./strayname";
import { listWallets } from "../wallets";

/// Run by "Remove wallet" BEFORE it deletes anything: keeps the keys parked under the removed
/// wallet that are not provably its own.
///
/// Remove wallet deletes every key parked under the wallet's token (`stray_<token>_*`, plain and
/// sealed), on the old reasoning that a key shelved FROM a wallet is that wallet's. Since keys
/// are parked instead of overwritten (persistSeedFor, sealNewSeed, the key-slot heal), a key
/// parked under a wallet can be ANOTHER wallet's: the one "Add account" wrote into the wrong slot,
/// or a lost key nothing on the device can name any more. Removing the wallet then destroyed it.
///
/// The wallet's own slot is checked the same way. A key is left to be deleted only when it
/// derives the removed wallet's address, or when another wallet here holds that very key. Anything else is filed as `stray_kept_<ts>`, where
/// the orphan scan and the key-slot heal still find it. One that cannot be read now (sealed,
/// unopened) is kept as well: what cannot be checked is never destroyed. Returns how many it kept.
export async function keepUnprovenStrays(token: string, removedAddress: string): Promise<number> {
  const others = listWallets().filter((w) => w.token !== token);
  const heldElsewhere = (v: string) =>
    others.some((o) => {
      const plain = readPlain(`device_seed_${o.token}`);
      return (plain !== null && plain.trim() === v.trim()) || (unlockedSeedOf(o.token) ?? "").trim() === v.trim();
    });
  const mayGo = async (v: string): Promise<boolean> => {
    if (!isSecretShaped(v)) return true; // not a key at all
    if (heldElsewhere(v)) return true;
    return !!removedAddress && (await secretOwnsAddress(v, removedAddress)) === true;
  };
  let kept = 0;
  // Plain copies: the wallet's own slot (in the Add-account bug state it holds another wallet's
  // key) and everything parked under it.
  const prefix = `device_seed_stray_${token}_`;
  const plainKeys: string[] = [`device_seed_${token}`];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) plainKeys.push(k);
    }
  } catch {
    /* nothing enumerable */
  }
  for (const k of plainKeys) {
    const v = readPlain(k);
    if (v === null || (await mayGo(v))) continue;
    try {
      const name = freeStrayName("kept", (n) => readPlain(`device_seed_${n}`) !== null);
      // The new copy first: a failure between the two leaves the key twice, never nowhere.
      localStorage.setItem(`device_seed_${name}`, v);
      localStorage.removeItem(k);
      kept++;
    } catch {
      /* storage refused: the key stays where it is */
    }
  }
  // Sealed copies, the slot's own entry included.
  const sealed = hasSealedSeed(token) ? [{ name: token, value: unlockedSeedOf(token) }, ...sealedStraysOf(token)] : sealedStraysOf(token);
  for (const { name, value } of sealed) {
    if (value !== null && (await mayGo(value))) continue;
    const to = freeStrayName("kept", (n) => hasSealedSeed(n));
    if (renameSealedEntry(name, to)) kept++;
  }
  return kept;
}

function readPlain(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
