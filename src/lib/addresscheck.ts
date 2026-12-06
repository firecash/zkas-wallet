// The address checksum, checked on this device at the field.
//
// `looksLikeAddress` (lib/utils) is a pattern: right prefix, right alphabet, right length. An
// address with one character changed passes it. The signer module parses the address in full,
// checksum included, so a typo stops at the field and never reaches Review.
//
// The signer loads in the background (a lazily fetched wasm chunk), so the answer has three
// values: true, false, and null while the module is not ready. A screen treats null as "not
// refused yet" and asks again before it lets a payment through (`checkAddress`).
import { useEffect, useState } from "react";
import { ensureSigner } from "../signer";
import { Address } from "../signer/firecash_signer.js";

let ready = false;

function validate(a: string): boolean | null {
  try {
    return Address.validate(a.trim()) === true;
  } catch {
    // The module is not initialised (or refused to run): no answer.
    return null;
  }
}

/** The checksum of a well-formed address: true, false, or null when it cannot be checked yet. */
export function addressChecksum(a: string): boolean | null {
  if (!ready) return null;
  return validate(a);
}

/** Load the signer if needed, then check. Null only when the signer cannot run at all. */
export async function checkAddress(a: string): Promise<boolean | null> {
  try {
    await ensureSigner();
  } catch {
    return null;
  }
  const r = validate(a);
  if (r !== null) ready = true;
  return r;
}

/** The checksum of `address` for a field: re-renders once the signer has loaded. */
export function useAddressChecksum(address: string, shaped: boolean): boolean | null {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!shaped || ready) return;
    let live = true;
    void checkAddress(address).then(() => {
      if (live) bump((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [address, shaped]);
  return shaped ? addressChecksum(address) : null;
}

/** Test hook. */
export function _resetAddressCheckForTests(): void {
  ready = false;
}
