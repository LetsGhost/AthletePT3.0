import {
  addDays,
  isoWeekOf,
  isoWeekStart,
  todayIsoDate,
  type WeekDayStatus,
  type WeekView,
  type WeeklyActivitiesResponse,
  type WorkoutLogSummary,
} from "@athletept/shared";
import { Types } from "mongoose";

import type { AuthContext } from "../../types/express";
import { toWriteSourceDto, type StoredWriteSource } from "../api-keys/write-source";
import { getAccessibleAthlete, getAthleteOfCoach } from "../athletes/athlete-access";
import { TrainingPlanModel, type StoredPlan } from "../plans/plan.model";
import { WeeklyActivitiesModel, WorkoutLogModel, type StoredWorkoutLog } from "./workout-log.model";
import { toSummary } from "./workout.service";

/** Obergrenze an Protokollen, die eine Wochenansicht liest. Eine Woche hat real sehr wenige. */
const MAX_WEEK_LOGS = 200;

/** Protokoll einer Woche als Zusammenfassung: Zählwerte kommen aus der DB, nicht aus dem Inhalt. */
interface WeekLogProjection {
  _id: Types.ObjectId;
  planId: Types.ObjectId;
  dayId: Types.ObjectId;
  dayName: string;
  dayType: StoredWorkoutLog["dayType"];
  date: string;
  status: StoredWorkoutLog["status"];
  rating: number | null;
  notes: string | null;
  exerciseCount: number;
  doneSetCount: number;
  completedAt: Date | null;
  lastWriteVia: StoredWriteSource | null;
}

function projectionToSummary(log: WeekLogProjection): WorkoutLogSummary {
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
    exerciseCount: log.exerciseCount,
    doneSetCount: log.doneSetCount,
    completedAt: log.completedAt?.toISOString() ?? null,
    lastWriteVia: toWriteSourceDto(log.lastWriteVia),
  };
}

/**
 * Liest die Protokolle einer Woche als Zusammenfassung. exerciseCount und doneSetCount werden in
 * der DB berechnet, damit nicht der vollständige Inhalt jedes Protokolls geladen wird (nur die
 * Zählwerte kommen in die Antwort).
 */
async function loadWeekSummaries(
  athleteId: string | Types.ObjectId,
  startDate: string,
  endDate: string,
  statusFilter: Record<string, unknown>,
): Promise<WorkoutLogSummary[]> {
  const rows = await WorkoutLogModel.aggregate<WeekLogProjection>([
    {
      $match: {
        athleteId: new Types.ObjectId(athleteId),
        date: { $gte: startDate, $lte: endDate },
        ...statusFilter,
      },
    },
    { $sort: { date: 1, startedAt: 1 } },
    { $limit: MAX_WEEK_LOGS },
    {
      $project: {
        planId: 1,
        dayId: 1,
        dayName: 1,
        dayType: 1,
        date: 1,
        status: 1,
        rating: 1,
        notes: 1,
        completedAt: 1,
        lastWriteVia: 1,
        exerciseCount: { $size: { $ifNull: ["$exercises", []] } },
        doneSetCount: {
          $reduce: {
            input: { $ifNull: ["$exercises", []] },
            initialValue: 0,
            in: {
              $add: [
                "$$value",
                {
                  $cond: [
                    { $eq: ["$$this.skipped", true] },
                    0,
                    {
                      $size: {
                        $filter: {
                          input: { $ifNull: ["$$this.sets", []] },
                          as: "s",
                          cond: { $eq: ["$$s.done", true] },
                        },
                      },
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  ]);
  return rows.map(projectionToSummary);
}

const EMPTY_WEEK: (string | null)[] = Array.from({ length: 7 }, () => null);

async function loadActivities(athleteId: string | Types.ObjectId) {
  const doc = await WeeklyActivitiesModel.findOne({ athleteId }).lean<{ activities: string[] }>();
  return EMPTY_WEEK.map((empty, i) => doc?.activities[i] ?? empty);
}

function dayStatus(logs: readonly Pick<WorkoutLogSummary, "status">[]): WeekDayStatus {
  if (logs.some((l) => l.status === "completed")) return "completed";
  if (logs.some((l) => l.status === "skipped")) return "skipped";
  if (logs.some((l) => l.status === "in_progress")) return "in_progress";
  return "open";
}

/**
 * Berechnet die Woche aus dem aktiven Plan und den Protokollen der ISO-Woche. Es wird nichts
 * gespeichert, deshalb braucht es keinen wöchentlichen Reset.
 */
async function buildWeek(
  athleteId: string,
  week: string | undefined,
  viewer: "athlete" | "coach",
): Promise<WeekView> {
  const today = todayIsoDate();
  const resolvedWeek = week ?? isoWeekOf(today);
  const startDate = isoWeekStart(resolvedWeek);
  const endDate = addDays(startDate, 6);
  const statusFilter = viewer === "coach" ? { status: { $ne: "in_progress" as const } } : {};

  const [plan, logs, activities, inProgress] = await Promise.all([
    TrainingPlanModel.findOne({ athleteId, status: "active" }).lean<StoredPlan>(),
    loadWeekSummaries(athleteId, startDate, endDate, statusFilter),
    loadActivities(athleteId),
    viewer === "athlete"
      ? WorkoutLogModel.findOne({ athleteId, status: "in_progress" }).lean<StoredWorkoutLog>()
      : null,
  ]);

  // Feste Wochentage in Wochenreihenfolge, flexible Tage am Ende (in Planreihenfolge).
  const planDays = [...(plan?.days ?? [])].sort((a, b) => (a.weekday ?? 8) - (b.weekday ?? 8));
  const planDayIds = new Set(planDays.map((d) => d._id.toString()));
  const days = planDays.map((day) => {
    const dayIdStr = day._id.toString();
    const dayLogs = logs.filter((l) => l.dayId === dayIdStr);
    return {
      dayId: dayIdStr,
      name: day.name,
      type: day.type,
      weekday: day.weekday ?? null,
      status: dayStatus(dayLogs),
      logs: dayLogs,
    };
  });

  return {
    week: resolvedWeek,
    startDate,
    endDate,
    today,
    plan: plan ? { id: plan._id.toString(), name: plan.name } : null,
    days,
    otherLogs: logs.filter((l) => !planDayIds.has(l.dayId)),
    activities,
    completedCount: days.filter((d) => d.status === "completed").length,
    plannedCount: days.length,
    inProgress: inProgress ? toSummary(inProgress) : null,
  };
}

export function getMyWeek(athleteId: string, week: string | undefined) {
  return buildWeek(athleteId, week, "athlete");
}

export async function getAthleteWeek(coachId: string, athleteId: string, week: string | undefined) {
  await getAthleteOfCoach(coachId, athleteId);
  return buildWeek(athleteId, week, "coach");
}

/** Coach oder der Athlet selbst mit der Berechtigung `ownWeek`. */
export async function updateWeeklyActivities(
  auth: AuthContext,
  athleteId: string,
  activities: (string | null)[],
): Promise<WeeklyActivitiesResponse> {
  const athlete = await getAccessibleAthlete(auth, athleteId, "ownWeek");
  await WeeklyActivitiesModel.updateOne(
    { athleteId: athlete._id },
    { $set: { activities } },
    { upsert: true },
  );
  return { activities: await loadActivities(athlete._id) };
}
