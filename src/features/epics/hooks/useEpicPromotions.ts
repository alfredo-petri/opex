"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, apiErrorMessage, unwrapApi } from "@/lib/api"
import type { ApiResponse } from "@/lib/types/api"
import type { PromotionAction, PromotionActionInput } from "../promotion/schemas"
import type { EpicPromotionsDto } from "../promotion/types"
import { epicDetailKey, refreshEpics } from "./useEpics"

/** Dentro da chave do detalhe: o mesmo evento em tempo real que relê o épico relê as entregas finais. */
export const epicPromotionsKey = (epicId: string) => [...epicDetailKey(epicId), "promotions"] as const

export function useEpicPromotions(epicId: string, enabled = true) {
    return useQuery({
        queryKey: epicPromotionsKey(epicId),
        queryFn: async () => unwrapApi((await api.get<ApiResponse<EpicPromotionsDto>>(`/epics/${epicId}/promotions`)).data),
        enabled,
        staleTime: 15_000,
    })
}

const DONE: Record<PromotionAction, string> = {
    check: "Entrega conferida no GitHub",
    open: "PR aberto",
    reopen: "PR reaberto",
    approve: "Conteúdo aprovado",
    merge: "Merge feito",
    cleanup: "Branch do épico apagada",
}

/** Sem resposta otimista: quem diz o resultado é o GitHub. */
export function usePromotionAction(epicId: string, projectId: string) {
    const queryClient = useQueryClient()
    return useMutation<EpicPromotionsDto, unknown, PromotionActionInput>({
        mutationFn: async (input) => unwrapApi((await api.post<ApiResponse<EpicPromotionsDto>>(`/epics/${epicId}/promotions/${projectId}`, input)).data),
        onSuccess: (data, { action }) => {
            queryClient.setQueryData(epicPromotionsKey(epicId), data)
            toast.success(DONE[action])
        },
        // As outras ações mostram o erro no próprio diálogo.
        onError: (error, { action }) => {
            if (action === "check") toast.error(apiErrorMessage(error, "Não foi possível conferir a entrega no GitHub"))
        },
        onSettled: () => refreshEpics(queryClient),
    })
}
