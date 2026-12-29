"use client"

import { ErrorState } from "@/components/feedback/ErrorState"
import { Skeleton } from "@/components/ui/skeleton"
import { apiErrorMessage } from "@/lib/api"
import type { NewRunState } from "../../hooks/useNewRun"
import { TestDataSummary } from "../TestDataSummary"

/** Etapa 3 do ambiente de teste: o que chegou da publicação no período, antes de qualquer gasto. */
export function TestDataStep({ state: { preview, query } }: { state: NewRunState }) {
    if (query.isError) return <ErrorState title="Não foi possível carregar os dados" description={apiErrorMessage(query.error, "Tente novamente.")} onRetry={() => void query.refetch()} />
    // Dados do período anterior não valem para o que acabou de ser escolhido.
    if (!preview?.testData || query.isPlaceholderData)
        return (
            <div className="space-y-4" aria-label="Carregando os dados" aria-busy="true">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-40 w-full" />
            </div>
        )
    return (
        <div className="space-y-4">
            {!preview.testData.ready && <p className="text-sm text-(--chart-negative-3)">Nenhuma operação tem medições suficientes. A análise terminaria em &quot;Sem evidência&quot;, sem usar IA.</p>}
            <TestDataSummary data={preview.testData} />
        </div>
    )
}
