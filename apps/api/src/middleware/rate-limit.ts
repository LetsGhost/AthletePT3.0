import { createHash } from "node:crypto";

import type { Request } from "express";
import { ipKeyGenerator, MemoryStore, rateLimit } from "express-rate-limit";

import { env } from "../config/env";
import { logger } from "../lib/logger/logger";
import { rateLimitUserId } from "../modules/auth/access-token";
import { bearerToken } from "./authenticate";
import { sendProblem } from "./error-handler";

// Muss mit REFRESH_COOKIE in modules/auth/auth.routes.ts übereinstimmen (dort definiert, um einen
// Import-Zyklus zu vermeiden).
const REFRESH_COOKIE = "atp_refresh";

function normalizedEmail(req: Request): string | undefined {
  const value: unknown = (req.body as { email?: unknown } | undefined)?.email;
  return typeof value === "string" ? value.trim().toLowerCase() : undefined;
}

function ipKey(req: Request): string {
  return `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Schlüssel pro Zielkonto (normalisierte E-Mail) für das Login-Limit; ohne E-Mail die IP. */
export function loginAccountKey(req: Request): string {
  const email = normalizedEmail(req);
  return email ? `login:${sha256(email)}` : ipKey(req);
}

/** Schlüssel pro Refresh-Cookie (gehasht) für das Refresh-Limit; ohne Cookie die IP. */
export function refreshKey(req: Request): string {
  const cookie: unknown = req.cookies?.[REFRESH_COOKIE];
  return typeof cookie === "string" && cookie.length > 0 ? `refresh:${sha256(cookie)}` : ipKey(req);
}

interface LimiterOptions {
  windowMinutes: number;
  limit: number | ((req: Request) => number);
  /** Nur fehlgeschlagene Requests zählen (für Login & Co.). */
  onlyFailures?: boolean;
  /** Eigener Bucket-Schlüssel statt `limiterKey`. */
  key?: (req: Request) => string;
  /** Requests, die dieser Limiter nicht zählt. */
  skip?: (req: Request) => boolean;
}

let enforcedInTests = false;

/** In Tests sind die Limiter aus; Tests, die sie selbst prüfen, schalten sie hiermit ein. */
export function enforceRateLimitsInTests(enabled: boolean) {
  enforcedInTests = enabled;
}

const testStores: MemoryStore[] = [];

/** Leert alle Limiter-Buckets. Nur für Tests, damit sie sich nicht gegenseitig beeinflussen. */
export function resetRateLimitStores() {
  for (const store of testStores) store.resetAll();
}

/**
 * Angemeldete Nutzer werden pro Konto gezählt, anonyme pro IP, jeweils in eigenen Buckets. So
 * blockiert anonymer Traffic keine angemeldeten Nutzer hinter derselben IP (z. B. Studio-WLAN).
 *
 * Der `apiLimiter` läuft vor `authenticate`; deshalb wird das Token hier selbst geprüft, aber nur
 * die Signatur (ohne Datenbank). Ein gesperrter User mit noch signiertem Token zählt also weiter
 * auf sein Konto, wird von `authenticate` aber abgewiesen.
 *
 * API-Keys (`apt_…`) sind keine JWTs und zählen hier pro IP. Sie haben zusätzlich einen eigenen
 * Bucket (`apiKeyLimiter`), damit eine externe App nicht das Kontingent der Web-App aufbraucht.
 */
function limiterKey(req: Request) {
  if (req.auth) return `user:${req.auth.userId}`;
  const token = bearerToken(req);
  if (token) {
    const userId = rateLimitUserId(token);
    // Auch ein abgelaufenes, aber korrekt signiertes Token zählt auf sein Konto, damit ein
    // anonymer Ansturm angemeldete Nutzer hinter derselben IP nicht aus dem Bucket drängt,
    // sobald deren Access-Token abläuft.
    if (userId) return `user:${userId}`;
  }
  return ipKey(req);
}

/**
 * In-Memory-Store: reicht für eine einzelne API-Instanz. Bei mehreren Instanzen
 * muss ein gemeinsamer Store (z. B. Redis) eingesetzt werden.
 */
function createLimiter(
  name: string,
  { windowMinutes, limit, onlyFailures = false, key = limiterKey, skip }: LimiterOptions,
) {
  const store = new MemoryStore();
  testStores.push(store);
  return rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit,
    store,
    skipSuccessfulRequests: onlyFailures,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => (env.isTest && !enforcedInTests) || (skip?.(req) ?? false),
    keyGenerator: key,
    handler: (req, res) => {
      logger.warn("Rate-Limit überschritten", { limiter: name, ip: req.ip, path: req.path });
      sendProblem(res, 429, "rate_limited", "Zu viele Anfragen. Bitte versuche es später erneut.");
    },
  });
}

export const apiLimiter = createLimiter("api", {
  windowMinutes: 15,
  limit: 1000,
  // Refresh hat einen eigenen Bucket (refreshLimiter) und wird hier nicht gezählt, damit ein
  // anonymer Ansturm auf den IP-Bucket angemeldete Nutzer nicht am Erneuern hindert.
  skip: (req) => req.method === "POST" && req.path === "/auth/refresh",
});
/** Login, Passwort-Reset und ähnliche Brute-Force-Ziele. Zählt nur fehlgeschlagene Versuche. */
export const credentialsLimiter = createLimiter("credentials", {
  windowMinutes: 15,
  limit: 10,
  onlyFailures: true,
});
/**
 * Wie `credentialsLimiter`, aber immer pro IP – für öffentliche Routen (`auth: false`). Dort gibt
 * es kein angemeldetes Konto; ein mitgeschicktes Bearer-Token darf den Bucket nicht wechseln.
 */
export const publicCredentialsLimiter = createLimiter("credentials-public", {
  windowMinutes: 15,
  limit: 10,
  onlyFailures: true,
  key: ipKey,
});
/**
 * Zusätzliches Limit beim Login pro Zielkonto (normalisierte E-Mail), damit verteiltes Raten über
 * viele IPs gegen ein einzelnes Konto gedeckelt ist. Zählt nur fehlgeschlagene Versuche; ein
 * großzügiges Limit, um normale Tippfehler nicht zu blockieren.
 */
export const loginAccountLimiter = createLimiter("login-account", {
  windowMinutes: 15,
  limit: 20,
  onlyFailures: true,
  key: loginAccountKey,
});
/**
 * Eigener Bucket für die Sitzungserneuerung, getrennt vom anonymen IP-Topf. Schlüssel ist der Hash
 * des Refresh-Cookies (ohne Cookie: IP), damit ein angemeldeter Nutzer nicht durch fremden Traffic
 * ausgebremst wird. Großzügig, da mehrere Tabs regelmäßig erneuern.
 */
export const refreshLimiter = createLimiter("refresh", {
  windowMinutes: 15,
  limit: 60,
  key: refreshKey,
});
/**
 * Deckelt auch erfolgreiche Passwortwechsel pro Konto, damit ein Angreifer mit bekanntem Passwort
 * nicht durch wiederholtes Wechseln offene Reset-Links laufend löscht.
 */
export const passwordChangeLimiter = createLimiter("password-change", {
  windowMinutes: 15,
  limit: 10,
});
/** Endpunkte, die Mails auslösen. Zählt jeden Aufruf (Schutz vor Mail-Spam). */
export const mailLimiter = createLimiter("mail", { windowMinutes: 15, limit: 10 });
/**
 * Eigener Bucket pro API-Key mit dem beim Key hinterlegten Limit. Läuft nach `authenticate`;
 * Requests mit Login-Sitzung zählt er nicht.
 */
export const apiKeyLimiter = createLimiter("api-key", {
  windowMinutes: 15,
  limit: (req) => req.auth?.apiKey?.rateLimit ?? 0,
  key: (req) => `apikey:${req.auth?.apiKey?.id}`,
  skip: (req) => !req.auth?.apiKey,
});
