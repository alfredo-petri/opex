/** Entrega final do épico por PR consolidado (OPE-291). Módulo puro. */

export const PROMOTION_ERROR = {
    notFound: "EPIC_PROMOTION_NOT_FOUND",
    busy: "EPIC_PROMOTION_BUSY",
    blocked: "EPIC_PROMOTION_BLOCKED",
    changed: "EPIC_PROMOTION_CHANGED",
    notApproved: "EPIC_PROMOTION_NOT_APPROVED",
    confirm: "EPIC_PROMOTION_CONFIRM",
    uncertain: "EPIC_PROMOTION_UNCERTAIN",
} as const

/** Onde a entrega de um repositório está. */
export const PROMOTION_STAGES = ["developing", "ready", "closed", "approve", "blocked", "waiting", "github", "merge", "merged", "delivered"] as const
export type PromotionStage = (typeof PROMOTION_STAGES)[number]

export const PROMOTION_STAGE_LABELS: Record<PromotionStage, string> = {
    developing: "Em desenvolvimento",
    ready: "Pronto para abrir o PR",
    closed: "PR fechado sem merge",
    approve: "Espera sua aprovação",
    blocked: "Precisa de correção",
    waiting: "Aguardando o GitHub",
    github: "Pronto para o merge no GitHub",
    merge: "Pronto para o merge",
    merged: "Mergeado, falta comprovar",
    delivered: "Entregue",
}

/** Etapas que só andam com uma ação do dono. */
export const OWNER_STAGES: ReadonlySet<PromotionStage> = new Set(["ready", "closed", "approve", "blocked", "github", "merge"])

/** O que impede o merge. `wait` anda sozinho; o resto pede uma ação. */
export const PROMOTION_IMPEDIMENTS = ["pending", "draft", "conflict", "behind", "changes", "review", "method", "failed_checks", "inconclusive_checks", "no_checks_yet", "running_checks", "computing", "protection", "protected"] as const
export type PromotionImpedimentId = (typeof PROMOTION_IMPEDIMENTS)[number]
export const WAITING_IMPEDIMENTS: ReadonlySet<PromotionImpedimentId> = new Set(["no_checks_yet", "running_checks", "computing"])

/** Avisos que só valem depois de a pessoa ler e aceitar. */
export const PROMOTION_ACCEPTANCES = ["no_checks", "optional_checks"] as const
export type PromotionAcceptance = (typeof PROMOTION_ACCEPTANCES)[number]

/** Sem verificações, o commit é lido de novo antes de a ausência valer: o GitHub leva alguns instantes para criá-las. */
export const EMPTY_CHECK_READS = 2

export const COMPARE_PAGES = 5
export const COMPARE_PAGE_SIZE = 100
/** Diferenças extras guardadas; a quantidade total vai à parte. */
export const EXTRAS_SHOWN = 50

export type ApprovalLoss = "pull" | "commit" | "target" | "children"
export const APPROVAL_LOSS_LABELS: Record<ApprovalLoss, string> = {
    pull: "O PR mudou",
    commit: "A branch do épico recebeu commits novos",
    target: "O destino do PR mudou",
    children: "As tarefas incluídas mudaram",
}

/** Rótulo no meio de uma frase, sem estragar siglas como PR. */
export const midSentence = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)
