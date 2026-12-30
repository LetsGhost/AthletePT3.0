import { Tabs as RadixTabs } from "radix-ui";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";
import { useSlidingMarker } from "@/lib/use-sliding-marker";

import { SlidePanel } from "./slide-panel";

interface TabsProps<T extends string> {
  label: string;
  tabs: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  /** Je Tab ein `TabPanel`. */
  children: ReactNode;
  className?: string;
}

/** Umschalter zwischen Inhalten einer Seite, sieht aus wie `SegmentedControl`. */
export function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
  className,
}: TabsProps<T>) {
  const markerRef = useSlidingMarker<HTMLSpanElement>(value);
  return (
    <RadixTabs.Root
      value={value}
      onValueChange={(next) => onChange(next as T)}
      className={cn("flex flex-col gap-4", className)}
    >
      <RadixTabs.List aria-label={label} className="bg-surface isolate flex gap-1 rounded-card p-1">
        {tabs.map((tab) => (
          <RadixTabs.Trigger
            key={tab.value}
            value={tab.value}
            className="text-muted hover:text-text data-[state=active]:text-text relative min-h-11 flex-1 rounded-lg px-3 py-2 text-sm transition-colors data-[state=active]:font-medium"
          >
            {tab.value === value && (
              <span
                ref={markerRef}
                aria-hidden="true"
                className="bg-bg absolute inset-0 -z-10 rounded-lg"
              />
            )}
            {tab.label}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      <SlidePanel order={tabs.findIndex((tab) => tab.value === value)}>{children}</SlidePanel>
    </RadixTabs.Root>
  );
}

interface TabPanelProps {
  value: string;
  /** Inhalt bleibt auch im Hintergrund bestehen, z. B. ein Formular mit Autosave. */
  keepMounted?: boolean;
  active: boolean;
  children: ReactNode;
}

export function TabPanel({ value, keepMounted, active, children }: TabPanelProps) {
  return (
    <RadixTabs.Content
      value={value}
      forceMount={keepMounted || undefined}
      hidden={!active}
      // Die Inhalte haben eigene Bedienelemente, ein zusätzlicher Tab-Stopp wäre überflüssig.
      tabIndex={-1}
    >
      {children}
    </RadixTabs.Content>
  );
}
