import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createQueryClient } from "@/app/query-client";
import { useMyWeek, useMyWorkout, workoutKeys } from "@/features/workouts/api";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("behält Tab-Daten über eine lange Pause, ein Training als Formularquelle nicht", () => {
  const queryClient = createQueryClient();
  queryClient.setQueryData(workoutKeys.myWeek(null), { week: "2027-W01" });
  queryClient.setQueryData(workoutKeys.mine("log"), { id: "log" });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { unmount } = renderHook(() => [useMyWeek(), useMyWorkout("log")], { wrapper });
  unmount();

  vi.advanceTimersByTime(60 * 60 * 1000);

  expect(queryClient.getQueryData(workoutKeys.myWeek(null))).toEqual({ week: "2027-W01" });
  expect(queryClient.getQueryData(workoutKeys.mine("log"))).toBeUndefined();
  queryClient.clear();
});
