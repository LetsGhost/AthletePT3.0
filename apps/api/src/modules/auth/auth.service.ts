import { randomUUID } from "node:crypto";

import type { AuthResponse } from "@athletept/shared";
import type { ClientSession, Types } from "mongoose";

import { env } from "../../config/env";
import { withTransaction } from "../../lib/db";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from "../../lib/errors";
import { logger } from "../../lib/logger/logger";
import { hashPassword, verifyPassword } from "../../lib/password";
import { generateToken, hashToken } from "../../lib/tokens";
import { deleteAllAthleteData } from "../athletes/athlete-data";
import { UserModel, toUserDto, type UserDocument } from "../users/user.model";
import { UserTokenModel } from "../users/user-token.model";
import { signAccessToken } from "./access-token";
import { SessionModel } from "./session.model";

/**
 * Zeitfenster, in dem ein soeben rotiertes Refresh-Token noch einmal auftauchen darf, ohne als
 * Diebstahl zu gelten. Passiert, wenn zwei Tabs gleichzeitig refreshen.
 */
const ROTATION_GRACE_MS = 30_000;

export interface IssuedSession extends AuthResponse {
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface ClientMeta {
  userAgent?: string | undefined;
}

function invalidCredentials() {
  // Bewusst dieselbe Antwort für unbekannte E-Mail und falsches Passwort.
  return new UnauthorizedError("E-Mail oder Passwort ist falsch", "invalid_credentials");
}

export async function issueSession(
  user: UserDocument,
  meta: ClientMeta,
  familyId: string = randomUUID(),
): Promise<IssuedSession> {
  const refreshToken = generateToken();
  const refreshExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  const tokenVersion = user.tokenVersion ?? 0;

  await SessionModel.create({
    userId: user._id,
    tokenHash: hashToken(refreshToken),
    familyId,
    tokenVersion,
    expiresAt: refreshExpiresAt,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
  });

  return {
    accessToken: signAccessToken({
      userId: user._id.toString(),
      role: user.role,
      tokenVersion,
    }),
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
    user: toUserDto(user),
    refreshToken,
    refreshExpiresAt,
  };
}

export async function login(email: string, password: string, meta: ClientMeta) {
  const user = await UserModel.findOne({ email }).select("+passwordHash");
  const valid = await verifyPassword(password, user?.passwordHash);
  if (!user || !valid) {
    throw invalidCredentials();
  }
  // Erst nach korrektem Passwort verraten, dass das Konto gesperrt ist.
  if (user.status === "disabled") {
    throw new ForbiddenError("Dein Konto ist deaktiviert", "account_disabled");
  }
  if (user.status !== "active") {
    throw invalidCredentials();
  }

  user.lastLoginAt = new Date();
  await user.save();
  return issueSession(user, meta);
}

export async function refresh(refreshToken: string, meta: ClientMeta) {
  const session = await SessionModel.findOne({ tokenHash: hashToken(refreshToken) });
  if (!session || session.expiresAt.getTime() <= Date.now()) {
    throw new UnauthorizedError("Sitzung abgelaufen", "session_expired");
  }

  if (session.revokedAt) {
    const recentlyRotated =
      session.rotatedAt && Date.now() - session.rotatedAt.getTime() < ROTATION_GRACE_MS;
    if (recentlyRotated) {
      // Paralleler Refresh: Der Browser hat das neue Cookie bereits. Client soll es erneut versuchen.
      throw new ConflictError("Sitzung wurde gerade erneuert", "refresh_conflict");
    }
    logger.warn("Wiederverwendetes Refresh-Token, Session-Familie wird widerrufen", {
      userId: session.userId.toString(),
    });
    await revokeFamily(session.familyId);
    // Wiederverwendung eines rotierten Tokens deutet auf Diebstahl: tokenVersion erhöhen, damit
    // auch ein bereits aus dem gestohlenen Token gelöstes Access-Token sofort ungültig wird und
    // nicht erst nach Ablauf (bis zu 60 min).
    await UserModel.updateOne({ _id: session.userId }, { $inc: { tokenVersion: 1 } });
    throw new UnauthorizedError("Sitzung abgelaufen", "session_expired");
  }

  const user = await UserModel.findById(session.userId);
  if (!user || user.status !== "active") {
    await revokeFamily(session.familyId);
    throw new UnauthorizedError("Sitzung abgelaufen", "session_expired");
  }

  // Die Sitzung muss noch zur aktuellen tokenVersion des Users passen. So wird eine Sitzung, die
  // im Rennen mit einem Passwortwechsel/-Reset (der tokenVersion erhöht) erzeugt wurde, hier nicht
  // mehr erneuert. Die bei einem Wechsel bewusst ausgenommene Familie wird dort mitgezogen.
  if ((session.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
    await revokeFamily(session.familyId);
    throw new UnauthorizedError("Sitzung abgelaufen", "session_expired");
  }

  // Atomar widerrufen, damit zwei parallele Requests nicht beide eine neue Session erzeugen.
  const claimed = await SessionModel.findOneAndUpdate(
    { _id: session._id, revokedAt: null },
    { revokedAt: new Date(), rotatedAt: new Date() },
  );
  if (!claimed) {
    throw new ConflictError("Sitzung wurde gerade erneuert", "refresh_conflict");
  }

  return issueSession(user, meta, session.familyId);
}

export async function logout(refreshToken: string | undefined) {
  if (!refreshToken) return;
  const session = await SessionModel.findOne({ tokenHash: hashToken(refreshToken) });
  if (session) {
    await revokeFamily(session.familyId);
  }
}

async function revokeFamily(familyId: string) {
  await SessionModel.updateMany({ familyId, revokedAt: null }, { revokedAt: new Date() });
}

/**
 * Beendet alle Sitzungen eines Users, optional mit Ausnahme der aktuellen. Macht außerdem alle
 * ausgestellten Access-Tokens ungültig; die ausgenommene Sitzung holt sich per Refresh ein neues.
 */
export async function revokeAllSessions(
  userId: Types.ObjectId | string,
  exceptToken?: string,
  session?: ClientSession,
) {
  let exceptFamilyId: string | undefined;
  if (exceptToken) {
    const current = await SessionModel.findOne({ tokenHash: hashToken(exceptToken) }).session(
      session ?? null,
    );
    if (current) exceptFamilyId = current.familyId;
  }
  const filter: Record<string, unknown> = { userId, revokedAt: null };
  if (exceptFamilyId) filter.familyId = { $ne: exceptFamilyId };

  // Erst die Sitzungen, dann die Tokens: Ein abgewiesener Client kann sich so nicht mehr
  // zwischendurch per Refresh ein Token mit der neuen Version holen.
  await SessionModel.updateMany(filter, { revokedAt: new Date() }, { session });
  const updated = await UserModel.findOneAndUpdate(
    { _id: userId },
    { $inc: { tokenVersion: 1 } },
    { returnDocument: "after", session },
  );
  // Die ausgenommene Familie (aktuelles Gerät) muss die neue Version übernehmen, sonst würde ihr
  // Refresh an der Versionsprüfung scheitern.
  if (exceptFamilyId) {
    await SessionModel.updateMany(
      { userId, familyId: exceptFamilyId, revokedAt: null },
      { tokenVersion: updated?.tokenVersion ?? 0 },
      { session },
    );
  }
}

export async function getCurrentUser(userId: string) {
  const user = await UserModel.findById(userId);
  if (!user) {
    throw new NotFoundError("Benutzer nicht gefunden");
  }
  return toUserDto(user);
}

/** Lädt den Benutzer samt Passwort-Hash und bricht ab, wenn das Passwort nicht stimmt. */
async function loadUserWithPassword(userId: string, password: string, wrongMessage: string) {
  const user = await UserModel.findById(userId).select("+passwordHash");
  if (!user) {
    throw new NotFoundError("Benutzer nicht gefunden");
  }
  if (!(await verifyPassword(password, user.passwordHash))) {
    throw new ForbiddenError(wrongMessage, "wrong_password");
  }
  return user;
}

export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  currentRefreshToken: string | undefined,
) {
  const user = await loadUserWithPassword(
    userId,
    currentPassword,
    "Das aktuelle Passwort ist falsch",
  );

  const passwordHash = await hashPassword(newPassword);
  // Passwort schreiben, offene Reset-Links entwerten und Sitzungen widerrufen in einer Transaktion:
  // Ein Teilabbruch darf nicht das neue Passwort setzen und zugleich alte Sitzungen gültig lassen.
  await withTransaction(async (session) => {
    await UserModel.updateOne({ _id: user._id }, { passwordHash }, { session });
    // Ein offener Reset-Link würde das neue Passwort sonst noch überschreiben können.
    await UserTokenModel.deleteMany({ userId: user._id, type: "password_reset" }, { session });
    // Andere Geräte abmelden, das aktuelle bleibt angemeldet.
    await revokeAllSessions(user._id, currentRefreshToken, session);
  });
}

/** Athlet löscht sein Konto selbst, sofort und mit allen Daten (DSGVO). */
export async function deleteOwnAccount(userId: string, password: string) {
  const user = await loadUserWithPassword(userId, password, "Das Passwort ist falsch");
  await withTransaction((session) => deleteAllAthleteData(user._id, session));
}
