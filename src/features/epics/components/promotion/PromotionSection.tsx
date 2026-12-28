"use client"

import { useState } from "react"
import { AnimatePresence } from "framer-motion"
import { CheckCircle2, GitMerge, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { apiErrorMessage } from "@/lib/api"
import type { ConfirmedPromotionAction } from "../../promotion/actions"
import { useEpicPromotions } from "../../hooks/useEpicPromotions"
import { PROMOTION_CARD, PROMOTION_CARD_ACTIONS, PROMOTION_CARD_HEADER } from "./promotion-layout"
import { PromotionCard } from "./PromotionCard"
import { PromotionDialog } from "./PromotionDialog"

export function PromotionSkeleton() {
    return (
        <div role="status" aria-label="Carregando a entrega final" className={PROMOTION_CARD}>
            <div className="space-y-1">
                <div className={PROMOTION_CARD_HEADER}>
                    <Skeleton className="h-5 w-32" />
                    <Skeleton className="h-5 w-28" />
                </div>
                <Skeleton className="h-4 w-48 max-w-full" />
            </div>
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-16 w-full" />
            <div className={PROMOTION_CARD_ACTIONS}>
                <Skeleton className="h-8 w-full sm:w-28" />
            </div>
        </div>
    )
}

/** Entrega final do épico (OPE-291): a branch de cada repositório levada ao destino por um PR só. */
export function PromotionSection({ epicId, onConclude }: { epicId: string; /** `null` = concluir não está disponível aqui. */ onConclude: (() => void) | null }) {
    const { data, isLoading, error, refetch } = useEpicPromotions(epicId)
    const [dialog, setDialog] = useState<{ projectId: string; action: ConfirmedPromotionAction } | null>(null)
    const target = dialog && data?.repos.find((repo) => repo.projectId === dialog.projectId)
    if (isLoading) return <PromotionSkeleton />
    if (!data)
        return (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning">
                {apiErrorMessage(error, "Não foi possível carregar a entrega final.")}
                <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                    <RotateCw aria-hidden /> Tentar novamente
                </Button>
            </div>
        )
    if (!data.repos.length)
        return (
            <div className="flex flex-col items-center gap-2 rounded-md border border-dashed p-4 text-center">
                <GitMerge className="h-6 w-6 text-muted-foreground" aria-hidden />
                <p className="text-sm">Nenhum repositório usa uma branch do épico.</p>
                <p className="text-xs text-muted-foreground">Os PRs das tarefas vão direto para o destino da central. Para juntar tudo antes, escolha uma branch em Editar épico.</p>
            </div>
        )
    const delivered = data.repos.filter((repo) => repo.stage === "delivered").length
    return (
        <div className="space-y-3">
            <p className="text-sm">
                {delivered} de {data.repos.length} {data.repos.length === 1 ? "repositório entregue" : "repositórios entregues"}
            </p>
            {data.readOnly && <p className="text-xs text-muted-foreground">{data.readOnly} A entrega final fica só para leitura.</p>}
            {data.readyToConclude && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-success/40 bg-success/10 p-3 text-sm">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
                    <span className="min-w-0 flex-1">Tudo chegou ao destino final. Falta só concluir o épico.</span>
                    {onConclude && (
                        <Button type="button" size="sm" onClick={onConclude}>
                            Concluir épico
                        </Button>
                    )}
                </div>
            )}
            <ul aria-label="Entrega final por repositório" className="space-y-3">
                {data.repos.map((repo) => (
                    <PromotionCard key={repo.projectId} epicId={epicId} repo={repo} readOnly={data.readOnly} onAction={(action) => setDialog({ projectId: repo.projectId, action })} />
                ))}
            </ul>
            <AnimatePresence>{dialog && target && <PromotionDialog key={`${dialog.projectId}-${dialog.action}`} epicId={epicId} action={dialog.action} repo={target} readOnly={data.readOnly} onClose={() => setDialog(null)} />}</AnimatePresence>
        </div>
    )
}
