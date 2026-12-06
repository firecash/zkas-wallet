import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { routeMotion, withRouteTransition } from "./viewtransition";

/// `useNavigate` with the route motion: into a detail page pushes, back out pops, a sibling
/// page cross-fades (lib/viewtransition.ts). Instant where View Transitions are missing.
export function useRouteNavigate(): (path: string) => void {
  const navigate = useNavigate();
  return useCallback(
    (path: string) => {
      const here = window.location.hash.replace(/^#/, "").split("?")[0] || "/";
      const to = path.split("?")[0];
      if (to === here) navigate(path);
      else withRouteTransition(routeMotion(here, to), () => navigate(path));
    },
    [navigate],
  );
}
