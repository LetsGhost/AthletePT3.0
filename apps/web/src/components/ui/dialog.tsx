import { X } from "lucide-react";
import { Dialog as RadixDialog } from "radix-ui";
import type { ReactNode } from "react";

import { Frozen } from "./frozen";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}

/**
 * Modaler Dialog mit Fokusfalle, Escape und Schließen-Button (Radix Dialog). Bei offener
 * Bildschirmtastatur bleibt er vollständig darüber (Variablen siehe `useKeyboardOpen`). Damit er
 * beim Schließen ausfahren kann, `open` umschalten statt ihn auszuhängen (siehe `useDialogItem`).
 */
export function Dialog({ open, onOpenChange, title, description, children }: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="bg-overlay data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out fixed inset-0 z-40 backdrop-blur-sm" />
        <RadixDialog.Content className="bg-surface data-[state=open]:animate-sheet-in data-[state=closed]:animate-sheet-out sm:data-[state=open]:animate-pop-in sm:data-[state=closed]:animate-pop-out fixed inset-x-0 bottom-[var(--keyboard-inset,0px)] z-50 max-h-[min(90dvh,calc(100dvh-var(--keyboard-height,0px)-1rem))] overflow-y-auto rounded-t-tile p-6 shadow-xl sm:inset-auto sm:top-[calc(50%-var(--keyboard-inset,0px)/2)] sm:left-1/2 sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-tile data-[state=closed]:pointer-events-none">
          <Frozen when={!open}>
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <RadixDialog.Title className="text-lg font-semibold">{title}</RadixDialog.Title>
                {description ? (
                  <RadixDialog.Description className="text-muted mt-1 text-sm">
                    {description}
                  </RadixDialog.Description>
                ) : (
                  <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
                )}
              </div>
              <RadixDialog.Close
                className="text-muted hover:text-text hover:bg-inset -mt-1 -mr-2 rounded-card p-2"
                aria-label="Schließen"
              >
                <X aria-hidden="true" className="size-5" />
              </RadixDialog.Close>
            </div>
            {children}
          </Frozen>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
