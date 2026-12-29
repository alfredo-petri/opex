"use client"

import { useState } from "react"
import { motion } from "framer-motion"
import { GitBranch, RotateCw } from "lucide-react"
import { listItem } from "@/components/motion/presets"
import { Button } from "@/components/ui/button"
import { ReasonButton } from "@/components/ui/reason-button"
import { Skeleton } from "@/components/ui/skeleton"
import { apiErrorMessage } from "@/lib/api"
import { isEnvironmentBusy } from "../../branches/rules"
import { useEpicBranches } from "../../hooks/useEpicBranches"
import { BRANCHES_ACTIONS, BRANCHES_BLOCK, BRANCHES_CARD } from "./branches-layout"
import { EnvironmentPanel } from "./EnvironmentPanel"
import { PublishDialog } from "./PublishDialog"
import { SyncPanel } from "./SyncPanel"

export function BranchesSkeleton() {
    return (
        <div role="status" aria-label="Carregando a branch do épico e o ambiente de teste" className={BRANCHES_CARD}>
            <Skeleton className="h-5 w-32" />
            {["w-56", "w-64"].map((width) => (
                <div key={width} className={BRANCHES_BLOCK}>
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className={`h-4 max-w-full ${width}`} />
                    <Skeleton className="h-4 w-48 max-w-full" />
                    {width === "w-64" && <Skeleton className="h-16 w-full" />}
                    <div className={BRANCHES_ACTIONS}>
                        <Skeleton className="h-8 w-full sm:w-28" />
                        <Skeleton className="h-8 w-full sm:w-32" />
                    </div>
                </div>
            ))}
        </div>
    )
}

/** Sincronização com o destino final e ambiente de teste consolidado, por repositório (OPE-290). */
export function BranchesSection({ epicId }: { epicId: string }) {
    const { data, isLoading, error, refetch } = useEpicBranches(epicId)
    const [publishing, setPublishing] = useState<readonly string[] | null>(null)
    if (isLoading) return <BranchesSkeleton />
    if (!data)
        return (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning">
                {apiErrorMessage(error, "Não foi possível carregar a branch do épico.")}
                <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                    <RotateCw aria-hidden /> Tentar novamente
                </Button>
            </div>
        )
    const publishable = data.repos.filter((repo) => !repo.excluded)
    const online = data.repos.some((repo) => repo.environment && repo.environment.status !== "stopped")
    if (!publishable.length && !online)
        return (
            <div className="flex flex-col items-center gap-2 rounded-md border border-dashed p-4 text-center">
                <GitBranch className="h-6 w-6 text-muted-foreground" aria-hidden />
                <p className="text-sm">Nenhum repositório usa uma branch do épico.</p>
                <p className="text-xs text-muted-foreground">Escolha uma branch em Editar épico para sincronizar e testar as entregas juntas.</p>
            </div>
        )
    const locked = data.blocked ?? (data.editable ? null : "O épico não está em andamento.")
    const free = publishable.filter((repo) => !repo.environment || !isEnvironmentBusy(repo.environment.status))
    return (
        <div className="space-y-3">
            {locked && <p className="text-xs text-muted-foreground">{locked}</p>}
            {!data.editable && online && <p className="text-xs text-warning">Ainda há um ambiente de teste deste épico. Encerre-o quando não precisar mais.</p>}
            {publishable.length > 1 && (
                <ReasonButton size="sm" disabledReason={locked ?? (free.length ? null : "Há uma operação em andamento.")} onClick={() => setPublishing(free.map((repo) => repo.projectId))}>
                    Publicar ambiente de teste
                </ReasonButton>
            )}
            <ul aria-label="Branch do épico por repositório" className="space-y-3">
                {data.repos.map((repo) => (
                    <motion.li key={repo.projectId} variants={listItem} initial="hidden" animate="visible" aria-label={repo.projectName} className={BRANCHES_CARD}>
                        <h4 className="min-w-0 break-words text-sm font-medium">{repo.projectName}</h4>
                        {repo.excluded && !repo.environment ? (
                            <p className="text-xs text-muted-foreground">{repo.excluded}</p>
                        ) : (
                            <>
                                {repo.branch && repo.finalBranch && <SyncPanel epicId={epicId} repo={repo} locked={locked} />}
                                <EnvironmentPanel epicId={epicId} repo={repo} locked={locked} stopLocked={data.blocked} onPublish={() => setPublishing([repo.projectId])} />
                            </>
                        )}
                    </motion.li>
                ))}
            </ul>
            {publishing && <PublishDialog epicId={epicId} repos={publishable} initial={publishing} onClose={() => setPublishing(null)} />}
        </div>
    )
}
