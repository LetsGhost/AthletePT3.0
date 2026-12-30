import { useRef, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { useSlidingMarker } from "@/lib/use-sliding-marker";

interface SegmentedControlProps<T extends string> {
  label: string;
  options: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

/**
 * Umschalter zwischen wenigen Ansichten (Radiogruppe). Tab springt in die Gruppe,
 * Pfeiltasten wechseln die Auswahl, wie bei nativen Radio-Buttons.
 */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: SegmentedControlProps<T>) {
  const markerRef = useSlidingMarker<HTMLSpanElement>(value);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next]!.value);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("bg-surface isolate flex gap-1 rounded-card p-1", className)}
    >
      {options.map((option, index) => (
        <button
          key={option.value}
          ref={(element) => {
            refs.current[index] = element;
          }}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => onKeyDown(event, index)}
          className={cn(
            "relative min-h-10 flex-1 rounded-lg px-3 py-2 text-sm whitespace-nowrap transition-colors sm:flex-none",
            value === option.value ? "font-medium" : "text-muted hover:text-text",
          )}
        >
          {value === option.value && (
            <span
              ref={markerRef}
              aria-hidden="true"
              className="bg-bg absolute inset-0 -z-10 rounded-lg"
            />
          )}
          {option.label}
        </button>
      ))}
    </div>
  );
}
