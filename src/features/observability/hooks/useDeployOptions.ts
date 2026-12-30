"use client"

import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { api, unwrapApi } from "@/lib/api"
import type { ApiResponse } from "@/lib/types/api"
import { OBSERVABILITY_QUERY_KEY } from "../constants"
import type { DeployOptionsDto } from "../types"

/** Workflows, branches e jobs do repositório escolhido (OPE-294). */
export const useDeployOptions = (repository: string | null, workflow: string | null) =>
    useQuery({
        queryKey: [OBSERVABILITY_QUERY_KEY, "sources", "deploys", repository, workflow || null],
        queryFn: async () => unwrapApi((await api.get<ApiResponse<DeployOptionsDto>>("/observability/sources/deploys", { params: { repository, ...(workflow ? { workflow } : {}) } })).data),
        enabled: repository !== null,
        // Ao trocar só o workflow, as branches continuam na tela.
        placeholderData: (previous, query) => (query?.queryKey[3] === repository ? keepPreviousData(previous) : undefined),
        staleTime: 60_000,
        retry: false,
    })
