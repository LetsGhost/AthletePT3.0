import type {
  AthleteDetail,
  AthleteListResponse,
  AthletePermissions,
  CreateAthleteRequest,
  UpdateAthleteRequest,
} from "@athletept/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { TAB_CACHE_MS } from "@/lib/query-cache";

export const athleteKeys = {
  all: ["athletes"] as const,
  list: () => [...athleteKeys.all, "list"] as const,
  detail: (id: string) => [...athleteKeys.all, "detail", id] as const,
  myPermissions: () => [...athleteKeys.all, "my-permissions"] as const,
};

export function useAthletes({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: athleteKeys.list(),
    gcTime: TAB_CACHE_MS,
    queryFn: () => api<AthleteListResponse>("/athletes"),
    enabled,
  });
}

/** Was der Coach dem angemeldeten Athleten erlaubt (eigener Plan, eigene Woche). */
export function useMyPermissions({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: athleteKeys.myPermissions(),
    gcTime: TAB_CACHE_MS,
    queryFn: () => api<AthletePermissions>("/me/permissions"),
    enabled,
  });
}

export function useAthlete(id: string) {
  return useQuery({
    queryKey: athleteKeys.detail(id),
    queryFn: () => api<AthleteDetail>(`/athletes/${encodeURIComponent(id)}`),
  });
}

/** Nach jeder Änderung: Detail direkt aktualisieren, Liste neu laden. */
function useAthleteMutation<TVariables, TResult extends AthleteDetail = AthleteDetail>(
  request: (variables: TVariables) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (athlete) => {
      queryClient.setQueryData(athleteKeys.detail(athlete.id), athlete);
      void queryClient.invalidateQueries({ queryKey: athleteKeys.list() });
    },
  });
}

export function useCreateAthlete() {
  return useAthleteMutation((body: CreateAthleteRequest) =>
    api<AthleteDetail & { inviteSent: boolean }>("/athletes", { method: "POST", body }),
  );
}

export function useUpdateAthlete(id: string) {
  return useAthleteMutation((body: UpdateAthleteRequest) =>
    api<AthleteDetail>(`/athletes/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  );
}

export function useArchiveAthlete(id: string) {
  return useAthleteMutation(() =>
    api<AthleteDetail>(`/athletes/${encodeURIComponent(id)}/archive`, { method: "POST" }),
  );
}

export function useReactivateAthlete(id: string) {
  return useAthleteMutation(() =>
    api<AthleteDetail>(`/athletes/${encodeURIComponent(id)}/reactivate`, { method: "POST" }),
  );
}

export function useResendAthleteInvitation(id: string) {
  return useMutation({
    mutationFn: () =>
      api<{ inviteSent: boolean }>(`/athletes/${encodeURIComponent(id)}/invitation`, {
        method: "POST",
      }),
  });
}

export function useDeleteAthlete(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/athletes/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: athleteKeys.detail(id) });
      void queryClient.invalidateQueries({ queryKey: athleteKeys.list() });
    },
  });
}
