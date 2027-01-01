import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCountUp } from "@/lib/use-count-up";
import { useAnimationEnd } from "@/lib/use-animation-end";

import { Collapse } from "./collapse";
import { Dialog } from "./dialog";
import { DialogSlot } from "./dialog-slot";
import { Frozen } from "./frozen";
import { Glide } from "./glide";
import { SegmentedControl } from "./segmented-control";
import { SlidePanel } from "./slide-panel";
import { Toaster } from "./toast";
import { dismissToast, toast, useToasts } from "./toast-store";

/** jsdom kennt weder CSS-Animationen noch `element.animate`, deshalb hier nachgestellt. */
function withCssAnimation(name: string) {
  const original = window.getComputedStyle.bind(window);
  return vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = original(element, pseudo);
    Object.defineProperty(style, "animationName", { value: name, configurable: true });
    return style;
  });
}

const animate = vi.fn();
const reduceMotion = (matches: boolean) =>
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches } as MediaQueryList);

beforeEach(() => {
  Object.defineProperty(Element.prototype, "animate", { value: animate, configurable: true });
});
afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "animate");
  animate.mockReset();
  vi.restoreAllMocks();
  useToasts.setState({ toasts: [] });
});

describe("SlidePanel", () => {
  const offset = () => (animate.mock.lastCall![0] as Keyframe[])[0]!.transform;

  it("schiebt neuen Inhalt aus der Blätterrichtung herein, beim ersten Anzeigen nicht", () => {
    const { rerender } = render(<SlidePanel order="2026-W53">A</SlidePanel>);
    expect(animate).not.toHaveBeenCalled();
    rerender(<SlidePanel order="2027-W01">B</SlidePanel>);
    expect(offset()).toBe("translateX(16px)");
    rerender(<SlidePanel order="2026-W53">A</SlidePanel>);
    expect(offset()).toBe("translateX(-16px)");
  });

  it("bewegt nichts bei „Bewegung reduzieren“", () => {
    reduceMotion(true);
    const { rerender } = render(<SlidePanel order={0}>A</SlidePanel>);
    rerender(<SlidePanel order={1}>B</SlidePanel>);
    expect(animate).not.toHaveBeenCalled();
  });
});

describe("SegmentedControl", () => {
  it("lässt die Markierung nur bei einem Wechsel gleiten", async () => {
    function Example() {
      const [value, setValue] = useState("a");
      const options = [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ];
      return <SegmentedControl label="Test" options={options} value={value} onChange={setValue} />;
    }
    render(<Example />);
    expect(animate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("radio", { name: "B" }));
    expect(animate).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("radio", { name: "B" }));
    expect(animate).toHaveBeenCalledTimes(1);
  });
});

describe("Collapse", () => {
  it("bleibt beim Zuklappen bis zum Ende der Animation im DOM, aber nicht bedienbar", () => {
    withCssAnimation("collapse-close");
    const { rerender } = render(<Collapse open>Sätze</Collapse>);
    rerender(<Collapse open={false}>Sätze</Collapse>);
    const box = screen.getByText("Sätze").parentElement!;
    expect(box).toHaveAttribute("inert");
    // Animationen aus dem Inhalt (z. B. Haken) beenden das Zuklappen nicht.
    fireEvent.animationEnd(screen.getByText("Sätze"));
    expect(screen.getByText("Sätze")).toBeInTheDocument();
    fireEvent.animationEnd(box);
    expect(screen.queryByText("Sätze")).not.toBeInTheDocument();
  });

  it("lässt sich mitten im Zuklappen wieder öffnen", () => {
    withCssAnimation("collapse-close");
    const { rerender } = render(<Collapse open>Sätze</Collapse>);
    rerender(<Collapse open={false}>Sätze</Collapse>);
    rerender(<Collapse open>Sätze</Collapse>);
    const box = screen.getByText("Sätze").parentElement!;
    fireEvent.animationEnd(box);
    expect(box).not.toHaveAttribute("inert");
    expect(screen.getByText("Sätze")).not.toHaveClass("overflow-hidden");
  });
});

describe("useAnimationEnd", () => {
  it("ist ohne Animation sofort fertig", () => {
    const done = vi.fn();
    function Example({ exiting }: { exiting: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useAnimationEnd(ref, exiting ? "closing" : null, done);
      return <div ref={ref} />;
    }
    const { rerender } = render(<Example exiting={false} />);
    expect(done).not.toHaveBeenCalled();
    rerender(<Example exiting />);
    expect(done).toHaveBeenCalledTimes(1);
  });
});

describe("Meldungen", () => {
  it("verschwinden erst nach dem Ausblenden", () => {
    withCssAnimation("sink-out");
    render(<Toaster />);
    act(() => toast("Gespeichert."));
    const item = screen.getByRole("status");
    act(() => dismissToast(useToasts.getState().toasts[0]!.id));
    expect(item).toBeInTheDocument();
    fireEvent.animationEnd(item);
    expect(item).not.toBeInTheDocument();
  });
});

describe("Dialoge", () => {
  function Example() {
    const [name, setName] = useState<string | null>(null);
    return (
      <>
        <button onClick={() => setName("Rudern")}>Öffnen</button>
        <DialogSlot item={name}>
          {(shown, open) => (
            <Dialog open={open} onOpenChange={(next) => !next && setName(null)} title={shown}>
              <input aria-label="Grund" />
            </Dialog>
          )}
        </DialogSlot>
      </>
    );
  }

  it("starten bei jedem Öffnen frisch, auch mit demselben Eintrag", async () => {
    const user = userEvent.setup();
    render(<Example />);
    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    expect(screen.getByRole("dialog", { name: "Rudern" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Grund"), "Alt");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Öffnen" }));
    expect(screen.getByLabelText("Grund")).toHaveValue("");
  });

  it("halten ihren Inhalt beim Ausblenden fest", () => {
    const { rerender } = render(<Frozen when={false}>Rudern</Frozen>);
    rerender(<Frozen when>leer</Frozen>);
    expect(screen.getByText("Rudern")).toBeInTheDocument();
    rerender(<Frozen when={false}>Kniebeuge</Frozen>);
    expect(screen.getByText("Kniebeuge")).toBeInTheDocument();
  });
});

describe("useCountUp", () => {
  function Example({ enabled }: { enabled: boolean }) {
    return <p>{useCountUp(52, 1, enabled)} min</p>;
  }

  it("zählt bis zum Zielwert hoch", async () => {
    render(<Example enabled />);
    expect(screen.getByText("1 min")).toBeInTheDocument();
    expect(await screen.findByText("52 min", undefined, { timeout: 2000 })).toBeInTheDocument();
  });

  it("zeigt den Wert sofort, wenn abgeschaltet oder Bewegung reduziert ist", () => {
    const { unmount } = render(<Example enabled={false} />);
    expect(screen.getByText("52 min")).toBeInTheDocument();
    unmount();
    reduceMotion(true);
    render(<Example enabled />);
    expect(screen.getByText("52 min")).toBeInTheDocument();
  });
});

describe("Glide", () => {
  /** jsdom rechnet kein Layout: Alles unter dem Inhalt steht so tief, wie Zeilen darin stehen. */
  const page = (step: number, lines: number, below: ReactNode = <p>Darunter</p>) => (
    <main>
      <section>
        <Glide step={step}>{"x".repeat(lines)}</Glide>
      </section>
      <div style={{ display: "contents" }}>{below}</div>
    </main>
  );
  const moved = () => animate.mock.contexts.map((element) => (element as Element).textContent);

  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const lines = document.querySelector("section")!.textContent.length;
      return this.tagName === "P" ? new DOMRect(0, lines * 20, 300, 50) : new DOMRect();
    });
  });

  it("lässt Elemente unter dem Inhalt an den neuen Platz gleiten", () => {
    const { rerender } = render(page(1, 5));
    rerender(page(2, 12));
    expect(moved()).toEqual(["Darunter"]);
    expect(animate.mock.lastCall![0]).toEqual([
      { transform: "translateY(-140px)" },
      { transform: "translateY(0)" },
    ]);
    expect(animate.mock.lastCall![1]).toMatchObject({ composite: "add" });
  });

  it("bewegt nichts ohne neuen Inhalt oder bei gleicher Höhe", () => {
    const { rerender } = render(page(1, 5));
    rerender(page(2, 5));
    rerender(page(2, 12));
    expect(animate).not.toHaveBeenCalled();
  });

  it("verschiebt den fixierten Pausen-Timer nicht", () => {
    const timer = (
      <p>
        <span role="timer">1:30</span>
      </p>
    );
    const { rerender } = render(page(1, 5, timer));
    rerender(page(2, 12, timer));
    expect(animate).not.toHaveBeenCalled();
  });
});
