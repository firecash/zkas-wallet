import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, Copy, EyeOff, Eye, Search, Share2, Star } from "lucide-react";
import { Sheet } from "./components/Sheet";
import { AddressText } from "./components/AddressText";
import { copyText } from "./lib/utils";
import { formatAmount } from "./i18n";
import { bindUntied, issuedAddresses, markUsed, paymentsByAddress, setHidden, setLabel, type IssuedAddress, type RowLike } from "./lib/receiveaddrs";

type Filter = "all" | "paid" | "shared" | "hidden";

/// "Your addresses": every address Receive handed out, the main one pinned on top, with what each
/// was paid. An address cannot be turned off, so there is no delete: hiding only takes it out of
/// this list, and it still receives (owner, 9 Dec).
export function ReceiveAddresses({
  token,
  main,
  rows,
  qrOf,
  onClose,
}: {
  token: string;
  main: string;
  rows: RowLike[];
  qrOf: (address: string) => string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [rev, setRev] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const list = useMemo(() => issuedAddresses(token, main), [token, main, rev]);
  // Entries an early test build listed without their main address show once the key derives them.
  useEffect(() => {
    let live = true;
    void bindUntied(token, main)
      .then((n) => { if (live && n) setRev((r) => r + 1); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [token, main]);
  const paid = useMemo(() => paymentsByAddress(rows), [rows]);
  const day = (ms: number) => {
    try {
      return new Date(ms).toLocaleDateString(i18n.language, { day: "numeric", month: "short", year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
    } catch {
      return new Date(ms).toDateString();
    }
  };
  const q = query.trim().toLowerCase();
  const matches = (e: IssuedAddress) => !q || (e.label ?? "").toLowerCase().includes(q) || e.a.toLowerCase().includes(q);
  const shown = list.filter((e) => {
    if (!matches(e)) return false;
    if (filter === "hidden") return !!e.hidden;
    if (e.hidden) return false;
    if (filter === "paid") return paid.has(e.a);
    if (filter === "shared") return !!(e.copied || e.shared);
    return true;
  });
  const hiddenCount = list.filter((e) => e.hidden).length;
  const anyFound = list.some((e) => e.found);
  const change = () => setRev((n) => n + 1);

  const status = (a: string, e?: IssuedAddress) => {
    const p = paid.get(a);
    if (p) return t("receiveAddrs.paid", { count: p.count, amount: formatAmount(p.sompi / 1e8) });
    if (e?.shared) return t("receiveAddrs.sharedOn", { date: day(e.shared) });
    if (e?.copied) return t("receiveAddrs.copiedOn", { date: day(e.copied) });
    return t("receiveAddrs.notPaid");
  };

  const detail = (a: string, e?: IssuedAddress) => (
    <div className="rcv-addr-detail">
      <img className="rcv-addr-qr" src={qrOf(a)} alt={t("receive.qrAlt")} />
      <AddressText address={a} />
      <div className="receive-actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            void copyText(a).then((ok) => {
              // Only a copy that happened counts as handing the address out.
              if (ok && e) {
                markUsed(token, e.i, "copied");
                change();
              }
            });
          }}
        >
          <Copy size={16} aria-hidden="true" /> {t("receive.copyAddress")}
        </button>
        {typeof navigator !== "undefined" && typeof navigator.share === "function" && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              void navigator.share({ text: a }).catch(() => {});
              if (e) {
                markUsed(token, e.i, "shared");
                change();
              }
            }}
          >
            <Share2 size={16} aria-hidden="true" /> {t("receive.share")}
          </button>
        )}
      </div>
      {e && (
        <>
          <label className="rcv-label">
            <span className="muted small">{t("receiveAddrs.labelTitle")}</span>
            <input
              type="text"
              maxLength={60}
              defaultValue={e.label ?? ""}
              placeholder={t("receive.labelPlaceholder")}
              // Kept as it is typed (closing the sheet unmounts the field without a blur); the
              // row's title follows on blur.
              onChange={(ev) => setLabel(token, e.i, ev.target.value)}
              onBlur={change}
              onKeyDown={(ev) => {
                if (ev.key === "Enter") (ev.target as HTMLInputElement).blur();
              }}
            />
          </label>
          <button
            type="button"
            className="linkbtn"
            onClick={() => {
              setHidden(token, e.i, !e.hidden);
              setOpen(null);
              change();
            }}
          >
            {e.hidden ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />} {e.hidden ? t("receiveAddrs.unhide") : t("receiveAddrs.hide")}
          </button>
          {!e.hidden && <p className="muted small">{t("receiveAddrs.hideNote")}</p>}
        </>
      )}
    </div>
  );

  const row = (key: string, a: string, title: string, sub: string, e?: IssuedAddress, pinned = false) => (
    <li key={key} className={"rcv-addr" + (open === key ? " open" : "")}>
      <button type="button" className="rcv-addr-head" aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>
        {pinned && <Star size={15} aria-hidden="true" className="rcv-addr-star" />}
        <span className="rcv-addr-text">
          <b>{title}</b>
          <span className="mono small rcv-addr-short">{a.slice(0, a.indexOf(":") + 8)}…{a.slice(-6)}</span>
          <span className="muted small">{sub}</span>
        </span>
      </button>
      {open === key && detail(a, e)}
    </li>
  );

  return (
    <Sheet onClose={onClose} label={t("receiveAddrs.title")} size="full" className="rcv-addrs-sheet">
      <div className="rcv-addrs">
        <button type="button" className="linkbtn sheet-edit" onClick={onClose}>
          <ChevronLeft className="dir-icon" size={18} aria-hidden="true" />
          {t("receive.title")}
        </button>
        <h2>{t("receiveAddrs.title")}</h2>
        <label className="rcv-addrs-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("receiveAddrs.search")} aria-label={t("receiveAddrs.search")} />
        </label>
        <div className="segmented rcv-addrs-filter" role="tablist">
          {(["all", "paid", "shared"] as const).map((f) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {t(`receiveAddrs.filter_${f}`)}
            </button>
          ))}
          {hiddenCount > 0 && (
            <button type="button" role="tab" aria-selected={filter === "hidden"} className={filter === "hidden" ? "on" : ""} onClick={() => setFilter("hidden")}>
              {t("receiveAddrs.filter_hidden", { count: hiddenCount })}
            </button>
          )}
        </div>
        <ul className="rcv-addr-list">
          {filter !== "hidden" && !q && row("main", main, t("receiveAddrs.main"), t("receiveAddrs.mainNote") + " · " + status(main), undefined, true)}
          {shown.map((e) => row(e.i, e.a, e.label || t("receiveAddrs.unnamed", { date: day(e.t) }), status(e.a, e), e))}
        </ul>
        {list.length === 0 && <p className="muted small">{t("receiveAddrs.empty")}</p>}
        {list.length > 0 && shown.length === 0 && <p className="muted small">{t("receiveAddrs.noneHere")}</p>}
        <p className="muted small rcv-addrs-note">{anyFound ? t("receiveAddrs.restoredNote") : t("receiveAddrs.allWork")}</p>
      </div>
    </Sheet>
  );
}
