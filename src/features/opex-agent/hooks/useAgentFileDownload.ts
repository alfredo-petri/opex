"use client"

import { useQuery } from "@tanstack/react-query"
import { api, unwrapApi } from "@/lib/api"
import type { ApiResponse } from "@/lib/types/api"
import type { AgentFileCardRef } from "@/features/agent-documents/chat-files"

/**
 * Download do arquivo entregue na conversa (OPE-222, como o `useReportDownload` do ZC-30). O cartão NÃO guarda link:
 * ao clicar, pede a URL assinada à rota autenticada do dono (`GET /agent-files/{id}/download`). Assim o cartão
 * continua funcionando ao reabrir a conversa e o storage nunca fica exposto de forma permanente.
 */
export function useAgentFileDownload(file: Pick<AgentFileCardRef, "id">) {
    const query = useQuery({
        queryKey: ["agent-file-download-url", file.id],
        queryFn: async () => unwrapApi((await api.get<ApiResponse<{ url: string; expiraEm: string }>>(`/agent-files/${encodeURIComponent(file.id)}/download`)).data).url,
        enabled: false,
        staleTime: 0,
        gcTime: 0,
        retry: false,
    })
    return {
        /** Busca a URL assinada e abre o download (mesma aba; o S3 devolve attachment). */
        download: async () => {
            const result = await query.refetch()
            if (result.data) window.location.assign(result.data)
            return result
        },
        downloading: query.isFetching,
    }
}
