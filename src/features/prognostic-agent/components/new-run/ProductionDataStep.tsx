"use client"

import { ErrorState } from "@/components/feedback/ErrorState"
import { Skeleton } from "@/components/ui/skeleton"
import { apiErrorMessage } from "@/lib/api"
import type { NewRunState } from "../../hooks/useNewRun"
import { DetailDataSummary } from "../DetailDataSummary"

/** Etapa 4 da produção: os dados detalhados das entregas no período, antes de qualquer gasto. Faltar dado aqui não impede a análise. */
export function ProductionDataStep({ state: { detail } }: { state: NewRunState }) {
    if (detail.data)
        return (
            <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                    {detail.data.ready ? "Medições detalhadas das versões publicadas no período. Cada versão é lida separada." : "Nenhuma operação detalhada tem medições suficientes. A análise segue com as outras fontes."}
                </p>
                <DetailDataSummary data={detail.data} />
            </div>
        )
    if (detail.isError)
        return (
            <>
                <ErrorState title="Não foi possível carregar os dados detalhados" description={apiErrorMessage(detail.error, "Tente novamente.")} onRetry={() => void detail.refetch()} />
                <p className="text-center text-xs text-muted-foreground">Você pode continuar: a análise usa as outras fontes.</p>
            </>
        )
    return (
        <div className="space-y-4" role="status" aria-label="Carregando os dados detalhados">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-16 w-full" />
        </div>
    )
}
