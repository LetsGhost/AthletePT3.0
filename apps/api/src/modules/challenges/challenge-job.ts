import { badgeTierLabels, tierFor, todayIsoDate } from "@athletept/shared";
import { logger } from "../../lib/logger/logger";
import { notify, type NewNotification } from "../notifications/notification.service";
import { athletePerspective, displayName, freezeResult, usersOf } from "./challenge-view";
import { ChallengeModel, type StoredChallenge } from "./challenge.model";
import { ensureSystemRounds } from "./system.service";
import { WorkoutLogModel } from "../workouts/workout-log.model";

const INTERVAL_MS = 60 * 60 * 1000;
/** So lange nach dem Start wartet das Ergebnis auf ein noch laufendes Training. */
const RUNNING_WORKOUT_GRACE_MS = 6 * 60 * 60 * 1000;
const numberFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });

/** Einladungen, deren Frist abgelaufen ist: verfallen lassen und den Herausforderer informieren. */
async function expireInvites(now: Date) {
  const duels = await ChallengeModel.find({
    kind: "duel",
    "invite.status": "pending",
    "invite.expiresAt": { $lte: now },
  }).lean<StoredChallenge[]>();
  for (const duel of duels) {
    const result = await ChallengeModel.updateOne(
      { _id: duel._id, "invite.status": "pending" },
      { $set: { "invite.status": "expired" } },
    );
    if (result.modifiedCount === 0 || !duel.createdById) continue;
    // Bei einer Revanche hat der Server die Konto-Adresse des Gegners eingetragen, nicht der
    // Nutzer. Diese darf nicht in die Benachrichtigung, sonst verrät sie das Konto (über Mandanten
    // hinweg). Dann den Anzeigenamen aus Sicht des Herausforderers verwenden; sonst die vom
    // Herausforderer selbst eingegebene Adresse.
    let who = duel.invite!.email;
    if (duel.rematchOfId) {
      const opponentId = duel.invite!.athleteId?.toString() ?? null;
      if (opponentId) {
        const perspective = await athletePerspective(duel.createdById.toString());
        const users = await usersOf([opponentId]);
        const info = users.get(opponentId);
        who = info ? displayName(opponentId, info, perspective) : "Dein Gegner";
      } else {
        who = "Dein Gegner";
      }
    }
    await notify([
      {
        userId: duel.createdById,
        kind: "duel_expired",
        title: "Einladung verfallen",
        text: `${duel.title} · ${who} hat nicht reagiert`,
        challengeId: duel._id,
      },
    ]);
  }
  return duels.length;
}

interface Outcome {
  title: string;
  text: string;
}

function outcomeFor(
  challenge: StoredChallenge,
  standing: { athleteId: string; score: number; rank: number; achieved: boolean | null },
  total: number,
  opponent: { name: string; score: number } | null,
): Outcome {
  const won = standing.achieved === true;
  if (challenge.kind === "duel" && opponent) {
    const result = `${numberFormat.format(standing.score)} : ${numberFormat.format(opponent.score)}`;
    return won
      ? { title: `Duell gegen ${opponent.name} gewonnen`, text: `${challenge.title} · ${result}` }
      : { title: `Duell gegen ${opponent.name} beendet`, text: `${challenge.title} · ${result}` };
  }
  if (challenge.tiers?.length) {
    const tier = tierFor(standing.score, challenge.tiers);
    return {
      title: tier
        ? `${challenge.title}: ${badgeTierLabels[tier]}`
        : `${challenge.title} ist beendet`,
      text: `Platz ${standing.rank} von ${total}`,
    };
  }
  if (challenge.scoring === "ranking") {
    return won
      ? { title: `${challenge.title}: gewonnen!`, text: `Platz 1 von ${total}` }
      : { title: `${challenge.title} ist beendet`, text: `Platz ${standing.rank} von ${total}` };
  }
  const goal = challenge.scoring === "team_goal" ? "Team-Ziel" : "Ziel";
  return won
    ? { title: `${challenge.title}: ${goal} erreicht`, text: "Stark durchgezogen" }
    : { title: `${challenge.title} ist beendet`, text: `${goal} knapp verfehlt` };
}

/**
 * Läuft noch ein Training, das für die Challenge zählt (z. B. über Mitternacht am letzten Tag)?
 * Vergessene Trainings halten das Ergebnis nicht auf.
 */
async function hasRunningWorkout(challenge: StoredChallenge, now: Date) {
  if (challenge.metric === "manual") return false;
  const running = await WorkoutLogModel.exists({
    athleteId: { $in: challenge.participantIds },
    status: "in_progress",
    date: { $gte: challenge.startDate, $lte: challenge.endDate },
    startedAt: { $gt: new Date(now.getTime() - RUNNING_WORKOUT_GRACE_MS) },
  });
  return running !== null;
}

/**
 * Beendete Challenges: Ergebnis festschreiben und einmal je Teilnehmer in der App melden. Schon
 * gemeldete ohne Ergebnis (vor Version 3.6 beendet) werden nur festgeschrieben.
 */
async function reportResults(now: Date) {
  const today = todayIsoDate(now);
  const challenges = await ChallengeModel.find({
    $and: [
      { $or: [{ resultNotifiedAt: null }, { result: null }] },
      { $or: [{ endDate: { $lt: today } }, { endedEarly: true }] },
    ],
    // Abgelehnte und verfallene Duelle haben kein Ergebnis.
    "invite.status": { $nin: ["pending", "declined", "expired"] },
  }).lean<StoredChallenge[]>();

  for (const ended of challenges) {
    if (!ended.resultNotifiedAt && (await hasRunningWorkout(ended, now))) continue;
    const challenge = await freezeResult(ended, today);
    if (!challenge.result || challenge.resultNotifiedAt) continue;
    const claimed = await ChallengeModel.updateOne(
      { _id: challenge._id, resultNotifiedAt: null },
      { $set: { resultNotifiedAt: now } },
    );
    if (claimed.modifiedCount === 0) continue;

    const { standings } = challenge.result;
    const users = await usersOf(standings.map((s) => s.athleteId));
    const notifications: NewNotification[] = [];

    for (const standing of standings) {
      const user = users.get(standing.athleteId);
      if (!user) continue;
      const other = standings.find((s) => s.athleteId !== standing.athleteId);
      const otherUser = other ? users.get(other.athleteId) : undefined;
      const opponent =
        other && otherUser
          ? {
              name: displayName(other.athleteId, otherUser, {
                athleteId: standing.athleteId,
                teamCoachId: user.coachId,
                withEntries: false,
              }),
              score: other.score,
            }
          : null;
      const outcome = outcomeFor(challenge, standing, standings.length, opponent);
      notifications.push({
        userId: standing.athleteId,
        kind: "challenge_finished",
        title: outcome.title,
        text: outcome.text,
        challengeId: challenge._id,
      });
    }
    await notify(notifications);
  }
}

/** Ein Durchlauf. Idempotent, jede Meldung geht höchstens einmal raus. */
export async function runChallengeJob(now = new Date()) {
  await ensureSystemRounds(todayIsoDate(now));
  const expired = await expireInvites(now);
  await reportResults(now);
  return { expired };
}

/** Beim Start und danach stündlich. Reicht für eine einzelne API-Instanz. */
export function startChallengeJob() {
  const run = async () => {
    try {
      await runChallengeJob();
    } catch (error) {
      logger.error("Challenge-Job fehlgeschlagen", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  void run();
  setInterval(() => void run(), INTERVAL_MS).unref();
}
