import {
  challengeStatusOn,
  tierFor,
  todayIsoDate,
  type ChallengeDetail,
  type ChallengeEntry,
  type ChallengeStanding,
  type ChallengeStatus,
  type ChallengeSummary,
  type DuelInfo,
  type DuelState,
} from "@athletept/shared";
import type { Types } from "mongoose";

import { TrainingPlanModel } from "../plans/plan.model";
import { UserModel } from "../users/user.model";
import { WorkoutLogModel, type StoredWorkoutLog } from "../workouts/workout-log.model";
import {
  computeDailyValues,
  computeStandings,
  plannedSessions,
  type ScoreDefinition,
  type ScoreEntry,
  type ScoreLog,
  type ScoreResult,
} from "./challenge-score";
import {
  ChallengeEntryModel,
  ChallengeModel,
  type StoredChallenge,
  type StoredChallengeEntry,
} from "./challenge.model";

/**
 * Aus wessen Sicht eine Challenge gezeigt wird. Echte Namen sieht nur, wer im selben Team ist
 * (gleicher Coach), alle anderen erscheinen gekürzt („Lena B.“).
 */
export interface Perspective {
  /** Athlet, dessen Stand `me` ist (der Athlet selbst oder für seinen Coach). */
  athleteId: string | null;
  /** Coach des Teams, dessen Namen voll erscheinen. */
  teamCoachId: string | null;
  /** Eigene Einträge nur für den Athleten selbst. */
  withEntries: boolean;
}

export const coachPerspective = (
  coachId: string,
  athleteId: string | null = null,
): Perspective => ({
  athleteId,
  teamCoachId: coachId,
  withEntries: false,
});

export async function athletePerspective(athleteId: string): Promise<Perspective> {
  const athlete = await UserModel.findById(athleteId, { coachId: 1 }).lean<{
    coachId: Types.ObjectId | null;
  }>();
  return {
    athleteId,
    teamCoachId: athlete?.coachId?.toString() ?? null,
    withEntries: true,
  };
}

/** Letzter Tag, der zählt: das Ende oder heute, was früher ist. */
export function lastCountingDate(challenge: StoredChallenge, today: string) {
  return challenge.endDate < today ? challenge.endDate : today;
}

/** Zustand eines Duells, `null` bei anderen Challenges. Abgelaufene Einladungen zählen sofort. */
export function duelStateOf(
  challenge: StoredChallenge,
  today: string,
  now = new Date(),
): DuelState | null {
  const invite = challenge.invite;
  if (challenge.kind !== "duel" || !invite) return null;
  if (invite.status === "declined") return "declined";
  if (invite.status === "expired") return "expired";
  if (invite.status === "pending") return invite.expiresAt <= now ? "expired" : "pending";
  return challengeStatusOn(challenge, today) === "finished" ? "finished" : "active";
}

export function statusOf(
  challenge: StoredChallenge,
  today: string,
  now = new Date(),
): ChallengeStatus {
  const duel = duelStateOf(challenge, today, now);
  if (duel === "pending") return "planned";
  if (duel === "declined" || duel === "expired") return "finished";
  return challengeStatusOn(challenge, today);
}

/** Abgelehnte und verfallene Duelle tauchen in keiner Liste auf, nur in Benachrichtigungen. */
export function isListed(challenge: StoredChallenge, today: string) {
  const duel = duelStateOf(challenge, today);
  return duel !== "declined" && duel !== "expired";
}

/** Gewertet wird erst, wenn ein Duell angenommen ist. */
function isScored(challenge: StoredChallenge, today: string) {
  const duel = duelStateOf(challenge, today);
  return duel === null || duel === "active" || duel === "finished";
}

type LogForScore = Pick<
  StoredWorkoutLog,
  "_id" | "athleteId" | "date" | "completedAt" | "stats" | "dayId"
> & { exercises: Pick<StoredWorkoutLog["exercises"][number], "skipped" | "planExerciseId">[] };

function toScoreLog(log: LogForScore): ScoreLog {
  // Spontane Übungen gehören nicht zum Plan und gleichen ausgelassene nicht aus.
  const planned = log.exercises.filter((e) => e.planExerciseId);
  return {
    id: log._id.toString(),
    athleteId: log.athleteId.toString(),
    date: log.date,
    completedAt: log.completedAt,
    dayId: log.dayId.toString(),
    doneShare: planned.length ? planned.filter((e) => !e.skipped).length / planned.length : 1,
    stats: log.stats.map((s) => ({
      exerciseId: s.exerciseId.toString(),
      volumeKg: s.volumeKg,
      setCount: s.setCount,
      estimated1rm: s.estimated1rm,
    })),
  };
}

function toScoreEntry(entry: StoredChallengeEntry): ScoreEntry {
  return {
    athleteId: entry.athleteId.toString(),
    date: entry.date,
    value: entry.value,
    updatedAt: entry.updatedAt,
  };
}

export interface ScoreData {
  logs: ScoreLog[];
  entries: ScoreEntry[];
  /** Geplante Einheiten je Athlet, nur bei der Planerfüllung gefüllt. */
  planned: Map<string, number>;
}

/**
 * Geplante Einheiten je Teilnehmer im ganzen Zeitraum der Challenge.
 * shortcut: solange sie läuft, zählt der heute aktive Plan, ein Planwechsel ändert also auch den
 * Stand vergangener Tage; bei Bedarf über die Planversionen (`planRevision`) je Woche rechnen.
 */
async function loadPlanned(challenge: StoredChallenge) {
  if (challenge.plannedSessions) return new Map(Object.entries(challenge.plannedSessions));
  const plans = await TrainingPlanModel.find(
    { athleteId: { $in: challenge.participantIds }, status: "active" },
    { athleteId: 1, "days.weekday": 1 },
  ).lean<{ athleteId: Types.ObjectId; days: { weekday: number | null }[] }[]>();
  return new Map(
    plans.map((p) => [
      p.athleteId.toString(),
      plannedSessions(
        p.days.map((d) => d.weekday ?? null),
        challenge.startDate,
        challenge.endDate,
      ),
    ]),
  );
}

/** Trainings bzw. Einträge, aus denen sich der Stand einer Challenge ergibt. */
export async function loadScoreData(challenge: StoredChallenge, today: string): Promise<ScoreData> {
  const lastDate = lastCountingDate(challenge, today);
  if (
    // Beim festgeschriebenen Ergebnis zählen die Trainings nicht mehr, nur freie Einträge werden
    // noch angezeigt.
    (challenge.result && challenge.metric !== "manual") ||
    lastDate < challenge.startDate ||
    challenge.participantIds.length === 0 ||
    !isScored(challenge, today)
  ) {
    return { logs: [], entries: [], planned: new Map() };
  }
  const range = { $gte: challenge.startDate, $lte: lastDate };
  if (challenge.metric === "manual") {
    const entries = await ChallengeEntryModel.find({
      challengeId: challenge._id,
      date: range,
    }).lean<StoredChallengeEntry[]>();
    return { logs: [], entries: entries.map(toScoreEntry), planned: new Map() };
  }
  const [logs, planned] = await Promise.all([
    WorkoutLogModel.find(
      { athleteId: { $in: challenge.participantIds }, status: "completed", date: range },
      {
        athleteId: 1,
        date: 1,
        completedAt: 1,
        stats: 1,
        dayId: 1,
        "exercises.skipped": 1,
        "exercises.planExerciseId": 1,
      },
    ).lean<LogForScore[]>(),
    challenge.metric === "plan_adherence" ? loadPlanned(challenge) : new Map<string, number>(),
  ]);
  return { logs: logs.map(toScoreLog), entries: [], planned };
}

function definitionOf(challenge: StoredChallenge, today: string): ScoreDefinition {
  return {
    metric: challenge.metric,
    exerciseId: challenge.exerciseId?.toString() ?? null,
    manualMode: challenge.manualMode,
    dailyTarget: challenge.dailyTarget,
    scoring: challenge.scoring,
    goalValue: challenge.goalValue,
    startDate: challenge.startDate,
    lastDate: lastCountingDate(challenge, today),
    finished: statusOf(challenge, today) === "finished",
  };
}

/**
 * Stand aller Teilnehmer, nach dem Ende das festgeschriebene Ergebnis. Wer im Duell aufgegeben hat, landet hinter dem Gegner, egal mit
 * welchem Wert.
 */
export function score(challenge: StoredChallenge, today: string, data: ScoreData): ScoreResult {
  if (challenge.result) return challenge.result;
  const result = computeStandings(
    definitionOf(challenge, today),
    challenge.participantIds.map((id) => id.toString()),
    data.logs,
    data.entries,
    data.planned,
  );
  const quitter = challenge.gaveUpById?.toString();
  if (!quitter) return result;
  const standings = [
    ...result.standings.filter((s) => s.athleteId !== quitter),
    ...result.standings.filter((s) => s.athleteId === quitter),
  ].map((s, index) => ({ ...s, rank: index + 1, achieved: s.athleteId !== quitter }));
  return { ...result, standings };
}

/** Tageswerte für den Verlauf im Duell. */
function dailyValues(challenge: StoredChallenge, today: string, data: ScoreData) {
  if (challenge.kind !== "duel") return [];
  return challenge.result?.daily ?? computeDailyValues(definitionOf(challenge, today), data.logs);
}

/**
 * Schreibt das Endergebnis einer beendeten Challenge fest und liefert sie mit Ergebnis zurück.
 * Ein schon vorhandenes Ergebnis bleibt.
 */
export async function freezeResult(challenge: StoredChallenge, today: string) {
  if (challenge.result) return challenge;
  const data = await loadScoreData(challenge, today);
  const result = { ...score(challenge, today, data), daily: dailyValues(challenge, today, data) };
  const updated = await ChallengeModel.findOneAndUpdate(
    { _id: challenge._id, result: null },
    { $set: { result } },
    { returnDocument: "after" },
  ).lean<StoredChallenge>();
  // Parallel festgeschrieben: Es gilt das Ergebnis, das zuerst da war.
  return (
    updated ?? (await ChallengeModel.findById(challenge._id).lean<StoredChallenge>()) ?? challenge
  );
}

interface UserInfo {
  name: string;
  coachId: string | null;
  nickname: string | null;
}

export async function usersOf(ids: readonly (Types.ObjectId | string)[]) {
  const users = await UserModel.find(
    { _id: { $in: ids } },
    { name: 1, coachId: 1, nickname: 1 },
  ).lean<
    {
      _id: Types.ObjectId;
      name: string;
      coachId: Types.ObjectId | null;
      nickname?: string | null;
    }[]
  >();
  return new Map<string, UserInfo>(
    users.map((u) => [
      u._id.toString(),
      { name: u.name, coachId: u.coachId?.toString() ?? null, nickname: u.nickname ?? null },
    ]),
  );
}

/** „Lena Beispiel“ → „Lena B.“ */
export function shortName(name: string) {
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : (first ?? name);
}

/**
 * Voller Name im eigenen Team und für sich selbst, sonst Spitzname bzw. gekürzt. Mit
 * `revealTeam = false` zählt die gemeinsame Coach-Zugehörigkeit nicht – nur man selbst und der
 * eigene Coach bleiben voll. Für System-Runden, in denen Teilnehmer nur mit Spitznamen antreten.
 */
export function displayName(
  id: string,
  user: UserInfo,
  perspective: Perspective,
  revealTeam = true,
) {
  const sameTeam =
    id === perspective.athleteId ||
    id === perspective.teamCoachId ||
    (revealTeam && perspective.teamCoachId !== null && user.coachId === perspective.teamCoachId);
  return sameTeam ? user.name : (user.nickname ?? shortName(user.name));
}

function duelInfo(
  challenge: StoredChallenge,
  state: DuelState,
  users: Map<string, UserInfo>,
  perspective: Perspective,
): DuelInfo {
  const invite = challenge.invite!;
  const challengerId = challenge.createdById?.toString() ?? null;
  const inviteeId = invite.athleteId?.toString() ?? null;
  const viewer = perspective.athleteId;
  const iAmChallenger = viewer === null ? null : viewer === challengerId;
  // Der Herausforderer erfährt erst mit der Annahme, wem die Adresse gehört (bei einer Revanche
  // kennt er den Gegner schon).
  const inviteeKnown = invite.status === "accepted" || Boolean(challenge.rematchOfId);
  const opponentId = viewer === challengerId ? (inviteeKnown ? inviteeId : null) : challengerId;
  const nameOf = (id: string | null) => {
    const user = id ? users.get(id) : undefined;
    return id && user ? displayName(id, user, perspective) : null;
  };
  return {
    state,
    iAmChallenger,
    durationDays: challenge.durationDays ?? 0,
    expiresAt: invite.expiresAt.toISOString(),
    // Nur der Athlet selbst sieht die eingeladene Adresse, nicht sein Coach (dessen Perspektive
    // setzt withEntries=false, benutzt aber die athleteId des Athleten).
    invitedEmail: perspective.withEntries && iAmChallenger && !inviteeKnown ? invite.email : null,
    opponentName: nameOf(opponentId),
    gaveUpName: nameOf(challenge.gaveUpById?.toString() ?? null),
  };
}

/** So viele Plätze zeigt eine globale Rangliste oben, dazu die Nachbarn des Betrachters. */
const SYSTEM_TOP = 10;
const SYSTEM_AROUND = 2;

/** Globale Ranglisten können lang sein: oben die Besten, dazu die Plätze um den Betrachter. */
function visibleStandings(standings: ChallengeStanding[]) {
  const mine = standings.findIndex((s) => s.isMe);
  return standings.filter(
    (_, index) => index < SYSTEM_TOP || (mine !== -1 && Math.abs(index - mine) <= SYSTEM_AROUND),
  );
}

export async function buildDetail(
  challenge: StoredChallenge,
  perspective: Perspective,
): Promise<ChallengeDetail> {
  const today = todayIsoDate();
  const data = await loadScoreData(challenge, today);
  const result = score(challenge, today, data);
  const users = await usersOf([
    ...challenge.participantIds,
    ...(challenge.coachId ? [challenge.coachId] : []),
    ...(challenge.createdById ? [challenge.createdById] : []),
    ...(challenge.invite?.athleteId ? [challenge.invite.athleteId] : []),
  ]);

  // In System-Runden treten Teilnehmer mit Spitznamen an. Nur der Coach (seine Perspektive ohne
  // eigene Einträge) sieht die Klarnamen seines Teams; ein Athlet sieht Mitstreiter per Spitzname.
  const revealTeam = challenge.kind !== "system" || !perspective.withEntries;

  // Teilnehmer ohne Konto (gelöscht) fallen weg.
  const standings: ChallengeStanding[] = result.standings
    .filter((s) => users.has(s.athleteId))
    .map((s) => ({
      athleteId: s.athleteId,
      name: displayName(s.athleteId, users.get(s.athleteId)!, perspective, revealTeam),
      score: s.score,
      rank: s.rank,
      achieved: s.achieved,
      isMe: s.athleteId === perspective.athleteId,
      tier: challenge.tiers?.length ? tierFor(s.score, challenge.tiers) : null,
    }));
  const me = standings.find((s) => s.isMe) ?? null;

  let entries: ChallengeEntry[] = [];
  let todayValue: number | null = null;
  if (challenge.metric === "manual" && perspective.athleteId) {
    const own = data.entries
      .filter((e) => e.athleteId === perspective.athleteId)
      .sort((a, b) => a.date.localeCompare(b.date));
    todayValue = own.find((e) => e.date === today)?.value ?? null;
    if (perspective.withEntries) entries = own.map((e) => ({ date: e.date, value: e.value }));
  }

  const state = duelStateOf(challenge, today);
  return {
    id: challenge._id.toString(),
    kind: challenge.kind,
    metric: challenge.metric,
    scoring: challenge.scoring,
    title: challenge.title,
    description: challenge.description,
    exerciseId: challenge.exerciseId?.toString() ?? null,
    exerciseName: challenge.exerciseName,
    manualMode: challenge.manualMode,
    dailyTarget: challenge.dailyTarget,
    goalValue: challenge.goalValue,
    startDate: challenge.startDate,
    endDate: challenge.endDate,
    status: statusOf(challenge, today),
    endedEarly: challenge.endedEarly,
    today,
    prize: challenge.prize,
    ownerName: challenge.coachId ? (users.get(challenge.coachId.toString())?.name ?? null) : null,
    participantCount: standings.length,
    teamScore: result.teamScore,
    achievedCount: standings.filter((s) => s.achieved).length,
    leader: standings[0] ?? null,
    me,
    todayValue,
    duel: state ? duelInfo(challenge, state, users, perspective) : null,
    tiers: challenge.tiers?.length ? challenge.tiers : null,
    joined:
      perspective.athleteId !== null &&
      challenge.participantIds.some((p) => p.toString() === perspective.athleteId),
    standings: challenge.kind === "system" ? visibleStandings(standings) : standings,
    entries,
    daily: dailyValues(challenge, today, data),
  };
}

export function toSummary({
  standings: _s,
  entries: _e,
  daily: _d,
  ...summary
}: ChallengeDetail): ChallengeSummary {
  return summary;
}

/** Laufende zuerst, dann geplante, dann beendete (neueste zuerst). */
export function sortForList(items: ChallengeSummary[]) {
  const order = { running: 0, planned: 1, finished: 2 } as const;
  return items.sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      (a.status === "finished"
        ? b.endDate.localeCompare(a.endDate)
        : a.endDate.localeCompare(b.endDate)),
  );
}
