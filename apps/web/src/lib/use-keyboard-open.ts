import { useEffect, useState } from "react";

/** Browserleisten blenden bis ca. 100 px ein und aus, Bildschirmtastaturen sind deutlich höher. */
const MIN_KEYBOARD_HEIGHT = 150;
/** So lange darf die Tastatur nach dem Verlassen eines Felds zum Einfahren brauchen. */
const CLOSE_TIMEOUT_MS = 500;

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Felder, die am Handy die Bildschirmtastatur öffnen. */
export function isTextField(
  element: Element | null,
): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(element.type))
  );
}

/** Sichtbare Höhe ohne Tastatur, unabhängig vom Zoom. */
function visibleHeight() {
  const viewport = window.visualViewport;
  return viewport ? viewport.height * viewport.scale : window.innerHeight;
}

/**
 * Ob gerade die Bildschirmtastatur offen ist. Browser melden das nicht direkt: Je nach Gerät
 * schrumpft die ganze Seite oder nur der sichtbare Ausschnitt (`visualViewport`). Beides zählt,
 * solange ein Textfeld den Fokus hat; mit Hardware-Tastatur bleibt der Wert `false`.
 *
 * Solange sie offen ist, trägt `<html>` das Attribut `data-keyboard-open` und zwei CSS-Variablen für
 * den Fall, dass die Tastatur über der Seite liegt (sonst beide 0):
 * `--keyboard-height` ist der Teil der Fensterhöhe, den sie verdeckt, `--keyboard-inset` der Abstand,
 * um den am unteren Rand fixierte Elemente hochrücken müssen.
 */
export function useKeyboardOpen() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let width = window.innerWidth;
    let fullHeight = Math.max(visibleHeight(), document.documentElement.clientHeight);
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    let isOpen = false;

    const apply = (next: boolean) => {
      isOpen = next;
      const root = document.documentElement;
      root.toggleAttribute("data-keyboard-open", next);
      if (next) {
        const covered = Math.max(0, root.clientHeight - visibleHeight());
        const inset = Math.max(0, covered - (window.visualViewport?.offsetTop ?? 0));
        root.style.setProperty("--keyboard-height", `${covered}px`);
        root.style.setProperty("--keyboard-inset", `${inset}px`);
      } else {
        root.style.removeProperty("--keyboard-height");
        root.style.removeProperty("--keyboard-inset");
      }
      setOpen(next);
    };

    const update = () => {
      const height = visibleHeight();
      if (window.innerWidth !== width) {
        // Gedreht: Die bisherige Höhe gilt nicht mehr.
        width = window.innerWidth;
        fullHeight = Math.max(height, document.documentElement.clientHeight);
      }
      fullHeight = Math.max(fullHeight, height);
      const shrunk = fullHeight - height >= MIN_KEYBOARD_HEIGHT;
      const editing = isTextField(document.activeElement);
      // Ohne Fokus nur offen lassen, bis die Tastatur eingefahren ist, sonst blitzt die Leiste auf.
      apply(shrunk && (editing || isOpen));
    };

    // Bleibt die Höhe ohne Fokus klein, war es keine Tastatur (z. B. geteilter Bildschirm).
    const settle = () => {
      if (isTextField(document.activeElement)) return;
      fullHeight = visibleHeight();
      apply(false);
    };
    // Safari verschiebt den sichtbaren Ausschnitt bei offener Tastatur auch ohne Größenänderung.
    const onScroll = () => {
      if (isOpen) apply(true);
    };
    const scheduleSettle = () => {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(settle, CLOSE_TIMEOUT_MS);
    };
    const onResize = () => {
      update();
      scheduleSettle();
    };

    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", onResize);
    viewport?.addEventListener("scroll", onScroll);
    window.addEventListener("resize", onResize);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", scheduleSettle);
    return () => {
      clearTimeout(closeTimer);
      apply(false);
      viewport?.removeEventListener("scroll", onScroll);
      viewport?.removeEventListener("resize", onResize);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", scheduleSettle);
    };
  }, []);

  return open;
}
