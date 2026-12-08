import { api, chainTx } from "../api";
import { applyChainStatus, loadTxs, type LocalTx } from "../localtx";

/// "Confirming on the network…" turns to "Confirmed" the moment the chain has the payment.
///
/// The status poll asks about a fresh payment once a second at best, through the public chain API,
/// which indexes a block ~2 s after it is made; on a phone's slow link each lookup is one more round
/// trip. The owner timed 7 s of "confirming" for a payment that sat in a block within ~1 s (9 Dec).
/// Right after a send this asks every 500 ms for up to 45 s, two places at once, and takes the
/// first answer: the chain API (any wallet), and the wallet service's own record of the request
/// (`landed`: walletd saw it accepted on the node directly, no index in between).
const EVERY_MS = 500;
const FOR_MS = 45_000;

type Sent = Pick<LocalTx, "txid" | "rid">;

export function watchConfirmations(sent: Sent[], onChange: (list: LocalTx[]) => void, now: () => number = Date.now): () => void {
  const waiting = new Map(sent.filter((s) => s.txid).map((s) => [s.txid, s] as const));
  if (!waiting.size) return () => undefined;
  const until = now() + FOR_MS;
  let stopped = false;
  let busy = false;
  const landed = async (s: Sent): Promise<number | null> => {
    if (!s.rid) return null;
    // Any failure (no service in browser mode, a refusal, a throw before the request) is "not yet".
    const r = await Promise.resolve().then(() => api.requestStatus(s.rid!)).catch(() => null);
    const row = r?.transactions?.find((x) => x.txid === s.txid);
    return row?.state === "landed" ? Math.max(1, row.depth ?? 1) : null;
  };
  const viaChain = async (s: Sent): Promise<number | null> => {
    const c = await Promise.resolve().then(() => chainTx(s.txid)).catch(() => null);
    return c?.confirmations != null && c.confirmations > 0 ? c.confirmations : null;
  };
  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      for (const s of [...waiting.values()]) {
        // First of the two to say so; neither saying so is "not yet".
        const answers = await Promise.all([viaChain(s), landed(s)]);
        const confs = answers.find((a) => a != null);
        if (confs != null) {
          waiting.delete(s.txid);
          onChange(applyChainStatus(s.txid, confs));
        }
      }
    } finally {
      busy = false;
    }
    if (!waiting.size || now() > until) stop();
  };
  const run = () => void tick().catch(() => undefined); // a lookup never surfaces as an error
  const id = setInterval(run, EVERY_MS);
  run();
  function stop() {
    stopped = true;
    clearInterval(id);
  }
  return stop;
}

/// For tests: what a confirmed row looks like after the watcher wrote it.
export function confirmedNow(txid: string): boolean {
  return (loadTxs().find((t) => t.txid === txid)?.confs ?? 0) > 0;
}
