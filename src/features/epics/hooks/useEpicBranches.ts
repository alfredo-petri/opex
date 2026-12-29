"use client"

import { useEffect } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, apiErrorMessage, unwrapApi } from "@/lib/api"
import { appChannel } from "@/lib/pusher/channel-names"
import { acquireChannel, isPusherClientAvailable, releaseChannel } from "@/lib/pusher/client"
import type { ApiResponse } from "@/lib/types/api"
import { buildsKey } from "@/features/agentic/hooks/useBuilds"
import { EPIC_ENVIRONMENT_UPDATED_EVENT, isEnvironmentBusy } from "../branches/rules"
import type { EnvironmentVariablesInput, StopEnvironmentInput } from "../branches/schemas"
import type { BranchComparisonDto, EnvironmentVariablesDto, EpicBranchesDto, EpicBranchRepoDto, PublishReviewDto, SyncResultDto, SyncReviewDto } from "../branches/types"
import { EPICS_QUERY_KEY } from "../constants"
import { epicDetailKey, refreshEpics } from "./useEpics"

/** Dentro da chave do detalhe: o evento que relê o épico relê também a sincronização e o ambiente de teste. */
export const epicBranchesKey = (epicId: string) => [...epicDetailKey(epicId), "branches"] as const

const epicPath = (epicId: string) => `/epics/${epicId}/branches`
const repoPath = (epicId: string, projectId: string) => `${epicPath(epicId)}/${projectId}`
export const environmentBuildsPath = (epicId: string, projectId: string) => `${repoPath(epicId, projectId)}/environment/builds`

const post = async <T>(path: string, body: unknown) => unwrapApi((await api.post<ApiResponse<T>>(path, body)).data)

/** Sem o Pusher, uma operação em curso ainda avança na tela. */
const BUSY_REFETCH_MS = 10_000

export function useEpicBranches(epicId: string) {
    const queryClient = useQueryClient()
    useEffect(() => {
        if (!isPusherClientAvailable()) return
        const name = appChannel()
        const channel = acquireChannel(name)
        const onEnvironment = (event: { epicId?: string; environmentId?: string }) => {
            if (event?.epicId !== epicId) return
            void queryClient.invalidateQueries({ queryKey: epicBranchesKey(epicId) })
            if (event.environmentId) void queryClient.invalidateQueries({ queryKey: buildsKey(event.environmentId) })
        }
        channel.bind(EPIC_ENVIRONMENT_UPDATED_EVENT, onEnvironment)
        return () => {
            channel.unbind(EPIC_ENVIRONMENT_UPDATED_EVENT, onEnvironment)
            releaseChannel(name)
        }
    }, [queryClient, epicId])
    return useQuery({
        queryKey: epicBranchesKey(epicId),
        queryFn: async () => unwrapApi((await api.get<ApiResponse<EpicBranchesDto>>(epicPath(epicId))).data),
        staleTime: 15_000,
        refetchInterval: ({ state }) => (state.data?.repos.some((repo) => repo.environment && isEnvironmentBusy(repo.environment.status)) ? BUSY_REFETCH_MS : false),
    })
}

/**
 * Comparação lida no GitHub. Fora da chave do detalhe, para os eventos do épico não a repetirem; a sincronização entra na
 * chave porque é ela que muda o resultado.
 */
export function useBranchComparison(epicId: string, { projectId, branch, finalBranch, sync }: EpicBranchRepoDto) {
    return useQuery({
        queryKey: [EPICS_QUERY_KEY, "branch-comparison", epicId, projectId, branch, finalBranch, sync?.id ?? null, sync?.status ?? null],
        queryFn: () => post<BranchComparisonDto>(repoPath(epicId, projectId), { action: "compare" }),
        enabled: branch !== null,
        staleTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        placeholderData: (previous) => (previous && previous.branch === branch && previous.finalBranch === finalBranch ? previous : undefined),
    })
}

export function useSyncMutations(epicId: string, projectId: string) {
    const queryClient = useQueryClient()
    const onSettled = () => refreshEpics(queryClient)
    const path = repoPath(epicId, projectId)
    const announce = ({ outcome, message }: SyncResultDto) => (outcome === "pull_open" ? toast.warning(message) : toast.success(message))

    const review = useMutation<SyncReviewDto, unknown, void>({ mutationFn: () => post<SyncReviewDto>(path, { action: "review" }) })
    // O diálogo mostra o erro destas duas.
    const start = useMutation<SyncResultDto, unknown, string>({ mutationFn: (token) => post<SyncResultDto>(path, { action: "start", token }), onSuccess: announce, onSettled })
    const finish = useMutation<SyncResultDto, unknown, void>({
        mutationFn: () => post<SyncResultDto>(path, { action: "finish" }),
        onSuccess: announce,
        onError: (error) => toast.error(apiErrorMessage(error, "Não foi possível concluir a sincronização")),
        onSettled,
    })
    const cancel = useMutation<unknown, unknown, void>({
        mutationFn: () => post(path, { action: "cancel" }),
        onSuccess: () => toast.success("Sincronização cancelada"),
        onError: (error) => toast.error(apiErrorMessage(error, "Não foi possível cancelar a sincronização")),
        onSettled,
    })
    return { review, start, finish, cancel }
}

export function usePublishMutations(epicId: string) {
    const queryClient = useQueryClient()
    const review = useMutation<PublishReviewDto, unknown, readonly string[]>({ mutationFn: (projectIds) => post<PublishReviewDto>(epicPath(epicId), { action: "review", projectIds }) })
    const publish = useMutation<{ publicationId: string }, unknown, { projectIds: readonly string[]; token: string; acceptShared: boolean; telemetry: readonly string[] }>({
        mutationFn: (input) => post<{ publicationId: string }>(epicPath(epicId), { action: "publish", ...input }),
        onSuccess: () => toast.success("Publicação do ambiente de teste iniciada"),
        onSettled: () => queryClient.invalidateQueries({ queryKey: epicBranchesKey(epicId) }),
    })
    return { review, publish }
}

export function useStopEnvironment(epicId: string, projectId: string) {
    const queryClient = useQueryClient()
    return useMutation<EpicBranchesDto, unknown, StopEnvironmentInput>({
        mutationFn: async (data) => unwrapApi((await api.delete<ApiResponse<EpicBranchesDto>>(`${repoPath(epicId, projectId)}/environment`, { data })).data),
        onSuccess: (data) => {
            queryClient.setQueryData(epicBranchesKey(epicId), data)
            toast.success("Encerrando o ambiente de teste")
        },
        onSettled: () => queryClient.invalidateQueries({ queryKey: epicBranchesKey(epicId) }),
    })
}

export function useEnvironmentVariables(epicId: string, projectId: string) {
    const queryClient = useQueryClient()
    const path = `${repoPath(epicId, projectId)}/variables`
    const save = useMutation<EnvironmentVariablesDto, unknown, EnvironmentVariablesInput>({
        mutationFn: async (input) => unwrapApi((await api.put<ApiResponse<EnvironmentVariablesDto>>(path, input)).data),
        onSuccess: () => toast.success("Variáveis do ambiente de teste salvas"),
        onSettled: () => queryClient.invalidateQueries({ queryKey: epicBranchesKey(epicId) }),
    })
    /** Buscado na hora, fora do cache de consultas. */
    const reveal = async (key: string): Promise<string> => {
        try {
            return (await post<{ value: string }>(`${path}/reveal`, { key })).value
        } catch (error) {
            throw new Error(apiErrorMessage(error, "Não foi possível mostrar o valor salvo"))
        }
    }
    return { save, reveal }
}
