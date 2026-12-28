import type { PromotionAction } from "./schemas"
import { canApprove } from "./rules"
import type { RepoPromotionDto } from "./types"

/** Ações da entrega final que a tela oferece (OPE-291). Módulo puro. */

/** `check` roda na hora; as demais abrem um diálogo com o que vai acontecer. */
export type ConfirmedPromotionAction = Exclude<PromotionAction, "check">

export interface PromotionActions {
    /** O próximo passo do dono. */
    primary: ConfirmedPromotionAction | null
    secondary: ConfirmedPromotionAction | null
    check: boolean
}

export const promotionActionLabel = (action: ConfirmedPromotionAction, { stage, pull, target, cleanup }: RepoPromotionDto): string =>
    ({
        open: stage === "closed" ? "Abrir outro PR" : "Abrir PR",
        reopen: `Reabrir PR #${pull?.number}`,
        approve: "Aprovar conteúdo",
        merge: `Fazer merge em ${target}`,
        cleanup: cleanup?.state === "pending" ? "Tentar apagar de novo" : "Apagar branch do épico",
    })[action]

export function promotionActions(repo: RepoPromotionDto): PromotionActions {
    const { stage, approval, impediments, cleanup, comparison } = repo
    if (stage === "delivered") return { primary: null, secondary: cleanup?.state === "available" || cleanup?.state === "pending" ? "cleanup" : null, check: false }
    // Abrir o PR confirma uma lista de diferenças: sem a comparação, não há o que confirmar.
    if ((stage === "ready" || stage === "closed") && !comparison) return { primary: null, secondary: null, check: true }
    if (stage === "ready") return { primary: "open", secondary: null, check: true }
    if (stage === "closed") return { primary: "reopen", secondary: "open", check: true }
    if (stage === "merge") return { primary: "merge", secondary: null, check: true }
    if ((stage === "approve" || stage === "blocked") && !approval && canApprove(impediments)) return { primary: "approve", secondary: null, check: true }
    return { primary: null, secondary: null, check: true }
}

/** O que a pessoa está vendo ao decidir: mudou, o diálogo mostra de novo antes de continuar. */
export const promotionIdentity = ({ pull, branch, target, stage, children, acceptances, comparison }: RepoPromotionDto): string =>
    JSON.stringify([pull?.number, pull?.headSha, pull?.baseSha, branch, target, stage, children.map(({ taskId, situation }) => [taskId, situation]), acceptances.map(({ id }) => id), comparison?.baseSha, comparison?.headSha])
