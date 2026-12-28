import {
  AVERAGE_DURATION_WORKOUTS,
  EXERCISE_LOG_LIMIT,
  MAX_CUSTOM_WORKOUT_EXERCISES,
  WORKOUT_BACKFILL_DAYS,
  WORKOUT_EDIT_DAYS,
  addDays,
  isoWeekOf,
  isoWeekStart,
  todayIsoDate,
  type CompleteWorkoutResponse,
  type ExerciseLogResponse,
  type PreviousPerformance,
  type WorkoutLog,
  type WorkoutLogListResponse,
  type WorkoutLogSummary,
  type skipWorkoutRequestSchema,
  type startWorkoutRequestSchema,
  type updateWorkoutRequestSchema,
  type workoutLogListQuerySchema,
} from "@athletept/shared";
import { Types } from "mongoose";
import type { z } from "zod";

import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors";
import type { AuthContext } from "../../types/express";
import { getAccessibleAthlete, getAthleteOfCoach } from "../athletes/athlete-access";
import { pastUpdates, updatesAfterWorkout } from "../challenges/challenge.service";
import { resolveMerged } from "../exercises/exercise-merge";
import { ExerciseModel } from "../exercises/exercise.model";
import { durationMinutes } from "../stats/activity.service";
import {
  WORKOUT_STATS_VERSION,
  computeWorkoutStats,
  findNewRecords,
} from "../stats/exercise-stats.service";
import { toWriteSourceDto, type WriteSourceInput } from "../api-keys/write-source";
import { toDayDtos } from "../plans/plan-content";
import type { StoredDay, StoredSet } from "../plans/plan-content.model";
import { TrainingPlanModel, type StoredPlan } from "../plans/plan.model";
import { loadTrainingCatalog } from "./training-catalog";
import {
  WorkoutLogModel,
  type StoredWorkoutExercise,
  type StoredWorkoutLog,
  type StoredWorkoutSet,
} from "./workout-log.model";

type StartInput = z.output<typeof startWorkoutRequestSchema>;
type SkipInput = z.output<typeof skipWorkoutRequestSchema>;
type UpdateInput = z.output<typeof updateWorkoutRequestSchema>;
type ListQuery = z.output<typeof workoutLogListQuerySchema>;

const DAY_MS = 86_400_000;

function editableUntil(log: StoredWorkoutLog) {
  return log.completedAt ? new Date(log.completedAt.getTime() + WORKOUT_EDIT_DAYS * DAY_MS) : null;
}

/** Laufende Protokolle immer, abgeschlossene und abgesagte bis `WORKOUT_EDIT_DAYS` danach. */
function isEditable(log: StoredWorkoutLog, now = new Date()) {
  if (log.status === "in_progress") return true;
  const until = editableUntil(log);
  return until !== null && now <= until;
}

function toSetDto(set: StoredWorkoutSet) {
  return {
    kind: set.kind,
    weightKg: set.weightKg ?? null,
    reps: set.reps ?? null,
    durationSeconds: set.durationSeconds ?? null,
    done: Boolean(set.done),
  };
}

export function toTargetDto(t: StoredSet) {
  return {
    kind: t.kind,
    repsMin: t.repsMin ?? null,
    repsMax: t.repsMax ?? null,
    durationSeconds: t.durationSeconds ?? null,
    weightKg: t.weightKg ?? null,
    rir: t.rir ?? null,
  };
}

export function toSummary(log: StoredWorkoutLog): WorkoutLogSummary {
  return {
    id: log._id.toString(),
    planId: log.planId.toString(),
    dayId: log.dayId.toString(),
    dayName: log.dayName,
    dayType: log.dayType,
    date: log.date,
    status: log.status,
    rating: log.rating ?? null,
    notes: log.notes ?? null,
    exerciseCount: log.exercises.length,
    doneSetCount: log.exercises.reduce(
      (sum, x) => sum + (x.skipped ? 0 : x.sets.filter((s) => s.done).length),
      0,
    ),
    completedAt: log.completedAt?.toISOString() ?? null,
    lastWriteVia: toWriteSourceDto(log.lastWriteVia),
  };
}

/**
 * Zuletzt geschaffte Sätze je Übung aus abgeschlossenen Protokollen bis einschließlich `date`
 * (ohne das Protokoll selbst). Zählt nur Übungen, die nicht ausgelassen wurden, mindestens
 * einen erledigten Satz haben, nicht abweichend (anderes Gerät/Gym) waren und zählen sollen.
 */
export async function previousPerformances(
  athleteId: Types.ObjectId,
  exerciseIds: readonly Types.ObjectId[],
  date: string,
  excludeLogId: Types.ObjectId | null,
) {
  const rows = await WorkoutLogModel.aggregate<{
    _id: Types.ObjectId;
    date: string;
    sets: StoredWorkoutSet[];
  }>([
    {
      $match: {
        athleteId,
        status: "completed",
        date: { $lte: date },
        "exercises.exerciseId": { $in: exerciseIds },
        ...(excludeLogId ? { _id: { $ne: excludeLogId } } : {}),
      },
    },
    { $unwind: "$exercises" },
    {
      $match: {
        "exercises.exerciseId": { $in: exerciseIds },
        "exercises.skipped": false,
        // Ältere Protokolle haben das Feld nicht.
        "exercises.deviating": { $ne: true },
        "exercises.counted": { $ne: false },
        "exercises.sets.done": true,
      },
    },
    { $sort: { date: -1, completedAt: -1 } },
    {
      $group: {
        _id: "$exercises.exerciseId",
        date: { $first: "$date" },
        sets: { $first: "$exercises.sets" },
      },
    },
  ]);
  return new Map<string, PreviousPerformance>(
    rows.map((row) => [
      row._id.toString(),
      { date: row.date, sets: row.sets.filter((s) => s.done).map(toSetDto) },
    ]),
  );
}

/**
 * Die letzten `EXERCISE_LOG_LIMIT` abgeschlossenen Einheiten einer Übung aus allen Plänen, für
 * den Plan-Editor. Gleicher Zugriff wie auf die Pläne: der Coach oder der Athlet mit `ownPlan`.
 */
export async function getExerciseLog(
  auth: AuthContext,
  athleteId: string,
  exerciseId: string,
): Promise<ExerciseLogResponse> {
  await getAccessibleAthlete(auth, athleteId, "ownPlan");
  const exercise = new Types.ObjectId(exerciseId);
  const rows = await WorkoutLogModel.aggregate<{
    _id: Types.ObjectId;
    date: string;
    exercise: StoredWorkoutExercise;
  }>([
    {
      $match: {
        athleteId: new Types.ObjectId(athleteId),
        status: "completed",
        "exercises.exerciseId": exercise,
      },
    },
    { $unwind: "$exercises" },
    {
      $match: {
        "exercises.exerciseId": exercise,
        "exercises.skipped": false,
        "exercises.counted": { $ne: false },
        "exercises.sets.done": true,
      },
    },
    { $sort: { date: -1, completedAt: -1 } },
    { $limit: EXERCISE_LOG_LIMIT },
    { $project: { date: 1, exercise: "$exercises" } },
  ]);
  return {
    items: rows.map((row) => ({
      logId: row._id.toString(),
      date: row.date,
      targets: row.exercise.targets.map(toTargetDto),
      sets: row.exercise.sets.map(toSetDto),
      deviating: Boolean(row.exercise.deviating),
      notes: row.exercise.notes ?? null,
    })),
  };
}

async function toLogDto(log: StoredWorkoutLog, viewer: "athlete" | "coach"): Promise<WorkoutLog> {
  const previous =
    log.status === "skipped"
      ? new Map<string, PreviousPerformance>()
      : await previousPerformances(
          log.athleteId,
          log.exercises.flatMap((x) => (x.exerciseId ? [x.exerciseId] : [])),
          log.date,
          log._id,
        );
  const until = editableUntil(log);
  return {
    id: log._id.toString(),
    athleteId: log.athleteId.toString(),
    planId: log.planId.toString(),
    planRevision: log.planRevision,
    dayId: log.dayId.toString(),
    dayName: log.dayName,
    dayType: log.dayType,
    date: log.date,
    status: log.status,
    exercises: log.exercises.map((x) => ({
      id: x._id.toString(),
      custom: !x.planExerciseId,
      counted: x.counted !== false,
      planExerciseId: x.planExerciseId?.toString() ?? null,
      exerciseId: x.exerciseId?.toString() ?? null,
      exerciseName: x.exerciseName,
      restSeconds: x.restSeconds ?? null,
      planNotes: x.planNotes ?? null,
      targets: x.targets.map(toTargetDto),
      skipped: Boolean(x.skipped),
      deviating: Boolean(x.deviating),
      notes: x.notes ?? null,
      sets: x.sets.map(toSetDto),
      previous: (x.exerciseId && previous.get(x.exerciseId.toString())) ?? null,
    })),
    rating: log.rating ?? null,
    notes: log.notes ?? null,
    revision: log.revision,
    startedAt: log.startedAt.toISOString(),
    completedAt: log.completedAt?.toISOString() ?? null,
    editableUntil: until?.toISOString() ?? null,
    editable: viewer === "athlete" && isEditable(log),
    lastWriteVia: toWriteSourceDto(log.lastWriteVia),
    createdAt: log.createdAt.toISOString(),
    updatedAt: log.updatedAt.toISOString(),
  };
}

/** Kalendertag prüfen: nicht in der Zukunft, höchstens `WORKOUT_BACKFILL_DAYS` zurück. */
function resolveDate(date: string | undefined) {
  const today = todayIsoDate();
  if (date === undefined) return today;
  if (date > today) {
    throw new ValidationError([{ path: "date", message: "Das Datum liegt in der Zukunft" }]);
  }
  if (date < addDays(today, -WORKOUT_BACKFILL_DAYS)) {
    throw new ValidationError([
      { path: "date", message: `Höchstens ${WORKOUT_BACKFILL_DAYS} Tage zurück` },
    ]);
  }
  return date;
}

/** Aktiver Plan und Tag daraus. Protokolliert wird nur nach dem aktiven Plan. */
async function findActiveDay(athleteId: string, dayId: string) {
  const plan = await TrainingPlanModel.findOne({ athleteId, status: "active" }).lean<StoredPlan>();
  if (!plan) {
    throw new ConflictError("Du hast noch keinen aktiven Trainingsplan.", "no_active_plan");
  }
  const day = plan.days.find((d) => d._id.toString() === dayId);
  if (!day) throw new NotFoundError("Trainingstag nicht gefunden");
  return { plan, day };
}

function workoutInProgress() {
  return new ConflictError(
    "Es läuft schon ein Training. Schließe es ab oder verwirf es, bevor du ein neues startest.",
    "workout_in_progress",
  );
}

/** Obergrenze an Protokollen je Athlet und Kalendertag (alle Status). Bremst Massenanlage. */
const MAX_WORKOUTS_PER_DAY = 20;

/** Übungen des Tages mit Vorgaben; vorbefüllt mit Plangewicht (sonst letztem Gewicht). */
async function exercisesFromDay(
  athleteId: Types.ObjectId,
  day: StoredDay,
  date: string,
): Promise<Omit<StoredWorkoutExercise, "_id">[]> {
  const previous = await previousPerformances(
    athleteId,
    day.exercises.map((x) => x.exerciseId),
    date,
    null,
  );
  const [dto] = toDayDtos([day]);
  return day.exercises.map((entry, e) => {
    const targets = dto!.exercises[e]!.sets;
    const last = previous.get(entry.exerciseId.toString())?.sets ?? [];
    return {
      planExerciseId: entry._id,
      exerciseId: entry.exerciseId,
      exerciseName: entry.exerciseName,
      restSeconds: entry.restSeconds ?? null,
      planNotes: entry.notes ?? null,
      targets,
      skipped: false,
      deviating: false,
      notes: null,
      sets: targets.map((target, i) => ({
        kind: target.kind,
        weightKg: target.weightKg ?? last[i]?.weightKg ?? null,
        reps: target.repsMax,
        durationSeconds: target.durationSeconds,
        done: false,
      })),
    };
  });
}

export async function findOwnLog(athleteId: string, logId: string) {
  const log = await WorkoutLogModel.findOne({ _id: logId, athleteId }).lean<StoredWorkoutLog>();
  if (!log) throw new NotFoundError("Training nicht gefunden");
  return log;
}

async function reload(logId: Types.ObjectId) {
  const log = await WorkoutLogModel.findById(logId).lean<StoredWorkoutLog>();
  if (!log) throw new NotFoundError("Training nicht gefunden");
  return log;
}

/** Startet ein Training nach einem Tag des aktiven Plans. Es darf nur eines gleichzeitig laufen. */
export async function startWorkout(
  athleteId: string,
  input: StartInput,
  via: WriteSourceInput = null,
) {
  const date = resolveDate(input.date);
  const { plan, day } = await findActiveDay(athleteId, input.dayId);
  if (await WorkoutLogModel.exists({ athleteId, status: "in_progress" })) {
    throw workoutInProgress();
  }
  // Obergrenze an Protokollen je Athlet und Tag: Ein Athlet kann sich sonst mit frei datierten,
  // erledigten Trainings unbegrenzt Logs anlegen und darüber die Neuberechnung von
  // System-Challenges (die über die Logs aller Teilnehmer läuft) für alle Nutzer verteuern.
  if ((await WorkoutLogModel.countDocuments({ athleteId, date })) >= MAX_WORKOUTS_PER_DAY) {
    throw new ConflictError(
      `Höchstens ${MAX_WORKOUTS_PER_DAY} Trainings pro Tag.`,
      "workout_day_limit",
    );
  }
  const athleteObjectId = new Types.ObjectId(athleteId);
  let created;
  try {
    created = await WorkoutLogModel.create({
      athleteId,
      planId: plan._id,
      planRevision: plan.revision,
      dayId: day._id,
      dayName: day.name,
      dayType: day.type,
      date,
      status: "in_progress",
      exercises: await exercisesFromDay(athleteObjectId, day, date),
      startedAt: new Date(),
      lastWriteVia: via,
    });
  } catch (error) {
    // Zwei Starts gleichzeitig: der eindeutige Index lässt nur einen durch.
    if ((error as { code?: number }).code === 11000) throw workoutInProgress();
    throw error;
  }
  return toLogDto(await reload(created._id), "athlete");
}

/** Sagt einen Trainingstag ab. Pro Tag und Woche nur, solange er weder erledigt noch abgesagt ist. */
export async function skipWorkout(
  athleteId: string,
  input: SkipInput,
  via: WriteSourceInput = null,
) {
  const date = resolveDate(input.date);
  const { plan, day } = await findActiveDay(athleteId, input.dayId);
  const start = isoWeekStart(isoWeekOf(date));
  const already = await WorkoutLogModel.exists({
    athleteId,
    dayId: day._id,
    status: { $in: ["completed", "skipped"] },
    date: { $gte: start, $lte: addDays(start, 6) },
  });
  if (already) {
    throw new ConflictError(
      `„${day.name}“ ist in dieser Woche schon erledigt oder abgesagt.`,
      "workout_already_logged",
    );
  }
  const now = new Date();
  const created = await WorkoutLogModel.create({
    athleteId,
    planId: plan._id,
    planRevision: plan.revision,
    dayId: day._id,
    dayName: day.name,
    dayType: day.type,
    date,
    status: "skipped",
    exercises: [],
    notes: input.notes,
    startedAt: now,
    completedAt: now,
    lastWriteVia: via,
  });
  return toLogDto(await reload(created._id), "athlete");
}

export async function getMyWorkout(athleteId: string, logId: string) {
  return toLogDto(await findOwnLog(athleteId, logId), "athlete");
}

function workoutConflict() {
  return new ConflictError(
    "Das Training wurde inzwischen an anderer Stelle geändert. Lade es neu.",
    "workout_conflict",
  );
}

function assertEditable(log: StoredWorkoutLog) {
  if (log.status === "skipped") {
    throw new ConflictError(
      "Abgesagte Trainings lassen sich nicht bearbeiten. Nimm die Absage zurück, um zu trainieren.",
      "workout_skipped",
    );
  }
  if (!isEditable(log)) {
    throw new ConflictError(
      `Trainings lassen sich nur ${WORKOUT_EDIT_DAYS} Tage nach dem Abschließen ändern.`,
      "workout_locked",
    );
  }
}

/** Neue spontane Übung: ohne Planeintrag, alles Weitere setzt `custom`. */
function customExercise(id: string): StoredWorkoutExercise {
  return {
    _id: new Types.ObjectId(id),
    planExerciseId: null,
    exerciseId: null,
    exerciseName: "",
    restSeconds: null,
    planNotes: null,
    targets: [],
    skipped: false,
    deviating: false,
    notes: null,
    sets: [],
  };
}

type CatalogLink = Pick<StoredWorkoutExercise, "exerciseId" | "exerciseName">;

/**
 * Verknüpfung spontaner Übungen mit dem Katalog, je ID im Protokoll. Ersetzte Übungen werden auf
 * ihre Nachfolgerin umgeleitet. Was der Athlet nicht (mehr) sieht, fehlt in der Map und wird damit
 * zur freien Übung. Bestehende Verknüpfungen bleiben ohne neue Prüfung.
 */
async function linkCustomExercises(log: StoredWorkoutLog, input: UpdateInput) {
  const stored = new Map(log.exercises.map((x) => [x._id.toString(), x]));
  const links = new Map<string, CatalogLink>();
  const changed: { id: string; exerciseId: string }[] = [];
  for (const { id, custom } of input.exercises) {
    if (!custom || custom.exerciseId === null) continue;
    const base = stored.get(id);
    const kept = base?.exerciseId?.toString();
    if (base && kept && (custom.exerciseId === undefined || custom.exerciseId === kept)) {
      links.set(id, base);
    } else if (custom.exerciseId) {
      changed.push({ id, exerciseId: custom.exerciseId });
    }
  }
  if (changed.length === 0) return links;

  const redirects = await resolveMerged(changed.map((x) => x.exerciseId));
  const current = (exerciseId: string) => redirects.get(exerciseId) ?? exerciseId;
  const { visible } = await loadTrainingCatalog(log.athleteId);
  const exercises = await ExerciseModel.find(
    { $and: [visible, { _id: { $in: changed.map((x) => current(x.exerciseId)) } }] },
    { name: 1 },
  );
  const byId = new Map(exercises.map((x) => [x._id.toString(), x]));
  for (const { id, exerciseId } of changed) {
    const exercise = byId.get(current(exerciseId));
    if (exercise) links.set(id, { exerciseId: exercise._id, exerciseName: exercise.name });
  }
  return links;
}

/**
 * Übernimmt die Eingaben in der Reihenfolge der Anfrage. Übungen aus dem Plan müssen alle dabei
 * sein; Art und Vorgabe ihrer Sätze bleiben vom Server (Index in `targets`). Spontane Übungen
 * übernehmen Pause und Vorgabe aus `custom`, den Namen aus dem Katalog (`links`) oder `custom`.
 */
function applyInput(
  log: StoredWorkoutLog,
  input: UpdateInput,
  links: ReadonlyMap<string, CatalogLink>,
) {
  const stored = new Map(log.exercises.map((x) => [x._id.toString(), x]));
  const ids = new Set(input.exercises.map((x) => x.id));
  const matches =
    ids.size === input.exercises.length &&
    log.exercises.every((x) => !x.planExerciseId || ids.has(x._id.toString())) &&
    input.exercises.every((entry) => {
      const existing = stored.get(entry.id);
      // Neue Übungen nur mit `custom`, Plan-Übungen nie mit.
      return existing ? !(existing.planExerciseId && entry.custom) : Boolean(entry.custom);
    });
  if (!matches) {
    throw new ValidationError([
      { path: "exercises", message: "Die Übungen passen nicht zu diesem Training" },
    ]);
  }
  // Alle resultierenden spontanen Übungen zählen (ohne Planeintrag), nicht nur die Einträge mit
  // `custom`: Eine bereits gespeicherte spontane Übung ohne `custom` würde sonst nicht mitgezählt.
  const spontaneousCount = input.exercises.filter((entry) => {
    const existing = stored.get(entry.id);
    return existing ? !existing.planExerciseId : true;
  }).length;
  if (spontaneousCount > MAX_CUSTOM_WORKOUT_EXERCISES) {
    throw new ValidationError([
      {
        path: "exercises",
        message: `Höchstens ${MAX_CUSTOM_WORKOUT_EXERCISES} zusätzliche Übungen pro Training`,
      },
    ]);
  }
  const exercises = input.exercises.map((entry) => {
    const base = stored.get(entry.id) ?? customExercise(entry.id);
    const exercise = entry.custom
      ? {
          ...base,
          exerciseId: links.get(entry.id)?.exerciseId ?? null,
          exerciseName: links.get(entry.id)?.exerciseName ?? entry.custom.name,
          counted: entry.custom.counted ?? base.counted ?? true,
          restSeconds: entry.custom.restSeconds,
          targets: entry.custom.targets,
        }
      : base;
    return {
      ...exercise,
      skipped: entry.skipped,
      deviating: entry.deviating,
      notes: entry.notes,
      sets: entry.sets.map((set, i) => ({
        kind: exercise.targets[i]?.kind ?? "working",
        weightKg: set.weightKg,
        reps: set.reps,
        durationSeconds: set.durationSeconds,
        done: set.done,
      })),
    };
  });
  return { exercises, rating: input.rating, notes: input.notes };
}

async function saveLog(
  log: StoredWorkoutLog,
  input: UpdateInput,
  via: WriteSourceInput,
  extra: Partial<Pick<StoredWorkoutLog, "status" | "completedAt">> = {},
) {
  if (log.revision !== input.revision) throw workoutConflict();
  const applied = applyInput(log, input, await linkCustomExercises(log, input));
  const result = await WorkoutLogModel.updateOne(
    { _id: log._id, revision: input.revision },
    {
      $set: {
        ...applied,
        ...extra,
        lastWriteVia: via,
        stats: computeWorkoutStats(applied.exercises),
        statsVersion: WORKOUT_STATS_VERSION,
      },
      $inc: { revision: 1 },
    },
  );
  if (result.matchedCount === 0) throw workoutConflict();
  return toLogDto(await reload(log._id), "athlete");
}

/** Zwischenspeichern bzw. Korrigieren. Der Status bleibt. */
export async function updateMyWorkout(
  athleteId: string,
  logId: string,
  input: UpdateInput,
  via: WriteSourceInput = null,
) {
  const log = await findOwnLog(athleteId, logId);
  assertEditable(log);
  return saveLog(log, input, via);
}

type CompletedLog = Pick<StoredWorkoutLog, "_id" | "completedAt">;

/** Durchschnittliche Dauer der letzten vor `log` abgeschlossenen Trainings, ohne Ausreißer. */
async function averageDurationMinutes(athleteId: string, log: CompletedLog) {
  const logs = await WorkoutLogModel.find(
    { athleteId, status: "completed", completedAt: { $lt: log.completedAt } },
    { startedAt: 1, completedAt: 1 },
  )
    .sort({ completedAt: -1 })
    .limit(AVERAGE_DURATION_WORKOUTS)
    .lean<Pick<StoredWorkoutLog, "startedAt" | "completedAt">[]>();
  const minutes = logs.map(durationMinutes).filter((m) => m !== null);
  if (minutes.length === 0) return null;
  return Math.round(minutes.reduce((sum, m) => sum + m, 0) / minutes.length);
}

/**
 * Begrenzt die Abschluss-Antwort für API-Key-Zugriffe auf den zugesagten Scope: Challenge-Daten
 * (fremde Rangliste, Teamwerte) bleiben weg, Bestwerte nur mit `stats:read`.
 */
export function restrictCompletionForApiKey(
  result: CompleteWorkoutResponse,
  auth: AuthContext,
): CompleteWorkoutResponse {
  if (!auth.apiKey) return result;
  return {
    ...result,
    newRecords: auth.apiKey.scopes.includes("stats:read") ? result.newRecords : [],
    challenges: [],
  };
}

/** Speichert den letzten Stand, schließt das Training ab und meldet neue Bestwerte. */
export async function completeMyWorkout(
  athleteId: string,
  logId: string,
  input: UpdateInput,
  via: WriteSourceInput = null,
): Promise<CompleteWorkoutResponse> {
  const log = await findOwnLog(athleteId, logId);
  if (log.status !== "in_progress") {
    throw new ConflictError("Das Training ist bereits abgeschlossen.", "workout_not_in_progress");
  }
  const completedAt = new Date();
  const completed = await saveLog(log, input, via, { status: "completed", completedAt });
  const completedLog = { _id: log._id, completedAt };
  const [newRecords, average, challenges] = await Promise.all([
    findNewRecords(athleteId, completedLog),
    averageDurationMinutes(athleteId, completedLog),
    updatesAfterWorkout(athleteId, log),
  ]);
  if (challenges.length > 0) {
    await WorkoutLogModel.updateOne(
      { _id: log._id },
      { $set: { challengeUpdates: challenges } },
      { timestamps: false },
    );
  }
  return { ...completed, newRecords, averageDurationMinutes: average, challenges };
}

/**
 * Abschluss-Bildschirm eines früheren Trainings, auf dem Stand von damals: Bestwerte und übliche
 * Dauer aus den davor abgeschlossenen Trainings (Korrekturen zählen mit), Challenges wie gemeldet.
 */
export async function getMyWorkoutCompletion(
  athleteId: string,
  logId: string,
): Promise<CompleteWorkoutResponse> {
  const log = await findOwnLog(athleteId, logId);
  if (log.status !== "completed") {
    throw new ConflictError("Das Training ist nicht abgeschlossen.", "workout_not_completed");
  }
  const [dto, newRecords, average, challenges] = await Promise.all([
    toLogDto(log, "athlete"),
    findNewRecords(athleteId, log),
    averageDurationMinutes(athleteId, log),
    pastUpdates(athleteId, log.challengeUpdates ?? []),
  ]);
  return { ...dto, newRecords, averageDurationMinutes: average, challenges };
}

/** Verwirft ein laufendes Training oder nimmt eine Absage zurück. Erledigtes bleibt. */
export async function deleteMyWorkout(athleteId: string, logId: string) {
  const log = await findOwnLog(athleteId, logId);
  if (log.status === "completed") {
    throw new ConflictError(
      "Abgeschlossene Trainings lassen sich nicht löschen.",
      "workout_completed",
    );
  }
  if (!isEditable(log)) {
    throw new ConflictError(
      `Absagen lassen sich nur ${WORKOUT_EDIT_DAYS} Tage lang zurücknehmen.`,
      "workout_locked",
    );
  }
  await WorkoutLogModel.deleteOne({ _id: log._id });
}

/** Coaches sehen nur abgeschlossene und abgesagte Trainings, keine laufenden. */
const visibleToCoach = { status: { $ne: "in_progress" as const } };

async function listLogs(
  filter: { athleteId: string; status?: (typeof visibleToCoach)["status"] },
  query: ListQuery,
) {
  const [items, total] = await Promise.all([
    WorkoutLogModel.find(filter)
      .sort({ date: -1, startedAt: -1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean<StoredWorkoutLog[]>(),
    WorkoutLogModel.countDocuments(filter),
  ]);
  return { items: items.map(toSummary), total } satisfies WorkoutLogListResponse;
}

export async function listMyWorkouts(athleteId: string, query: ListQuery) {
  return listLogs({ athleteId }, query);
}

export async function listAthleteWorkouts(coachId: string, athleteId: string, query: ListQuery) {
  await getAthleteOfCoach(coachId, athleteId);
  return listLogs({ athleteId, ...visibleToCoach }, query);
}

export async function getAthleteWorkout(coachId: string, athleteId: string, logId: string) {
  await getAthleteOfCoach(coachId, athleteId);
  const log = await WorkoutLogModel.findOne({
    _id: logId,
    athleteId,
    ...visibleToCoach,
  }).lean<StoredWorkoutLog>();
  if (!log) throw new NotFoundError("Training nicht gefunden");
  return toLogDto(log, "coach");
}
