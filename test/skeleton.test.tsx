import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { SkeletonRows } from "../src/components/Skeleton";

// The skeleton rule: no shapes for a load under 120 ms; once the data is in hand the shapes
// are gone in the same render (well inside the 300 ms bound).
describe("skeleton rule", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("shows nothing for a load that ends inside 120 ms", () => {
    const { rerender } = render(<SkeletonRows loading rows={5} />);
    expect(document.querySelector(".skel")).toBeNull();
    act(() => void vi.advanceTimersByTime(119));
    expect(document.querySelector(".skel")).toBeNull();
    rerender(<SkeletonRows loading={false} rows={5} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(document.querySelector(".skel")).toBeNull();
  });

  it("shows the shapes after 120 ms, and drops them the moment the data arrives", () => {
    const { rerender } = render(<SkeletonRows loading rows={5} />);
    act(() => void vi.advanceTimersByTime(121));
    expect(document.querySelectorAll(".skel").length).toBe(5);
    rerender(<SkeletonRows loading={false} rows={5} />);
    expect(document.querySelector(".skel")).toBeNull();
  });
});
