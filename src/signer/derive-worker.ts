// Address derivation off the main thread (see `offMain` in ./index.ts).
//
// One derivation is ~40 ms of signer code on a fast phone and ~160 ms on a mid one, and Review
// needed one (twenty when the stored phrase did not own the address: 3.3 s frozen, A3 6 Dec).
// Here it runs beside the page. Only public results leave: an address, or the signer's error.
import { initSync, account_address, address_from_seed } from "./firecash_signer.js";

type Msg =
  | { id: number; type: "init"; b64: string }
  | { id: number; type: "account_address"; mnemonic: string; network: string; account: number }
  | { id: number; type: "address_from_seed"; seed: string; network: string };

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      const bin = atob(m.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      initSync({ module: bytes });
      post({ id: m.id, value: "ready" });
    } else if (m.type === "account_address") {
      post({ id: m.id, value: account_address(m.mnemonic, m.network, m.account) });
    } else {
      post({ id: m.id, value: address_from_seed(m.seed, m.network) });
    }
  } catch (err) {
    // The signer throws bare strings; pass the text on as it is.
    post({ id: m.id, error: typeof err === "string" ? err : err instanceof Error ? err.message : String(err) });
  }
};
