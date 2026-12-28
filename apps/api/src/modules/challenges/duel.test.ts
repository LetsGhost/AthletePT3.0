import {
  addDays,
  todayIsoDate,
  type ChallengeDetail,
  type ChallengeListResponse,
  type CompleteWorkoutResponse,
  type NotificationListResponse,
  type Plan,
  type TeamDuelListResponse,
  type UpdateWorkoutRequest,
  type WorkoutLog,
} from "@athletept/shared";
import { Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";

import { api, createAndLogin, createUser, login } from "../../../test/helpers";
import { sentMails } from "../../lib/mail/mailer";
import { NotificationModel } from "../notifications/notification.model";
import { WorkoutLogModel } from "../workouts/workout-log.model";
import { runChallengeJob } from "./challenge-job";
import { ChallengeModel } from "./challenge.model";

async function setup() {
  const admin = await createAndLogin({ role: "sysadmin" });
  const exercise = await api()
    .post("/api/v1/exercises")
    .set("Authorization", admin.bearer)
    .send({
      name: "Kniebeuge",
      category: "compound",
      equipment: "barbell",
      primaryMuscles: ["quads"],
    });
  const coachA = await createAndLogin({ role: "coach", name: "Clara" });
  const coachB = await createAndLogin({ role: "coach", name: "Bernd" });
  const maxUser = await createUser({
    role: "athlete",
    coachId: coachA.user._id,
    name: "Max Muster",
    email: "max@example.com",
  });
  const lenaUser = await createUser({
    role: "athlete",
    coachId: coachB.user._id,
    name: "Lena Beispiel",
    email: "lena@example.com",
  });
  const max = await login(maxUser.email);
  const lena = await login(lenaUser.email);
  const maxId = maxUser.id as string;
  const plan = await api()
    .post(`/api/v1/athletes/${maxId}/plans`)
    .set("Authorization", coachA.bearer)
    .send({
      name: "Block 1",
      days: [
        {
          name: "Tag A",
          exercises: [{ exerciseId: exercise.body.id, sets: [{ kind: "working", repsMin: 5 }] }],
        },
      ],
    });
  const activated = await api()
    .post(`/api/v1/athletes/${maxId}/plans/${(plan.body as Plan).id}/activate`)
    .set("Authorization", coachA.bearer);
  const lenaPlan = await api()
    .post(`/api/v1/athletes/${lenaUser.id as string}/plans`)
    .set("Authorization", coachB.bearer)
    .send({
      name: "Block L",
      days: [
        {
          name: "Tag L",
          exercises: [{ exerciseId: exercise.body.id, sets: [{ kind: "working", repsMin: 5 }] }],
        },
      ],
    });
  const lenaActivated = await api()
    .post(`/api/v1/athletes/${lenaUser.id as string}/plans/${(lenaPlan.body as Plan).id}/activate`)
    .set("Authorization", coachB.bearer);
  return {
    lenaDayId: (lenaActivated.body as Plan).days[0]!.id,
    coachA,
    coachB,
    max,
    lena,
    maxId,
    lenaId: lenaUser.id as string,
    exerciseId: exercise.body.id as string,
    dayId: (activated.body as Plan).days[0]!.id,
  };
}

async function challenge(bearer: string, email: string, durationDays = 7) {
  const res = await api()
    .post("/api/v1/me/duels")
    .set("Authorization", bearer)
    .send({ metric: "volume", durationDays, email });
  return res;
}

async function notifications(bearer: string) {
  const res = await api().get("/api/v1/me/notifications").set("Authorization", bearer);
  return res.body as NotificationListResponse;
}

async function completeWorkout(bearer: string, dayId: string, date = todayIsoDate()) {
  const started = await api()
    .post("/api/v1/me/workout-logs")
    .set("Authorization", bearer)
    .send({ dayId, date });
  const completed = await api()
    .post(`/api/v1/me/workout-logs/${started.body.id}/complete`)
    .set("Authorization", bearer)
    .send({
      revision: started.body.revision,
      rating: null,
      notes: null,
      exercises: (started.body as WorkoutLog).exercises.map((e) => ({
        id: e.id,
        sets: [{ weightKg: 100, reps: 5, done: true }],
      })),
    } satisfies UpdateWorkoutRequest);
  return completed.body as CompleteWorkoutResponse;
}

const daysAgo = (days: number) => addDays(todayIsoDate(), -days);

/** Angenommenes Duell, das zurückdatiert bis gestern lief. */
async function endedDuel(max: string, lena: string) {
  const created = await challenge(max, "lena@example.com");
  const id = created.body.id as string;
  await api().post(`/api/v1/me/duels/${id}/accept`).set("Authorization", lena);
  await ChallengeModel.updateOne({ _id: id }, { startDate: daysAgo(7), endDate: daysAgo(1) });
  return id;
}

async function getDuel(bearer: string, id: string) {
  const res = await api().get(`/api/v1/me/challenges/${id}`).set("Authorization", bearer);
  return res.body as ChallengeDetail;
}

const finishedOf = async (bearer: string) =>
  (await notifications(bearer)).items.filter((n) => n.kind === "challenge_finished");

describe("Duelle", () => {
  it("lädt per E-Mail ein, startet bei Annahme und wertet über Coach-Grenzen", async () => {
    const { max, lena, lenaId, maxId, dayId, coachA, coachB } = await setup();
    const created = await challenge(max.bearer, " Lena@Example.com ");
    expect(created.status).toBe(201);
    const duel = created.body as ChallengeDetail;
    expect(duel).toMatchObject({ kind: "duel", status: "planned", title: "Meistes Volumen" });
    // Vor der Annahme verrät die Antwort nicht, wem die Adresse gehört.
    expect(duel.duel).toMatchObject({
      state: "pending",
      iAmChallenger: true,
      invitedEmail: "lena@example.com",
      opponentName: null,
    });
    expect(sentMails).toHaveLength(0);

    const inbox = await notifications(lena.bearer);
    expect(inbox.unreadCount).toBe(1);
    expect(inbox.items[0]).toMatchObject({
      kind: "duel_invite",
      title: "Max M. fordert dich zum Duell",
      challengeId: duel.id,
      challengeKind: "duel",
    });

    const invitation = await api()
      .get(`/api/v1/me/challenges/${duel.id}`)
      .set("Authorization", lena.bearer);
    expect(invitation.body.duel).toMatchObject({ iAmChallenger: false, opponentName: "Max M." });

    // Ein offenes Duell zählt nicht, bevor es angenommen ist.
    const before = await completeWorkout(max.bearer, dayId);
    expect(before.challenges).toEqual([]);

    const accepted = await api()
      .post(`/api/v1/me/duels/${duel.id}/accept`)
      .set("Authorization", lena.bearer);
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({
      status: "running",
      startDate: todayIsoDate(),
      endDate: addDays(todayIsoDate(), 6),
      participantCount: 2,
    });
    expect((await notifications(max.bearer)).items[0]).toMatchObject({
      kind: "duel_accepted",
      title: "Lena B. hat dein Duell angenommen",
    });

    // Training von heute zählt ab Annahme rückwirkend für den ganzen Tag.
    const mine = await api()
      .get(`/api/v1/me/challenges/${duel.id}`)
      .set("Authorization", max.bearer);
    const body = mine.body as ChallengeDetail;
    expect(body.duel).toMatchObject({ opponentName: "Lena B.", invitedEmail: null });
    expect(body.standings.map((s) => [s.name, s.score])).toEqual([
      ["Max Muster", 500],
      ["Lena B.", 0],
    ]);
    expect(body.daily).toEqual([{ athleteId: maxId, date: todayIsoDate(), value: 500 }]);

    // Coaches sehen die Duelle ihrer Athleten, fremde Athleten gekürzt.
    const teamA = await api()
      .get("/api/v1/coach/challenges/duels")
      .set("Authorization", coachA.bearer);
    expect((teamA.body as TeamDuelListResponse).items).toEqual([
      expect.objectContaining({
        athleteId: maxId,
        athleteName: "Max Muster",
        challenge: expect.objectContaining({
          duel: expect.objectContaining({ opponentName: "Lena B." }),
        }),
      }),
    ]);
    const teamB = await api()
      .get("/api/v1/coach/challenges/duels")
      .set("Authorization", coachB.bearer);
    expect((teamB.body as TeamDuelListResponse).items[0]).toMatchObject({
      athleteId: lenaId,
      challenge: { me: { name: "Lena Beispiel", score: 0 }, duel: { opponentName: "Max M." } },
    });
  });

  it("antwortet gleich, wenn zur Adresse kein Athlet gehört, und lässt die Einladung verfallen", async () => {
    const { max, coachB } = await setup();
    const unknown = await challenge(max.bearer, "niemand@example.com");
    const coach = await challenge(max.bearer, coachB.user.email);
    for (const res of [unknown, coach]) {
      expect(res.status).toBe(201);
      expect(res.body.duel).toMatchObject({ state: "pending", opponentName: null });
    }
    expect(sentMails).toHaveLength(0);

    const self = await challenge(max.bearer, "max@example.com");
    expect(self.body.code).toBe("duel_self");

    const later = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    expect(await runChallengeJob(later)).toEqual({ expired: 2 });
    const inbox = await notifications(max.bearer);
    expect(inbox.items.map((n) => [n.kind, n.text])).toEqual(
      expect.arrayContaining([
        ["duel_expired", "Meistes Volumen · niemand@example.com hat nicht reagiert"],
      ]),
    );
    // Verfallene Duelle verschwinden aus der Liste.
    const list = await api().get("/api/v1/me/challenges").set("Authorization", max.bearer);
    expect((list.body as ChallengeListResponse).items).toEqual([]);
  });

  it("begrenzt offene Duelle und erlaubt Ablehnen nur einmal", async () => {
    const { max, lena } = await setup();
    const first = await challenge(max.bearer, "lena@example.com");
    await challenge(max.bearer, "a@example.com");
    await challenge(max.bearer, "b@example.com");
    const fourth = await challenge(max.bearer, "c@example.com");
    expect(fourth.status).toBe(409);
    expect(fourth.body.code).toBe("duel_limit");

    const declined = await api()
      .post(`/api/v1/me/duels/${first.body.id}/decline`)
      .set("Authorization", lena.bearer);
    expect(declined.status).toBe(204);
    // Bei einer Einladung per E-Mail verrät die Ablehnung weder Konto noch Namen des Gegners.
    expect((await notifications(max.bearer)).items[0]).toMatchObject({
      kind: "duel_declined",
      title: "Deine Einladung wurde abgelehnt",
    });
    const again = await api()
      .post(`/api/v1/me/duels/${first.body.id}/accept`)
      .set("Authorization", lena.bearer);
    expect(again.body.code).toBe("duel_not_pending");

    // Fremde können nicht antworten.
    const outsider = await createAndLogin({ role: "athlete" });
    const foreign = await api()
      .post(`/api/v1/me/duels/${first.body.id}/accept`)
      .set("Authorization", outsider.bearer);
    expect(foreign.status).toBe(404);
  });

  it("zeigt dem Coach die eingeladene Adresse eines offenen Duells nicht", async () => {
    const { max, maxId, coachA } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    expect(created.status).toBe(201);

    // Der Athlet selbst (Herausforderer) sieht die von ihm eingegebene Adresse.
    expect((await getDuel(max.bearer, created.body.id)).duel).toMatchObject({
      invitedEmail: "lena@example.com",
    });

    // Sein Coach sieht dasselbe Duell, aber ohne die Adresse.
    const teamA = await api()
      .get("/api/v1/coach/challenges/duels")
      .set("Authorization", coachA.bearer);
    expect((teamA.body as TeamDuelListResponse).items).toEqual([
      expect.objectContaining({
        athleteId: maxId,
        challenge: expect.objectContaining({
          duel: expect.objectContaining({ invitedEmail: null }),
        }),
      }),
    ]);
  });

  it("nennt bei einer abgelehnten Revanche wieder den Namen", async () => {
    const { max, lena } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    await api()
      .post(`/api/v1/me/duels/${created.body.id}/accept`)
      .set("Authorization", lena.bearer);
    await api()
      .post(`/api/v1/me/duels/${created.body.id}/give-up`)
      .set("Authorization", max.bearer);

    const rematch = await api()
      .post(`/api/v1/me/duels/${created.body.id}/rematch`)
      .set("Authorization", max.bearer);
    expect(rematch.status).toBe(201);
    const declined = await api()
      .post(`/api/v1/me/duels/${rematch.body.id}/decline`)
      .set("Authorization", lena.bearer);
    expect(declined.status).toBe(204);

    // Bei einer Revanche kennen sich beide bereits, daher wieder mit Namen.
    const declinedNote = (await notifications(max.bearer)).items.find(
      (n) => n.kind === "duel_declined",
    );
    expect(declinedNote?.title).toBe("Lena B. hat abgelehnt");
  });

  it("beendet beim Aufgeben, meldet Ergebnisse und bietet Revanche", async () => {
    const { max, lena, maxId, lenaId } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    await api()
      .post(`/api/v1/me/duels/${created.body.id}/accept`)
      .set("Authorization", lena.bearer);

    const early = await api()
      .post(`/api/v1/me/duels/${created.body.id}/rematch`)
      .set("Authorization", max.bearer);
    expect(early.body.code).toBe("duel_not_finished");

    const gaveUp = await api()
      .post(`/api/v1/me/duels/${created.body.id}/give-up`)
      .set("Authorization", max.bearer);
    expect(gaveUp.status).toBe(200);
    const result = gaveUp.body as ChallengeDetail;
    expect(result).toMatchObject({ status: "finished", endedEarly: true });
    expect(result.duel!.gaveUpName).toBe("Max Muster");
    expect(result.standings.map((s) => [s.athleteId, s.rank, s.achieved])).toEqual([
      [lenaId, 1, true],
      [maxId, 2, false],
    ]);
    expect((await notifications(lena.bearer)).items[0]).toMatchObject({
      kind: "duel_gave_up",
      title: "Max M. hat aufgegeben",
    });
    // Das Ergebnis ist damit gemeldet, der Job schickt nichts mehr.
    await runChallengeJob();
    expect((await notifications(lena.bearer)).items).toHaveLength(2);

    const rematch = await api()
      .post(`/api/v1/me/duels/${created.body.id}/rematch`)
      .set("Authorization", max.bearer);
    expect(rematch.status).toBe(201);
    // Bei der Revanche ist der Gegner bekannt, seine Adresse bleibt verborgen.
    expect(rematch.body.duel).toMatchObject({
      state: "pending",
      opponentName: "Lena B.",
      invitedEmail: null,
    });

    // Läuft die Revanche-Einladung ab, darf die Benachrichtigung die Konto-Adresse des Gegners
    // nicht verraten, sondern nur seinen Anzeigenamen.
    const later = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    await runChallengeJob(later);
    const expired = (await notifications(max.bearer)).items.find((n) => n.kind === "duel_expired");
    expect(expired?.text).toContain("Lena B.");
    expect(expired?.text).not.toContain("lena@example.com");
  });

  it("meldet, wer überholt wurde", async () => {
    const { max, lena, dayId, lenaDayId } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    await api()
      .post(`/api/v1/me/duels/${created.body.id}/accept`)
      .set("Authorization", lena.bearer);
    await completeWorkout(lena.bearer, lenaDayId);
    const first = await completeWorkout(max.bearer, dayId);
    // Gleicher Wert, aber später erreicht: noch kein Überholen.
    expect(first.challenges[0]).toMatchObject({ rank: 2, previousRank: 2 });
    const second = await completeWorkout(max.bearer, dayId);
    expect(second.challenges[0]).toMatchObject({ rank: 1, previousRank: 2, score: 1000 });
    const overtaken = (await notifications(lena.bearer)).items.filter(
      (n) => n.kind === "challenge_overtaken",
    );
    expect(overtaken).toEqual([expect.objectContaining({ title: "Max M. hat dich überholt" })]);
  });

  it("meldet dasselbe Überholen nur einmal pro Tag", async () => {
    const { max, lena, dayId, lenaDayId } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    await api()
      .post(`/api/v1/me/duels/${created.body.id}/accept`)
      .set("Authorization", lena.bearer);
    await completeWorkout(lena.bearer, lenaDayId);
    await completeWorkout(max.bearer, dayId);
    await completeWorkout(max.bearer, dayId); // Max überholt Lena -> 1. Benachrichtigung
    // Lena zieht wieder vorbei, dann überholt Max erneut am selben Tag.
    await completeWorkout(lena.bearer, lenaDayId);
    await completeWorkout(lena.bearer, lenaDayId);
    await completeWorkout(max.bearer, dayId);
    await completeWorkout(max.bearer, dayId); // zweites Überholen -> entdoppelt
    const overtaken = (await notifications(lena.bearer)).items.filter(
      (n) => n.kind === "challenge_overtaken",
    );
    expect(overtaken).toHaveLength(1);
  });

  it("meldet Ergebnisse beendeter Challenges einmal", async () => {
    const { max, lena } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    await api()
      .post(`/api/v1/me/duels/${created.body.id}/accept`)
      .set("Authorization", lena.bearer);
    // Zurückdatieren: Das Duell lief bis gestern.
    await ChallengeModel.updateOne(
      { _id: created.body.id },
      { startDate: addDays(todayIsoDate(), -7), endDate: addDays(todayIsoDate(), -1) },
    );
    sentMails.length = 0;
    await runChallengeJob();
    await runChallengeJob();

    const maxInbox = await notifications(max.bearer);
    expect(maxInbox.items.filter((n) => n.kind === "challenge_finished")).toEqual([
      expect.objectContaining({
        title: "Duell gegen Lena B. beendet",
        text: "Meistes Volumen · 0 : 0",
      }),
    ]);
    expect(sentMails).toHaveLength(0);

    const read = await api()
      .post("/api/v1/me/notifications/read-all")
      .set("Authorization", max.bearer);
    expect(read.status).toBe(204);
    expect((await notifications(max.bearer)).unreadCount).toBe(0);
  });

  it("schließt ein Training auch ab, wenn die Benachrichtigung scheitert", async () => {
    const { max, lena, dayId, lenaDayId } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    await api()
      .post(`/api/v1/me/duels/${created.body.id}/accept`)
      .set("Authorization", lena.bearer);
    await completeWorkout(lena.bearer, lenaDayId);
    await completeWorkout(max.bearer, dayId);

    // Das zweite Training überholt Lena und löst damit eine Benachrichtigung aus.
    const insert = vi
      .spyOn(NotificationModel, "insertMany")
      .mockRejectedValueOnce(new Error("Datenbank nicht erreichbar"));
    const completed = await completeWorkout(max.bearer, dayId);
    expect(insert).toHaveBeenCalledOnce();
    insert.mockRestore();

    expect(completed.status).toBe("completed");
    expect(completed.challenges[0]).toMatchObject({ rank: 1, previousRank: 2 });
  });

  it("ändert ein gemeldetes Ergebnis durch Nachträge und Korrekturen nicht mehr", async () => {
    const { max, lena, dayId, lenaDayId } = await setup();
    const id = await endedDuel(max.bearer, lena.bearer);
    const winning = await completeWorkout(lena.bearer, lenaDayId, daysAgo(2));
    // Vor der Meldung zählen nachgetragene Trainings noch.
    expect((await getDuel(lena.bearer, id)).me).toMatchObject({ score: 500, achieved: true });
    await runChallengeJob();
    const reported = await getDuel(max.bearer, id);

    await completeWorkout(max.bearer, dayId, daysAgo(2));
    await completeWorkout(max.bearer, dayId, daysAgo(3));
    const corrected = await api()
      .put(`/api/v1/me/workout-logs/${winning.id}`)
      .set("Authorization", lena.bearer)
      .send({
        revision: winning.revision,
        rating: null,
        notes: null,
        exercises: winning.exercises.map((e) => ({
          id: e.id,
          sets: [{ weightKg: 10, reps: 1, done: true }],
        })),
      } satisfies UpdateWorkoutRequest);
    expect(corrected.status).toBe(200);
    await runChallengeJob();

    const after = await getDuel(max.bearer, id);
    expect(after).toEqual(reported);
    expect(after.standings.map((s) => [s.name, s.score, s.achieved])).toEqual([
      ["Lena B.", 500, true],
      ["Max Muster", 0, false],
    ]);
    expect(after.daily).toEqual([expect.objectContaining({ date: daysAgo(2), value: 500 })]);
    expect(await finishedOf(lena.bearer)).toEqual([
      expect.objectContaining({ title: "Duell gegen Max M. gewonnen" }),
    ]);
  });

  it("wartet mit dem Ergebnis auf ein noch laufendes Training, aber nicht auf vergessene", async () => {
    const { max, lena, dayId } = await setup();
    const id = await endedDuel(max.bearer, lena.bearer);
    const started = await api()
      .post("/api/v1/me/workout-logs")
      .set("Authorization", max.bearer)
      .send({ dayId, date: daysAgo(1) });
    await runChallengeJob();
    expect(await finishedOf(max.bearer)).toEqual([]);
    expect((await ChallengeModel.findById(id).lean())!.result).toBeUndefined();

    await WorkoutLogModel.updateOne(
      { _id: started.body.id },
      { startedAt: new Date(Date.now() - 7 * 60 * 60 * 1000) },
    );
    await runChallengeJob();
    expect(await finishedOf(max.bearer)).toHaveLength(1);
  });

  it("schreibt beim Aufgeben und bei früher gemeldeten Duellen fest, ohne neu zu melden", async () => {
    const { max, lena, dayId, lenaDayId } = await setup();
    // Vor 3.6 gemeldet: noch ohne festgeschriebenes Ergebnis.
    const old = await endedDuel(max.bearer, lena.bearer);
    await ChallengeModel.updateOne({ _id: old }, { resultNotifiedAt: new Date() });
    await completeWorkout(lena.bearer, lenaDayId, daysAgo(2));
    await runChallengeJob();
    expect(await finishedOf(lena.bearer)).toEqual([]);

    const created = await challenge(max.bearer, "lena@example.com");
    const id = created.body.id as string;
    await api().post(`/api/v1/me/duels/${id}/accept`).set("Authorization", lena.bearer);
    const gaveUp = await api()
      .post(`/api/v1/me/duels/${id}/give-up`)
      .set("Authorization", max.bearer);
    expect(gaveUp.status).toBe(200);

    await completeWorkout(max.bearer, dayId, daysAgo(2));
    await completeWorkout(max.bearer, dayId, daysAgo(3));
    await completeWorkout(max.bearer, dayId);
    expect((await getDuel(lena.bearer, old)).me).toMatchObject({ score: 500, achieved: true });
    expect((await getDuel(max.bearer, id)).me).toMatchObject({
      score: 0,
      rank: 2,
      achieved: false,
    });
  });

  it("entfernt gelöschte Athleten aus dem festgeschriebenen Ergebnis", async () => {
    const { max, lena, lenaId, lenaDayId, coachB } = await setup();
    const id = await endedDuel(max.bearer, lena.bearer);
    await completeWorkout(lena.bearer, lenaDayId, daysAgo(2));
    await runChallengeJob();
    const deleted = await api()
      .delete(`/api/v1/athletes/${lenaId}`)
      .set("Authorization", coachB.bearer);
    expect(deleted.status).toBe(204);

    expect(JSON.stringify((await ChallengeModel.findById(id).lean())!.result)).not.toContain(
      lenaId,
    );
    // Max wird dadurch nicht nachträglich zum Sieger.
    expect((await getDuel(max.bearer, id)).me).toMatchObject({ rank: 2, achieved: false });
  });
});

describe("Missbrauchsschutz bei Duellen", () => {
  it("meldet eine Ablehnung bei parallelen Anfragen nur einmal", async () => {
    const { max, lena } = await setup();
    const created = await challenge(max.bearer, "lena@example.com");
    const decline = () =>
      api().post(`/api/v1/me/duels/${created.body.id}/decline`).set("Authorization", lena.bearer);

    const [a, b] = await Promise.all([decline(), decline()]);
    // Genau eine Anfrage gewinnt, die andere bekommt den Konflikt.
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([204, 409]);

    const declined = (await notifications(max.bearer)).items.filter(
      (n) => n.kind === "duel_declined",
    );
    expect(declined).toHaveLength(1);
  });

  it("begrenzt neu erstellte Duelle pro Tag", async () => {
    const { max, maxId } = await setup();
    // 30 bereits heute erstellte Duelle (ohne offene Einladung, zählen nicht als offen).
    await ChallengeModel.insertMany(
      Array.from({ length: 30 }, () => ({
        kind: "duel",
        title: "Meistes Volumen",
        metric: "volume",
        scoring: "ranking",
        startDate: todayIsoDate(),
        endDate: todayIsoDate(),
        participantIds: [new Types.ObjectId(maxId)],
        createdById: new Types.ObjectId(maxId),
        invite: null,
        durationDays: 7,
      })),
    );

    const blocked = await challenge(max.bearer, "lena@example.com");
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("duel_daily_limit");
  });
});
