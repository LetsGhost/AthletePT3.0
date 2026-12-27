import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useKeyboardOpen } from "@/lib/use-keyboard-open";

const viewport = Object.assign(new EventTarget(), { height: 800, scale: 1, offsetTop: 0 });

function resize(height: number, scale = 1) {
  act(() => {
    viewport.height = height;
    viewport.scale = scale;
    viewport.dispatchEvent(new Event("resize"));
  });
}

function Probe() {
  return (
    <>
      <output>{useKeyboardOpen() ? "offen" : "zu"}</output>
      <input aria-label="Gewicht" />
      <textarea aria-label="Kommentar" />
      <input type="checkbox" aria-label="Erledigt" />
    </>
  );
}

describe("useKeyboardOpen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("visualViewport", viewport);
    viewport.height = 800;
    viewport.scale = 1;
    viewport.offsetTop = 0;
    render(<Probe />);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const focus = (label: string) => act(() => screen.getByLabelText(label).focus());
  const status = () => screen.getByRole("status").textContent;

  it.each(["Gewicht", "Kommentar"])("erkennt die Tastatur beim Feld %s", (label) => {
    focus(label);
    expect(status()).toBe("zu");
    resize(480);
    expect(status()).toBe("offen");
    expect(document.documentElement).toHaveAttribute("data-keyboard-open");
    // Android: Zurück-Taste schließt die Tastatur, der Fokus bleibt im Feld.
    resize(800);
    expect(status()).toBe("zu");
    expect(document.documentElement).not.toHaveAttribute("data-keyboard-open");
  });

  it("meldet als CSS-Variable, wie viel die Tastatur verdeckt", () => {
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
    focus("Gewicht");
    resize(480);
    const { style } = document.documentElement;
    expect(style.getPropertyValue("--keyboard-height")).toBe("320px");
    expect(style.getPropertyValue("--keyboard-inset")).toBe("320px");
    // Safari: Der sichtbare Ausschnitt rutscht nach unten.
    act(() => {
      viewport.offsetTop = 120;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(style.getPropertyValue("--keyboard-inset")).toBe("200px");
    resize(800);
    expect(style.getPropertyValue("--keyboard-height")).toBe("");
  });

  it("bleibt beim Wechsel zwischen Feldern offen", () => {
    focus("Gewicht");
    resize(480);
    focus("Kommentar");
    act(() => vi.advanceTimersByTime(1000));
    expect(status()).toBe("offen");
  });

  it("wartet nach dem Verlassen des Felds, bis die Tastatur eingefahren ist", () => {
    focus("Gewicht");
    resize(480);
    act(() => screen.getByLabelText("Gewicht").blur());
    expect(status()).toBe("offen");
    resize(800);
    expect(status()).toBe("zu");
  });

  it("bleibt nicht hängen, wenn die Höhe ohne Fokus klein bleibt", () => {
    focus("Gewicht");
    resize(480);
    act(() => screen.getByLabelText("Gewicht").blur());
    act(() => vi.advanceTimersByTime(1000));
    expect(status()).toBe("zu");
  });

  it("ignoriert Browserleisten, Zoom, Checkboxen und Größenänderungen ohne Textfeld", () => {
    focus("Gewicht");
    resize(710);
    expect(status()).toBe("zu");
    resize(400, 2);
    expect(status()).toBe("zu");
    focus("Erledigt");
    resize(480);
    expect(status()).toBe("zu");
    act(() => vi.advanceTimersByTime(1000));
    // Neue Ausgangshöhe (geteilter Bildschirm): Fokus allein gilt nicht als Tastatur.
    focus("Gewicht");
    fireEvent.focusIn(screen.getByLabelText("Gewicht"));
    expect(status()).toBe("zu");
  });
});
