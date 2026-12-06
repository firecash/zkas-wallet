import { useEffect, useRef, useState } from "react";

/// The skeleton rule: shapes appear only for a load that lasts over 120 ms, and never stay
/// more than 300 ms after the data is in hand.
///
/// `loading` is the caller's own "still waiting" flag. Returns true while shapes should be on
/// screen. A load that finishes inside 120 ms shows nothing at all (no flash); once shapes are
/// up they go in the same frame the data arrives, which is well inside the 300 ms bound.
export const SKELETON_DELAY_MS = 120;

export function useSkeleton(loading: boolean): boolean {
  const [show, setShow] = useState(false);
  const timer = useRef(0);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (!loading) {
      setShow(false);
      return;
    }
    timer.current = window.setTimeout(() => setShow(true), SKELETON_DELAY_MS);
    return () => window.clearTimeout(timer.current);
  }, [loading]);
  return loading && show;
}
