import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Owner's phone, 9 Dec: the balance glow was a tinted panel with a hard left edge exactly on the
// text column (brightest at that edge, only its top masked), so "84.85" sat flush on it and read
// as spilling out of its card, and the status dot's halo poked past it. jsdom cannot measure
// layout, so this pins the rule's shape; the change was checked in headless Chrome at 320/411 px,
// left-to-right and right-to-left.
const css = readFileSync("src/styles.css", "utf8");
const rule = (sel: string) => {
  const i = css.indexOf(sel + " {");
  expect(i, sel).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf("}", i));
};

describe("the balance glow has no edge on the text column", () => {
  it("runs into the side gutters and is masked on the sides as well as top and bottom", () => {
    const r = rule(".wallet-wrap .card.balance::before");
    expect(r).toMatch(/inset-inline:\s*-16px/);
    expect(r).toMatch(/mask-image:[^;]*to bottom[^;]*to right/);
    expect(r).toMatch(/mask-composite:\s*intersect/);
    expect(r).toMatch(/-webkit-mask-composite:\s*source-in/);
    // Brightest at the figure's corner (16px into the layer), not on the layer's edge.
    expect(r).toMatch(/radial-gradient\(100% 100% at 16px 48px/);
  });

  it("the status dot's halo stays inside the text column", () => {
    expect(rule(".status-line .status-dot")).toMatch(/margin-inline-start:\s*3px/);
  });
});
