"use client"

import { useState } from "react"
import { Loader2, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiErrorMessage } from "@/lib/api"
import { promotionActionLabel, promotionIdentity, type ConfirmedPromotionAction } from "../../promotion/actions"
import type { PromotionAcceptance } from "../../promotion/constants"
import { includedIds } from "../../promotion/rules"
import type { PromotionActionInput } from "../../promotion/schemas"
import type { RepoPromotionDto } from "../../promotion/types"
import { usePromotionAction } from "../../hooks/useEpicPromotions"
import { PromotionContent } from "./PromotionContent"

interface PromotionDialogProps {
    epicId: string
    action: ConfirmedPromotionAction
    /** O estado mais novo do repositório. O diálogo decide pelo que mostrou ao abrir. */
    repo: RepoPromotionDto
    /** Motivo de a entrega ter ficado só para leitura, inclusive com o diálogo já aberto. */
    readOnly: string | null
    onClose: () => void
}

const DESCRIPTIONS: Record<ConfirmedPromotionAction, (repo: RepoPromotionDto) => string> = {
    open: ({ branch, target }) => `Um PR de ${branch} para ${target}, com todas as tarefas abaixo. Se já houver um aberto, ele é reutilizado. Nada é mergeado agora.`,
    reopen: ({ target }) => `O mesmo PR volta a ficar aberto para ${target}. Nada é mergeado agora.`,
    approve: ({ target }) => `Você aprova este conteúdo para ${target}. Um commit novo, outro destino ou outra lista de tarefas cancela a aprovação. O merge é um passo à parte.`,
    merge: ({ branch, target }) => `Merge commit de ${branch} em ${target}, agora. Se ${target} publica sozinho, o código entra em produção.`,
    cleanup: ({ branch, repo }) => `${branch} é apagada de ${repo} no GitHub. As próximas mesas deste repositório voltam a sair da branch da central. O histórico das entregas continua.`,
}

function inputOf(action: ConfirmedPromotionAction, { pull, target, branch, children, comparison }: RepoPromotionDto, accepted: PromotionAcceptance[]): PromotionActionInput | null {
    if (action === "cleanup") return { action, branch }
    if (action === "open" || action === "reopen") {
        if (!comparison) return null
        const content = { branch, target, baseSha: comparison.baseSha, headSha: comparison.headSha, children: includedIds(children) }
        if (action === "open") return { action, ...content }
        return pull && { action, ...content, prNumber: pull.number }
    }
    if (!pull) return null
    const shown = { prNumber: pull.number, headSha: pull.headSha }
    return action === "approve" ? { action, ...shown, target, children: includedIds(children) } : { action, ...shown, target, baseSha: pull.baseSha, accepted }
}

/** Confirmação de um passo da entrega final, com o que ele leva. */
export function PromotionDialog({ epicId, action, repo, readOnly, onClose }: PromotionDialogProps) {
    const run = usePromotionAction(epicId, repo.projectId)
    const [shown, setShown] = useState(repo)
    const [accepted, setAccepted] = useState<PromotionAcceptance[]>([])
    const changed = !run.isPending && !run.isSuccess && promotionIdentity(shown) !== promotionIdentity(repo)
    const acceptances = action === "merge" ? shown.acceptances : []
    const input = inputOf(action, shown, accepted)
    const blocked = readOnly !== null || changed || !input || acceptances.some((item) => !accepted.includes(item.id))
    const label = promotionActionLabel(action, shown)

    return (
        <Dialog open onOpenChange={(open) => !open && !run.isPending && onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
                <DialogHeader className="shrink-0 border-b p-6 pr-12">
                    <DialogTitle className="break-words">
                        {label}: {shown.projectName}
                    </DialogTitle>
                    <DialogDescription className="break-words">{DESCRIPTIONS[action](shown)}</DialogDescription>
                </DialogHeader>
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
                    {shown.pull && (action === "approve" || action === "merge") && (
                        <p className="text-sm">
                            PR #{shown.pull.number}, commit <span className="font-mono text-xs">{shown.pull.headSha.slice(0, 7)}</span>
                        </p>
                    )}
                    {action !== "cleanup" && <PromotionContent repo={shown} />}
                    {action !== "cleanup" && shown.sharedWith.length > 0 && <p className="text-xs text-warning">A branch também é usada por {shown.sharedWith.join(", ")}: as entregas desses épicos vão junto.</p>}
                    {acceptances.map(({ id, message }) => (
                        <label key={id} className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                            <Checkbox className="mt-0.5" checked={accepted.includes(id)} disabled={run.isPending} onCheckedChange={(on) => setAccepted((current) => (on === true ? [...current, id] : current.filter((item) => item !== id)))} />
                            <span className="min-w-0 break-words">{message} Quero continuar assim.</span>
                        </label>
                    ))}
                    {run.isError && (
                        <p role="alert" className="break-words text-sm text-destructive">
                            {apiErrorMessage(run.error, "Não foi possível concluir. Confira a entrega e tente de novo.")}
                        </p>
                    )}
                    {readOnly && (
                        <p role="alert" className="break-words text-sm text-warning">
                            {readOnly} A entrega final fica só para leitura.
                        </p>
                    )}
                    {changed && !readOnly && (
                        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning">
                            A entrega mudou desde que este diálogo abriu.
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                    setShown(repo)
                                    setAccepted([])
                                    run.reset()
                                }}
                            >
                                <RefreshCw aria-hidden /> Ver como está agora
                            </Button>
                        </div>
                    )}
                </div>
                <DialogFooter className="shrink-0 border-t px-6 py-4">
                    <Button type="button" variant="ghost" disabled={run.isPending} onClick={onClose}>
                        Cancelar
                    </Button>
                    <Button type="button" variant={action === "cleanup" ? "destructive" : "default"} disabled={run.isPending || blocked} onClick={() => input && run.mutate(input, { onSuccess: onClose })}>
                        {run.isPending && <Loader2 className="animate-spin" aria-hidden />} {label}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
