import { Fragment, useState, type ReactNode } from "react";

interface DialogSlotProps<T> {
  /** Eintrag, zu dem der Dialog offen ist, sonst `null` (bzw. `false` bei einem reinen Schalter). */
  item: T | null | false;
  children: (item: T, open: boolean) => ReactNode;
}

/**
 * Platz für einen Dialog, der erst bei Bedarf eingehängt wird. Statt `{item && <Dialog />}`, denn
 * dann wäre er beim Schließen sofort weg und könnte nicht ausfahren. Bei jedem Öffnen startet er
 * frisch, z. B. mit leerem Formular.
 */
export function DialogSlot<T>({ item, children }: DialogSlotProps<T>) {
  const open = item !== null && item !== false;
  const [slot, setSlot] = useState({ item, last: item, openings: 0 });
  if (slot.item !== item) {
    setSlot({
      item,
      last: open ? item : slot.last,
      openings: open ? slot.openings + 1 : slot.openings,
    });
  }
  const shown = open ? item : slot.last;
  if (shown === null || shown === false) return null;
  return <Fragment key={slot.openings}>{children(shown, open)}</Fragment>;
}
