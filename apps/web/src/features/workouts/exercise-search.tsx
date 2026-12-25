import { exerciseSearchKey, type ExerciseOption } from "@athletept/shared";
import { CloudOff, Plus, Search } from "lucide-react";
import { useId } from "react";

import { Badge } from "@/components/ui/badge";
import { inputClasses } from "@/components/ui/input-classes";
import { Spinner } from "@/components/ui/spinner";
import { useSession } from "@/features/auth/session";
import { muscleSummary, scopeLabel } from "@/features/exercises/labels";
import { cn } from "@/lib/cn";
import { useDebouncedValue } from "@/lib/use-debounced-value";

import { useExerciseOptions } from "./api";
import { formatShortDate } from "./format";

/** „Im Plan: Pull, Push · Zuletzt am 15.12.“ */
function hints(option: ExerciseOption) {
  return [
    option.plan && `Im Plan: ${option.plan.dayNames.join(", ")}`,
    option.lastDate && `Zuletzt am ${formatShortDate(option.lastDate)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

interface OptionListProps {
  title?: string;
  options: readonly ExerciseOption[];
  usedIds: ReadonlySet<string>;
  onSelect: (option: ExerciseOption) => void;
}

function OptionList({ title, options, usedIds, onSelect }: OptionListProps) {
  const role = useSession((state) => state.user?.role);
  const titleId = useId();
  if (options.length === 0) return null;
  return (
    <section aria-labelledby={title && titleId}>
      {title && (
        <h3 id={titleId} className="text-muted mb-1 text-sm font-medium">
          {title}
        </h3>
      )}
      <ul className="flex flex-col gap-1">
        {options.map((option) => {
          const used = usedIds.has(option.id);
          const hint = used ? "Schon im Training" : hints(option);
          const badge = scopeLabel(option.scope, role);
          return (
            <li key={option.id}>
              <button
                type="button"
                disabled={used}
                onClick={() => onSelect(option)}
                className={cn(
                  "border-border flex min-h-11 w-full flex-col rounded-card border px-3 py-2 text-left",
                  used ? "border-dashed" : "bg-inset hover:border-accent",
                )}
              >
                <span className={cn("flex items-center gap-2 font-medium", used && "text-muted")}>
                  {option.name}
                  {badge && <Badge tone="success">{badge}</Badge>}
                </span>
                <span className="text-muted text-sm">{muscleSummary(option)}</span>
                {hint && <span className="text-sm">{hint}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface ExerciseSearchProps {
  logId: string;
  value: string;
  onValueChange: (value: string) => void;
  /** Übungen, die schon im Training stehen: sichtbar, aber gesperrt. */
  usedIds: ReadonlySet<string>;
  onSelect: (option: ExerciseOption) => void;
  /** Ausweg ohne Treffer oder Netz: Übung nur mit Namen eintragen. */
  onCreateFree: () => void;
}

/**
 * Übungssuche beim spontanen Hinzufügen. Ohne Eingabe Vorschläge aus dem Plan und zuletzt
 * trainierte. Ohne Netz durchsucht sie die Vorschläge, die beim Öffnen des Trainings geladen wurden.
 */
export function ExerciseSearch({
  logId,
  value,
  onValueChange,
  usedIds,
  onSelect,
  onCreateFree,
}: ExerciseSearchProps) {
  const id = useId();
  const typed = value.trim();
  const term = useDebouncedValue(typed, 200);
  const suggestions = useExerciseOptions(logId);
  const search = useExerciseOptions(logId, term);
  const active = typed ? search : suggestions;
  const offline = active.isError || active.isPaused;
  const known = suggestions.data?.items ?? [];
  const key = exerciseSearchKey(typed);
  const results = offline
    ? known.filter((x) => exerciseSearchKey(x.name).includes(key))
    : (search.data?.items ?? []);
  const loading = !offline && (active.isFetching || typed !== term);
  const empty = typed ? results.length === 0 : known.length === 0;

  let status = "";
  if (loading) status = empty ? "Suche läuft …" : "";
  else if (typed && empty) status = "Keine passende Übung gefunden.";
  else if (empty && !offline) status = "Such im Katalog nach einer Übung.";

  return (
    // Feste Mindesthöhe: Sonst springt das Suchfeld bei wenigen Treffern hinter die Handytastatur.
    <div className="flex min-h-[70dvh] flex-col gap-4 sm:min-h-96">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-sm font-medium">
          Übung
        </label>
        <div className="relative">
          <Search
            aria-hidden="true"
            className="text-muted pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2"
          />
          <input
            id={id}
            type="search"
            autoComplete="off"
            maxLength={80}
            placeholder="Übung suchen, z. B. Butterfly"
            value={value}
            onChange={(event) => onValueChange(event.target.value)}
            className={cn(inputClasses, "pl-10")}
          />
          {loading && <Spinner className="absolute top-1/2 right-3 size-4 -translate-y-1/2" />}
        </div>
      </div>

      {offline && (
        <p className="text-muted flex items-start gap-2 text-sm">
          <CloudOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Kein Netz. Du siehst nur bekannte Übungen und kannst frei eintragen.
        </p>
      )}

      {typed ? (
        <OptionList options={results} usedIds={usedIds} onSelect={onSelect} />
      ) : (
        <>
          <OptionList
            title="Aus deinem Plan"
            options={known.filter((x) => x.plan)}
            usedIds={usedIds}
            onSelect={onSelect}
          />
          <OptionList
            title="Zuletzt trainiert"
            options={known.filter((x) => !x.plan)}
            usedIds={usedIds}
            onSelect={onSelect}
          />
        </>
      )}
      <p role="status" className="text-muted text-sm empty:hidden">
        {status}
      </p>

      {typed.length >= 2 && (
        <button
          type="button"
          onClick={onCreateFree}
          className="border-border-strong hover:border-accent flex min-h-11 w-full items-center gap-3 rounded-card border border-dashed px-3 py-2 text-left"
        >
          <Plus aria-hidden="true" className="text-accent size-5 shrink-0" />
          <span className="min-w-0">
            <span className="text-accent block font-medium break-words">
              „{typed}“ frei eintragen
            </span>
            <span className="text-muted block text-sm">
              Zählt nicht für Fortschritt und Challenges
            </span>
          </span>
        </button>
      )}
    </div>
  );
}
