import { useLayoutEffect, useRef, type ReactNode } from "react";

import { animate } from "@/lib/motion";

interface SlidePanelProps {
  /** Position des Inhalts, z. B. Index des Tabs oder die ISO-Woche. Größer heißt weiter rechts. */
  order: number | string;
  className?: string;
  children: ReactNode;
}

/** Schiebt neuen Inhalt kurz aus der Richtung herein, in die gewechselt wurde. */
export function SlidePanel({ order, className, children }: SlidePanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(order);

  useLayoutEffect(() => {
    if (previous.current === order) return;
    const offset = order > previous.current ? 16 : -16;
    previous.current = order;
    animate(ref.current, [
      { opacity: 0, transform: `translateX(${offset}px)` },
      { opacity: 1, transform: "none" },
    ]);
  }, [order]);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
