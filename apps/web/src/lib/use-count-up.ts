import { useEffect, useState } from "react";

import { motionAllowed } from "./motion";

const DURATION_MS = 700;
/** Die Kacheln im Abschluss steigen erst auf, dann zählt man sichtbar hoch. */
const DELAY_MS = 150;

/** Zählt einmal beim Anzeigen von `from` bis `target` hoch. Ohne Animation direkt `target`. */
export function useCountUp(target: number, from: number, enabled: boolean) {
  const [counting, setCounting] = useState(() => enabled && target > from && motionAllowed());
  const [value, setValue] = useState(from);

  useEffect(() => {
    if (!counting) return;
    let frame = 0;
    const start = performance.now() + DELAY_MS;
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / DURATION_MS));
      setValue(Math.round(from + (target - from) * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(step);
      else setCounting(false);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [counting, from, target]);

  return counting ? value : target;
}
