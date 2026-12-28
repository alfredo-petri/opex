"use client"

import { useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { Loader2, RefreshCw } from "lucide-react"
import { fadeUp } from "@/components/motion/presets"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { ReasonButton } from "@/components/ui/reason-button"
import { Skeleton } from "@/components/ui/skeleton"
import { apiErrorMessage } from "@/lib/api"
import { formatDateTime } from "@/features/tasks/format"
import { cn } from "@/lib/utils"
import { SYNC_STATUS_LABELS } from "../../branches/rules"
import type { EpicBranchRepoDto, EpicSyncDto } from "../../branches/types"
import { useBranchComparison, useSyncMutations } from "../../hooks/useEpicBranches"
import { OutsideLink } from "../promotion/OutsideLink"
import { BRANCHES_ACTIONS, BRANCHES_BLOCK } from "./branches-layout"
import { ConflictList } from "./ConflictList"
import { DifferenceList } from "./DifferenceList"
import { SyncDialog } from "./SyncDialog"

function SyncNotice({ sync }: { sync: EpicSyncDto }) {
    return (
        <motion.div key={`${sync.id}-${sync.status}`} variants={fadeUp} initial="hidden" animate="visible" exit="exit" className="space-y-2 text-xs">
            <p className={cn("break-words", sync.status === "failed" ? "text-destructive" : sync.status === "pull_open" ? "text-warning" : "text-muted-foreground")}>
                {sync.status === "done" ? `Última sincronização em ${formatDateTime(sync.endedAt ?? sync.startedAt)}.` : (sync.message ?? `${SYNC_STATUS_LABELS[sync.status]}.`)}
                {sync.pull && sync.status === "pull_open" && (
                    <>
                        {" "}
                        <OutsideLink href={sync.pull.url}>{`Resolver no PR #${sync.pull.number}`}</OutsideLink>
                    </>
                )}
            </p>
            {sync.status === "pull_open" && <ConflictList files={sync.conflicts} />}
        </motion.div>
    )
}

/** Comparação das duas branches e a sincronização, sempre do destino final para a branch do épico. */
export function SyncPanel({ epicId, repo, locked }: { epicId: string; repo: EpicBranchRepoDto; /** Por que nada pode ser gravado. */ locked: string | null }) {
    const comparison = useBranchComparison(epicId, repo)
    const { finish, cancel } = useSyncMutations(epicId, repo.projectId)
    const [dialog, setDialog] = useState<"sync" | "cancel" | null>(null)
    const { sync, branch, finalBranch, projectName } = repo
    const open = sync?.status === "pull_open"
    const running = sync?.status === "running"
    const { data } = comparison

    return (
        <section aria-label={`Sincronização de ${projectName}`} className={BRANCHES_BLOCK}>
            <div className="flex flex-wrap items-center gap-2">
                <h5 className="text-xs font-medium">Sincronização</h5>
                {(open || running) && <Badge variant="secondary">{SYNC_STATUS_LABELS[sync.status]}</Badge>}
            </div>
            <p className="font-mono text-xs text-muted-foreground">
                <span className="break-all">{finalBranch}</span> <span aria-label="para">→</span> <span className="break-all">{branch}</span>
            </p>
            {data ? (
                <div className="space-y-1">
                    <DifferenceList label={`A trazer de ${finalBranch}`} difference={data.incoming} />
                    <DifferenceList label="Só na branch do épico" difference={data.outgoing} />
                    <p className="text-xs text-muted-foreground">
                        Comparado em {formatDateTime(data.comparedAt)}
                        {comparison.isError && ". A última tentativa falhou."}
                    </p>
                </div>
            ) : comparison.isError ? (
                <p role="alert" className="break-words text-xs text-destructive">
                    {apiErrorMessage(comparison.error, "Não foi possível comparar as branches.")}
                </p>
            ) : (
                <div role="status" aria-label="Comparando as branches" className="space-y-1">
                    <Skeleton className="h-4 w-48 max-w-full" />
                    <Skeleton className="h-4 w-40 max-w-full" />
                    <Skeleton className="h-4 w-44 max-w-full" />
                </div>
            )}
            <AnimatePresence initial={false}>{sync && <SyncNotice sync={sync} />}</AnimatePresence>
            <div className={BRANCHES_ACTIONS}>
                {open ? (
                    <>
                        <ReasonButton size="sm" disabledReason={locked} disabled={finish.isPending || cancel.isPending} onClick={() => finish.mutate()}>
                            {finish.isPending && <Loader2 className="animate-spin" aria-hidden />} Concluir sincronização
                        </ReasonButton>
                        <ReasonButton size="sm" variant="outline" disabledReason={locked} disabled={finish.isPending || cancel.isPending} onClick={() => setDialog("cancel")}>
                            Cancelar sincronização
                        </ReasonButton>
                    </>
                ) : (
                    <ReasonButton size="sm" variant="outline" disabledReason={locked ?? (running ? "Há uma sincronização em andamento." : null)} onClick={() => setDialog("sync")}>
                        Sincronizar
                    </ReasonButton>
                )}
                <Button type="button" variant="ghost" size="sm" aria-label={`Comparar agora as branches de ${projectName}`} disabled={comparison.isFetching} onClick={() => void comparison.refetch()}>
                    {comparison.isFetching ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />} Comparar agora
                </Button>
            </div>
            {dialog === "sync" && <SyncDialog epicId={epicId} repo={repo} onClose={() => setDialog(null)} />}
            <ConfirmDialog
                open={dialog === "cancel" && open}
                onOpenChange={(next) => !next && setDialog(null)}
                title="Cancelar sincronização"
                description={`O PR #${sync?.pull?.number ?? ""} é fechado sem merge. Se já houver conflitos resolvidos, a branch deles é preservada no GitHub.`}
                confirmLabel="Fechar o PR"
                variant="destructive"
                pending={cancel.isPending}
                onConfirm={() => cancel.mutate(undefined, { onSuccess: () => setDialog(null) })}
            />
        </section>
    )
}
