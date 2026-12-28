import type { ExerciseOption, ExerciseOptionsResponse } from "@athletept/shared";
import type { Types } from "mongoose";

import { ExerciseModel, toExerciseDto } from "../exercises/exercise.model";
import { searchExercises } from "../exercises/exercise.service";
import type { StoredPlan } from "../plans/plan.model";
import { loadTrainingCatalog } from "./training-catalog";
import { findOwnLog, previousPerformances, toTargetDto } from "./workout.service";

/** So viele zuletzt trainierte Übungen werden ohne Suchbegriff vorgeschlagen. */
const RECENT_LIMIT = 10;
const SEARCH_LIMIT = 20;

/** Vorgabe aus dem Plan, bevorzugt von einem anderen Tag als dem gerade trainierten. */
function planInfo(
  plan: StoredPlan | null,
  exerciseId: string,
  dayId: Types.ObjectId,
): ExerciseOption["plan"] {
  const planned = (plan?.days ?? []).flatMap((day) => {
    const entry = day.exercises.find((x) => x.exerciseId.toString() === exerciseId);
    return entry ? [{ day, entry }] : [];
  });
  const source = planned.find(({ day }) => !day._id.equals(dayId)) ?? planned[0];
  if (!source) return null;
  return {
    dayNames: planned.map(({ day }) => day.name),
    restSeconds: source.entry.restSeconds ?? null,
    targets: source.entry.sets.map(toTargetDto),
  };
}

/** Übungen zum spontanen Hinzufügen: Treffer zur Suche, sonst aus dem Plan und zuletzt trainiert. */
export async function listExerciseOptions(
  athleteId: string,
  logId: string,
  search?: string,
): Promise<ExerciseOptionsResponse> {
  const log = await findOwnLog(athleteId, logId);
  const { plan, planIds, trained, visible } = await loadTrainingCatalog(log.athleteId);
  // Archivierte Übungen nur, solange sie noch im aktiven Plan stehen.
  const available = {
    $and: [visible, { $or: [{ archivedAt: null }, { _id: { $in: planIds } }] }],
    mergedIntoId: null,
  };

  let exercises;
  if (search) {
    exercises = (await searchExercises(available, { search, page: 1, pageSize: SEARCH_LIMIT }))
      .items;
  } else {
    const inLog = new Set(log.exercises.map((x) => x.exerciseId?.toString()));
    const isNew = (id: string) => !inLog.has(id);
    const fromPlan = [...new Set(planIds.map(String))].filter(isNew);
    const found = await ExerciseModel.find({
      $and: [available, { _id: { $in: [...fromPlan, ...trained.map((x) => x._id)] } }],
    });
    const byId = new Map(found.map((x) => [x._id.toString(), x]));
    const pick = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []);
    const recent = trained
      .map((x) => x._id.toString())
      .filter((id) => isNew(id) && !fromPlan.includes(id));
    exercises = [...pick(fromPlan), ...pick(recent).slice(0, RECENT_LIMIT)];
  }

  const previous = await previousPerformances(
    log.athleteId,
    exercises.map((x) => x._id),
    log.date,
    log._id,
  );
  const lastDates = new Map(trained.map((x) => [x._id.toString(), x.lastDate]));
  return {
    items: exercises.map((exercise) => {
      const { id, name, scope, primaryMuscles, secondaryMuscles } = toExerciseDto(exercise);
      return {
        id,
        name,
        scope,
        primaryMuscles,
        secondaryMuscles,
        plan: planInfo(plan, id, log.dayId),
        lastDate: lastDates.get(id) ?? null,
        previous: previous.get(id) ?? null,
      };
    }),
  };
}
