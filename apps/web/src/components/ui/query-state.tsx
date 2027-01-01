import type { UseQueryResult } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { errorMessage } from "@/lib/http";
import { animate } from "@/lib/motion";

import { Alert } from "./alert";
import { Button } from "./button";
import { Glide } from "./glide";

interface QueryStateProps<T> {
  query: UseQueryResult<T>;
  /** Platzhalter in der Form des späteren Inhalts. */
  loading: ReactNode;
  children: (data: T) => ReactNode;
}

/**
 * Blendet Inhalt weich ein, wenn vorher Platzhalter zu sehen waren. `contents`: Der Rahmen darf
 * das Layout der Seite (Abstände in Flex/Grid) nicht verändern, animiert werden seine Kinder.
 */
function LoadedContent({ fadeIn, children }: { fadeIn: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade] = useState(fadeIn);
  useLayoutEffect(() => {
    if (!fade) return;
    for (const child of ref.current?.children ?? []) animate(child, [{ opacity: 0 }, {}]);
  }, [fade]);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}

function QueryContent<T>({ query, loading, children }: QueryStateProps<T>) {
  const [startedPending] = useState(query.isPending);
  if (query.isPending) {
    return (
      <div aria-busy="true" aria-live="polite">
        <span className="sr-only">Wird geladen …</span>
        {loading}
      </div>
    );
  }
  if (query.isError) {
    return (
      <Alert variant="error" title="Konnte nicht geladen werden">
        <p>{errorMessage(query.error)}</p>
        <Button
          variant="secondary"
          size="sm"
          className="mt-3"
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Erneut versuchen
        </Button>
      </Alert>
    );
  }
  return <LoadedContent fadeIn={startedPending}>{children(query.data)}</LoadedContent>;
}

/**
 * Einheitliche Lade- und Fehlerzustände für Abfragen, inklusive „Erneut versuchen“. Ändert sich
 * dabei die Höhe, rückt alles darunter weich nach.
 */
export function QueryState<T>(props: QueryStateProps<T>) {
  return (
    <Glide step={`${props.query.status}-${props.query.dataUpdatedAt}`}>
      <QueryContent {...props} />
    </Glide>
  );
}

/** Graue Platzhalter-Zeilen mit Schimmer. */
export function SkeletonList({
  rows = 3,
  className = "h-20",
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`skeleton rounded-card ${className}`} />
      ))}
    </div>
  );
}
