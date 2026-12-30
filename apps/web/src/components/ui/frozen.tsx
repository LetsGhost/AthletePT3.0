import { memo, type ReactNode } from "react";

interface FrozenProps {
  /** Solange `true`, bleibt der zuletzt gezeigte Inhalt stehen. */
  when: boolean;
  children: ReactNode;
}

/** Hält den Inhalt beim Ausblenden fest, damit er nicht noch kurz leer wird oder umspringt. */
export const Frozen = memo(
  function Frozen({ children }: FrozenProps) {
    return <>{children}</>;
  },
  (_previous, next) => next.when,
);
