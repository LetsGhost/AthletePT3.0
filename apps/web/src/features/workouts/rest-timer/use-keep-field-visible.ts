import { type RefObject, useEffect } from "react";

import { isTextField } from "@/lib/use-keyboard-open";

/** Abstand zwischen Feld und Leiste. */
const GAP = 12;
/** Nach Fokus oder Tastaturwechsel scrollt der Browser selbst noch; erst danach messen. */
const SETTLE_MS = 100;

/**
 * Hält das Feld, in das gerade geschrieben wird, über einer am unteren Rand schwebenden Leiste:
 * Verdeckt sie es, scrollt die Seite um das fehlende Stück weiter.
 */
export function useKeepFieldVisible(barRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const reveal = () => {
      const field = document.activeElement;
      const bar = barRef.current;
      if (!bar || !isTextField(field) || !field?.closest("main")) return;
      const fieldRect = field.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      // Am Desktop schwebt die Leiste rechts unten und trifft viele Felder gar nicht.
      if (fieldRect.right <= barRect.left || fieldRect.left >= barRect.right) return;
      const covered = fieldRect.bottom + GAP - barRect.top;
      if (covered > 0) window.scrollBy({ top: covered });
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(reveal, SETTLE_MS);
    };

    // Auch wenn die Pause erst beim Schreiben startet.
    schedule();
    const viewport = window.visualViewport;
    document.addEventListener("focusin", schedule);
    viewport?.addEventListener("resize", schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusin", schedule);
      viewport?.removeEventListener("resize", schedule);
    };
  }, [barRef, active]);
}
