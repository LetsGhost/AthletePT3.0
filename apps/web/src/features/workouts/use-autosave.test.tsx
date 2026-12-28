import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSession } from "@/features/auth/session";
import { apiUrl, buildUser, buildWorkoutLog, server } from "@/test/server";

import { AUTOSAVE_DELAY_MS, useWorkoutAutosave } from "./use-autosave";
import { draftFromLog, draftStorage, type WorkoutDraft } from "./draft";

const log = buildWorkoutLog();

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useWorkoutAutosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useSession.setState({
      status: "authenticated",
      user: buildUser({ id: log.athleteId }),
      accessToken: "token",
    });
  });
  afterEach(() => vi.useRealTimers());

  it("belebt einen gelöschten Entwurf nicht durch eine laufende Anfrage wieder", async () => {
    // Die Speicher-Anfrage bleibt offen, bis wir sie freigeben.
    let releaseSave!: () => void;
    server.use(
      http.put(
        apiUrl(`/me/workout-logs/${log.id}`),
        () =>
          new Promise<Response>((resolve) => {
            releaseSave = () => resolve(HttpResponse.json(buildWorkoutLog({ revision: 1 })));
          }),
      ),
    );

    const base = draftFromLog(log);
    const withNote = (notes: string): WorkoutDraft => ({ ...base, notes });

    const view = renderHook(
      ({ draft }: { draft: WorkoutDraft }) => useWorkoutAutosave(log, draft, true),
      {
        wrapper,
        initialProps: { draft: base },
      },
    );

    // Eingabe → nach der Pause startet die Speicher-Anfrage (bleibt offen).
    view.rerender({ draft: withNote("a") });
    await act(() => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS));
    expect(localStorage.getItem(`athletept.workout.${log.id}`)).not.toBeNull();

    // Während die Anfrage läuft: weitere Eingabe, dann verwerfen/abschließen (clear).
    view.rerender({ draft: withNote("ab") });
    act(() => view.result.current.clear());
    expect(localStorage.getItem(`athletept.workout.${log.id}`)).toBeNull();

    // Antwort trifft erst jetzt ein – der gelöschte Entwurf darf nicht zurückkehren.
    await act(async () => {
      releaseSave();
      await vi.runAllTimersAsync();
    });
    expect(localStorage.getItem(`athletept.workout.${log.id}`)).toBeNull();

    view.unmount();
    expect(draftStorage.read(log.id)).toBeNull();
  });
});
