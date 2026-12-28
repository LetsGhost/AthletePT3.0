import type { AcceptInvitationRequest, AuthResponse, LoginRequest, User } from "@athletept/shared";
import { create } from "zustand";

import { ApiError, rawRequest } from "@/lib/http";

type SessionStatus = "loading" | "authenticated" | "anonymous";

interface SessionState {
  status: SessionStatus;
  user: User | null;
  /** Nur im Speicher, nie in localStorage (Schutz vor XSS-Diebstahl). */
  accessToken: string | null;
}

export const useSession = create<SessionState>(() => ({
  status: "loading",
  user: null,
  accessToken: null,
}));

function applySession(response: AuthResponse) {
  useSession.setState({
    status: "authenticated",
    user: response.user,
    accessToken: response.accessToken,
  });
}

function clearSession() {
  useSession.setState({ status: "anonymous", user: null, accessToken: null });
}

// Andere Tabs über Logout informieren.
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("atp-auth");
channel?.addEventListener("message", (event: MessageEvent<string>) => {
  if (event.data === "logout") clearSessionData();
  // Anderer Tab hat sich an-/umgemeldet (geteiltes Refresh-Cookie): Sitzung hier abgleichen.
  // Ist es ein anderes Konto, setzt refreshSession diesen Tab auf abgemeldet.
  else if (event.data === "reload") void refreshSession();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Merkt einen Logout, dessen serverseitiger Teil fehlgeschlagen ist (Netz weg, Serverfehler). Nur
 * ein Flag, kein Geheimnis. Beim nächsten Start wird der Logout nachgeholt, bevor eine Sitzung aus
 * dem Cookie wiederhergestellt wird – sonst bekäme der nächste Nutzer eines geteilten Geräts die
 * noch gültige Sitzung des Vorgängers.
 */
const LOGOUT_PENDING_KEY = "athletept.logoutPending";

function setLogoutPending(pending: boolean) {
  try {
    if (pending) localStorage.setItem(LOGOUT_PENDING_KEY, "1");
    else localStorage.removeItem(LOGOUT_PENDING_KEY);
  } catch {
    // localStorage gesperrt.
  }
}

function hasPendingLogout() {
  try {
    return localStorage.getItem(LOGOUT_PENDING_KEY) === "1";
  } catch {
    return false;
  }
}

/** Holt einen ausstehenden serverseitigen Logout nach. true: erledigt oder nichts offen. */
async function flushPendingLogout(): Promise<boolean> {
  if (!hasPendingLogout()) return true;
  try {
    await rawRequest("/auth/logout", { method: "POST" });
    setLogoutPending(false);
    return true;
  } catch {
    return false;
  }
}

async function requestRefresh(): Promise<AuthResponse | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await rawRequest<AuthResponse>("/auth/refresh", { method: "POST" });
    } catch (error) {
      // Ein anderer Tab hat gerade rotiert. Das neue Cookie ist schon gesetzt, also erneut versuchen.
      if (error instanceof ApiError && error.code === "refresh_conflict") {
        await sleep(200 * (attempt + 1));
        continue;
      }
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        return null;
      }
      throw error;
    }
  }
  return null;
}

let refreshInFlight: Promise<boolean> | null = null;

/**
 * Erneuert die Sitzung über das Refresh-Cookie. Parallele Aufrufe im selben Tab teilen sich
 * einen Request. Über Tabs hinweg serialisiert ein Web Lock die Refreshes, damit die
 * Token-Rotation nicht kollidiert.
 */
export function refreshSession(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    // Wer vor dem Refresh angemeldet war. Weicht das danach ab, hat sich auf einem geteilten
    // Gerät in einem anderen Tab ein anderes Konto angemeldet (das Refresh-Cookie wird geteilt).
    const priorUserId = useSession.getState().user?.id;
    try {
      const run = async (): Promise<AuthResponse | null> => {
        // Steht ein nicht bestätigter Logout aus, zuerst serverseitig abmelden. Klappt das nicht,
        // die Sitzung NICHT wiederherstellen.
        if (!(await flushPendingLogout())) return null;
        return requestRefresh();
      };
      const response =
        typeof navigator !== "undefined" && "locks" in navigator
          ? await navigator.locks.request("atp-refresh", run)
          : await run();
      if (response) {
        if (priorUserId && response.user.id !== priorUserId) {
          // Fremde Sitzung nicht übernehmen, sonst würde der Aufrufer einen Request mit dem
          // fremden Token wiederholen. Dieser Tab geht als abgemeldet.
          clearSessionData();
          return false;
        }
        applySession(response);
        return true;
      }
      clearSessionData();
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

/** Beim App-Start: bestehende Sitzung aus dem Cookie wiederherstellen. */
export async function initSession() {
  try {
    await refreshSession();
  } catch {
    // Server nicht erreichbar: als abgemeldet behandeln, Login-Seite zeigt dann den Fehler.
    clearSessionData();
  }
}

export async function login(credentials: LoginRequest) {
  const response = await rawRequest<AuthResponse>("/auth/login", {
    method: "POST",
    body: credentials,
  });
  // Eine ausdrückliche Anmeldung hebt einen vorgemerkten Logout auf.
  setLogoutPending(false);
  applySession(response);
  channel?.postMessage("reload");
  return response.user;
}

/** Trainingsentwürfe und Pausen-Timer (Gesundheitsdaten) nicht auf geteilten Geräten liegen lassen. */
function clearWorkoutStorage() {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) {
      if (key?.startsWith("athletept.workout.") || key?.startsWith("athletept.rest.")) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // localStorage gesperrt: dann liegt dort auch nichts.
  }
}

/** Sitzung beenden und dabei Gesundheitsdaten-Entwürfe vom Gerät entfernen (geteilte Geräte). */
function clearSessionData() {
  clearWorkoutStorage();
  clearSession();
}

export async function logout() {
  try {
    await rawRequest("/auth/logout", { method: "POST" });
    setLogoutPending(false);
  } catch {
    // Server nicht erreicht: Das Refresh-Cookie bleibt serverseitig gültig. Vormerken und beim
    // nächsten Start nachholen, bevor eine Sitzung wiederhergestellt wird.
    setLogoutPending(true);
  } finally {
    clearWorkoutStorage();
    clearSession();
    channel?.postMessage("logout");
  }
}

/** Wird vom API-Client aufgerufen, wenn die Sitzung endgültig ungültig ist. */
export function sessionExpired() {
  // Auch ohne ausdrücklichen Logout: Trainingsentwürfe mit Gesundheitsdaten nicht auf dem Gerät
  // liegen lassen, wenn die Sitzung endgültig endet (geteilte Geräte).
  clearSessionData();
}

export function updateSessionUser(user: User) {
  useSession.setState({ user });
}

/** Einladung annehmen: Passwort setzen und direkt angemeldet sein. */
export async function acceptInvitation(body: AcceptInvitationRequest) {
  const response = await rawRequest<AuthResponse>("/auth/invitations/accept", {
    method: "POST",
    body,
  });
  setLogoutPending(false);
  applySession(response);
  channel?.postMessage("reload");
  return response.user;
}
