"use client"

import { useMemo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, unwrapApi } from "@/lib/api"
import type { ApiResponse } from "@/lib/types/api"
import { WORKBENCH_MODEL_ROLE_LABELS, type WorkbenchModelRole } from "@/features/agentic/constants"
import { optimisticModelChoice, type ModelOverrides } from "@/features/agentic/logic"
import type { WorkbenchModelInput } from "@/features/agentic/schemas"
import { EPICS_QUERY_KEY } from "../constants"
import type { EpicModelsDto, EpicRoleModelDto } from "../types"
import { epicModelsKey } from "./useEpics"

/** Modelos por etapa do épico (OPE-292). A releitura por evento fica em `useEpicsRealtime`. */

export function useEpicModels(epicId: string | null) {
    return useQuery({
        queryKey: epicModelsKey(epicId ?? ""),
        queryFn: async () => unwrapApi((await api.get<ApiResponse<EpicModelsDto>>(`/epics/${epicId}/models`)).data),
        enabled: Boolean(epicId),
    })
}

const NO_OVERRIDES: ModelOverrides = {}

/** Só o que o épico define, para as telas de abertura da mesa. `overrides` nulo = ainda não se sabe. */
export function useEpicModelOverrides(epicId: string | null): { overrides: ModelOverrides | null; isError: boolean; retry: () => void } {
    const { data, isError, refetch } = useEpicModels(epicId)
    const saved = useMemo(
        () => (data ? (Object.fromEntries(data.roles.flatMap(({ role, choice }) => (choice.overridden && choice.model ? [[role, { model: choice.model, variant: choice.variant }]] : []))) as ModelOverrides) : null),
        [data],
    )
    return { overrides: epicId ? saved : NO_OVERRIDES, isError: Boolean(epicId) && !data && isError, retry: () => void refetch() }
}

const replaceRole = (current: EpicModelsDto | undefined, next: EpicRoleModelDto) => (current ? { ...current, roles: current.roles.map((item) => (item.role === next.role ? next : item)) } : current)

/**
 * Troca o modelo de uma etapa do épico: a tela muda na hora e volta só esta etapa em caso de falha. Cada etapa tem a
 * própria mutação, e as trocas da mesma etapa vão em ordem.
 */
export function useSetEpicModel(epicId: string, role: WorkbenchModelRole) {
    const queryClient = useQueryClient()
    const key = epicModelsKey(epicId)
    const mutationKey = [EPICS_QUERY_KEY, "models-save", epicId]
    /** A última gravação em curso é quem confere com o servidor, para uma leitura antiga não apagar outra troca. */
    const last = () => queryClient.isMutating({ mutationKey }) === 1
    return useMutation<WorkbenchModelInput, unknown, Omit<WorkbenchModelInput, "role">, EpicRoleModelDto | undefined>({
        mutationKey,
        scope: { id: `epic-model-${epicId}-${role}` },
        mutationFn: async (input) => unwrapApi((await api.put<ApiResponse<WorkbenchModelInput>>(`/epics/${epicId}/models`, { role, ...input })).data),
        onMutate: async (input) => {
            await queryClient.cancelQueries({ queryKey: key })
            const before = queryClient.getQueryData<EpicModelsDto>(key)?.roles.find((item) => item.role === role)
            if (before) queryClient.setQueryData<EpicModelsDto>(key, (current) => replaceRole(current, { ...before, choice: optimisticModelChoice(before.choice, input, "epic") }))
            return before
        },
        // O motivo aparece na própria etapa: em tela cheia o toast fica fora do quadro.
        onError: (_error, _input, before) => {
            if (before) queryClient.setQueryData<EpicModelsDto>(key, (current) => replaceRole(current, before))
        },
        onSuccess: (saved, input) => {
            queryClient.setQueryData<EpicModelsDto>(key, (current) => {
                const item = current?.roles.find((entry) => entry.role === role)
                return item ? replaceRole(current, { ...item, choice: optimisticModelChoice(item.choice, saved, "epic") }) : current
            })
            const title = WORKBENCH_MODEL_ROLE_LABELS[role]
            toast.success(input.model ? `${title} definido no épico: vale a partir do próximo turno` : `${title} volta a ser herdado: vale a partir do próximo turno`)
        },
        onSettled: () => {
            if (last()) void queryClient.invalidateQueries({ queryKey: key })
        },
    })
}
