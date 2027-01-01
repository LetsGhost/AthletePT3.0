import { Component, createRef, type ReactNode } from "react";

import { animate } from "@/lib/motion";

const GLIDE_MS = 300;

interface GlideProps {
  /** Ändert sich der Wert, hat sich der Inhalt und damit vielleicht seine Höhe geändert. */
  step: string | number;
  children: ReactNode;
}

interface Snapshot {
  /** Elemente unter dem Inhalt und ihre obere Kante. */
  followers: Map<Element, number>;
  /** Karten um den Inhalt und ihre Höhe. */
  frames: Map<Element, number>;
}

// Der fixierte Pausen-Timer würde von `transform` und `clip-path` verschoben oder abgeschnitten.
const holdsTimer = (element: Element) =>
  element.matches('[role="timer"]') || element.querySelector('[role="timer"]') !== null;

const hasBackground = (element: Element) => {
  const { backgroundColor } = getComputedStyle(element);
  return backgroundColor !== "" && !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor);
};

/** Rahmen mit `display: contents` (auch dieser hier) haben keine eigene Box, dann zählen die Kinder. */
const boxesOf = (element: Element): Element[] =>
  getComputedStyle(element).display === "contents"
    ? [...element.children].flatMap(boxesOf)
    : [element];

/**
 * Ändert der Inhalt seine Höhe (Platzhalter → Daten), springt alles darunter nicht, sondern gleitet
 * an den neuen Platz, und die Karte drumherum wächst sichtbar mit. Klassenkomponente, weil nur
 * `getSnapshotBeforeUpdate` das Layout direkt vor der Änderung messen kann.
 */
export class Glide extends Component<GlideProps> {
  private ref = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(previous: GlideProps): Snapshot | null {
    const content = this.ref.current;
    const area = content?.closest('main, [role="dialog"]');
    if (previous.step === this.props.step || !content || !area) return null;
    const followers: Snapshot["followers"] = new Map();
    const frames: Snapshot["frames"] = new Map();
    for (let node: Element = content; node !== area; node = node.parentElement!) {
      if (node !== content) frames.set(node, node.getBoundingClientRect().height);
      for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
        for (const box of boxesOf(next)) followers.set(box, box.getBoundingClientRect().top);
      }
    }
    return { followers, frames };
  }

  override componentDidUpdate(_props: GlideProps, _state: unknown, snapshot: Snapshot | null) {
    if (!snapshot) return;
    // Erst alles messen, dann bewegen: Eine Animation würde die nächsten Messungen verfälschen.
    const moved = [...snapshot.followers]
      .filter(([element]) => element.isConnected)
      .map(([element, before]) => {
        const after = element.getBoundingClientRect().top;
        return { element, offset: before - after, visible: Math.min(before, after) < innerHeight };
      })
      .filter(({ offset, visible }) => visible && Math.abs(offset) > 1);
    const grown = [...snapshot.frames]
      .map(([element, before]) => ({
        element,
        growth: element.getBoundingClientRect().height - before,
      }))
      .filter(({ element, growth }) => growth > 1 && hasBackground(element));

    for (const { element, offset } of moved) {
      if (holdsTimer(element)) continue;
      // `add`: Laden mehrere Karten kurz nacheinander, addieren sich die Wege ohne Ruck.
      animate(element, [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }], {
        duration: GLIDE_MS,
        composite: "add",
      });
    }
    for (const { element, growth } of grown) {
      if (holdsTimer(element)) continue;
      const { borderRadius } = getComputedStyle(element);
      animate(
        element,
        [
          { clipPath: `inset(0 0 ${growth}px 0 round ${borderRadius})` },
          { clipPath: `inset(0 0 0 0 round ${borderRadius})` },
        ],
        { duration: GLIDE_MS },
      );
    }
  }

  override render() {
    return (
      <div ref={this.ref} className="contents">
        {this.props.children}
      </div>
    );
  }
}
