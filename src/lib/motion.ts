// One answer to "may this move?", shared by every JS-driven effect (count-up, the decrypt
// line, the payment moment, sheet exits). False when the system asks for reduced motion, and
// on devices the app runs in reduced-effects mode (set at boot in main.tsx).
export function motionAllowed(): boolean {
  try {
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    if (typeof document !== "undefined" && document.body.classList.contains("reduced-effects")) return false;
  } catch {
    return false;
  }
  return true;
}
