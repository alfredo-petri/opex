"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, apiErrorMessage, unwrapApi } from "@/lib/api"
import { routeIdentity } from "@/features/agentic/git-route"
import type { ApiResponse } from "@/lib/types/api"
import { epicDetailKey, refreshEpics } from "./useEpics"
import type { ConfigureIntegrationInput, IntegrationChoice } from "../integration/schemas"
import type { BranchListDto, EpicIntegrationsDto, IntegrationPreviewDto } from "../integration/types"

/** Dentro da chave do detalhe: o mesmo evento em tempo real que relê o épico relê as branches. */
export const epicIntegrationsKey = (epicId: string) => [...epicDetailKey(epicId), "integrations"] as const

export function useEpicIntegrations(epicId: string, enabled = true) {
    return useQuery({
        queryKey: epicIntegrationsKey(epicId),
        queryFn: async () => unwrapApi((await api.get<ApiResponse<EpicIntegrationsDto>>(`/epics/${epicId}/integrations`)).data),
        enabled,
        staleTime: 15_000,
    })
}

/**
 * Rota mostrada antes de abrir mesas (OPE-289). `block` impede confirmar enquanto ela não aparece: `null` com a rota
 * carregada, ou quando não há épico nem repositório do épico na abertura.
 */
export function useStartRoute(epicId: string | null, projectIds: readonly string[]) {
    const needed = Boolean(epicId) && projectIds.length > 0
    const query = useEpicIntegrations(epicId ?? "", needed)
    const repos = query.data?.repos.filter((repo) => projectIds.includes(repo.projectId)) ?? []
    const failed = needed && (query.isError || Boolean(query.data && projectIds.some((id) => !repos.some((repo) => repo.projectId === id && repo.route))))
    const block = !needed ? null : failed ? "Não foi possível carregar de onde sai o código: tente de novo" : query.fetchStatus !== "idle" || !query.data ? "Carregando de onde sai o código…" : null
    const expectedRoutes: Record<string, string> = {}
    if (!block && epicId) {
        for (const item of repos) {
            if (item.route) expectedRoutes[item.projectId] = routeIdentity({ ...item.route, epicId, repo: item.repo, integrationId: item.integration?.id ?? null })
        }
    }
    const expectedRoute = repos[0] ? expectedRoutes[repos[0].projectId] : undefined
    return { repos, expectedRoute, expectedRoutes, block, failed, retrying: query.isFetching, retry: () => void query.refetch() }
}

const repoPath = (epicId: string, projectId: string) => `/epics/${epicId}/integrations/${projectId}`

export function useIntegrationBranches(epicId: string, projectId: string, search: string, enabled: boolean) {
    return useQuery({
        queryKey: [...epicIntegrationsKey(epicId), "branches", projectId, search],
        queryFn: async () => unwrapApi((await api.post<ApiResponse<BranchListDto>>(repoPath(epicId, projectId), { action: "branches", search })).data),
        enabled,
        staleTime: 30_000,
        placeholderData: (previous) => previous,
    })
}

export function useIntegrationMutations(epicId: string, projectId: string) {
    const queryClient = useQueryClient()
    const save = (data: EpicIntegrationsDto) => queryClient.setQueryData(epicIntegrationsKey(epicId), data)
    const onSettled = () => refreshEpics(queryClient)

    const preview = useMutation<IntegrationPreviewDto, unknown, { choice: IntegrationChoice; current: string | null }>({
        mutationFn: async (input) => unwrapApi((await api.post<ApiResponse<IntegrationPreviewDto>>(repoPath(epicId, projectId), { action: "preview", ...input })).data),
    })
    const configure = useMutation<EpicIntegrationsDto, unknown, ConfigureIntegrationInput>({
        mutationFn: async (input) => unwrapApi((await api.put<ApiResponse<EpicIntegrationsDto>>(repoPath(epicId, projectId), input)).data),
        onSuccess: (data) => {
            save(data)
            toast.success("Branch do épico atualizada")
        },
        onSettled,
    })
    const check = useMutation<EpicIntegrationsDto, unknown, void>({
        mutationFn: async () => unwrapApi((await api.post<ApiResponse<EpicIntegrationsDto>>(repoPath(epicId, projectId), { action: "check" })).data),
        onSuccess: (data) => {
            save(data)
            const message = data.repos.find((repo) => repo.projectId === projectId)?.impediment
            if (message) toast.warning(message)
            else toast.success("Branch conferida no GitHub")
        },
        onError: (error) => toast.error(apiErrorMessage(error, "Não foi possível conferir a branch")),
        onSettled,
    })
    return { preview, configure, check }
}
