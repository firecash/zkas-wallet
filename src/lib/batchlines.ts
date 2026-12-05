// Batch send (Wallet tools): after a line fails, the lines already paid leave the form, so a
// second try cannot pay them again.

/** The 1-based text lines of `rows` (as `parsed` numbers them). */
export function paidLines(rows: { line: number }[]): Set<number> {
  return new Set(rows.map((r) => r.line));
}

/** `text` without the 1-based lines in `drop`, every other line kept as typed. */
export function withoutLines(text: string, drop: Set<number>): string {
  return text
    .split(/\r?\n/)
    .filter((_, index) => !drop.has(index + 1))
    .join("\n");
}
