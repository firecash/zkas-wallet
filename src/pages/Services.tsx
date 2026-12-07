import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  BUNDLED_DIRECTORY,
  readCachedDirectory,
  refreshServicesDirectory,
  type IconShape,
  type ServiceCard,
  type ServicesDocument,
} from "../services-directory";
import i18n from "../i18n";
import { WALLET_DOWNLOAD, withLang } from "../lib/sitelinks";

// Logos ship inside the bundle: the wallet's CSP allows only its own images, and a logo
// fetched from another host would tell it who opened the tab.
const LOGOS = import.meta.glob("../assets/services/*.webp", { eager: true, import: "default" }) as Record<string, string>;
const logoUrl = (name?: string) => (name ? LOGOS[`../assets/services/${name}`] : undefined);

/// Cards that make no sense inside the wallet itself: "get the wallet" while holding it.
const HIDDEN_IN_WALLET = new Set(["zkas-wallet"]);

/// The directory opens here, as services.zkas.info does.
const DEFAULT_CATEGORY = "get";

/// The translated string for a piece of the site's copy, or the site's own English when the
/// site has reworded it since this build (a stale translation would say something the site
/// no longer says).
function siteText(key: string, english: string): string {
  const full = `servicesSite.${key}`;
  return i18n.exists(full) && i18n.getFixedT("en")(full) === english ? i18n.t(full) : english;
}

function Shapes({ shapes, size = 20 }: { shapes: IconShape[]; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {shapes.map((s, i) => {
        const { tag, ...rest } = s;
        if (tag === "path") return <path key={i} {...rest} />;
        if (tag === "rect") return <rect key={i} {...rest} />;
        return <circle key={i} {...rest} />;
      })}
    </svg>
  );
}

/// Wallet download links go to the one page that lists every platform.
function href(link: string): string {
  return withLang(/zkas\.info\/downloads\/wallet\/?$/.test(link) ? WALLET_DOWNLOAD : link);
}

function Card({ card }: { card: ServiceCard }) {
  const logo = logoUrl(card.logo);
  const k = `card.${card.id}`;
  return (
    <article className={`service-card${card.wide ? " wide" : ""}`}>
      <div className="service-head">
        <span className="service-icon" aria-hidden="true">
          {logo ? <img src={logo} alt="" width={26} height={26} /> : card.icon ? <Shapes shapes={card.icon} /> : null}
        </span>
        <span className="service-name">
          <h2>{siteText(`${k}.title`, card.title)}</h2>
          {card.badge && <span className={`service-badge ${card.badgeTone ?? "mint"}`}>{siteText(`${k}.badge`, card.badge)}</span>}
        </span>
      </div>
      <p>{siteText(`${k}.text`, card.text)}</p>
      {card.rows && (
        <div className="service-rows">
          {card.rows.map((row) => {
            const rl = logoUrl(row.logo);
            const rowKey = `row.${row.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
            // Row names are services' own names, except a plain description standing in for one
            // ("Earnings calculator"), which has a `rowName.` translation.
            const nameKey = `rowName.${rowKey.slice(4)}`;
            return (
              <a key={row.href + row.name} className="service-row" href={href(row.href)} target="_blank" rel="noreferrer">
                {rl ? <img src={rl} alt="" width={30} height={30} /> : <span className="service-row-dot" aria-hidden="true" />}
                <span><b>{siteText(nameKey, row.name)}</b>{row.sub && <small>{siteText(rowKey, row.sub)}</small>}</span>
                <ArrowUpRight className="service-row-go" size={16} aria-hidden="true" />
              </a>
            );
          })}
        </div>
      )}
      {card.links.length > 0 && (
        <div className="service-links">
          {card.links.map((link, i) => (
            <a key={link.href + i} className={`btn${link.primary ? " primary" : ""}`} href={href(link.href)} target="_blank" rel="noreferrer">
              {siteText(`${k}.link${i}`, link.label)} <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          ))}
        </div>
      )}
    </article>
  );
}

export function Services() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [directory, setDirectory] = useState<ServicesDocument>(() => readCachedDirectory() ?? BUNDLED_DIRECTORY);
  useEffect(() => {
    let active = true;
    refreshServicesDirectory()
      .then((doc) => { if (active) setDirectory(doc); })
      .catch(() => { /* keep the cached or bundled directory */ });
    return () => { active = false; };
  }, []);
  const categories = useMemo(
    () => directory.categories.map((c) => ({ ...c, cards: c.cards.filter((card) => !HIDDEN_IN_WALLET.has(card.id)) })).filter((c) => c.cards.length > 0),
    [directory],
  );
  const asked = params.get("filter");
  const current = categories.find((c) => c.id === asked) ?? categories.find((c) => c.id === DEFAULT_CATEGORY) ?? categories[0];
  const choose = (id: string) => setParams(id === DEFAULT_CATEGORY ? {} : { filter: id }, { replace: true });
  return (
    <main className="control-page services-page">
      <div className="control-heading">
        <div>
          <h1>{t("services.title")}</h1>
          <p>{siteText("intro", directory.intro)}</p>
        </div>
      </div>
      <div className="services-tabs" role="tablist" aria-label={t("services.filterAria")}>
        {categories.map((c) => (
          <button key={c.id} role="tab" aria-selected={c.id === current?.id} className={c.id === current?.id ? "active" : ""} onClick={() => choose(c.id)}>
            <Shapes shapes={c.icon} size={17} />
            <span>{siteText(`cat.${c.id}.label`, c.label)}</span>
            <b>{c.cards.length}</b>
          </button>
        ))}
      </div>
      {current && (
        <section role="tabpanel" aria-label={siteText(`cat.${current.id}.label`, current.label)}>
          {current.lead && <p className="services-lead">{siteText(`cat.${current.id}.lead`, current.lead)}</p>}
          <div className="services-grid">
            {current.cards.map((card) => <Card key={card.id} card={card} />)}
          </div>
        </section>
      )}
      {directory.listing && (
        <p className="services-listing">
          {siteText("listPrompt", directory.listing.prompt)}{" "}
          <a href={directory.listing.href} target="_blank" rel="noreferrer">{siteText("listLabel", directory.listing.label)} <ArrowUpRight size={14} aria-hidden="true" style={{ verticalAlign: "-2px" }} /></a>
        </p>
      )}
    </main>
  );
}
