// An address shown in full, for checking by eye.
//
// Groups of six characters, spaced with a margin (not a character, so a copy gives the exact
// address), wrapping only between groups. The first group, with its prefix, and the last group
// are in full ink; the middle is muted. Those are the two ends a person compares. Always
// left to right, also in a right-to-left language.

const GROUP = 6;

export function addressGroups(address: string): string[] {
  const a = address.trim();
  const colon = a.indexOf(":");
  const prefix = colon === -1 ? "" : a.slice(0, colon + 1);
  const body = colon === -1 ? a : a.slice(colon + 1);
  const groups: string[] = [];
  for (let i = 0; i < body.length; i += GROUP) groups.push(body.slice(i, i + GROUP));
  // A short tail joins the group before it: one or two stray characters are easy to miss.
  if (groups.length > 1 && groups[groups.length - 1].length < 3) {
    const tail = groups.pop()!;
    groups[groups.length - 1] += tail;
  }
  if (groups.length === 0) return prefix ? [prefix] : [];
  groups[0] = prefix + groups[0];
  return groups;
}

export function AddressText({ address, className = "", id }: { address: string; className?: string; id?: string }) {
  const groups = addressGroups(address);
  return (
    <span className={"addr-groups" + (className ? " " + className : "")} dir="ltr" id={id} translate="no">
      {groups.map((g, i) => (
        <span key={i} className={i === 0 || i === groups.length - 1 ? "ag em" : "ag"}>
          {g}
        </span>
      ))}
    </span>
  );
}
