import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useKeepFieldVisible } from "./use-keep-field-visible";

function Probe({ active = true, bar = true }: { active?: boolean; bar?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useKeepFieldVisible(active, bar ? ref : undefined);
  return (
    <main>
      <input aria-label="Gewicht" />
      <div ref={ref} data-testid="bar" />
    </main>
  );
}

describe("useKeepFieldVisible", () => {
  const scrollBy = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("scrollBy", scrollBy);
    scrollBy.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function focusField(fieldTop: number, props: { active?: boolean; bar?: boolean } = {}) {
    render(<Probe {...props} />);
    const field = screen.getByLabelText("Gewicht");
    field.getBoundingClientRect = () => new DOMRect(150, fieldTop, 70, 44);
    screen.getByTestId("bar").getBoundingClientRect = () => new DOMRect(12, 414, 366, 82);
    act(() => field.focus());
    act(() => vi.advanceTimersByTime(200));
  }

  it("scrollt ein verdecktes Feld über die Leiste", () => {
    focusField(400);
    expect(scrollBy).toHaveBeenCalledWith({ top: 42 });
  });

  it("scrollt nicht, wenn das Feld frei liegt", () => {
    focusField(300);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("scrollt nicht ohne laufende Pause", () => {
    focusField(400, { active: false });
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("scrollt ein Feld am Seitenende über die Tastatur, die über der Seite liegt", () => {
    vi.stubGlobal(
      "visualViewport",
      Object.assign(new EventTarget(), {
        height: 508,
        offsetTop: 0,
        scale: 1,
      }),
    );
    focusField(742, { bar: false });
    expect(scrollBy).toHaveBeenCalledWith({ top: 290 });
  });
});
