import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RepsWheelField } from "./reps-wheel";

function Harness({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return <RepsWheelField aria-label="Wdh" value={value} fallback={10} onValueChange={setValue} />;
}

function hold(input: HTMLElement, y = 100) {
  fireEvent.pointerDown(input, { button: 0, clientX: 10, clientY: y });
  act(() => vi.advanceTimersByTime(450));
}

describe("RepsWheelField", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("öffnet beim Gedrückthalten mit der Vorgabe und übernimmt den Wert sofort", () => {
    render(<Harness initial="" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    hold(input);
    expect(screen.getByRole("spinbutton")).toHaveAttribute("aria-valuenow", "10");
    expect(input).toHaveValue("10");
  });

  it("kürzt Werte über 100 beim Öffnen nicht", () => {
    render(<Harness initial="150" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    hold(input);
    fireEvent.pointerUp(window);
    fireEvent.click(screen.getByRole("spinbutton").previousElementSibling!);
    expect(input).toHaveValue("150");
  });

  it("übernimmt beim Loslassen die zuletzt gezogene Position", () => {
    render(<Harness initial="8" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    hold(input, 200);
    // Ohne Rendern dazwischen, wie bei einem schnellen Wisch.
    act(() => {
      window.dispatchEvent(new PointerEvent("pointermove", { clientY: 200 - 44 }));
      window.dispatchEvent(new PointerEvent("pointermove", { clientY: 200 - 3 * 44 }));
      window.dispatchEvent(new PointerEvent("pointerup"));
    });
    expect(input).toHaveValue("11");
  });

  it("Mausrad dreht das Rad und scrollt die Seite nicht", () => {
    render(<Harness initial="8" />);
    hold(screen.getByRole("textbox", { name: "Wdh" }));
    fireEvent.pointerUp(window);
    const wheel = screen.getByRole("spinbutton");
    expect(fireEvent.wheel(wheel, { deltaY: 50 })).toBe(false);
    expect(wheel).toHaveAttribute("aria-valuenow", "9");
  });

  it("öffnet nicht bei kurzem Tippen oder Wischen", () => {
    render(<Harness initial="8" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    fireEvent.pointerDown(input, { button: 0, clientX: 10, clientY: 100 });
    fireEvent.pointerUp(input);
    fireEvent.pointerDown(input, { button: 0, clientX: 10, clientY: 100 });
    fireEvent.pointerMove(input, { clientX: 10, clientY: 140 });
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
  });

  it("sperrt die Textauswahl der Seite beim Halten und solange das Rad offen ist", () => {
    const { unmount } = render(<Harness initial="8" />);
    const root = document.documentElement;
    const input = screen.getByRole("textbox", { name: "Wdh" });

    fireEvent.pointerDown(input, { button: 0, clientX: 10, clientY: 100 });
    expect(root).toHaveClass("selection-locked");
    fireEvent.pointerUp(input);
    expect(root).not.toHaveClass("selection-locked");

    hold(input);
    fireEvent.pointerUp(input);
    expect(root).toHaveClass("selection-locked");
    fireEvent.click(screen.getByRole("spinbutton").previousElementSibling!);
    expect(root).not.toHaveClass("selection-locked");

    hold(input);
    unmount();
    expect(root).not.toHaveClass("selection-locked");
  });

  it("Tippen auf die Hülle fokussiert das Feld, nach dem Gedrückthalten nicht", () => {
    render(<Harness initial="8" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    // Am Handy ist das Eingabefeld selbst nicht berührbar, der Klick trifft die Hülle.
    const field = input.parentElement!;
    fireEvent.click(field);
    expect(input).toHaveFocus();

    hold(field);
    fireEvent.pointerUp(field);
    fireEvent.click(field);
    expect(input).not.toHaveFocus();
    expect(screen.getByRole("spinbutton")).toHaveFocus();
  });

  it("unterdrückt die Lupe im fokussierten Feld und das Scrollen erst beim Ziehen", () => {
    render(<Harness initial="8" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    const field = input.parentElement!;
    // fireEvent liefert false, wenn preventDefault aufgerufen wurde.
    expect(fireEvent.touchStart(field)).toBe(true);
    expect(fireEvent.touchMove(field)).toBe(true);

    act(() => input.focus());
    expect(fireEvent.touchStart(field)).toBe(false);

    hold(field);
    expect(fireEvent.touchMove(field)).toBe(false);
  });

  it("entfernt beim Öffnen eine schon entstandene Markierung", () => {
    render(
      <>
        <p>Bankdrücken</p>
        <Harness initial="8" />
      </>,
    );
    window.getSelection()!.selectAllChildren(screen.getByText("Bankdrücken"));
    hold(screen.getByRole("textbox", { name: "Wdh" }));
    expect(window.getSelection()!.toString()).toBe("");
  });

  it("ändert den Wert durch Ziehen nach oben", () => {
    render(<Harness initial="8" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    hold(input, 200);
    fireEvent.pointerMove(window, { clientY: 200 - 2 * 44 });
    fireEvent.pointerUp(window);
    expect(input).toHaveValue("10");
    expect(screen.getByRole("spinbutton")).toHaveAttribute("aria-valuenow", "10");
  });

  it("Pfeiltasten ändern, Escape stellt den alten Wert wieder her, Enter übernimmt", () => {
    render(<Harness initial="8" />);
    const input = screen.getByRole("textbox", { name: "Wdh" });
    hold(input);
    fireEvent.pointerUp(window);
    fireEvent.keyDown(screen.getByRole("spinbutton"), { key: "ArrowDown" });
    expect(input).toHaveValue("9");
    fireEvent.keyDown(screen.getByRole("spinbutton"), { key: "Escape" });
    expect(input).toHaveValue("8");
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();

    hold(input);
    fireEvent.pointerUp(window);
    fireEvent.keyDown(screen.getByRole("spinbutton"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByRole("spinbutton"), { key: "Enter" });
    expect(input).toHaveValue("7");
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
  });
});
