import { MAX_EXERCISE_SETS, type ExerciseOption } from "@athletept/shared";
import { Minus, Plus } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { NumberField, TextField } from "@/components/ui/text-field";
import { muscleSummary } from "@/features/exercises/labels";
import { Switch } from "@/features/settings/settings-parts";

import { useExerciseOptions } from "./api";
import { createCustomExercise, type DraftExercise } from "./draft";
import { ExerciseSearch } from "./exercise-search";
import { decimalToText, formatShortDate, parseDecimal } from "./format";

const defaultPauses = [60, 90, 120, 180];

const measureOptions = [
  { value: "reps", label: "Wdh." },
  { value: "duration", label: "Zeit" },
] as const;

interface Values {
  name: string;
  setCount: number;
  measure: "reps" | "duration";
  reps: string;
  duration: string;
  weight: string;
  pause: string;
  counted: boolean;
}

const emptyValues: Values = {
  name: "",
  setCount: 3,
  measure: "reps",
  reps: "",
  duration: "",
  weight: "",
  pause: "90",
  counted: true,
};

const numberText = (value: number | null) => (value === null ? "" : String(value));

/** Werte vom letzten Mal, sonst die Vorgabe aus dem Plan. Es zählen nur die Arbeitssätze. */
function prefill(option: ExerciseOption): { values: Values; source: string | null } {
  const performed = option.previous?.sets.filter((s) => s.kind === "working") ?? [];
  const planned = option.plan?.targets.filter((t) => t.kind === "working") ?? [];
  const last = performed[0];
  const target = planned[0];
  const base = {
    ...emptyValues,
    name: option.name,
    pause: String(option.plan?.restSeconds ?? emptyValues.pause),
  };
  const set = last ?? (target && { ...target, reps: target.repsMax ?? target.repsMin });
  if (!set) return { values: base, source: null };
  return {
    values: {
      ...base,
      setCount: last ? performed.length : planned.length,
      measure: set.durationSeconds === null ? "reps" : "duration",
      reps: numberText(set.reps),
      duration: numberText(set.durationSeconds),
      weight: decimalToText(set.weightKg),
    },
    source: last
      ? `Werte vom letzten Mal (${formatShortDate(option.previous!.date)})`
      : `Vorgabe aus deinem Plan (${option.plan!.dayNames.join(", ")})`,
  };
}

type Errors = Partial<Record<"name" | "reps" | "duration" | "weight", string>>;

const isWholeNumber = (value: number | null, max: number) =>
  value !== null && Number.isInteger(value) && value >= 1 && value <= max;

function validate(values: Values) {
  const errors: Errors = {};
  const name = values.name.trim();
  if (name.length < 2) errors.name = "Mindestens 2 Zeichen";
  else if (name.length > 80) errors.name = "Höchstens 80 Zeichen";

  const timed = values.measure === "duration";
  const amountText = (timed ? values.duration : values.reps).trim();
  const amount = amountText === "" ? null : Number(amountText);
  // Ohne Dauer wäre nicht erkennbar, dass die Übung auf Zeit geht.
  if (timed && !isWholeNumber(amount, 3600)) errors.duration = "Ganze Zahl von 1 bis 3600";
  if (!timed && amount !== null && !isWholeNumber(amount, 100)) {
    errors.reps = "Ganze Zahl von 1 bis 100";
  }
  const weightKg = parseDecimal(values.weight);
  if (weightKg !== null && (Number.isNaN(weightKg) || weightKg < 0 || weightKg > 1000)) {
    errors.weight = "Zahl von 0 bis 1000";
  }
  return {
    errors,
    reps: timed ? null : amount,
    durationSeconds: timed ? amount : null,
    weightKg,
  };
}

interface AddExerciseFormProps {
  /** Übung aus dem Katalog, `null` bei freier Eingabe. */
  option: ExerciseOption | null;
  /** Vorschlag für den Namen bei freier Eingabe. */
  freeName: string;
  onBack: () => void;
  onAdd: (exercise: DraftExercise) => void;
}

/** Zweiter Schritt: Sätze, Wdh. oder Zeit, Gewicht und Pause der gewählten Übung. */
function AddExerciseForm({ option, freeName, onBack, onAdd }: AddExerciseFormProps) {
  const id = useId();
  const [{ values: initial, source }] = useState(() =>
    option ? prefill(option) : { values: { ...emptyValues, name: freeName }, source: null },
  );
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Errors>({});
  const set = (next: Partial<Values>) => setValues((v) => ({ ...v, ...next }));
  // Eine abweichende Pause aus dem Plan bleibt wählbar.
  const pauses = [...new Set([...defaultPauses, Number(initial.pause)])].sort((a, b) => a - b);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { errors: invalid, ...amounts } = validate(values);
    setErrors(invalid);
    if (Object.keys(invalid).length > 0) return;
    onAdd(
      createCustomExercise({
        ...amounts,
        exerciseId: option?.id ?? null,
        counted: values.counted,
        name: values.name,
        setCount: values.setCount,
        restSeconds: Number(values.pause),
      }),
    );
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      {option ? (
        <div className="bg-inset flex items-center justify-between gap-2 rounded-card p-3">
          <span className="min-w-0">
            <span className="block font-medium">{option.name}</span>
            <span className="text-muted block text-sm">{muscleSummary(option)}</span>
          </span>
          <Button variant="ghost" size="sm" aria-label="Andere Übung wählen" onClick={onBack}>
            Ändern
          </Button>
        </div>
      ) : (
        <TextField
          label="Name"
          autoComplete="off"
          maxLength={80}
          hint="Zählt nicht für Fortschritt und Challenges."
          value={values.name}
          error={errors.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      )}
      {source && <p className="text-muted text-sm">{source}</p>}

      <div className="flex items-center justify-between gap-4">
        <span id={`${id}-sets`} className="text-sm font-medium">
          Sätze
        </span>
        <div
          role="group"
          aria-labelledby={`${id}-sets`}
          className="bg-inset flex items-center rounded-card p-1"
        >
          <Button
            variant="secondary"
            size="sm"
            aria-label="Ein Satz weniger"
            disabled={values.setCount <= 1}
            onClick={() => set({ setCount: values.setCount - 1 })}
          >
            <Minus aria-hidden="true" className="size-4" />
          </Button>
          <output aria-live="polite" className="min-w-11 text-center font-semibold tabular-nums">
            {values.setCount}
          </output>
          <Button
            variant="secondary"
            size="sm"
            aria-label="Ein Satz mehr"
            disabled={values.setCount >= MAX_EXERCISE_SETS}
            onClick={() => set({ setCount: values.setCount + 1 })}
          >
            <Plus aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </div>

      <SegmentedControl
        label="Wiederholungen oder Zeit"
        options={measureOptions}
        value={values.measure}
        onChange={(measure) => set({ measure })}
        className="bg-inset"
      />
      <div className="grid grid-cols-2 gap-3">
        {values.measure === "reps" ? (
          <NumberField
            label="Wdh. (optional)"
            inputMode="numeric"
            placeholder="10"
            value={values.reps}
            error={errors.reps}
            onChange={(e) => set({ reps: e.target.value })}
          />
        ) : (
          <NumberField
            label="Dauer"
            inputMode="numeric"
            unit="s"
            placeholder="45"
            value={values.duration}
            error={errors.duration}
            onChange={(e) => set({ duration: e.target.value })}
          />
        )}
        <NumberField
          label="Gewicht (optional)"
          unit="kg"
          placeholder="0"
          value={values.weight}
          error={errors.weight}
          onChange={(e) => set({ weight: e.target.value })}
        />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium" aria-hidden="true">
          Pause
        </span>
        <SegmentedControl
          label="Pause"
          options={pauses.map((value) => ({ value: String(value), label: `${value} s` }))}
          value={values.pause}
          onChange={(pause) => set({ pause })}
          className="bg-inset flex-wrap"
        />
      </div>

      {option && (
        <div className="flex items-center justify-between gap-4">
          <span id={`${id}-counted`} className="text-sm font-medium">
            Für Fortschritt und Challenges zählen
          </span>
          <Switch
            checked={values.counted}
            labelledBy={`${id}-counted`}
            onChange={(counted) => set({ counted })}
          />
        </div>
      )}

      <Button type="submit" size="lg">
        <Plus aria-hidden="true" className="size-5" /> Übung hinzufügen
      </Button>
      {!option && (
        <Button variant="ghost" onClick={onBack}>
          Zurück zur Suche
        </Button>
      )}
    </form>
  );
}

interface AddExerciseDialogProps {
  logId: string;
  /** Katalogübungen, die schon im Training stehen. */
  usedIds: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (exercise: DraftExercise) => void;
}

/** Übung nur für dieses Training: erst suchen (oder frei eintragen), dann Sätze festlegen. */
export function AddExerciseDialog({
  logId,
  usedIds,
  open,
  onOpenChange,
  onAdd,
}: AddExerciseDialogProps) {
  // Schon mit dem Training laden, damit die Vorschläge im Studio auch ohne Netz da sind.
  useExerciseOptions(logId);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<{ option: ExerciseOption | null } | null>(null);

  const close = (o: boolean) => {
    if (!o) {
      setSearch("");
      setPicked(null);
    }
    onOpenChange(o);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Übung hinzufügen"
      description="Nur für dieses Training, dein Plan bleibt unverändert."
    >
      {picked ? (
        <AddExerciseForm
          option={picked.option}
          freeName={search.trim()}
          onBack={() => setPicked(null)}
          onAdd={(exercise) => {
            onAdd(exercise);
            close(false);
          }}
        />
      ) : (
        <ExerciseSearch
          logId={logId}
          value={search}
          onValueChange={setSearch}
          usedIds={usedIds}
          onSelect={(option) => setPicked({ option })}
          onCreateFree={() => setPicked({ option: null })}
        />
      )}
    </Dialog>
  );
}
