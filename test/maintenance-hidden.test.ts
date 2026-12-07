// P0 (rc34 audit): a merge that finished while the wallet screen was hidden (Explore, Services
// or Vote shown; a hidden <Activity> runs the hook's cleanup) was not recorded, so the next
// tick ran a second merge at once: an extra fee and proof.
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const merge = vi.hoisted(() => ({ resolve: (_: { rounds: number }) => {} }));
const recorded = vi.hoisted(() => [] as string[]);
vi.mock("../src/noncustodial", () => ({
  consolidateNonCustodial: () => new Promise((r) => { merge.resolve = r as (v: { rounds: number }) => void; }),
}));
vi.mock("../src/maintenance", () => ({
  isMaintenanceEnabled: () => true,
  lastMaintenanceRun: () => null,
  recordMaintenanceRun: (token: string) => recorded.push(token),
  shouldRunMaintenance: () => ({ run: true }),
}));
vi.mock("../src/embedded", () => ({ embeddedChosen: () => false }));

import { useMaintenance } from "../src/useMaintenance";

describe("background merge and a hidden wallet screen", () => {
  it("records a merge that finishes after the screen was hidden", async () => {
    vi.useFakeTimers();
    try {
      const onMerged = vi.fn();
      const { unmount } = renderHook(() =>
        useMaintenance({
          status: { address: "zkas:x", spendable_sompi: "1" } as never,
          token: "tok",
          network: "mainnet",
          busy: false,
          getSeed: async () => "ab".repeat(32),
          onMerged,
        } as never),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      unmount(); // the user opened Explore while the merge was proving
      merge.resolve({ rounds: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(recorded).toEqual(["tok"]);
      expect(onMerged).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
