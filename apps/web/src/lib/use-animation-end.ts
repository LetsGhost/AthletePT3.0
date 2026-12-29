import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Ruft `onDone` auf, sobald die CSS-Animation von `ref` fertig ist, z. B. um ein Element erst nach
 * dem Ausblenden zu entfernen. `running` benennt die laufende Animation, `null` heißt keine. Ohne
 * CSS-Animation (z. B. in Tests) sofort, damit nie ein Element hängen bleibt.
 */
export function useAnimationEnd(
  ref: RefObject<HTMLElement | null>,
  running: string | null,
  onDone: () => void,
) {
  const done = useRef(onDone);
  useLayoutEffect(() => {
    done.current = onDone;
  });

  useLayoutEffect(() => {
    if (running === null) return;
    const element = ref.current;
    const name = element ? getComputedStyle(element).animationName : "";
    if (!element || !name || name === "none") {
      done.current();
      return;
    }
    const onEnd = (event: AnimationEvent) => {
      if (event.target === element) done.current();
    };
    element.addEventListener("animationend", onEnd);
    element.addEventListener("animationcancel", onEnd);
    return () => {
      element.removeEventListener("animationend", onEnd);
      element.removeEventListener("animationcancel", onEnd);
    };
  }, [ref, running]);
}
