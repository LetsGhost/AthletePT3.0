import {
  addDays,
  isoWeekOf,
  shiftIsoWeek,
  todayIsoDate,
  type CreateExerciseRequest,
  type CreatePlanRequest,
  type CustomWorkoutExercise,
  type Exercise,
  type ExerciseOptionsResponse,
  type Plan,
  type UpdateWorkoutRequest,
  type WeekView,
  type WorkoutLog,
  type WorkoutLogListResponse,
} from "@athletept/shared";
import { Types } from "mongoose";
import { describe, expect, it } from "vitest";

import type { CompleteWorkoutResponse } from "@athletept/shared";

import { api, createAndLogin, createUser, login } from "../../../test/helpers";
import type { AuthContext } from "../../types/express";
import { WeeklyActivitiesModel, WorkoutLogModel } from "./workout-log.model";
import { restrictCompletionForApiKey } from "./workout.service";

async function createExercise(bearer: string, overrides: Partial<CreateExerciseRequest> = {}) {
  const res = await api()
    .post("/api/v1/exercises")
    .set("Authorization", bearer)
    .send({
      name: "Kniebeuge",
      category: "compound",
      equipment: "barbell",
      primaryMuscles: ["quads", "glutes"],
      ...overrides,
    } satisfies CreateExerciseRequest);
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Exercise;
}

function planBody(squat: Exercise, curl: Exercise): CreatePlanRequest {
  return {
    name: "Block 1",
    days: [
      {
        name: "Unterkörper",
        weekday: 1,
        exercises: [
          {
            exerciseId: squat.id,
            restSeconds: 180,
            notes: "Tief gehen",
            sets: [
              { kind: "warmup", repsMin: 8, weightKg: 60 },
              { kind: "working", repsMin: 5, repsMax: 6, weightKg: 100, rir: 2 },
              { kind: "working", repsMin: 5, repsMax: 6, weightKg: 100, rir: 2 },
            ],
          },
        ],
      },
      {
        name: "Arme",
        weekday: null,
        exercises: [{ exerciseId: curl.id, sets: [{ kind: "working", repsMin: 12 }] }],
      },
    ],
  };
}

async function createActivePlan(coachBearer: string, athleteId: string, body: CreatePlanRequest) {
  const created = await api()
    .post(`/api/v1/athletes/${athleteId}/plans`)
    .set("Authorization", coachBearer)
    .send(body);
  expect(created.status).toBe(201);
  const activated = await api()
    .post(`/api/v1/athletes/${athleteId}/plans/${(created.body as Plan).id}/activate`)
    .set("Authorization", coachBearer);
  expect(activated.status).toBe(200);
  return activated.body as Plan;
}

/** Coach mit Athlet und aktivem Plan (Tag „Unterkörper“ montags, Tag „Arme“ flexibel). */
async function setup() {
  const admin = await createAndLogin({ role: "sysadmin" });
  const squat = await createExercise(admin.bearer);
  const curl = await createExercise(admin.bearer, {
    name: "Bizepscurls",
    category: "isolation",
    equipment: "dumbbell",
    primaryMuscles: ["biceps"],
  });
  const coach = await createAndLogin({ role: "coach" });
  const athleteUser = await createUser({ role: "athlete", coachId: coach.user._id });
  const athlete = await login(athleteUser.email);
  const athleteId = athleteUser.id as string;
  const plan = await createActivePlan(coach.bearer, athleteId, planBody(squat, curl));
  const [legDay, armDay] = plan.days;
  return { admin, coach, athlete, athleteId, plan, legDay: legDay!, armDay: armDay!, squat, curl };
}

function start(bearer: string, body: { dayId: string; date?: string }) {
  return api().post("/api/v1/me/workout-logs").set("Authorization", bearer).send(body);
}

async function started(bearer: string, body: { dayId: string; date?: string }) {
  const res = await start(bearer, body);
  expect(res.status).toBe(201);
  return res.body as WorkoutLog;
}

/** Schickt das Protokoll unverändert zurück, optional mit Änderungen. */
function asUpdate(log: WorkoutLog, change: (body: UpdateWorkoutRequest) => void = () => {}) {
  const body: UpdateWorkoutRequest = {
    revision: log.revision,
    rating: log.rating,
    notes: log.notes,
    exercises: log.exercises.map((x) => ({
      id: x.id,
      skipped: x.skipped,
      notes: x.notes,
      sets: x.sets.map(({ weightKg, reps, durationSeconds, done }) => ({
        weightKg,
        reps,
        durationSeconds,
        done,
      })),
    })),
  };
  change(body);
  return body;
}

function put(bearer: string, log: WorkoutLog, body: UpdateWorkoutRequest) {
  return api().put(`/api/v1/me/workout-logs/${log.id}`).set("Authorization", bearer).send(body);
}

function complete(bearer: string, log: WorkoutLog, body = asUpdate(log)) {
  return api()
    .post(`/api/v1/me/workout-logs/${log.id}/complete`)
    .set("Authorization", bearer)
    .send(body);
}

function skip(bearer: string, body: { dayId: string; date?: string; notes?: string }) {
  return api().post("/api/v1/me/workout-logs/skip").set("Authorization", bearer).send(body);
}

async function myWeek(bearer: string, week?: string) {
  const res = await api()
    .get("/api/v1/me/week")
    .query(week ? { week } : {})
    .set("Authorization", bearer);
  expect(res.status).toBe(200);
  return res.body as WeekView;
}

/** Alle Sätze als erledigt markieren. */
const allDone = (body: UpdateWorkoutRequest) => {
  for (const exercise of body.exercises) for (const set of exercise.sets) set.done = true;
};

const CUSTOM_ID = "6acd3920c0072ec254664a01";

/** Hängt eine spontane Übung mit einem erledigten Satz an. */
const addCustom =
  (
    custom: Partial<CustomWorkoutExercise>,
    set: UpdateWorkoutRequest["exercises"][number]["sets"][number] = { weightKg: 20, reps: 10 },
  ) =>
  (body: UpdateWorkoutRequest) => {
    body.exercises.push({
      id: CUSTOM_ID,
      custom: { name: "Irgendwas", restSeconds: 90, targets: [], ...custom },
      sets: [{ ...set, done: true }],
    });
  };

async function options(bearer: string, log: WorkoutLog, search?: string) {
  const res = await api()
    .get(`/api/v1/me/workout-logs/${log.id}/exercise-options`)
    .query(search === undefined ? {} : { search })
    .set("Authorization", bearer);
  expect(res.status).toBe(200);
  return (res.body as ExerciseOptionsResponse).items;
}

async function statNames(bearer: string) {
  const res = await api().get("/api/v1/me/exercise-stats").set("Authorization", bearer);
  expect(res.status).toBe(200);
  return (res.body.items as { exerciseName: string }[]).map((x) => x.exerciseName).sort();
}

describe("Training starten", () => {
  it("legt ein laufendes Protokoll an, vorbefüllt mit den Vorgaben des Plans", async () => {
    const { athlete, athleteId, plan, legDay } = await setup();

    const log = await started(athlete.bearer, { dayId: legDay.id });

    expect(log).toMatchObject({
      athleteId,
      planId: plan.id,
      planRevision: plan.revision,
      dayId: legDay.id,
      dayName: "Unterkörper",
      dayType: "LEGS",
      date: todayIsoDate(),
      status: "in_progress",
      rating: null,
      completedAt: null,
      editableUntil: null,
      editable: true,
    });
    const [squat] = log.exercises;
    expect(squat).toMatchObject({
      planExerciseId: legDay.exercises[0]!.id,
      exerciseName: "Kniebeuge",
      restSeconds: 180,
      planNotes: "Tief gehen",
      skipped: false,
      previous: null,
    });
    expect(squat!.targets).toEqual(legDay.exercises[0]!.sets);
    expect(squat!.sets).toEqual([
      { kind: "warmup", weightKg: 60, reps: 8, durationSeconds: null, done: false },
      { kind: "working", weightKg: 100, reps: 6, durationSeconds: null, done: false },
      { kind: "working", weightKg: 100, reps: 6, durationSeconds: null, done: false },
    ]);
  });

  it("lässt nur ein laufendes Training gleichzeitig zu", async () => {
    const { athlete, legDay, armDay } = await setup();
    await started(athlete.bearer, { dayId: legDay.id });

    const res = await start(athlete.bearer, { dayId: armDay.id });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("workout_in_progress");
  });

  it("prüft Datum, Trainingstag und aktiven Plan", async () => {
    const { athlete, legDay } = await setup();
    const today = todayIsoDate();

    const future = await start(athlete.bearer, { dayId: legDay.id, date: addDays(today, 1) });
    expect(future.status).toBe(400);
    expect(future.body.errors).toEqual([
      { path: "date", message: "Das Datum liegt in der Zukunft" },
    ]);

    const tooOld = await start(athlete.bearer, { dayId: legDay.id, date: addDays(today, -15) });
    expect(tooOld.status).toBe(400);

    const unknownDay = await start(athlete.bearer, { dayId: "6acd3920c0072ec254663fff" });
    expect(unknownDay.status).toBe(404);

    const backfilled = await started(athlete.bearer, {
      dayId: legDay.id,
      date: addDays(today, -14),
    });
    expect(backfilled.date).toBe(addDays(today, -14));

    const other = await createAndLogin({ role: "athlete" });
    const noPlan = await start(other.bearer, { dayId: legDay.id });
    expect(noPlan.status).toBe(409);
    expect(noPlan.body.code).toBe("no_active_plan");
  });

  it("ist nur für Athleten", async () => {
    const { coach, legDay } = await setup();
    expect((await start(coach.bearer, { dayId: legDay.id })).status).toBe(403);
  });

  it("begrenzt die Protokolle je Athlet und Tag", async () => {
    const { athlete, athleteId, plan, legDay } = await setup();
    const date = todayIsoDate();
    // 20 (Limit) erledigte Protokolle für heute direkt einsetzen.
    await WorkoutLogModel.insertMany(
      Array.from({ length: 20 }, () => ({
        athleteId: new Types.ObjectId(athleteId),
        planId: new Types.ObjectId(plan.id),
        planRevision: 0,
        dayId: new Types.ObjectId(legDay.id),
        dayName: legDay.name,
        dayType: legDay.type,
        date,
        status: "completed",
        exercises: [],
        startedAt: new Date(),
        completedAt: new Date(),
      })),
    );
    const res = await start(athlete.bearer, { dayId: legDay.id, date });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("workout_day_limit");
  });
});

describe("Zwischenspeichern und Abschließen", () => {
  it("speichert den ganzen Stand und erkennt Konflikte über die Revision", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });

    const saved = await put(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        body.exercises[0]!.sets[0]!.done = true;
        body.exercises[0]!.sets[1] = { weightKg: 102.5, reps: 5, done: true };
        // Zusätzlicher Satz ohne Vorgabe.
        body.exercises[0]!.sets.push({ weightKg: 90, reps: 8, done: true });
        body.exercises[0]!.notes = "Knie zwickt";
        body.notes = "Gut geschlafen";
      }),
    );
    expect(saved.status).toBe(200);
    const updated = saved.body as WorkoutLog;
    expect(updated.revision).toBe(log.revision + 1);
    expect(updated.status).toBe("in_progress");
    expect(updated.notes).toBe("Gut geschlafen");
    expect(updated.exercises[0]!.notes).toBe("Knie zwickt");
    expect(updated.exercises[0]!.sets.map((s) => [s.kind, s.weightKg, s.reps, s.done])).toEqual([
      ["warmup", 60, 8, true],
      ["working", 102.5, 5, true],
      ["working", 100, 6, false],
      ["working", 90, 8, true],
    ]);

    const stale = await put(athlete.bearer, log, asUpdate(log));
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("workout_conflict");
  });

  it("lässt Übungen aus dem Plan nicht entfernen", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });

    const res = await put(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        body.exercises = [];
      }),
    );

    expect(res.status).toBe(400);
    expect(res.body.errors[0].path).toBe("exercises");
  });

  it("nimmt spontane Übungen auf, ohne sie in die Übungsanalyse zu zählen", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    const customId = "6acd3920c0072ec254664a01";
    const butterfly: UpdateWorkoutRequest["exercises"][number] = {
      id: customId,
      custom: {
        name: " Butterfly ",
        restSeconds: 60,
        targets: [1, 2].map(() => ({
          kind: "working" as const,
          repsMin: 12,
          repsMax: 12,
          durationSeconds: null,
          weightKg: 30,
          rir: null,
        })),
      },
      sets: [
        { weightKg: 30, reps: 12, done: true },
        { weightKg: 32.5, reps: 10, done: true },
      ],
    };

    const saved = await put(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        body.exercises.push(butterfly);
      }),
    );
    expect(saved.status).toBe(200);
    const withCustom = saved.body as WorkoutLog;
    expect(withCustom.exercises.map((x) => x.exerciseName)).toEqual(["Kniebeuge", "Butterfly"]);
    expect(withCustom.exercises[0]!.custom).toBe(false);
    expect(withCustom.exercises[1]).toMatchObject({
      id: customId,
      custom: true,
      planExerciseId: null,
      exerciseId: null,
      restSeconds: 60,
      planNotes: null,
      previous: null,
    });
    expect(withCustom.exercises[1]!.targets).toHaveLength(2);
    expect(withCustom.exercises[1]!.sets.map((s) => [s.kind, s.weightKg, s.done])).toEqual([
      ["working", 30, true],
      ["working", 32.5, true],
    ]);

    const done = await complete(athlete.bearer, withCustom, asUpdate(withCustom, allDone));
    expect(done.status).toBe(200);
    expect(
      (done.body as { newRecords: { exerciseName: string }[] }).newRecords.map(
        (r) => r.exerciseName,
      ),
    ).not.toContain("Butterfly");
    const stats = await api().get("/api/v1/me/exercise-stats").set("Authorization", athlete.bearer);
    expect(stats.status).toBe(200);
    expect(stats.body.items.map((x: { exerciseName: string }) => x.exerciseName)).toEqual([
      "Kniebeuge",
    ]);

    // Beim Korrigieren lässt sie sich wieder entfernen.
    const completed = done.body as WorkoutLog;
    const removed = await put(
      athlete.bearer,
      completed,
      asUpdate(completed, (body) => {
        body.exercises = body.exercises.filter((x) => x.id !== customId);
      }),
    );
    expect(removed.status).toBe(200);
    expect((removed.body as WorkoutLog).exercises.map((x) => x.exerciseName)).toEqual([
      "Kniebeuge",
    ]);
  });

  it("verknüpft spontane Übungen mit dem Katalog und wertet sie aus", async () => {
    const { athlete, legDay, armDay, curl } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });

    const done = await complete(
      athlete.bearer,
      log,
      asUpdate(log, addCustom({ exerciseId: curl.id })),
    );

    expect(done.status).toBe(200);
    // Den Namen setzt der Server.
    expect((done.body as WorkoutLog).exercises[1]).toMatchObject({
      custom: true,
      counted: true,
      planExerciseId: null,
      exerciseId: curl.id,
      exerciseName: "Bizepscurls",
    });
    expect(await statNames(athlete.bearer)).toEqual(["Bizepscurls"]);

    // Am eigentlichen Tag erscheint sie als „Letztes Mal“, und ein besserer Wert ist ein Bestwert.
    const next = await started(athlete.bearer, { dayId: armDay.id });
    expect(next.exercises[0]!.previous?.sets).toEqual([
      { kind: "working", weightKg: 20, reps: 10, durationSeconds: null, done: true },
    ]);
    const better = await complete(
      athlete.bearer,
      next,
      asUpdate(next, (body) => {
        body.exercises[0]!.sets = [{ weightKg: 25, reps: 10, done: true }];
      }),
    );
    expect(better.body.newRecords).toContainEqual(
      expect.objectContaining({ exerciseId: curl.id, kind: "topWeightKg", value: 25 }),
    );
  });

  it("nimmt spontane Übungen ohne Haken überall aus, auch nachträglich", async () => {
    const { coach, athlete, athleteId, legDay, armDay, curl } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    const done = await complete(
      athlete.bearer,
      log,
      asUpdate(log, addCustom({ exerciseId: curl.id, counted: false })),
    );
    const completed = done.body as WorkoutLog;
    expect(completed.exercises[1]).toMatchObject({ exerciseId: curl.id, counted: false });
    expect(await statNames(athlete.bearer)).toEqual([]);

    const exerciseLog = await api()
      .get(`/api/v1/athletes/${athleteId}/exercises/${curl.id}/log`)
      .set("Authorization", coach.bearer);
    expect(exerciseLog.status).toBe(200);
    expect(exerciseLog.body.items).toEqual([]);

    const next = await started(athlete.bearer, { dayId: armDay.id });
    expect(next.exercises[0]!.previous).toBeNull();

    // Der Coach sieht den Stand im Protokoll.
    const coachView = await api()
      .get(`/api/v1/athletes/${athleteId}/workout-logs/${log.id}`)
      .set("Authorization", coach.bearer);
    expect((coachView.body as WorkoutLog).exercises[1]!.counted).toBe(false);

    const corrected = await put(
      athlete.bearer,
      completed,
      asUpdate(completed, (body) => {
        body.exercises[1]!.custom = {
          name: "Bizepscurls",
          exerciseId: curl.id,
          counted: true,
          restSeconds: 90,
          targets: [],
        };
      }),
    );
    expect(corrected.status).toBe(200);
    expect(await statNames(athlete.bearer)).toEqual(["Bizepscurls"]);
  });

  it("behält Verknüpfung und Haken, wenn eine ältere App sie nicht mitschickt", async () => {
    const { athlete, legDay, curl } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    const saved = await put(
      athlete.bearer,
      log,
      asUpdate(log, addCustom({ exerciseId: curl.id, counted: false })),
    );
    const linked = saved.body as WorkoutLog;

    const again = await put(
      athlete.bearer,
      linked,
      asUpdate(linked, (body) => {
        body.exercises[1]!.custom = { name: "Bizepscurls", restSeconds: 60, targets: [] };
      }),
    );

    expect((again.body as WorkoutLog).exercises[1]).toMatchObject({
      exerciseId: curl.id,
      counted: false,
      restSeconds: 60,
    });
  });

  it("speichert nicht sichtbare Katalogübungen als freie, ohne ihren Namen zu verraten", async () => {
    const { athlete, legDay } = await setup();
    const foreignCoach = await createAndLogin({ role: "coach" });
    const secret = await createExercise(foreignCoach.bearer, { name: "Geheimübung" });
    const log = await started(athlete.bearer, { dayId: legDay.id });

    const saved = await put(
      athlete.bearer,
      log,
      asUpdate(log, addCustom({ exerciseId: secret.id, name: "Mein Name" })),
    );

    expect(saved.status).toBe(200);
    expect((saved.body as WorkoutLog).exercises[1]).toMatchObject({
      exerciseId: null,
      exerciseName: "Mein Name",
    });
  });

  it("leitet eine inzwischen ersetzte Übung auf ihre Nachfolgerin um", async () => {
    const { coach, athlete, athleteId, legDay, curl } = await setup();
    await api()
      .patch(`/api/v1/athletes/${athleteId}`)
      .set("Authorization", coach.bearer)
      .send({ permissions: { ownPlan: true } })
      .expect(200);
    const own = await createExercise(athlete.bearer, { name: "Curls sitzend" });
    const log = await started(athlete.bearer, { dayId: legDay.id });
    await api()
      .post(`/api/v1/exercises/${own.id}/replace`)
      .set("Authorization", coach.bearer)
      .send({ targetId: curl.id })
      .expect(200);

    const saved = await put(
      athlete.bearer,
      log,
      asUpdate(log, addCustom({ exerciseId: own.id, name: "Curls sitzend" })),
    );

    expect((saved.body as WorkoutLog).exercises[1]).toMatchObject({
      exerciseId: curl.id,
      exerciseName: "Bizepscurls",
    });
  });

  it("wertet spontane Übungen auf Zeit nach der Dauer aus", async () => {
    const { admin, athlete, legDay } = await setup();
    const plank = await createExercise(admin.bearer, { name: "Plank", primaryMuscles: ["abs"] });
    const log = await started(athlete.bearer, { dayId: legDay.id });

    const done = await complete(
      athlete.bearer,
      log,
      asUpdate(log, addCustom({ exerciseId: plank.id }, { durationSeconds: 45 })),
    );

    expect(done.status).toBe(200);
    const stats = await api()
      .get(`/api/v1/me/exercise-stats/${plank.id}`)
      .set("Authorization", athlete.bearer);
    expect(stats.body).toMatchObject({
      metric: "maxDurationSeconds",
      best: { maxDurationSeconds: { value: 45 } },
    });
  });

  it("verlangt für neue Übungen Name und Vorgabe und schützt Plan-Übungen", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    const custom = { name: "Butterfly", restSeconds: null, targets: [] };

    const withoutCustom = await put(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        body.exercises.push({ id: "6acd3920c0072ec254664a01", sets: [] });
      }),
    );
    expect(withoutCustom.status).toBe(400);

    const renamedPlanExercise = await put(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        body.exercises[0]!.custom = custom;
      }),
    );
    expect(renamedPlanExercise.status).toBe(400);

    const tooShort = await put(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        body.exercises.push({
          id: "6acd3920c0072ec254664a01",
          custom: { ...custom, name: "B" },
          sets: [],
        });
      }),
    );
    expect(tooShort.status).toBe(400);

    const tooMany = await put(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        for (let i = 0; i < 11; i++) {
          body.exercises.push({ id: `6acd3920c0072ec254664a${10 + i}`, custom, sets: [] });
        }
      }),
    );
    expect(tooMany.status).toBe(400);
  });

  it("schließt ab und erlaubt Korrekturen nur 7 Tage lang", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });

    const res = await complete(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        allDone(body);
        body.rating = 8;
      }),
    );
    expect(res.status).toBe(200);
    const completed = res.body as WorkoutLog;
    expect(completed).toMatchObject({ status: "completed", rating: 8, editable: true });
    expect(completed.completedAt).not.toBeNull();
    expect(
      new Date(completed.editableUntil!).getTime() - new Date(completed.completedAt!).getTime(),
    ).toBe(7 * 86_400_000);

    const again = await complete(athlete.bearer, completed);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("workout_not_in_progress");

    const corrected = await put(
      athlete.bearer,
      completed,
      asUpdate(completed, (body) => {
        body.rating = 7;
      }),
    );
    expect(corrected.status).toBe(200);
    expect(corrected.body).toMatchObject({ status: "completed", rating: 7 });

    await WorkoutLogModel.updateOne(
      { _id: log.id },
      { completedAt: new Date(Date.now() - 8 * 86_400_000) },
    );
    const locked = await put(
      athlete.bearer,
      corrected.body as WorkoutLog,
      asUpdate(corrected.body as WorkoutLog),
    );
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe("workout_locked");
    const reloaded = await api()
      .get(`/api/v1/me/workout-logs/${log.id}`)
      .set("Authorization", athlete.bearer);
    expect(reloaded.body.editable).toBe(false);
  });

  it("zeigt beim nächsten Mal die zuletzt geschafften Sätze und übernimmt fehlende Gewichte", async () => {
    const { athlete, armDay } = await setup();
    const first = await started(athlete.bearer, {
      dayId: armDay.id,
      date: addDays(todayIsoDate(), -3),
    });
    expect(first.exercises[0]!.sets[0]!.weightKg).toBeNull();
    await complete(
      athlete.bearer,
      first,
      asUpdate(first, (body) => {
        body.exercises[0]!.sets[0] = { weightKg: 14, reps: 12, done: true };
      }),
    );

    const second = await started(athlete.bearer, { dayId: armDay.id });

    expect(second.exercises[0]!.previous).toEqual({
      date: addDays(todayIsoDate(), -3),
      sets: [{ kind: "working", weightKg: 14, reps: 12, durationSeconds: null, done: true }],
    });
    expect(second.exercises[0]!.sets[0]).toMatchObject({ weightKg: 14, reps: 12, done: false });
  });

  it("liefert dem Plan-Editor das Protokoll einer Übung, Athleten nur mit ownPlan", async () => {
    const { coach, athlete, athleteId, armDay, curl } = await setup();
    const log = await started(athlete.bearer, {
      dayId: armDay.id,
      date: addDays(todayIsoDate(), -2),
    });
    await complete(
      athlete.bearer,
      log,
      asUpdate(log, (body) => {
        body.exercises[0]!.sets[0] = { weightKg: 14, reps: 12, done: true };
        body.exercises[0]!.notes = "Zu leicht";
      }),
    );
    const url = `/api/v1/athletes/${athleteId}/exercises/${curl.id}/log`;

    const res = await api().get(url).set("Authorization", coach.bearer);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      logId: log.id,
      date: addDays(todayIsoDate(), -2),
      targets: log.exercises[0]!.targets,
      notes: "Zu leicht",
    });
    expect(res.body.items[0].sets[0]).toEqual({
      kind: "working",
      weightKg: 14,
      reps: 12,
      durationSeconds: null,
      done: true,
    });

    expect((await api().get(url).set("Authorization", athlete.bearer)).status).toBe(403);
    await api()
      .patch(`/api/v1/athletes/${athleteId}`)
      .set("Authorization", coach.bearer)
      .send({ permissions: { ownPlan: true } })
      .expect(200);
    expect((await api().get(url).set("Authorization", athlete.bearer)).body).toEqual(res.body);

    const other = await createAndLogin({ role: "coach" });
    expect((await api().get(url).set("Authorization", other.bearer)).status).toBe(404);
  });

  it("meldet beim Abschließen die durchschnittliche Dauer früherer Trainings", async () => {
    const { athlete, legDay, armDay } = await setup();
    const first = await started(athlete.bearer, { dayId: legDay.id });
    const firstDone = await complete(athlete.bearer, first);
    expect(firstDone.body.averageDurationMinutes).toBeNull();

    const now = Date.now();
    await WorkoutLogModel.updateOne(
      { _id: first.id },
      { startedAt: new Date(now - 50 * 60_000), completedAt: new Date(now) },
    );
    // Ausreißer (über 4 h) zählen nicht mit.
    const forgotten = await started(athlete.bearer, { dayId: armDay.id });
    await complete(athlete.bearer, forgotten);
    await WorkoutLogModel.updateOne(
      { _id: forgotten.id },
      { startedAt: new Date(now - 10 * 3_600_000), completedAt: new Date(now) },
    );

    const next = await started(athlete.bearer, { dayId: legDay.id });
    const res = await complete(athlete.bearer, next);

    expect(res.status).toBe(200);
    expect(res.body.averageDurationMinutes).toBe(50);
  });

  it("verwirft ein laufendes Training, abgeschlossene bleiben", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });

    const discarded = await api()
      .delete(`/api/v1/me/workout-logs/${log.id}`)
      .set("Authorization", athlete.bearer);
    expect(discarded.status).toBe(204);
    expect(await WorkoutLogModel.countDocuments()).toBe(0);

    const next = await started(athlete.bearer, { dayId: legDay.id });
    await complete(athlete.bearer, next);
    const res = await api()
      .delete(`/api/v1/me/workout-logs/${next.id}`)
      .set("Authorization", athlete.bearer);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("workout_completed");
  });

  it("verbirgt Trainings anderer Athleten", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    const other = await createAndLogin({ role: "athlete" });

    const res = await api()
      .get(`/api/v1/me/workout-logs/${log.id}`)
      .set("Authorization", other.bearer);
    expect(res.status).toBe(404);
    expect((await put(other.bearer, log, asUpdate(log))).status).toBe(404);
  });
});

describe("Training absagen", () => {
  it("sagt einen Tag einmal pro Woche ab und lässt die Absage zurücknehmen", async () => {
    const { athlete, legDay } = await setup();

    const res = await skip(athlete.bearer, { dayId: legDay.id, notes: "Krank" });
    expect(res.status).toBe(201);
    const skipped = res.body as WorkoutLog;
    expect(skipped).toMatchObject({ status: "skipped", notes: "Krank", exercises: [] });

    const twice = await skip(athlete.bearer, { dayId: legDay.id });
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe("workout_already_logged");

    const edit = await put(athlete.bearer, skipped, asUpdate(skipped));
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe("workout_skipped");

    const undo = await api()
      .delete(`/api/v1/me/workout-logs/${skipped.id}`)
      .set("Authorization", athlete.bearer);
    expect(undo.status).toBe(204);
    expect((await skip(athlete.bearer, { dayId: legDay.id })).status).toBe(201);
  });

  it("lässt einen in der Vorwoche abgesagten Tag diese Woche wieder absagen", async () => {
    const { athlete, legDay } = await setup();
    const lastWeek = addDays(todayIsoDate(), -7);
    expect((await skip(athlete.bearer, { dayId: legDay.id, date: lastWeek })).status).toBe(201);
    expect((await skip(athlete.bearer, { dayId: legDay.id })).status).toBe(201);
  });
});

describe("Wochenansicht", () => {
  it("berechnet den Status je Plantag aus den Protokollen der Woche", async () => {
    const { athlete, coach, athleteId, legDay, armDay } = await setup();
    await api()
      .put(`/api/v1/athletes/${athleteId}/weekly-activities`)
      .set("Authorization", coach.bearer)
      .send({ activities: [null, "Laufen", "", null, null, "  Fußball  ", null] })
      .expect(200);

    const empty = await myWeek(athlete.bearer);
    expect(empty).toMatchObject({
      week: isoWeekOf(todayIsoDate()),
      today: todayIsoDate(),
      completedCount: 0,
      plannedCount: 2,
      inProgress: null,
      activities: [null, "Laufen", null, null, null, "Fußball", null],
    });
    expect(empty.days.map((d) => [d.name, d.weekday, d.status])).toEqual([
      ["Unterkörper", 1, "open"],
      ["Arme", null, "open"],
    ]);

    const log = await started(athlete.bearer, { dayId: legDay.id });
    await skip(athlete.bearer, { dayId: armDay.id });
    const running = await myWeek(athlete.bearer);
    expect(running.days.map((d) => d.status)).toEqual(["in_progress", "skipped"]);
    expect(running.inProgress?.id).toBe(log.id);

    await complete(athlete.bearer, log, asUpdate(log, allDone));
    const done = await myWeek(athlete.bearer);
    expect(done.days.map((d) => d.status)).toEqual(["completed", "skipped"]);
    expect(done.days[0]!.logs[0]).toMatchObject({ id: log.id, doneSetCount: 3, exerciseCount: 1 });
    expect(done).toMatchObject({ completedCount: 1, inProgress: null });

    const previousWeek = await myWeek(athlete.bearer, shiftIsoWeek(done.week, -1));
    expect(previousWeek.days.map((d) => d.status)).toEqual(["open", "open"]);
  });

  it("zeigt Protokolle eines früheren Plans separat", async () => {
    const { athlete, coach, athleteId, legDay, squat, curl } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    await complete(athlete.bearer, log);
    await createActivePlan(coach.bearer, athleteId, { ...planBody(squat, curl), name: "Block 2" });

    const week = await myWeek(athlete.bearer);

    expect(week.plan?.name).toBe("Block 2");
    expect(week.days.map((d) => d.status)).toEqual(["open", "open"]);
    expect(week.otherLogs.map((l) => l.id)).toEqual([log.id]);
  });

  it("lehnt ungültige Wochen ab", async () => {
    const { athlete } = await setup();
    const res = await api()
      .get("/api/v1/me/week")
      .query({ week: "2027-W53" })
      .set("Authorization", athlete.bearer);
    expect(res.status).toBe(400);
  });
});

describe("Trainings für den Coach", () => {
  it("zeigt abgeschlossene und abgesagte Trainings, keine laufenden", async () => {
    const { athlete, coach, athleteId, legDay, armDay } = await setup();
    const first = await started(athlete.bearer, {
      dayId: legDay.id,
      date: addDays(todayIsoDate(), -1),
    });
    await complete(
      athlete.bearer,
      first,
      asUpdate(first, (body) => void (body.rating = 9)),
    );
    await skip(athlete.bearer, { dayId: armDay.id, notes: "Keine Zeit" });
    const running = await started(athlete.bearer, { dayId: legDay.id });

    const list = await api()
      .get(`/api/v1/athletes/${athleteId}/workout-logs`)
      .set("Authorization", coach.bearer);
    expect(list.status).toBe(200);
    const body = list.body as WorkoutLogListResponse;
    expect(body.total).toBe(2);
    expect(body.items.map((l) => [l.dayName, l.status, l.rating, l.notes])).toEqual([
      ["Arme", "skipped", null, "Keine Zeit"],
      ["Unterkörper", "completed", 9, null],
    ]);

    const detail = await api()
      .get(`/api/v1/athletes/${athleteId}/workout-logs/${first.id}`)
      .set("Authorization", coach.bearer);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: first.id, editable: false, rating: 9 });

    const hidden = await api()
      .get(`/api/v1/athletes/${athleteId}/workout-logs/${running.id}`)
      .set("Authorization", coach.bearer);
    expect(hidden.status).toBe(404);

    const week = await api()
      .get(`/api/v1/athletes/${athleteId}/week`)
      .set("Authorization", coach.bearer);
    expect(week.status).toBe(200);
    expect((week.body as WeekView).inProgress).toBeNull();
    expect((week.body as WeekView).days[1]!.status).toBe("skipped");

    const mine = await api()
      .get("/api/v1/me/workout-logs")
      .query({ pageSize: 2 })
      .set("Authorization", athlete.bearer);
    expect((mine.body as WorkoutLogListResponse).total).toBe(3);
    expect((mine.body as WorkoutLogListResponse).items[0]!.id).toBe(running.id);
  });

  it("verbirgt Trainings und Woche fremder Athleten", async () => {
    const { athlete, athleteId, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    await complete(athlete.bearer, log);
    const otherCoach = await createAndLogin({ role: "coach" });

    for (const path of ["workout-logs", `workout-logs/${log.id}`, "week"]) {
      const res = await api()
        .get(`/api/v1/athletes/${athleteId}/${path}`)
        .set("Authorization", otherCoach.bearer);
      expect(res.status).toBe(404);
    }
    const put = await api()
      .put(`/api/v1/athletes/${athleteId}/weekly-activities`)
      .set("Authorization", otherCoach.bearer)
      .send({ activities: Array(7).fill(null) });
    expect(put.status).toBe(404);
  });

  it("verlangt genau sieben Einträge im Wochenplan", async () => {
    const { coach, athleteId } = await setup();
    const res = await api()
      .put(`/api/v1/athletes/${athleteId}/weekly-activities`)
      .set("Authorization", coach.bearer)
      .send({ activities: ["Laufen"] });
    expect(res.status).toBe(400);
  });

  it("löscht Trainings und Wochenplan mit dem Athleten", async () => {
    const { athlete, coach, athleteId, legDay } = await setup();
    await started(athlete.bearer, { dayId: legDay.id });
    await api()
      .put(`/api/v1/athletes/${athleteId}/weekly-activities`)
      .set("Authorization", coach.bearer)
      .send({ activities: ["Laufen", null, null, null, null, null, null] })
      .expect(200);

    await api()
      .delete(`/api/v1/athletes/${athleteId}`)
      .set("Authorization", coach.bearer)
      .expect(204);

    expect(await WorkoutLogModel.countDocuments({ athleteId })).toBe(0);
    expect(await WeeklyActivitiesModel.countDocuments({ athleteId })).toBe(0);
  });
});

describe("Übungen zum spontanen Hinzufügen", () => {
  it("schlägt Übungen anderer Plantage und zuletzt trainierte vor", async () => {
    const { admin, athlete, legDay, curl } = await setup();
    const butterfly = await createExercise(admin.bearer, {
      name: "Butterfly",
      primaryMuscles: ["chest"],
    });
    const yesterday = addDays(todayIsoDate(), -1);
    const first = await started(athlete.bearer, { dayId: legDay.id, date: yesterday });
    await complete(
      athlete.bearer,
      first,
      asUpdate(first, addCustom({ exerciseId: butterfly.id })),
    ).expect(200);

    const log = await started(athlete.bearer, { dayId: legDay.id });
    const items = await options(athlete.bearer, log);

    // Kniebeuge steht schon im Training und fehlt deshalb.
    expect(items.map((x) => x.name)).toEqual(["Bizepscurls", "Butterfly"]);
    expect(items[0]).toMatchObject({
      id: curl.id,
      scope: "global",
      plan: { dayNames: ["Arme"], restSeconds: null, targets: [{ kind: "working", repsMin: 12 }] },
      lastDate: null,
      previous: null,
    });
    expect(items[1]).toMatchObject({
      plan: null,
      lastDate: yesterday,
      previous: { date: yesterday, sets: [{ weightKg: 20, reps: 10 }] },
    });
  });

  it("durchsucht ohne Freigabe den globalen Katalog, Coach-Übungen nur aus dem Plan", async () => {
    const { coach, athlete, athleteId, plan, legDay, squat, curl } = await setup();
    const planned = await createExercise(coach.bearer, { name: "Curl am Turm" });
    const hidden = await createExercise(coach.bearer, { name: "Curl geheim" });
    const body = planBody(squat, curl);
    body.days![1]!.exercises!.push({
      exerciseId: planned.id,
      sets: [{ kind: "working", repsMin: 10 }],
    });
    expect((await createActivePlan(coach.bearer, athleteId, body)).id).not.toBe(plan.id);
    const day = (
      await api().get("/api/v1/me/plan").set("Authorization", athlete.bearer).expect(200)
    ).body.plan.days[0] as { id: string };
    const log = await started(athlete.bearer, { dayId: day.id });
    expect(day.id).not.toBe(legDay.id);

    expect((await options(athlete.bearer, log, "curl")).map((x) => x.name)).toEqual([
      "Curl am Turm",
      "Bizepscurls",
    ]);
    // Der Katalog selbst bleibt gesperrt.
    await api().get("/api/v1/exercises").set("Authorization", athlete.bearer).expect(403);

    await api()
      .patch(`/api/v1/athletes/${athleteId}`)
      .set("Authorization", coach.bearer)
      .send({ permissions: { ownPlan: true } })
      .expect(200);
    expect((await options(athlete.bearer, log, "curl")).map((x) => x.id)).toContain(hidden.id);
  });

  it("bietet archivierte Übungen nur an, solange sie im Plan stehen", async () => {
    const { admin, athlete, legDay, curl } = await setup();
    const old = await createExercise(admin.bearer, { name: "Curls alt" });
    for (const id of [curl.id, old.id]) {
      await api()
        .post(`/api/v1/exercises/${id}/archive`)
        .set("Authorization", admin.bearer)
        .expect(200);
    }
    const log = await started(athlete.bearer, { dayId: legDay.id });

    expect((await options(athlete.bearer, log, "curls")).map((x) => x.id)).toEqual([curl.id]);
  });

  it("gibt es nur zum eigenen Training", async () => {
    const { athlete, legDay } = await setup();
    const log = await started(athlete.bearer, { dayId: legDay.id });
    const other = await createAndLogin({ role: "athlete" });

    await api()
      .get(`/api/v1/me/workout-logs/${log.id}/exercise-options`)
      .set("Authorization", other.bearer)
      .expect(404);
  });
});

describe("restrictCompletionForApiKey", () => {
  const result = {
    newRecords: [{ exerciseId: "x" }],
    challenges: [{ challengeId: "c" }],
    averageDurationMinutes: 42,
  } as unknown as CompleteWorkoutResponse;
  const auth = (apiKey?: AuthContext["apiKey"]): AuthContext =>
    ({ userId: "u", role: "athlete", apiKey }) as AuthContext;

  it("lässt die Sitzung (ohne Key) unverändert", () => {
    expect(restrictCompletionForApiKey(result, auth())).toBe(result);
  });

  it("entfernt für einen workouts-Key Challenge-Daten und Bestwerte", () => {
    const out = restrictCompletionForApiKey(
      result,
      auth({ id: "k", name: "App", scopes: ["workouts:read"], rateLimit: 0 }),
    );
    expect(out.challenges).toEqual([]);
    expect(out.newRecords).toEqual([]);
    expect(out.averageDurationMinutes).toBe(42);
  });

  it("gibt Bestwerte nur mit stats:read, Challenge-Daten bleiben weg", () => {
    const out = restrictCompletionForApiKey(
      result,
      auth({ id: "k", name: "App", scopes: ["workouts:read", "stats:read"], rateLimit: 0 }),
    );
    expect(out.newRecords).toHaveLength(1);
    expect(out.challenges).toEqual([]);
  });
});
