/** Dauer und Kurve der Übergänge, passend zu den `--animate-…`-Tokens in `styles/index.css`. */
const DURATION_MS = 220;
const EASE_OUT = "cubic-bezier(0.2, 0.9, 0.3, 1)";

/** Animationen per Skript nur, wenn der Browser sie kann und nicht „Bewegung reduzieren“ gilt. */
export function motionAllowed() {
  return (
    "animate" in Element.prototype && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Einmaliger Übergang. Danach bleibt kein Stil am Element zurück. */
export function animate(
  element: Element | null | undefined,
  keyframes: Keyframe[],
  options?: KeyframeAnimationOptions,
) {
  if (!element || !motionAllowed()) return;
  element.animate(keyframes, { duration: DURATION_MS, easing: EASE_OUT, ...options });
}
