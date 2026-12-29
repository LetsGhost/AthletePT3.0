import type {
  ExerciseOption,
  MyPlanResponse,
  SkipWorkoutRequest,
  StartWorkoutRequest,
  UpdateWorkoutRequest,
  WeekView,
  WorkoutLog,
} from "@athletept/shared";
import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { useSession } from "@/features/auth/session";
import { AUTOSAVE_DELAY_MS } from "@/features/workouts/use-autosave";
import { renderApp } from "@/test/render";
import {
  apiUrl,
  buildPlan,
  buildUser,
  buildWeekView,
  buildWorkoutLog,
  buildWorkoutSummary,
  problem,
  server,
} from "@/test/server";

function signInAsAthlete() {
  useSession.setState({
    status: "authenticated",
    user: buildUser({ role: "athlete", name: "Max Muster" }),
    accessToken: "token",
  });
}

const plan = buildPlan({ status: "active" });
const [day] = plan.days;

/** Woche mit „Oberkörper A“ (Montag) und einem flexiblen Tag. */
function weekWithPlan(overrides: Partial<WeekView> = {}): WeekView {
  return buildWeekView({
    plan: { id: plan.id, name: plan.name },
    days: [
      {
        dayId: day!.id,
        name: day!.name,
        type: day!.type,
        weekday: 1,
        status: "completed",
        logs: [buildWorkoutSummary()],
      },
      {
        dayId: "6acd3920c0072ec254663d12",
        name: "Arme",
        type: "UPPER",
        weekday: null,
        status: "open",
        logs: [],
      },
    ],
    activities: [null, null, "Laufen 30 min", null, null, null, null],
    completedCount: 1,
    plannedCount: 2,
    ...overrides,
  });
}

function mockWeek(week: WeekView) {
  server.use(http.get(apiUrl("/me/week"), () => HttpResponse.json(week)));
}

function mockMyPlan(response: MyPlanResponse = { plan }) {
  server.use(http.get(apiUrl("/me/plan"), () => HttpResponse.json(response)));
}

/** Liefert das Training und nimmt Speicherungen an (Revision zählt hoch). */
function mockWorkout(initial: WorkoutLog) {
  let current = initial;
  const saves: UpdateWorkoutRequest[] = [];
  server.use(
    http.get(apiUrl(`/me/workout-logs/${initial.id}`), () => HttpResponse.json(current)),
    http.put(apiUrl(`/me/workout-logs/${initial.id}`), async ({ request }) => {
      const body = (await request.json()) as UpdateWorkoutRequest;
      saves.push(body);
      current = { ...current, revision: current.revision + 1 };
      return HttpResponse.json(current);
    }),
  );
  return saves;
}

function buildOption(overrides: Partial<ExerciseOption> = {}): ExerciseOption {
  return {
    id: "6acd3920c0072ec254663c02",
    name: "Rudern Kabelzug",
    scope: "global",
    primaryMuscles: ["lats"],
    secondaryMuscles: [],
    plan: null,
    lastDate: null,
    previous: null,
    ...overrides,
  };
}

/** Vorschläge ohne Suchbegriff, sonst Treffer im Namen aus `all`. */
function mockOptions(suggestions: ExerciseOption[], all: ExerciseOption[] = suggestions) {
  server.use(
    http.get(apiUrl("/me/workout-logs/:id/exercise-options"), ({ request }) => {
      const search = new URL(request.url).searchParams.get("search")?.toLowerCase();
      return HttpResponse.json({
        items: search ? all.filter((x) => x.name.toLowerCase().includes(search)) : suggestions,
      });
    }),
  );
}

async function openAddDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /Übung hinzufügen/ }));
  return screen.findByRole("dialog", { name: "Übung hinzufügen" });
}

describe("Wochenübersicht (Athlet)", () => {
  it("zeigt Plantage mit Status, Wochenplan und Fortschritt", async () => {
    signInAsAthlete();
    mockWeek(weekWithPlan());
    renderApp("/dashboard");

    const days = await screen.findByRole("list", { name: "Wochentage" });
    expect(screen.getByText("1 von 2")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: /Erledigte Trainings/ })).toHaveAttribute(
      "aria-valuenow",
      "1",
    );
    const weekdayItems = [...days.querySelectorAll(":scope > li")] as HTMLElement[];
    const monday = weekdayItems[0]!;
    expect(monday).toHaveTextContent("Mo., 12. Okt.");
    expect(within(monday).getByRole("link", { name: /Oberkörper A/ })).toHaveTextContent(
      "Erledigt",
    );
    const today = weekdayItems[1]!;
    expect(today).toHaveAttribute("aria-current", "date");
    expect(within(days).getByText("Laufen 30 min")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ohne festen Tag" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Arme/ })).toHaveAttribute(
      "href",
      "/plan/6acd3920c0072ec254663d12",
    );
  });

  it("weist auf ein laufendes Training hin", async () => {
    signInAsAthlete();
    mockWeek(weekWithPlan({ inProgress: buildWorkoutSummary({ status: "in_progress" }) }));
    renderApp("/dashboard");

    expect(await screen.findByText("Training läuft")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Fortsetzen" })).toHaveAttribute(
      "href",
      "/workouts/6acd3920c0072ec254663e01",
    );
  });

  it("blättert in die Vorwoche", async () => {
    signInAsAthlete();
    const requested: (string | null)[] = [];
    server.use(
      http.get(apiUrl("/me/week"), ({ request }) => {
        const week = new URL(request.url).searchParams.get("week");
        requested.push(week);
        return HttpResponse.json(
          week === "2026-W41"
            ? buildWeekView({ week: "2026-W41", startDate: "2026-10-05", endDate: "2026-10-11" })
            : weekWithPlan(),
        );
      }),
    );
    const user = userEvent.setup();
    renderApp("/dashboard");

    await user.click(await screen.findByRole("button", { name: "Vorherige Woche" }));

    expect(await screen.findByText(/KW 41/)).toBeInTheDocument();
    expect(requested).toEqual([null, "2026-W41"]);
    expect(screen.getByRole("button", { name: "Heute" })).toBeInTheDocument();
  });

  it("erklärt, dass es noch keinen Plan gibt", async () => {
    signInAsAthlete();
    mockWeek(buildWeekView());
    renderApp("/dashboard");

    expect(await screen.findByText("Noch kein Trainingsplan")).toBeInTheDocument();
  });
});

describe("Training starten und absagen", () => {
  it("startet ein Training und öffnet es", async () => {
    signInAsAthlete();
    mockMyPlan();
    mockWeek(weekWithPlan({ days: [{ ...weekWithPlan().days[0]!, status: "open", logs: [] }] }));
    const log = buildWorkoutLog();
    mockWorkout(log);
    let started: StartWorkoutRequest | null = null;
    server.use(
      http.post(apiUrl("/me/workout-logs"), async ({ request }) => {
        started = (await request.json()) as StartWorkoutRequest;
        return HttpResponse.json(log, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderApp(`/plan/${day!.id}`);

    await user.click(await screen.findByRole("button", { name: "Training starten" }));

    expect(started).toEqual({ dayId: day!.id });
    expect(
      await screen.findByRole("textbox", { name: "Bankdrücken, Aufwärmsatz: Gewicht in kg" }),
    ).toHaveValue("40");
  });

  it("schickt zum laufenden Training statt ein zweites zu starten", async () => {
    signInAsAthlete();
    mockMyPlan();
    mockWeek(
      weekWithPlan({
        inProgress: buildWorkoutSummary({
          status: "in_progress",
          dayId: "6acd3920c0072ec254663d12",
          dayName: "Arme",
        }),
      }),
    );
    renderApp(`/plan/${day!.id}`);

    expect(await screen.findByText("Arme läuft noch")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Training starten" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Training fortsetzen" })).toBeInTheDocument();
  });

  it("sagt ein Training mit Grund ab", async () => {
    signInAsAthlete();
    mockMyPlan();
    mockWeek(weekWithPlan({ days: [{ ...weekWithPlan().days[0]!, status: "open", logs: [] }] }));
    let skipped: SkipWorkoutRequest | null = null;
    server.use(
      http.post(apiUrl("/me/workout-logs/skip"), async ({ request }) => {
        skipped = (await request.json()) as SkipWorkoutRequest;
        return HttpResponse.json(buildWorkoutLog({ status: "skipped", exercises: [] }), {
          status: 201,
        });
      }),
    );
    const user = userEvent.setup();
    renderApp(`/plan/${day!.id}`);

    await user.click(await screen.findByRole("button", { name: "Absagen" }));
    const dialog = await screen.findByRole("dialog", { name: "Oberkörper A absagen?" });
    expect(within(dialog).getByLabelText(/Datum/)).toHaveValue("2026-10-13");
    await user.type(within(dialog).getByLabelText("Grund (optional)"), "Krank");
    await user.click(within(dialog).getByRole("button", { name: "Training absagen" }));

    await waitFor(() =>
      expect(skipped).toEqual({ dayId: day!.id, date: "2026-10-13", notes: "Krank" }),
    );
    expect(await screen.findByText("Oberkörper A abgesagt.")).toBeInTheDocument();
  });

  it("zeigt Fehler zum Datum beim Nachtragen am Feld", async () => {
    signInAsAthlete();
    mockMyPlan();
    mockWeek(weekWithPlan());
    server.use(
      http.post(apiUrl("/me/workout-logs"), () =>
        HttpResponse.json(
          {
            type: "about:blank",
            title: "Bad Request",
            status: 400,
            code: "validation_failed",
            detail: "Die Anfrage ist ungültig",
            errors: [{ path: "date", message: "Höchstens 14 Tage zurück" }],
          },
          { status: 400, headers: { "Content-Type": "application/problem+json" } },
        ),
      ),
    );
    const user = userEvent.setup();
    renderApp(`/plan/${day!.id}`);

    await user.click(await screen.findByRole("button", { name: "Nachtragen" }));
    const dialog = await screen.findByRole("dialog", { name: "Training nachtragen" });
    await user.click(within(dialog).getByRole("button", { name: "Eintragen" }));

    expect(await within(dialog).findByText("Höchstens 14 Tage zurück")).toBeInTheDocument();
  });
});

describe("Training durchführen", () => {
  it("wechselt die Speicheranzeige je Eingabe nur einmal hin und zurück", async () => {
    signInAsAthlete();
    const saves = mockWorkout(buildWorkoutLog());
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    const status = await screen.findByText("Alles gespeichert");
    const texts: string[] = [];
    const observer = new MutationObserver(() => {
      if (texts.at(-1) !== status.textContent) texts.push(status.textContent);
    });
    observer.observe(status, { childList: true, characterData: true, subtree: true });

    await user.click(screen.getByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }));
    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 4000 });
    await waitFor(() => expect(texts).toEqual(["Wird gespeichert …", "Alles gespeichert"]));
    // Dasselbe Element bleibt stehen, es wird nie ausgehängt.
    expect(status).toBeInTheDocument();
    observer.disconnect();
  });

  it("speichert Eingaben automatisch mit Revision", async () => {
    signInAsAthlete();
    const saves = mockWorkout(buildWorkoutLog());
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    expect((await screen.findByText(/Letztes Mal/)).closest("p")).toHaveTextContent(
      "Letztes Mal (Di., 6. Okt.): 77,5 kg × 8",
    );
    const weight = screen.getByRole("textbox", { name: "Bankdrücken, Satz 1: Gewicht in kg" });
    await user.clear(weight);
    await user.type(weight, "82,5");
    await user.click(screen.getByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }));

    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 4000 });
    expect(saves[0]!.revision).toBe(0);
    expect(saves[0]!.exercises[0]!.sets[1]).toEqual({
      weightKg: 82.5,
      reps: 8,
      durationSeconds: null,
      done: true,
    });
    expect(await screen.findByText("Alles gespeichert")).toBeInTheDocument();
    expect(localStorage.getItem("athletept.workout.6acd3920c0072ec254663e01")).toBeNull();
  });

  it("startet die Pause beim Abhaken und klappt zur nächsten Übung weiter", async () => {
    signInAsAthlete();
    const [bench] = buildWorkoutLog().exercises;
    const log = buildWorkoutLog({
      exercises: [
        { ...bench!, sets: bench!.sets.slice(0, 1) },
        { ...bench!, id: "6acd3920c0072ec254663e12", exerciseName: "Rudern", restSeconds: 90 },
      ],
    });
    mockWorkout(log);
    const user = userEvent.setup();
    renderApp(`/workouts/${log.id}`);

    const rowing = await screen.findByRole("button", { name: /^Rudern/ });
    expect(rowing).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("progressbar", { name: "Erledigte Sätze" })).toHaveAttribute(
      "aria-valuenow",
      "0",
    );

    await user.click(screen.getByRole("checkbox", { name: "Bankdrücken, Aufwärmsatz erledigt" }));

    expect(screen.getByRole("timer")).toHaveTextContent("2:00");
    expect(screen.getByText("Pause · Bankdrücken")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Erledigte Sätze" })).toHaveAttribute(
      "aria-valuenow",
      "1",
    );
    expect(screen.getByRole("button", { name: /^Bankdrücken/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(rowing).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "15 Sekunden mehr" }));
    expect(screen.getByRole("timer")).toHaveTextContent("2:15");
    await user.click(screen.getByRole("button", { name: "Pause überspringen" }));
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  });

  it("nutzt die eigene Standardpause und lässt sich in den Einstellungen abschalten", async () => {
    signInAsAthlete();
    const [bench] = buildWorkoutLog().exercises;
    const log = buildWorkoutLog({ exercises: [{ ...bench!, restSeconds: null }] });
    mockWorkout(log);
    const user = userEvent.setup();
    const { unmount } = renderApp("/settings");

    expect(await screen.findByRole("heading", { name: "Training" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Standardpause/ }));
    await user.click(screen.getByRole("radio", { name: "1:00 min" }));
    unmount();

    const workout = renderApp(`/workouts/${log.id}`);
    await user.click(
      await screen.findByRole("checkbox", { name: "Bankdrücken, Aufwärmsatz erledigt" }),
    );
    expect(screen.getByRole("timer")).toHaveTextContent("1:00");
    await user.click(screen.getByRole("button", { name: "Pause überspringen" }));
    workout.unmount();

    const settingsAgain = renderApp("/settings");
    await user.click(await screen.findByRole("switch", { name: "Pausen-Timer" }));
    expect(screen.queryByRole("button", { name: /Standardpause/ })).not.toBeInTheDocument();
    settingsAgain.unmount();

    renderApp(`/workouts/${log.id}`);
    await user.click(await screen.findByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }));
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  });

  it("markiert eine Übung als abweichend und speichert das", async () => {
    signInAsAthlete();
    const saves = mockWorkout(buildWorkoutLog());
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    await user.click(await screen.findByRole("button", { name: "Notiz" }));
    await user.click(screen.getByRole("switch", { name: "Abweichend (anderes Gerät/Gym)" }));

    expect(screen.getByText("Abweichend")).toBeInTheDocument();
    expect(screen.getByText(/Werte vom letzten normalen Training/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Was war anders? (optional)")).toBeInTheDocument();
    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 4000 });
    expect(saves[0]!.exercises[0]!.deviating).toBe(true);
  });

  it("klappt eine ausgelassene Übung zu und auf Wunsch wieder auf", async () => {
    signInAsAthlete();
    mockWorkout(buildWorkoutLog());
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    await user.click(await screen.findByRole("button", { name: "Auslassen" }));

    expect(screen.getByText("Ausgelassen")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Erledigte Sätze" })).toHaveAttribute(
      "aria-valuemax",
      "0",
    );
    await user.click(screen.getByRole("button", { name: "Doch machen" }));
    expect(
      screen.getByRole("checkbox", { name: "Bankdrücken, Aufwärmsatz erledigt" }),
    ).toBeInTheDocument();
  });

  it("fügt eine Übung nur für dieses Training hinzu und entfernt sie wieder", async () => {
    signInAsAthlete();
    const saves = mockWorkout(buildWorkoutLog());
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    const dialog = await openAddDialog(user);
    await user.type(within(dialog).getByRole("searchbox", { name: "Übung" }), "Butterfly");
    expect(await within(dialog).findByText("Keine passende Übung gefunden.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: /„Butterfly“ frei eintragen/ }));
    expect(within(dialog).queryByRole("switch")).not.toBeInTheDocument();
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.click(within(dialog).getByRole("button", { name: "Übung hinzufügen" }));
    expect(within(dialog).getByText("Mindestens 2 Zeichen")).toBeInTheDocument();
    await user.type(name, "Butterfly");
    await user.click(within(dialog).getByRole("button", { name: "Ein Satz weniger" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Wdh. (optional)" }), "12");
    await user.type(within(dialog).getByRole("textbox", { name: "Gewicht (optional)" }), "30");
    await user.click(within(dialog).getByRole("radio", { name: "60 s" }));
    await user.click(within(dialog).getByRole("button", { name: "Übung hinzufügen" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const card = screen.getByRole("region", { name: "Butterfly" });
    expect(within(card).getByText("Spontan hinzugefügt")).toBeInTheDocument();
    expect(within(card).getByText("2 × 12 Wdh. · 30 kg")).toBeInTheDocument();
    expect(within(card).getByText("1 min Pause")).toBeInTheDocument();
    expect(
      within(card).getByRole("textbox", { name: "Butterfly, Satz 2: Gewicht in kg" }),
    ).toHaveValue("30");

    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 4000 });
    const added = saves[0]!.exercises[1]!;
    expect(added.id).toMatch(/^[0-9a-f]{24}$/);
    expect(added.custom).toMatchObject({ exerciseId: null, name: "Butterfly", restSeconds: 60 });
    expect(within(card).queryByRole("switch")).not.toBeInTheDocument();
    expect(added.custom!.targets).toHaveLength(2);
    expect(added.sets).toEqual([
      { weightKg: 30, reps: 12, durationSeconds: null, done: false },
      { weightKg: 30, reps: 12, durationSeconds: null, done: false },
    ]);

    await user.click(within(card).getByRole("button", { name: "Entfernen" }));
    expect(screen.queryByRole("region", { name: "Butterfly" })).not.toBeInTheDocument();
    await waitFor(() => expect(saves).toHaveLength(2), { timeout: 4000 });
    expect(saves[1]!.exercises).toHaveLength(1);
    // Zwei Speichervorgänge mit je 1,5 s Verzögerung, dafür sind die üblichen 5 s knapp.
  }, 15_000);

  it("fügt eine Übung von einem anderen Plantag mit den Werten vom letzten Mal hinzu", async () => {
    signInAsAthlete();
    const saves = mockWorkout(buildWorkoutLog());
    const performed = { reps: 10, durationSeconds: null, done: true };
    mockOptions([
      buildOption({
        plan: { dayNames: ["Pull"], restSeconds: 75, targets: [] },
        lastDate: "2020-12-15",
        previous: {
          date: "2020-12-15",
          sets: [
            { ...performed, kind: "warmup", weightKg: 20 },
            { ...performed, kind: "working", weightKg: 42.5 },
            { ...performed, kind: "working", weightKg: 42.5, reps: 8 },
          ],
        },
      }),
      buildOption({ id: "6acd3920c0072ec254663c03", name: "Butterfly", lastDate: "2020-12-03" }),
    ]);
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    const dialog = await openAddDialog(user);
    const planned = await within(dialog).findByRole("region", { name: "Aus deinem Plan" });
    expect(
      within(within(dialog).getByRole("region", { name: "Zuletzt trainiert" })).getByRole(
        "button",
        { name: /Butterfly/ },
      ),
    ).toBeInTheDocument();
    const row = within(planned).getByRole("button", { name: /Rudern Kabelzug/ });
    expect(row).toHaveTextContent("Im Plan: Pull · Zuletzt am 15.12.2020");
    await user.click(row);

    expect(within(dialog).getByText("Werte vom letzten Mal (15.12.2020)")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "Wdh. (optional)" })).toHaveValue("10");
    expect(within(dialog).getByRole("textbox", { name: "Gewicht (optional)" })).toHaveValue("42,5");
    expect(within(dialog).getByRole("radio", { name: "75 s" })).toBeChecked();
    expect(
      within(dialog).getByRole("switch", { name: "Für Fortschritt und Challenges zählen" }),
    ).toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Übung hinzufügen" }));

    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 4000 });
    expect(saves[0]!.exercises[1]!.custom).toMatchObject({
      exerciseId: "6acd3920c0072ec254663c02",
      counted: true,
      name: "Rudern Kabelzug",
      restSeconds: 75,
    });
    expect(saves[0]!.exercises[1]!.sets).toHaveLength(2);

    // Auf der Karte lässt sie sich wieder ausnehmen.
    const card = screen.getByRole("region", { name: "Rudern Kabelzug" });
    expect(within(card).queryByText("Zählt nicht")).not.toBeInTheDocument();
    await user.click(
      within(card).getByRole("switch", { name: "Für Fortschritt und Challenges zählen" }),
    );
    expect(within(card).getByText("Zählt nicht")).toBeInTheDocument();
    await waitFor(() => expect(saves).toHaveLength(2), { timeout: 4000 });
    expect(saves[1]!.exercises[1]!.custom!.counted).toBe(false);
    // Zwei Speichervorgänge mit je 1,5 s Verzögerung, dafür sind die üblichen 5 s knapp.
  }, 15_000);

  it("sperrt Übungen, die schon im Training stehen, und füllt sonst die Planvorgabe vor", async () => {
    signInAsAthlete();
    const log = buildWorkoutLog();
    mockWorkout(log);
    const target = { repsMin: null, repsMax: null, weightKg: null, rir: null };
    mockOptions(
      [],
      [
        buildOption({ id: log.exercises[0]!.exerciseId!, name: "Bankdrücken" }),
        buildOption({
          name: "Plank auf der Bank",
          plan: {
            dayNames: ["Core"],
            restSeconds: null,
            targets: [1, 2].map(() => ({ ...target, kind: "working", durationSeconds: 45 })),
          },
        }),
      ],
    );
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    const dialog = await openAddDialog(user);
    await user.type(within(dialog).getByRole("searchbox", { name: "Übung" }), "bank");
    const used = await within(dialog).findByRole("button", { name: /Bankdrücken/ });
    expect(used).toBeDisabled();
    expect(used).toHaveTextContent("Schon im Training");
    await user.click(within(dialog).getByRole("button", { name: /Plank/ }));

    expect(within(dialog).getByText("Vorgabe aus deinem Plan (Core)")).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: "Zeit" })).toBeChecked();
    // Bei Zeit ist die Dauer Pflicht.
    const duration = within(dialog).getByRole("textbox", { name: "Dauer" });
    await user.clear(duration);
    await user.click(within(dialog).getByRole("button", { name: "Übung hinzufügen" }));
    expect(within(dialog).getByText("Ganze Zahl von 1 bis 3600")).toBeInTheDocument();
    await user.type(duration, "60");
    await user.click(within(dialog).getByRole("button", { name: "Übung hinzufügen" }));

    const card = screen.getByRole("region", { name: "Plank auf der Bank" });
    expect(within(card).getByText("2 × 1 min")).toBeInTheDocument();
    expect(
      within(card).getByRole("textbox", { name: "Plank auf der Bank, Satz 1: Dauer in Sekunden" }),
    ).toHaveValue("60");
  });

  it("durchsucht ohne Netz die schon geladenen Vorschläge", async () => {
    signInAsAthlete();
    mockWorkout(buildWorkoutLog());
    mockOptions([
      buildOption(),
      buildOption({ id: "6acd3920c0072ec254663c03", name: "Butterfly" }),
    ]);
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");
    const dialog = await openAddDialog(user);
    await within(dialog).findByRole("button", { name: /Butterfly/ });

    act(() => onlineManager.setOnline(false));
    try {
      await user.type(within(dialog).getByRole("searchbox", { name: "Übung" }), "rudern");
      expect(await within(dialog).findByText(/Kein Netz/)).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: /Rudern Kabelzug/ })).toBeEnabled();
      expect(within(dialog).queryByRole("button", { name: /Butterfly/ })).not.toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: /frei eintragen/ })).toBeEnabled();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it("markiert ungültige Eingaben und speichert sie nicht", async () => {
    signInAsAthlete();
    const saves = mockWorkout(buildWorkoutLog());
    const user = userEvent.setup();
    renderApp("/workouts/6acd3920c0072ec254663e01");

    const reps = await screen.findByRole("textbox", {
      name: "Bankdrücken, Satz 1: Wiederholungen",
    });
    await user.clear(reps);
    await user.type(reps, "acht");

    expect(reps).toHaveAttribute("aria-invalid", "true");
    expect(await screen.findByText("Satz 1: Bitte eine Zahl")).toBeInTheDocument();
    expect(
      await screen.findByText("Eingaben prüfen", undefined, {
        timeout: 4000,
      }),
    ).toBeInTheDocument();
    expect(saves).toHaveLength(0);
  });

  it("sichert ohne Netz lokal und stellt den Stand beim nächsten Öffnen wieder her", async () => {
    signInAsAthlete();
    const log = buildWorkoutLog();
    server.use(
      http.get(apiUrl(`/me/workout-logs/${log.id}`), () => HttpResponse.json(log)),
      http.put(apiUrl(`/me/workout-logs/${log.id}`), () => HttpResponse.error()),
    );
    const user = userEvent.setup();
    const { unmount } = renderApp(`/workouts/${log.id}`);

    await user.click(await screen.findByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }));
    expect(await screen.findByText(/Offline/, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(localStorage.getItem(`athletept.workout.${log.id}`)).toContain('"done":true');
    unmount();

    renderApp(`/workouts/${log.id}`);
    expect(
      await screen.findByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }),
    ).toBeChecked();
  });

  it("versucht abgelehnte Änderungen nicht endlos erneut", async () => {
    signInAsAthlete();
    const log = buildWorkoutLog();
    let puts = 0;
    server.use(
      http.get(apiUrl(`/me/workout-logs/${log.id}`), () => HttpResponse.json(log)),
      http.put(apiUrl(`/me/workout-logs/${log.id}`), () => {
        puts += 1;
        return HttpResponse.json(
          { status: 409, code: "workout_locked", detail: "Gesperrt" },
          { status: 409 },
        );
      }),
    );
    const user = userEvent.setup();
    renderApp(`/workouts/${log.id}`);

    await user.click(await screen.findByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }));

    expect(
      await screen.findByRole("button", { name: /Neu laden/ }, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("Speichern nicht möglich")).toBeInTheDocument();
    expect(screen.getByText("Nicht gespeichert")).toBeInTheDocument();
    expect(screen.queryByText(/neuer Versuch läuft/i)).toBeNull();
    expect(puts).toBe(1);

    // Weitere Eingaben nur noch lokal sichern, nicht erneut senden.
    await user.type(screen.getByLabelText("Kommentar für deinen Coach"), "x");
    await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_DELAY_MS + 300));
    expect(puts).toBe(1);
    expect(localStorage.getItem(`athletept.workout.${log.id}`)).toContain('"notes":"x"');
  });

  it("versucht es nach einem Rate-Limit erneut, statt aufzugeben", async () => {
    signInAsAthlete();
    const log = buildWorkoutLog();
    server.use(
      http.get(apiUrl(`/me/workout-logs/${log.id}`), () => HttpResponse.json(log)),
      http.put(apiUrl(`/me/workout-logs/${log.id}`), () =>
        HttpResponse.json(
          { status: 429, code: "rate_limited", detail: "Zu viele Anfragen" },
          { status: 429 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderApp(`/workouts/${log.id}`);

    await user.click(await screen.findByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }));

    expect(
      await screen.findByText(/neuer Versuch läuft/i, undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Neu laden/ })).toBeNull();
  });

  it("behält Eingaben während eines laufenden Speicherns, auch wenn danach das Netz fehlt", async () => {
    signInAsAthlete();
    let current = buildWorkoutLog();
    let release!: () => void;
    const firstSave = new Promise<void>((resolve) => (release = resolve));
    let puts = 0;
    server.use(
      http.get(apiUrl(`/me/workout-logs/${current.id}`), () => HttpResponse.json(current)),
      http.put(apiUrl(`/me/workout-logs/${current.id}`), async () => {
        puts += 1;
        if (puts > 1) return HttpResponse.error();
        await firstSave;
        current = { ...current, revision: current.revision + 1 };
        return HttpResponse.json(current);
      }),
    );
    const user = userEvent.setup();
    const { unmount } = renderApp(`/workouts/${current.id}`);

    await user.click(await screen.findByRole("checkbox", { name: "Bankdrücken, Satz 1 erledigt" }));
    await waitFor(() => expect(puts).toBe(1), { timeout: 4000 });
    await user.type(screen.getByLabelText("Kommentar für deinen Coach"), "Schulter zwickt");
    release();
    expect(await screen.findByText(/Offline/, undefined, { timeout: 4000 })).toBeInTheDocument();
    unmount();

    renderApp(`/workouts/${current.id}`);
    expect(await screen.findByLabelText("Kommentar für deinen Coach")).toHaveValue(
      "Schulter zwickt",
    );
  });

  it("verwirft einen lokalen Stand, der auf einer älteren Revision aufbaut", async () => {
    signInAsAthlete();
    const log = buildWorkoutLog({ revision: 5 });
    mockWorkout(log);
    localStorage.setItem(
      `athletept.workout.${log.id}`,
      JSON.stringify({
        revision: 4,
        draft: { exercises: [], rating: 3, notes: "alt" },
      }),
    );
    renderApp(`/workouts/${log.id}`);

    expect(await screen.findByLabelText("Kommentar für deinen Coach")).toHaveValue("");
    expect(localStorage.getItem(`athletept.workout.${log.id}`)).toBeNull();
  });

  it("schließt ab und weist auf nicht abgehakte Sätze hin", async () => {
    signInAsAthlete();
    const log = buildWorkoutLog();
    mockWorkout(log);
    mockWeek(weekWithPlan());
    let completed: UpdateWorkoutRequest | null = null;
    server.use(
      http.post(apiUrl(`/me/workout-logs/${log.id}/complete`), async ({ request }) => {
        completed = (await request.json()) as UpdateWorkoutRequest;
        const [exercise] = log.exercises;
        return HttpResponse.json({
          ...log,
          status: "completed",
          revision: 1,
          completedAt: "2026-10-13T16:52:00.000Z",
          // Aufwärmen 40 × 10, dann 80 × 8, 80 × 8 und 82,5 × 8: 2340 kg
          exercises: [
            {
              ...exercise!,
              sets: exercise!.sets.map((set, i) => ({
                ...set,
                weightKg: i === 3 ? 82.5 : set.weightKg,
                done: true,
              })),
            },
          ],
          newRecords: [
            {
              exerciseId: exercise!.exerciseId,
              exerciseName: "Bankdrücken",
              kind: "topWeightKg",
              value: 82.5,
              previous: 80,
            },
            {
              exerciseId: exercise!.exerciseId,
              exerciseName: "Bankdrücken",
              kind: "estimated1rm",
              value: 104.5,
              previous: 101.3,
            },
          ],
          averageDurationMinutes: 55,
          challenges: [],
        });
      }),
    );
    const user = userEvent.setup();
    renderApp(`/workouts/${log.id}`);

    const rating = await screen.findByRole("group", { name: "Wie war das Training?" });
    await user.click(within(rating).getByRole("radio", { name: "8" }));
    await user.click(screen.getByRole("button", { name: "Training abschließen" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Training abschließen?" });
    expect(dialog).toHaveTextContent("4 Sätze sind nicht abgehakt");
    await user.click(within(dialog).getByRole("button", { name: "Abschließen" }));

    await waitFor(() => expect(completed).toMatchObject({ revision: 0, rating: 8 }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Training abgeschlossen" }),
    ).toHaveFocus();
    expect(screen.getByText("Oberkörper A · Di., 13. Okt.")).toBeInTheDocument();
    // Pro Übung nur der wichtigste Bestwert.
    const records = screen.getByRole("region", { name: "1 neue Bestleistung" });
    expect(within(records).getByRole("link")).toHaveTextContent(
      "BankdrückenSchwerstes Gewicht82,5 kg × 8+2,5 kg",
    );
    expect(screen.getByText("Dauer").closest("div")).toHaveTextContent("Dauer52 minØ 55 min");
    expect(screen.getByText("Volumen").closest("div")).toHaveTextContent(
      "Volumen2.340 kg+277 % zum letzten Mal",
    );
    const week = screen.getByRole("region", { name: "Diese Woche" });
    expect(week).toHaveTextContent("1 von 2 Einheiten");
    expect(week).toHaveTextContent("Heute (Oberkörper A): erledigt");
    expect(week).toHaveTextContent("Als Nächstes: Arme");
    await user.click(screen.getByText("Übungen"));
    expect(screen.getByText("40 kg × 10, 80 kg × 8, 80 kg × 8, 82,5 kg × 8")).toBeVisible();

    await user.click(screen.getByRole("link", { name: "Zur Übersicht" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Hallo Max!" }),
    ).toBeInTheDocument();
  });

  it("zeigt abgeschlossene Trainings nach Ablauf der Frist nur lesend", async () => {
    signInAsAthlete();
    const base = buildWorkoutLog();
    const log = buildWorkoutLog({
      status: "completed",
      editable: false,
      rating: 9,
      notes: "Top",
      completedAt: "2026-10-01T18:00:00.000Z",
      editableUntil: "2026-10-08T18:00:00.000Z",
      exercises: base.exercises.map((x) => ({
        ...x,
        sets: x.sets.map((s, i) => ({ ...s, done: i < 2 })),
      })),
    });
    mockWorkout(log);
    renderApp(`/workouts/${log.id}?ansicht=protokoll`);

    const table = await screen.findByRole("table", { name: "Sätze Bankdrücken" });
    const rows = within(table).getAllByRole("row");
    expect(rows[2]).toHaveTextContent("6–8 Wdh. · 80 kg");
    expect(rows[2]).toHaveTextContent("80 kg × 8");
    expect(rows[3]).toHaveTextContent("nicht gemacht");
    expect(screen.getByText("9 von 10")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("zeigt im Verlauf die Zusammenfassung vom Abschluss und daneben das Protokoll", async () => {
    signInAsAthlete();
    const base = buildWorkoutLog();
    let weightKg = 82.5;
    const build = () =>
      buildWorkoutLog({
        status: "completed",
        completedAt: "2026-10-13T16:52:00.000Z",
        editableUntil: "2026-10-20T16:52:00.000Z",
        exercises: base.exercises.map((x) => ({
          ...x,
          sets: x.sets.map((s) => ({ ...s, weightKg, done: true })),
        })),
      });
    const log = build();
    const saves = mockWorkout(log);
    server.use(
      http.get(apiUrl(`/me/workout-logs/${log.id}/completion`), () =>
        HttpResponse.json({
          ...build(),
          newRecords: [
            {
              exerciseId: log.exercises[0]!.exerciseId,
              exerciseName: "Bankdrücken",
              kind: "topWeightKg",
              value: weightKg,
              previous: 80,
            },
          ],
          averageDurationMinutes: 55,
          challenges: [
            {
              id: "6acd3920c0072ec254663b01",
              kind: "coach",
              metric: "workouts",
              scoring: "ranking",
              title: "Fleißigste im Team",
              goalValue: null,
              gained: 1,
              score: 4,
              teamScore: 9,
              rank: 1,
              previousRank: 2,
              participantCount: 3,
              entryPending: false,
            },
          ],
        }),
      ),
    );
    const user = userEvent.setup();
    renderApp(`/workouts/${log.id}`);

    const summary = await screen.findByRole("tabpanel", { name: "Zusammenfassung" });
    const records = await within(summary).findByRole("region", { name: "1 neue Bestleistung" });
    expect(records).toHaveTextContent("82,5 kg");
    expect(records).toHaveTextContent("davor noch nie");
    expect(within(summary).getByText("Dauer").closest("div")).toHaveTextContent("52 minØ 55 min");
    expect(within(summary).getByRole("region", { name: "Challenges" })).toHaveTextContent("danach");
    expect(screen.queryByLabelText("Kommentar für deinen Coach")).not.toBeVisible();

    // Eine Korrektur wird auch nach dem sofortigen Tab-Wechsel gespeichert.
    await user.click(screen.getByRole("tab", { name: "Protokoll" }));
    await user.type(screen.getByLabelText("Kommentar für deinen Coach"), "Zu schwer");
    weightKg = 85;
    await user.click(screen.getByRole("tab", { name: "Zusammenfassung" }));
    await waitFor(() => expect(saves.at(-1)).toMatchObject({ notes: "Zu schwer" }), {
      timeout: AUTOSAVE_DELAY_MS + 1500,
    });
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "1 neue Bestleistung" })).toHaveTextContent(
        "85 kg",
      ),
    );
  });

  it("meldet ein unbekanntes Training", async () => {
    signInAsAthlete();
    server.use(http.get(apiUrl("/me/workout-logs/:id"), () => problem(404, "not_found")));
    renderApp("/workouts/6acd3920c0072ec254663fff");

    expect(await screen.findByText("Training nicht gefunden")).toBeInTheDocument();
  });
});
