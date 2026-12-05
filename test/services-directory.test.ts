import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUNDLED_DIRECTORY,
  parseServicesDocument,
  readCachedDirectory,
  refreshServicesDirectory,
  SERVICES_DIRECTORY_URL,
} from "../src/services-directory";

const card = { id: "merchant-one", title: "Merchant One", text: "Accepts ZKAS online.", links: [{ label: "Visit", href: "https://merchant.example/pay", primary: true }] };
const validDocument = {
  schema_version: 2,
  source: "https://services.zkas.info/",
  intro: "Services.",
  categories: [{ id: "use", label: "Use", lead: "Spend ZKAS.", icon: [{ tag: "path", d: "M5 7h14" }], cards: [card] }],
};
const withCard = (c: Record<string, unknown>) => ({ ...validDocument, categories: [{ ...validDocument.categories[0], cards: [c] }] });

describe("services directory", () => {
  beforeEach(() => localStorage.clear());

  it("ships the site's directory: five categories, nineteen cards", () => {
    expect(BUNDLED_DIRECTORY.categories.map((c) => c.id)).toEqual(["get", "store", "use", "websites", "build"]);
    expect(BUNDLED_DIRECTORY.categories.reduce((n, c) => n + c.cards.length, 0)).toBe(19);
    expect(BUNDLED_DIRECTORY.listing?.label).toBe("Get listed");
  });

  it("accepts a valid v2 document", () => {
    expect(parseServicesDocument(validDocument)?.categories[0].cards[0]).toMatchObject({ id: "merchant-one", links: [{ primary: true }] });
  });

  it("rejects the old flat list, unsafe links, markup in icons and duplicate ids", () => {
    expect(parseServicesDocument({ ...validDocument, schema_version: 1 })).toBeNull();
    expect(parseServicesDocument(withCard({ ...card, links: [{ label: "x", href: "http://merchant.example" }] }))).toBeNull();
    expect(parseServicesDocument(withCard({ ...card, links: [{ label: "x", href: "javascript:alert(1)" }] }))).toBeNull();
    expect(parseServicesDocument(withCard({ ...card, icon: [{ tag: "path", d: "url(https://x)" }] }))).toBeNull();
    expect(parseServicesDocument(withCard({ ...card, icon: [{ tag: "image", href: "https://x" }] }))).toBeNull();
    expect(parseServicesDocument(withCard({ ...card, logo: "../../evil.svg" }))).toBeNull();
    expect(parseServicesDocument({ ...validDocument, categories: [{ ...validDocument.categories[0], cards: [card, card] }] })).toBeNull();
  });

  it("downloads, validates and keeps the last valid directory", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(validDocument), { status: 200 })) as unknown as typeof fetch;
    const doc = await refreshServicesDirectory(fetcher, localStorage);
    expect(fetcher).toHaveBeenCalledWith(SERVICES_DIRECTORY_URL, expect.objectContaining({ cache: "no-cache", credentials: "omit" }));
    expect(doc.categories[0].cards[0].id).toBe("merchant-one");
    expect(readCachedDirectory(localStorage)?.categories[0].cards[0].id).toBe("merchant-one");
  });

  it("does not replace the cache when an update is malformed", async () => {
    localStorage.setItem("zkas_services_directory_v2", JSON.stringify(validDocument));
    const fetcher = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    await expect(refreshServicesDirectory(fetcher, localStorage)).rejects.toThrow("failed validation");
    expect(readCachedDirectory(localStorage)?.categories[0].cards[0].id).toBe("merchant-one");
  });
});
