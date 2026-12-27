import { type RefObject, useEffect } from "react";

import { isTextField } from "./use-keyboard-open";

/** Abstand zwischen Feld und Tastatur bzw. Leiste. */
const GAP = 12;
/**
 * Nach Fokus oder Tastaturwechsel scrollt der Browser selbst noch; erst danach messen. Zweimal, weil
 * manche Geräte die Tastatur langsamer einfahren.
 */
const CHECK_DELAYS_MS = [100, 400];

/**
 * Hält das Feld, in das gerade geschrieben wird, sichtbar: Verdeckt es die Bildschirmtastatur oder
 * die am unteren Rand schwebende Leiste `barRef`, scrollt die Seite (oder der Dialog) weiter.
 */
export function useKeepFieldVisible(active: boolean, barRef?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!active) return;
    const viewport = window.visualViewport;
    let timers: ReturnType<typeof setTimeout>[] = [];

    const reveal = () => {
      const field = document.activeElement;
      // Beim Hineinzoomen bestimmt der Nutzer den Ausschnitt selbst.
      if (!isTextField(field) || (viewport?.scale ?? 1) > 1.1) return;
      const dialog = field.closest('[role="dialog"]');
      const rect = field.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      let limit = top + (viewport?.height ?? window.innerHeight);
      const bar = barRef?.current?.getBoundingClientRect();
      // Am Desktop schwebt die Leiste rechts unten und trifft viele Felder gar nicht.
      if (bar && !dialog && rect.right > bar.left && rect.left < bar.right) {
        limit = Math.min(limit, bar.top);
      }
      // Den Anfang hoher Felder nicht oben hinausschieben.
      const distance = Math.min(rect.bottom + GAP - limit, rect.top - top - GAP);
      if (distance > 0) (dialog ?? window).scrollBy({ top: distance });
    };
    const clear = () => timers.forEach(clearTimeout);
    const schedule = () => {
      clear();
      timers = CHECK_DELAYS_MS.map((delay) => setTimeout(reveal, delay));
    };

    // Auch wenn Tastatur oder Pause erst nach dem Fokus dazukommen.
    schedule();
    document.addEventListener("focusin", schedule);
    viewport?.addEventListener("resize", schedule);
    return () => {
      clear();
      document.removeEventListener("focusin", schedule);
      viewport?.removeEventListener("resize", schedule);
    };
  }, [active, barRef]);
}
