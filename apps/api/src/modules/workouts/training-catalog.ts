import type { Types } from "mongoose";

import { toPermissionsDto } from "../athletes/athlete-access";
import { visibleFilter } from "../exercises/exercise.service";
import { TrainingPlanModel, type StoredPlan } from "../plans/plan.model";
import { UserModel } from "../users/user.model";
import { WorkoutLogModel } from "./workout-log.model";

/**
 * Übungen, die ein Athlet einem Training spontan hinzufügen darf: globaler Katalog, alles aus
 * seinem aktiven Plan und alles, was er schon trainiert hat. Mit der Berechtigung `ownPlan` auch
 * der Katalog seines Coaches und seine privaten Übungen, wie unter `/exercises`.
 */
export async function loadTrainingCatalog(athleteId: Types.ObjectId) {
  const [athlete, plan, trained] = await Promise.all([
    UserModel.findById(athleteId),
    TrainingPlanModel.findOne({ athleteId, status: "active" }).lean<StoredPlan>(),
    WorkoutLogModel.aggregate<{ _id: Types.ObjectId; lastDate: string }>([
      { $match: { athleteId, status: "completed" } },
      { $unwind: "$stats" },
      { $group: { _id: "$stats.exerciseId", lastDate: { $max: "$date" } } },
      { $sort: { lastDate: -1, _id: 1 } },
    ]),
  ]);
  const ownCatalog = athlete?.coachId && toPermissionsDto(athlete).ownPlan;
  const planIds = (plan?.days ?? []).flatMap((day) => day.exercises.map((x) => x.exerciseId));
  return {
    plan,
    planIds,
    /** Zuletzt trainierte zuerst. */
    trained,
    visible: {
      $or: [
        ...visibleFilter({
          coachId: ownCatalog ? (athlete.coachId ?? null) : null,
          athleteId: ownCatalog ? athleteId : null,
        }).$or,
        { _id: { $in: [...planIds, ...trained.map((x) => x._id)] } },
      ],
    },
  };
}
