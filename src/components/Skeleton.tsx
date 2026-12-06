import { useSkeleton } from "../lib/skeleton";

/// Row shapes at the final size of the rows that are loading. Nothing renders for a load under
/// 120 ms, and the shapes go in the frame the data arrives (lib/skeleton.ts).
export function SkeletonRows({ loading = true, rows = 3, height = 56, label }: { loading?: boolean; rows?: number; height?: number; label?: string }) {
  const show = useSkeleton(loading);
  if (!show) return null;
  return (
    <div className="skel-rows" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skel" style={{ height }} />
      ))}
    </div>
  );
}
