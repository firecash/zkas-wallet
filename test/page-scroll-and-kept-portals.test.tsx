import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { Activity, act, useState } from "react";
import { render, cleanup } from "@testing-library/react";
import { screenPortal } from "../src/lib/screenPortal";

// rc33 on a phone: no screen could be scrolled. `html, body { overflow-x: hidden }` made <body>
// a scroll container of its own (one hidden axis turns the other into auto) that never overflows,
// and `html, body { overscroll-behavior-y: contain }` then stopped every touch and wheel scroll at
// that body before it reached the page. The harness check is mfix-tools/touchprobe.js (real
// touch through CDP); this pins the two rules so the pair cannot come back.
describe("the page scrolls", () => {
  const css = readFileSync("src/styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const onBody = (r: { sel: string }) => r.sel.split(",").some((s) => s.trim() === "body");

  it("puts overscroll containment on the root element only, never on <body>", () => {
    const bad = rules.filter((r) => onBody(r) && /overscroll-behavior/.test(r.body));
    expect(bad.map((r) => r.sel)).toEqual([]);
    expect(rules.some((r) => r.sel === "html" && /overscroll-behavior-y:\s*contain/.test(r.body))).toBe(true);
  });

  it("clips <body> sideways instead of making it a scroll container", () => {
    const last = rules.filter((r) => onBody(r) && /overflow-x:/.test(r.body)).pop();
    expect(last?.body).toMatch(/overflow-x:\s*clip/);
  });
});

// rc33: "View on explorer" from a payment's details left the sheet over Explore, taking every
// tap. Kept screens hide in a React <Activity>, which does not hide what they portal to <body>.
describe("a kept screen's overlays leave with it", () => {
  afterEach(cleanup);

  it("switches a portalled overlay off while its screen is hidden and back on when shown", async () => {
    let show: (v: boolean) => void = () => {};
    function Host() {
      const [visible, setVisible] = useState(true);
      show = setVisible;
      return (
        <Activity mode={visible ? "visible" : "hidden"}>
          {screenPortal(<div className="probe-sheet">sheet</div>, document.body)}
        </Activity>
      );
    }
    render(<Host />);
    const gate = () => document.querySelector(".probe-sheet")?.parentElement as HTMLElement;
    expect(gate().dataset.sp).toBe("on");
    await act(async () => show(false));
    expect(gate().dataset.sp).toBe("off");
    await act(async () => show(true));
    expect(gate().dataset.sp).toBe("on");
  });

  it("hides a gate that is off and lets a backup sheet hide the wallet only while on", () => {
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toMatch(/\.screen-portal\[data-sp="off"\]\s*\{\s*display:\s*none;\s*\}/);
    expect(css).toMatch(/body:has\(> \.screen-portal\[data-sp="on"\] > \.action-sheet-wrap\.backup-sheet\) > #root/);
  });
});
