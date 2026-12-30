"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, unwrapApi } from "@/lib/api"
import type { ApiResponse } from "@/lib/types/api"
import { OBSERVABILITY_QUERY_KEY } from "@/features/observability/constants"
import type { IssuedCredentialDto, ProductionTelemetryDto, ReleaseDetailDto } from "../types"

/** Dentro da chave do projeto: o aviso de tempo real dele (`useObservabilityRealtime`) relê a situação e a versão aberta. */
const telemetryKey = (project: string) => [OBSERVABILITY_QUERY_KEY, project, "telemetry"] as const
const telemetryPath = (project: string) => `/observability/projects/${project}/telemetry`

const get = async <T,>(url: string) => unwrapApi((await api.get<ApiResponse<T>>(url)).data)

/** "Sem receber" depende só do relógio: nenhum evento avisa que nada chegou. */
const REFETCH_MS = 60_000

export const useProductionTelemetry = (project: string) => useQuery({ queryKey: [...telemetryKey(project), "status"], queryFn: () => get<ProductionTelemetryDto>(telemetryPath(project)), staleTime: 15_000, refetchInterval: REFETCH_MS })

export const useReleaseDetail = (project: string, releaseId: string) =>
    useQuery({ queryKey: [...telemetryKey(project), "release", releaseId], queryFn: () => get<ReleaseDetailDto>(`${telemetryPath(project)}/${encodeURIComponent(releaseId)}`), staleTime: 15_000 })

/** Gera ou troca a credencial. O valor fica só na tela que pediu: `gcTime` zero o tira da memória ao fechar. */
export function useIssueCredential(project: string) {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (revision: number) => unwrapApi((await api.post<ApiResponse<IssuedCredentialDto>>(telemetryPath(project), { revision })).data),
        gcTime: 0,
        onSettled: () => queryClient.invalidateQueries({ queryKey: telemetryKey(project) }),
    })
}

export function useRevokeCredential(project: string) {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (revision: number) => unwrapApi((await api.delete<ApiResponse<{ revoked: true }>>(telemetryPath(project), { data: { revision } })).data),
        onSuccess: () => toast.success("O Opex parou de receber a telemetria deste projeto"),
        onSettled: () => queryClient.invalidateQueries({ queryKey: telemetryKey(project) }),
    })
}
