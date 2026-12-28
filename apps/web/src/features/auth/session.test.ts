import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { apiUrl, server } from "@/test/server";

import { logout, refreshSession, sessionExpired, useSession } from "./session";

describe("logout", () => {
  it("löscht Trainingsentwürfe und Timer vom Gerät, andere Einstellungen bleiben", async () => {
    server.use(http.post(apiUrl("/auth/logout"), () => new HttpResponse(null, { status: 204 })));
    localStorage.setItem("athletept.workout.abc", "{}");
    localStorage.setItem("athletept.rest.abc", "{}");
    localStorage.setItem("athletept.theme", "dark");

    await logout();

    expect(localStorage.getItem("athletept.workout.abc")).toBeNull();
    expect(localStorage.getItem("athletept.rest.abc")).toBeNull();
    expect(localStorage.getItem("athletept.theme")).toBe("dark");
  });

  it("merkt einen fehlgeschlagenen Logout vor und belebt die Sitzung nicht wieder", async () => {
    localStorage.clear();
    server.use(http.post(apiUrl("/auth/logout"), () => HttpResponse.error()));

    await logout();
    expect(localStorage.getItem("athletept.logoutPending")).toBe("1");

    // Ein Refresh würde die Sitzung sonst aus dem Cookie wiederherstellen. Solange der Logout
    // nicht serverseitig durch ist, bleibt der Nutzer abgemeldet.
    const ok = await refreshSession();
    expect(ok).toBe(false);
    expect(useSession.getState().status).toBe("anonymous");
    expect(localStorage.getItem("athletept.logoutPending")).toBe("1");
  });

  it("holt den ausstehenden Logout beim nächsten Versuch nach und löscht die Vormerkung", async () => {
    localStorage.clear();
    localStorage.setItem("athletept.logoutPending", "1");
    let logoutCalls = 0;
    server.use(
      http.post(apiUrl("/auth/logout"), () => {
        logoutCalls += 1;
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(apiUrl("/auth/refresh"), () => new HttpResponse(null, { status: 401 })),
    );

    const ok = await refreshSession();

    expect(logoutCalls).toBe(1);
    expect(localStorage.getItem("athletept.logoutPending")).toBeNull();
    expect(ok).toBe(false);
  });
});

describe("sessionExpired", () => {
  it("löscht Trainingsentwürfe mit Gesundheitsdaten, wenn die Sitzung endgültig endet", () => {
    localStorage.clear();
    localStorage.setItem("athletept.workout.abc", "{}");
    localStorage.setItem("athletept.theme", "dark");

    sessionExpired();

    expect(localStorage.getItem("athletept.workout.abc")).toBeNull();
    expect(localStorage.getItem("athletept.theme")).toBe("dark");
    expect(useSession.getState().status).toBe("anonymous");
  });
});
