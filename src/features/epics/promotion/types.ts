import type { ApprovalLoss, PromotionAcceptance, PromotionImpedimentId, PromotionStage } from "./constants"

/** Contratos da entrega final (OPE-291). Módulo puro. */

export type CheckState = "ok" | "running" | "failed" | "inconclusive"

export interface PromotionCheck {
    name: string
    state: CheckState
    /** O GitHub exige esta verificação para o merge no destino. */
    required: boolean
    url: string | null
}

export type PullState = "open" | "closed" | "merged"

/** O PR como o GitHub o descreveu na última leitura. */
export interface PullFacts {
    number: number
    url: string
    state: PullState
    draft: boolean
    headRef: string
    headSha: string
    baseRef: string
    baseSha: string
    mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN"
    mergeState: string
    reviewDecision: string | null
    /** Alguma revisão vigente pede mudança, mesmo sem revisão obrigatória. */
    changesRequested: boolean
    checks: PromotionCheck[]
    /** Há mais verificações do que a leitura trouxe. */
    checksPartial: boolean
    mergeCommitAllowed: boolean
    /** O destino tem regras próprias: o merge é feito no GitHub, pelo PR. */
    baseProtected: boolean
    mergedAt: string | null
    mergeSha: string | null
}

export interface CommitFact {
    sha: string
    message: string
    parents: string[]
}

export interface ExtraCommit {
    sha: string
    subject: string
}

/** Diferença entre o destino e a branch do épico. */
export interface ComparisonSummary {
    /** Ponta do destino comparada. */
    baseSha: string
    headSha: string
    /** Commits que o destino não tem. */
    ahead: number
    /** Commits do destino que a branch do épico não tem. */
    behind: number
    /** Commits por tarefa (id). */
    byTask: Record<string, number>
    /** Merges que só trouxeram o destino. */
    syncs: number
    extras: ExtraCommit[]
    extraCount: number
    /** Passou do limite de leitura: a atribuição não é completa. */
    partial: boolean
    /** Tarefas integradas cujo commit não está em `headSha`: a branch foi reescrita depois do merge delas. */
    missing: string[]
}

export type ChildSituation = "included" | "pending" | "excluded"

export interface PromotionChildDto {
    taskId: string
    code: string
    title: string
    situation: ChildSituation
    /** Por que está pendente ou de fora. */
    reason: string | null
    /** Merge comprovado no destino final. */
    delivered: boolean
    /** Commits dela na comparação; `null` = ainda não comparada. */
    commits: number | null
    pr: { number: number; url: string } | null
}

export interface PromotionImpediment {
    id: PromotionImpedimentId
    message: string
    /** Onde resolver, no GitHub. */
    url: string | null
    /** Anda sozinho: basta aguardar. */
    wait: boolean
}

export interface PromotionAcceptanceDto {
    id: PromotionAcceptance
    message: string
}

export interface PromotionApprovalDto {
    by: string
    at: string
}

export interface PromotionCleanupDto {
    /** `available`: pode apagar; `pending`: o GitHub não respondeu; `done`: apagada. */
    state: "available" | "refused" | "pending" | "done"
    /** Por que não pode apagar ou o que falhou. */
    message: string | null
    at: string | null
}

export interface RepoPromotionDto {
    projectId: string
    projectName: string
    repo: string
    branch: string
    target: string
    stage: PromotionStage
    children: PromotionChildDto[]
    comparison: ComparisonSummary | null
    pull: PullFacts | null
    /** PR aberto da branch do épico para outro destino: nunca é reaproveitado. */
    otherPulls: { number: number; url: string; baseRef: string }[]
    impediments: PromotionImpediment[]
    acceptances: PromotionAcceptanceDto[]
    approval: PromotionApprovalDto | null
    /** Por que a última aprovação deixou de valer. */
    approvalLost: { reason: ApprovalLoss; message: string } | null
    merge: { at: string; sha: string | null; via: "opex" | "github"; url: string | null } | null
    cleanup: PromotionCleanupDto | null
    /** Outros épicos na mesma branch: o merge leva as entregas deles também. */
    sharedWith: string[]
    /** Entregas finais anteriores desta branch. */
    history: { prNumber: number | null; prUrl: string | null; at: string }[]
    checkedAt: string | null
    /** Última falha de leitura; o que está na tela é o último estado conhecido. */
    error: string | null
}

export interface EpicPromotionsDto {
    epicId: string
    epicCode: string
    /** Épico arquivado ou prévia: só leitura. */
    readOnly: string | null
    /** Tudo comprovado e concluído: falta só concluir o épico. */
    readyToConclude: boolean
    repos: RepoPromotionDto[]
}
