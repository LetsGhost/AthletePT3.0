import type { ClientSession, Types } from "mongoose";

import { ApiKeyAuditModel, ApiKeyModel } from "../api-keys/api-key.model";
import { SessionModel } from "../auth/session.model";
import { ChallengeEntryModel, ChallengeModel } from "../challenges/challenge.model";
import { NotificationModel } from "../notifications/notification.model";
import { ExerciseNoticeModel } from "../exercises/exercise-notice.model";
import { ExerciseModel } from "../exercises/exercise.model";
import { TrainingPlanModel, TrainingPlanVersionModel } from "../plans/plan.model";
import { UserModel } from "../users/user.model";
import { UserTokenModel } from "../users/user-token.model";
import { WeeklyActivitiesModel, WorkoutLogModel } from "../workouts/workout-log.model";
import { AthleteProfileModel } from "./athlete-profile.model";

/**
 * Löscht alle Daten eines Athleten (DSGVO: Recht auf Löschung). Jedes Modul, das
 * Athletendaten speichert, muss hier ergänzt werden.
 */
export async function deleteAllAthleteData(athleteId: Types.ObjectId, session: ClientSession) {
  await WorkoutLogModel.deleteMany({ athleteId }, { session });
  await WeeklyActivitiesModel.deleteMany({ athleteId }, { session });
  await ChallengeEntryModel.deleteMany({ athleteId }, { session });
  await ChallengeModel.updateMany(
    { participantIds: athleteId },
    { $pull: { participantIds: athleteId } },
    { session },
  );
  // Auch aus festgeschriebenen Ergebnissen. Plätze und Sieger der anderen bleiben, wie gemeldet.
  await ChallengeModel.updateMany(
    { "result.standings.athleteId": athleteId.toString() },
    {
      $pull: {
        "result.standings": { athleteId: athleteId.toString() },
        "result.daily": { athleteId: athleteId.toString() },
      },
    },
    { session },
  );
  // Offene Einladungen an ihn verfallen, eigene Herausforderungen bleiben ohne Absender.
  await ChallengeModel.updateMany(
    { "invite.athleteId": athleteId },
    { $set: { "invite.athleteId": null } },
    { session },
  );
  await ChallengeModel.updateMany(
    { createdById: athleteId },
    { $set: { createdById: null } },
    { session },
  );
  await NotificationModel.deleteMany({ userId: athleteId }, { session });
  await TrainingPlanVersionModel.deleteMany({ athleteId }, { session });
  await TrainingPlanModel.deleteMany({ athleteId }, { session });
  await AthleteProfileModel.deleteMany({ athleteId }, { session });
  // Private Übungen verwenden nur seine eigenen Pläne und Protokolle, übernommene gehören dem Coach.
  await ExerciseModel.deleteMany({ ownerAthleteId: athleteId }, { session });
  await ExerciseNoticeModel.deleteMany({ recipientId: athleteId }, { session });
  await UserTokenModel.deleteMany({ userId: athleteId }, { session });
  await SessionModel.deleteMany({ userId: athleteId }, { session });
  await ApiKeyAuditModel.deleteMany({ userId: athleteId }, { session });
  await ApiKeyModel.deleteMany({ userId: athleteId }, { session });
  await UserModel.deleteOne({ _id: athleteId }, { session });
}
