/** A name to park a key under, `stray_<token>_<ms>`, that `taken` says is free.
 *
 *  The timestamp alone was the name: two keys parked from one slot in the same millisecond (a
 *  slot stored three times in a row) got the same name and the second park overwrote the first,
 *  which is the one thing parking exists to prevent. Used for the plain slots (deviceseed.ts) and
 *  for the lock record (applock.ts); kept apart from both so neither depends on the other for it. */
export function freeStrayName(token: string, taken: (name: string) => boolean): string {
  const base = `stray_${token}_${Date.now()}`;
  if (!taken(base)) return base;
  for (let i = 1; ; i++) if (!taken(`${base}_${i}`)) return `${base}_${i}`;
}
