import { useLayoutEffect, useRef } from "react";

import { animate } from "./motion";

/**
 * Lässt die Markierung eines Umschalters von der alten zur neuen Auswahl gleiten. Der Ref gehört
 * an ein Element, das nur in der aktiven Option steht und sie ausfüllt (`absolute inset-0 -z-10`,
 * die Leiste drumherum braucht `isolate`).
 */
export function useSlidingMarker<T extends HTMLElement>(active: string) {
  const markerRef = useRef<T>(null);
  const previousOption = useRef<Element | null>(null);

  useLayoutEffect(() => {
    const marker = markerRef.current;
    const option = marker?.parentElement ?? null;
    const from = previousOption.current;
    previousOption.current = option;
    if (!marker || !option || !from || from === option) return;
    const start = from.getBoundingClientRect();
    const end = option.getBoundingClientRect();
    animate(marker, [
      {
        transform: `translate(${start.left - end.left}px, ${start.top - end.top}px)`,
        width: `${start.width}px`,
      },
      { transform: "none", width: `${end.width}px` },
    ]);
  }, [active]);

  return markerRef;
}
