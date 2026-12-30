import { useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { useAnimationEnd } from "@/lib/use-animation-end";

interface CollapseProps {
  open: boolean;
  id?: string;
  /** Erst kurz stehen lassen, dann zuklappen (z. B. damit man den letzten Haken noch sieht). */
  linger?: boolean;
  children: ReactNode;
}

/**
 * Klappt Inhalt weich auf und zu. Zugeklappt ist er nicht im DOM. Beim ersten Anzeigen ohne
 * Animation, damit eine Seite nicht mit wachsenden Karten startet.
 */
export function Collapse({ open, id, linger = false, children }: CollapseProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"closed" | "opening" | "open" | "closing">(
    open ? "open" : "closed",
  );
  const visible = phase === "opening" || phase === "open";
  if (open !== visible && !(phase === "closing" && !open)) {
    setPhase(open ? "opening" : "closing");
  }
  const moving = phase === "opening" || phase === "closing" ? phase : null;
  useAnimationEnd(ref, moving, () => setPhase(open ? "open" : "closed"));

  if (!open && phase === "closed") return null;
  return (
    <div
      ref={ref}
      id={id}
      inert={!open}
      className={cn(
        "grid",
        phase === "opening" && "animate-collapse-open",
        phase === "closing" && "animate-collapse-close",
        phase === "closing" && linger && "[animation-delay:300ms]",
      )}
    >
      {/* Nur währenddessen abschneiden: Das Zahlenrad ragt offen über die Karte hinaus. */}
      <div className={cn("min-h-0 min-w-0", phase !== "open" && "overflow-hidden")}>{children}</div>
    </div>
  );
}
