import type {
  MyPlanResponse,
  Plan,
  PlanListResponse,
  PlanStatus,
  PlanSummary,
  PlanVersion,
  PlanVersionListResponse,
  createPlanRequestSchema,
  updatePlanRequestSchema,
} from "@athletept/shared";
import { Types, type ClientSession } from "mongoose";
import type { z } from "zod";

import { withTransaction } from "../../lib/db";
import { ConflictError, NotFoundError } from "../../lib/errors";
import { toWriteSourceDto, writeSource } from "../api-keys/write-source";
import type { AuthContext } from "../../types/express";
import { getAccessibleAthlete } from "../athletes/athlete-access";
import { ExerciseModel } from "../exercises/exercise.model";
import { UserModel } from "../users/user.model";
import { assertComplete, buildContent, toContentDto, type PlanCatalog } from "./plan-content";
import {
  TrainingPlanModel,
  TrainingPlanVersionModel,
  type StoredPlan,
  type StoredPlanVersion,
} from "./plan.model";

type CreateInput = z.output<typeof createPlanRequestSchema>;
type UpdateInput = z.output<typeof updatePlanRequestSchema>;

const creator = (plan: Pick<StoredPlan, "createdByCoachId">) =>
  plan.createdByCoachId ? "coach" : "athlete";

/** Höchstzahl Pläne je Athlet (Entwürfe, aktiv und archiviert zusammen). Bremst Massenanlage. */
const MAX_PLANS_PER_ATHLETE = 100;
/** Höchstzahl gesicherter Versionen je Plan. Ältere werden beim Speichern entfernt. */
const MAX_PLAN_VERSIONS = 50;

/**
 * Schreibt die Details der Übungen eines Coaches (Beschreibung, Ausführungshinweise, Video) fest in
 * alle Pläne, die diese Übungen verwenden. Beim Coach-Wechsel aufgerufen: Danach erreichen spätere
 * Änderungen des früheren Coaches an seinen Übungen die Pläne der übergebenen Athleten nicht mehr.
 * Idempotent – ein schon vorhandener Snapshot bleibt. Gibt die Zahl der geänderten Pläne zurück.
 */
export async function snapshotExercisesOfCoach(coachId: Types.ObjectId | string): Promise<number> {
  const exercises = await ExerciseModel.find(
    { ownerCoachId: new Types.ObjectId(coachId.toString()) },
    { description: 1, executionNotes: 1, videoUrl: 1 },
  ).lean<
    {
      _id: Types.ObjectId;
      description: string | null;
      executionNotes: string | null;
      videoUrl: string | null;
    }[]
  >();
  if (exercises.length === 0) return 0;
  const snapshots = new Map(
    exercises.map((x) => [
      x._id.toString(),
      {
        description: x.description ?? null,
        executionNotes: x.executionNotes ?? null,
        videoUrl: x.videoUrl ?? null,
      },
    ]),
  );
  const ids = exercises.map((x) => x._id);
  const plans = await TrainingPlanModel.find({ "days.exercises.exerciseId": { $in: ids } });
  let changed = 0;
  for (const plan of plans) {
    let planChanged = false;
    for (const day of plan.days) {
      for (const entry of day.exercises) {
        const snapshot = snapshots.get(entry.exerciseId.toString());
        if (snapshot && !entry.detailsSnapshot) {
          entry.detailsSnapshot = snapshot;
          planChanged = true;
        }
      }
    }
    if (planChanged) {
      plan.markModified("days");
      await plan.save();
      changed += 1;
    }
  }
  return changed;
}

/**
 * Einmaliges Aufräumen beim Start (idempotent): schreibt die Übungsdetails bereits deaktivierter
 * Coaches in die Pläne fest, die sie noch verwenden. Fängt Übergaben vor diesem Stand ab.
 */
export async function backfillFormerCoachExerciseSnapshots(): Promise<number> {
  const disabled = await UserModel.find({ role: "coach", status: "disabled" }, { _id: 1 }).lean<
    { _id: Types.ObjectId }[]
  >();
  let changed = 0;
  for (const coach of disabled) changed += await snapshotExercisesOfCoach(coach._id);
  return changed;
}

async function toPlanDto(plan: StoredPlan, catalog: PlanCatalog | null): Promise<Plan> {
  return {
    id: plan._id.toString(),
    athleteId: plan.athleteId.toString(),
    status: plan.status,
    createdBy: creator(plan),
    ...(await toContentDto(plan, catalog)),
    lastWriteVia: toWriteSourceDto(plan.lastWriteVia),
    activatedAt: plan.activatedAt?.toISOString() ?? null,
    archivedAt: plan.archivedAt?.toISOString() ?? null,
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
  };
}

/** Plan-Kopf ohne `days` plus die in der DB berechnete Tagezahl (siehe listPlans). */
type PlanHeader = Omit<StoredPlan, "days"> & { dayCount: number };

function toSummary(plan: PlanHeader): PlanSummary {
  return {
    id: plan._id.toString(),
    name: plan.name,
    status: plan.status,
    type: plan.type,
    createdBy: creator(plan),
    dayCount: plan.dayCount,
    lastWriteVia: toWriteSourceDto(plan.lastWriteVia),
    activatedAt: plan.activatedAt?.toISOString() ?? null,
    archivedAt: plan.archivedAt?.toISOString() ?? null,
    updatedAt: plan.updatedAt.toISOString(),
  };
}

/**
 * Prüft den Zugriff auf die Pläne eines Athleten: sein Coach oder der Athlet selbst mit der
 * Berechtigung `ownPlan`. Beide haben dieselben Rechte.
 */
async function planAccess(auth: AuthContext, athleteId: string, session?: ClientSession) {
  const athlete = await getAccessibleAthlete(auth, athleteId, "ownPlan", session);
  return {
    /**
     * Wessen Übungskatalog gilt. Athleten planen mit dem Katalog ihres Coaches und ihren privaten
     * Übungen, der Coach sieht private Übungen nicht (er übernimmt sie erst in seinen Katalog).
     */
    catalog: (auth.role === "coach"
      ? { coachId: auth.userId }
      : { coachId: String(athlete.coachId), athleteId: auth.userId }) satisfies PlanCatalog,
    /** Für `createdByCoachId` und `replacedByCoachId`: `null`, wenn der Athlet selbst ändert. */
    actingCoachId: auth.role === "coach" ? auth.userId : null,
  };
}

/** Lädt einen Plan, sofern der Anfragende Zugriff auf den Athleten hat. Sonst 404. */
async function findPlan(
  auth: AuthContext,
  athleteId: string,
  planId: string,
  session?: ClientSession,
) {
  const access = await planAccess(auth, athleteId, session);
  const plan = await TrainingPlanModel.findOne({ _id: planId, athleteId })
    .session(session ?? null)
    .lean<StoredPlan>();
  if (!plan) throw new NotFoundError("Plan nicht gefunden");
  return { plan, ...access };
}

async function reload(planId: StoredPlan["_id"], session?: ClientSession) {
  const plan = await TrainingPlanModel.findById(planId)
    .session(session ?? null)
    .lean<StoredPlan>();
  if (!plan) throw new NotFoundError("Plan nicht gefunden");
  return plan;
}

const statusOrder: Record<PlanStatus, number> = { active: 0, draft: 1, archived: 2 };

export async function listPlans(auth: AuthContext, athleteId: string): Promise<PlanListResponse> {
  await planAccess(auth, athleteId);
  // Nur der Kopf je Plan, die Tagezahl wird in der DB berechnet. So lädt die Liste nicht den
  // vollständigen Inhalt aller Pläne (der je Plan groß sein kann).
  const plans = await TrainingPlanModel.aggregate<PlanHeader>([
    { $match: { athleteId: new Types.ObjectId(athleteId) } },
    { $addFields: { dayCount: { $size: { $ifNull: ["$days", []] } } } },
    { $project: { days: 0 } },
  ]);
  plans.sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      b.updatedAt.getTime() - a.updatedAt.getTime(),
  );
  return { items: plans.map(toSummary) };
}

export async function getPlan(auth: AuthContext, athleteId: string, planId: string) {
  const { plan, catalog } = await findPlan(auth, athleteId, planId);
  return toPlanDto(plan, catalog);
}

/** Neue Pläne sind Entwürfe. Der Athlet sieht sie erst nach dem Aktivieren. */
export async function createPlan(auth: AuthContext, athleteId: string, input: CreateInput) {
  const { catalog, actingCoachId } = await planAccess(auth, athleteId);
  const existing = await TrainingPlanModel.countDocuments({ athleteId });
  if (existing >= MAX_PLANS_PER_ATHLETE) {
    throw new ConflictError(
      `Höchstens ${MAX_PLANS_PER_ATHLETE} Pläne je Athlet. Archivierte zuerst löschen.`,
      "plan_limit",
    );
  }
  const content = await buildContent(catalog, input, null);
  const created = await TrainingPlanModel.create({
    athleteId,
    createdByCoachId: actingCoachId,
    status: "draft",
    revision: 0,
    ...content,
    lastWriteVia: writeSource(auth),
  });
  return toPlanDto(await reload(created._id), catalog);
}

function planConflict() {
  return new ConflictError(
    "Der Plan wurde inzwischen geändert. Lade ihn neu, um die aktuelle Fassung zu sehen.",
    "plan_conflict",
  );
}

/**
 * Ersetzt den Inhalt. Bei einem aktiven Plan wird der bisherige Stand vorher als Version
 * gesichert. Archivierte Pläne sind schreibgeschützt.
 */
export async function updatePlan(
  auth: AuthContext,
  athleteId: string,
  planId: string,
  input: UpdateInput,
) {
  const { plan: updated, catalog } = await withTransaction(async (session) => {
    const { plan, catalog, actingCoachId } = await findPlan(auth, athleteId, planId, session);
    if (plan.status === "archived") {
      throw new ConflictError(
        "Archivierte Pläne lassen sich nicht bearbeiten. Dupliziere ihn, um darauf aufzubauen.",
        "plan_archived",
      );
    }
    if (plan.revision !== input.revision) throw planConflict();

    const content = await buildContent(catalog, input, plan, session);
    if (plan.status === "active") {
      assertComplete(content);
      await TrainingPlanVersionModel.create(
        [
          {
            planId: plan._id,
            athleteId: plan.athleteId,
            name: plan.name,
            notes: plan.notes,
            type: plan.type,
            revision: plan.revision,
            days: plan.days,
            replacedAt: new Date(),
            replacedByCoachId: actingCoachId,
          },
        ],
        { session },
      );
      // Nur die jüngsten MAX_PLAN_VERSIONS behalten, damit die Historie nicht unbegrenzt wächst.
      const excess = await TrainingPlanVersionModel.find({ planId: plan._id })
        .sort({ revision: -1 })
        .skip(MAX_PLAN_VERSIONS)
        .select({ _id: 1 })
        .session(session)
        .lean<{ _id: Types.ObjectId }[]>();
      if (excess.length > 0) {
        await TrainingPlanVersionModel.deleteMany(
          { _id: { $in: excess.map((v) => v._id) } },
          { session },
        );
      }
    }
    const result = await TrainingPlanModel.updateOne(
      { _id: plan._id, revision: input.revision },
      { $set: { ...content, lastWriteVia: writeSource(auth) }, $inc: { revision: 1 } },
      { session },
    );
    if (result.matchedCount === 0) throw planConflict();
    return { plan: await reload(plan._id, session), catalog };
  });
  return toPlanDto(updated, catalog);
}

/** Gibt den Plan für den Athleten frei. Der bisher aktive Plan wird archiviert. */
export async function activatePlan(auth: AuthContext, athleteId: string, planId: string) {
  const { plan: activated, catalog } = await withTransaction(async (session) => {
    const { plan, catalog } = await findPlan(auth, athleteId, planId, session);
    if (plan.status === "active") return { plan, catalog };
    assertComplete(plan);
    const now = new Date();
    await TrainingPlanModel.updateMany(
      { athleteId: plan.athleteId, status: "active" },
      { $set: { status: "archived", archivedAt: now }, $inc: { revision: 1 } },
      { session },
    );
    await TrainingPlanModel.updateOne(
      { _id: plan._id },
      {
        $set: {
          status: "active",
          activatedAt: now,
          archivedAt: null,
          lastWriteVia: writeSource(auth),
        },
        $inc: { revision: 1 },
      },
      { session },
    );
    return { plan: await reload(plan._id, session), catalog };
  });
  return toPlanDto(activated, catalog);
}

/** Archivierte Pläne sieht der Athlet nicht mehr. Sie bleiben für die Historie erhalten. */
export async function archivePlan(auth: AuthContext, athleteId: string, planId: string) {
  const { plan, catalog } = await findPlan(auth, athleteId, planId);
  if (plan.status !== "archived") {
    await TrainingPlanModel.updateOne(
      { _id: plan._id },
      {
        $set: { status: "archived", archivedAt: new Date(), lastWriteVia: writeSource(auth) },
        $inc: { revision: 1 },
      },
    );
  }
  return toPlanDto(await reload(plan._id), catalog);
}

/** Nur Entwürfe lassen sich löschen; alles, was der Athlet gesehen hat, wird archiviert. */
export async function deletePlan(auth: AuthContext, athleteId: string, planId: string) {
  const { plan } = await findPlan(auth, athleteId, planId);
  if (plan.status !== "draft") {
    throw new ConflictError(
      "Nur Entwürfe lassen sich löschen. Archiviere den Plan stattdessen.",
      "plan_not_draft",
    );
  }
  await TrainingPlanModel.deleteOne({ _id: plan._id });
}

export async function listVersions(
  auth: AuthContext,
  athleteId: string,
  planId: string,
): Promise<PlanVersionListResponse> {
  const { plan } = await findPlan(auth, athleteId, planId);
  // Tagezahl in der DB berechnen, statt den vollständigen Inhalt jeder Version zu laden.
  const versions = await TrainingPlanVersionModel.aggregate<{
    revision: number;
    name: string;
    dayCount: number;
    replacedAt: Date;
  }>([
    { $match: { planId: plan._id } },
    { $sort: { revision: -1 } },
    {
      $project: {
        revision: 1,
        name: 1,
        replacedAt: 1,
        dayCount: { $size: { $ifNull: ["$days", []] } },
      },
    },
  ]);
  return {
    items: versions.map((version) => ({
      revision: version.revision,
      name: version.name,
      dayCount: version.dayCount,
      replacedAt: version.replacedAt.toISOString(),
    })),
  };
}

export async function getVersion(
  auth: AuthContext,
  athleteId: string,
  planId: string,
  revision: number,
): Promise<PlanVersion> {
  const { plan, catalog } = await findPlan(auth, athleteId, planId);
  const version = await TrainingPlanVersionModel.findOne({
    planId: plan._id,
    revision,
  }).lean<StoredPlanVersion>();
  if (!version) throw new NotFoundError("Version nicht gefunden");
  return {
    planId: version.planId.toString(),
    ...(await toContentDto(version, catalog)),
    replacedAt: version.replacedAt.toISOString(),
  };
}

/** Aktiver Plan des angemeldeten Athleten samt Details der verwendeten Übungen. */
export async function getMyPlan(athleteId: string): Promise<MyPlanResponse> {
  const plan = await TrainingPlanModel.findOne({ athleteId, status: "active" }).lean<StoredPlan>();
  return { plan: plan ? await toPlanDto(plan, null) : null };
}
