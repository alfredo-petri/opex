"use client"

import { useEffect } from "react"
import { apiErrorMessage } from "@/lib/api"
import type { EpicBranchRepoDto } from "../../branches/types"
import { useSyncMutations } from "../../hooks/useEpicBranches"
import { ConflictList } from "./ConflictList"
import { DifferenceList } from "./DifferenceList"
import { ReviewDialog } from "./ReviewDialog"

export function SyncDialog({ epicId, repo, onClose }: { epicId: string; repo: EpicBranchRepoDto; onClose: () => void }) {
    const { review, start } = useSyncMutations(epicId, repo.projectId)
    const { mutate: read } = review
    useEffect(() => read(), [read])
    const data = review.data
    const conflicted = Boolean(data?.conflicts?.length)
    const error = start.error ?? review.error
    const { finalBranch, branch } = repo

    return (
        <ReviewDialog
            title={`Sincronizar: ${repo.projectName}`}
            description={`Traz ${finalBranch} para ${branch}. ${finalBranch} não é alterada.`}
            confirmLabel={conflicted ? "Abrir PR para resolver" : "Sincronizar"}
            loading={review.isPending || (!data && !review.isError)}
            error={error ? apiErrorMessage(error, "Não foi possível sincronizar. Confira de novo.") : null}
            pending={start.isPending}
            canConfirm={Boolean(data && !data.upToDate && !data.blockers.length && !start.isError)}
            onReview={() => {
                start.reset()
                read()
            }}
            onConfirm={() => data && start.mutate(data.token, { onSuccess: onClose })}
            onClose={onClose}
        >
            {data && (
                <>
                    <p className="font-mono text-xs text-muted-foreground">
                        {finalBranch} {data.comparison.finalSha.slice(0, 7)} → {branch} {data.comparison.branchSha.slice(0, 7)}
                    </p>
                    {data.upToDate ? <p className="text-sm">A branch do épico já está atualizada.</p> : <DifferenceList label={`A trazer de ${finalBranch}`} difference={data.comparison.incoming} defaultOpen />}
                    {!data.upToDate && <ConflictList files={data.conflicts} />}
                    {conflicted && <p className="text-xs text-muted-foreground">O Opex abre um PR para a branch do épico. Resolva os conflitos nele e volte para concluir.</p>}
                    {data.openWorkbenches.length > 0 && !data.upToDate && <p className="text-xs text-muted-foreground">Mesas abertas nesta branch: {data.openWorkbenches.join(", ")}. O trabalho delas não muda agora, mas pode haver conflito no PR de cada uma.</p>}
                    {data.blockers.map((blocker) => (
                        <p key={blocker} role="alert" className="break-words text-sm text-warning">
                            {blocker}
                        </p>
                    ))}
                </>
            )}
        </ReviewDialog>
    )
}
