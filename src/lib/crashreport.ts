/// What a crash screen shows under "Technical details" and copies for support: the exact error and
/// where it came from (stack: file, line, column; the component it fired in), the app version and the
/// platform. The owner got only "SyntaxError: Invalid regular expression: invalid group specifier
/// name" (9 Dec), which said what but not where, on which build or which browser engine.
/// Never wallet data: no keys, addresses or balances are in any of these.
export function crashReport(err: Error, componentStack: string | null, version: string): string {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return [
    `ZKas Wallet ${version}`,
    `Time: ${new Date().toISOString()}`,
    `Platform: ${nav?.userAgent ?? "unknown"}`,
    `Page: ${typeof location !== "undefined" ? location.origin + location.pathname : ""}`,
    `Error: ${err?.name ?? "Error"}: ${err?.message ?? String(err)}`,
    "",
    "Stack:",
    err?.stack ?? "(none)",
    ...(componentStack ? ["", "Component:", componentStack.trim()] : []),
  ].join("\n");
}
