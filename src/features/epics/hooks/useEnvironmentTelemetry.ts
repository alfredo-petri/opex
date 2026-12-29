"use client"

import { useEffect } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, unwrapApi } from "@/lib/api"
import { appChannel } from "@/lib/pusher/channel-names"
import { acquireChannel, isPusherClientAvailable, releaseChannel } from "@/lib/pusher/client"
import type { ApiResponse } from "@/lib/types/api"
import { EPIC_TELEMETRY_UPDATED_EVENT } from "../branches/rules"
import type { EnvironmentTelemetryDto } from "../telemetry/types"
import { epicBranchesKey } from "./useEpicBranches"

const telemetryKey = (epicId: string, projectId: string) => [...epicBranchesKey(epicId), "telemetry", projectId] as const
const telemetryPath = (epicId: string, projectId: string) => `/epics/${epicId}/branches/${projectId}/environment/telemetry`

/** "Sem receber" depende só do relógio: nenhum evento avisa que nada chegou. */
const REFETCH_MS = 60_000

/** Coleta da versão no ar (OPE-293). Dentro da chave do ambiente: publicar ou encerrar também a relê. */
export function useEnvironmentTelemetry(epicId: string, projectId: string, enabled: boolean) {
    const queryClient = useQueryClient()
    useEffect(() => {
        if (!enabled || !isPusherClientAvailable()) return
        const name = appChannel()
        const channel = acquireChannel(name)
        const onUpdate = (event: { epicId?: string }) => {
            if (event?.epicId === epicId) void queryClient.invalidateQueries({ queryKey: telemetryKey(epicId, projectId) })
        }
        channel.bind(EPIC_TELEMETRY_UPDATED_EVENT, onUpdate)
        return () => {
            channel.unbind(EPIC_TELEMETRY_UPDATED_EVENT, onUpdate)
            releaseChannel(name)
        }
    }, [queryClient, epicId, projectId, enabled])
    return useQuery({
        queryKey: telemetryKey(epicId, projectId),
        queryFn: async () => unwrapApi((await api.get<ApiResponse<EnvironmentTelemetryDto>>(telemetryPath(epicId, projectId))).data),
        enabled,
        staleTime: 15_000,
        refetchInterval: REFETCH_MS,
    })
}

export function useRevokeTelemetry(epicId: string, projectId: string) {
    const queryClient = useQueryClient()
    return useMutation<EnvironmentTelemetryDto, unknown, string>({
        mutationFn: async (publicationId) => unwrapApi((await api.delete<ApiResponse<EnvironmentTelemetryDto>>(telemetryPath(epicId, projectId), { data: { publicationId } })).data),
        onSuccess: (data) => {
            queryClient.setQueryData(telemetryKey(epicId, projectId), data)
            toast.success("O Opex parou de receber a telemetria desta versão")
        },
        onSettled: () => queryClient.invalidateQueries({ queryKey: telemetryKey(epicId, projectId) }),
    })
}
