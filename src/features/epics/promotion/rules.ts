import { EMPTY_CHECK_READS, OWNER_STAGES, WAITING_IMPEDIMENTS, type ApprovalLoss, type PromotionImpedimentId, type PromotionStage } from "./constants"
import type { CheckState, ComparisonSummary, PromotionAcceptanceDto, PromotionCheck, PromotionChildDto, PromotionImpediment, PullFacts, RepoPromotionDto } from "./types"

/** Regras puras da entrega final (OPE-291). */

const OK_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"])
const FAILED_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "ERROR"])

/** Cancelada ou sem conclusão conhecida nunca vale como aprovada: aqui não há segunda chance depois do merge. */
export function checkStateOf(status: string | null | undefined, conclusion: string | null | undefined): CheckState {
    if (status !== "COMPLETED") return "running"
    if (conclusion && OK_CONCLUSIONS.has(conclusion)) return "ok"
    return conclusion && FAILED_CONCLUSIONS.has(conclusion) ? "failed" : "inconclusive"
}

export const commitStatusOf = (state: string | null | undefined): CheckState => (state === "SUCCESS" ? "ok" : state === "PENDING" || state === "EXPECTED" ? "running" : state === "FAILURE" || state === "ERROR" ? "failed" : "inconclusive")

/** O GitHub declara obrigatórias? Só elas bloqueiam. Sem nenhuma declarada, todas bloqueiam. */
export function splitChecks(checks: readonly PromotionCheck[]): { blocking: PromotionCheck[]; optional: PromotionCheck[] } {
    const required = checks.filter((check) => check.required)
    return required.length ? { blocking: required, optional: checks.filter((check) => !check.required) } : { blocking: [...checks], optional: [] }
}

const names = (checks: readonly PromotionCheck[]) => {
    const shown = checks.slice(0, 3).map((check) => check.name)
    return checks.length > shown.length ? `${shown.join(", ")} e mais ${checks.length - shown.length}` : shown.join(", ")
}

export const pendingChildren = <T extends Pick<PromotionChildDto, "situation">>(children: readonly T[]): T[] => children.filter((child) => child.situation === "pending")
export const includedIds = (children: readonly Pick<PromotionChildDto, "situation" | "taskId">[]): string[] => children.flatMap((child) => (child.situation === "included" ? [child.taskId] : [])).sort()

/** Os fatos de uma entrega que dizem quem está no commit comparado. */
export interface PresenceFacts {
    comparison: Pick<ComparisonSummary, "headSha" | "missing"> | null
    merge: { headSha: string } | null
}

/** Tarefas integradas que saíram do commit comparado. */
export const missingIn = (facts: PresenceFacts | null): readonly string[] => (!facts?.comparison || (facts.merge && facts.merge.headSha !== facts.comparison.headSha) ? [] : facts.comparison.missing)

/**
 * As tarefas como estão no commit comparado: a integrada que saiu dele volta a ser pendente. Depois do merge, só vale a
 * comparação do próprio commit mergeado.
 */
export function childrenIn(children: readonly PromotionChildDto[], facts: PresenceFacts | null): PromotionChildDto[] {
    const missing = missingIn(facts)
    if (!missing.length) return [...children]
    return children.map((child) => (child.situation === "included" && !child.delivered && missing.includes(child.taskId) ? { ...child, situation: "pending", reason: "O commit dela não está mais na branch do épico: restaure a branch no GitHub" } : child))
}

export interface MergeFacts {
    pull: PullFacts
    children: readonly Pick<PromotionChildDto, "situation" | "code">[]
    /** Leituras seguidas do mesmo commit sem nenhuma verificação. */
    emptyReads: number
}

export function impedimentsOf({ pull, children, emptyReads }: MergeFacts): PromotionImpediment[] {
    const list: PromotionImpediment[] = []
    const add = (id: PromotionImpedimentId, message: string, url: string | null = pull.url) => void list.push({ id, message, url, wait: WAITING_IMPEDIMENTS.has(id) })
    const pending = pendingChildren(children)
    if (pending.length) add("pending", `Tarefas ainda fora da branch do épico: ${pending.map((child) => child.code).join(", ")}. Conclua, cancele, arquive ou desvincule.`, null)
    if (pull.draft) add("draft", "O PR está como rascunho: marque como pronto para revisão no GitHub.")
    if (pull.mergeable === "CONFLICTING" || pull.mergeState === "DIRTY") add("conflict", `Há conflito com ${pull.baseRef}: atualize a branch do épico e confira de novo.`)
    else if (pull.mergeState === "BEHIND") add("behind", `A proteção de ${pull.baseRef} exige a branch do épico atualizada: atualize-a e confira de novo.`)
    if (pull.reviewDecision === "CHANGES_REQUESTED" || pull.changesRequested) add("changes", "Uma revisão pediu mudanças no PR.")
    else if (pull.reviewDecision === "REVIEW_REQUIRED") add("review", "O repositório exige uma revisão aprovada no PR.")
    if (!pull.mergeCommitAllowed) add("method", "O repositório não permite merge commit: faça o merge no GitHub, e o Opex o reconhece.")

    const { blocking } = splitChecks(pull.checks)
    const by = (state: CheckState) => blocking.filter((check) => check.state === state)
    const failed = by("failed")
    const inconclusive = by("inconclusive")
    const running = by("running")
    if (failed.length) add("failed_checks", `Verificações com falha: ${names(failed)}.`, failed[0]!.url ?? pull.url)
    if (inconclusive.length || pull.checksPartial) add("inconclusive_checks", inconclusive.length ? `Verificações canceladas ou sem resultado: ${names(inconclusive)}. Execute de novo no GitHub.` : "Há mais verificações do que o Opex consegue ler: confira no GitHub.", inconclusive[0]?.url ?? pull.url)
    if (running.length) add("running_checks", `Verificações em andamento: ${names(running)}.`, running[0]!.url ?? pull.url)
    if (!pull.checks.length && emptyReads < EMPTY_CHECK_READS) add("no_checks_yet", "Nenhuma verificação apareceu neste commit ainda.")
    if (pull.mergeable === "UNKNOWN" && !list.some((item) => item.id === "conflict")) add("computing", "O GitHub ainda está calculando se o merge é possível.")
    // Regra do repositório que nenhuma das leituras acima explica (ex.: verificação obrigatória que não rodou).
    if (pull.mergeState === "BLOCKED" && !list.some((item) => item.id !== "pending")) add("protection", `As regras de ${pull.baseRef} ainda não liberaram o merge: confira o que falta no PR.`)
    // Só o merge pelo PR passa pelas regras do destino, e só o GitHub o faz sem o risco de a base mudar no caminho.
    if (pull.baseProtected && !list.length) add("protected", `${pull.baseRef} é protegida: faça o merge no PR, no GitHub. O Opex o reconhece e segue daqui.`)
    return list
}

/** Avisos que o dono precisa aceitar no diálogo do merge. */
export function acceptancesOf({ checks }: Pick<PullFacts, "checks">): PromotionAcceptanceDto[] {
    if (!checks.length) return [{ id: "no_checks", message: "Nenhuma verificação rodou neste commit: o merge será feito sem teste automático." }]
    const pending = splitChecks(checks).optional.filter((check) => check.state !== "ok")
    return pending.length ? [{ id: "optional_checks", message: `Verificações não obrigatórias sem aprovação: ${names(pending)}.` }] : []
}

/** O que a aprovação do conteúdo cobre. */
export interface ApprovedContent {
    prNumber: number
    headSha: string
    target: string
    children: readonly string[]
}

/** Primeira diferença entre o que foi aprovado e o que está no GitHub agora; `null` = a aprovação vale. */
export function approvalLoss(approved: ApprovedContent, now: ApprovedContent): ApprovalLoss | null {
    if (approved.prNumber !== now.prNumber) return "pull"
    if (approved.target !== now.target) return "target"
    if (approved.headSha !== now.headSha) return "commit"
    return JSON.stringify([...approved.children].sort()) === JSON.stringify([...now.children].sort()) ? null : "children"
}

export interface StageFacts {
    children: readonly Pick<PromotionChildDto, "situation" | "delivered">[]
    comparison: Pick<ComparisonSummary, "ahead"> | null
    pull: Pick<PullFacts, "state"> | null
    merged: boolean
    approved: boolean
    impediments: readonly PromotionImpediment[]
}

/** Tudo o que está na branch do épico já chegou ao destino (ou as tarefas foram direto para ele). */
export const allDelivered = (children: StageFacts["children"]): boolean => children.some((child) => child.delivered) && children.every((child) => child.delivered || child.situation === "excluded")

export function stageOf({ children, comparison, pull, merged, approved, impediments }: StageFacts): PromotionStage {
    const pending = pendingChildren(children).length > 0
    if (!pending && allDelivered(children)) return "delivered"
    if (merged || pull?.state === "merged") return "merged"
    if (pull?.state === "open") {
        const onGithub = impediments.length > 0 && impediments.every((item) => item.id === "protected")
        if (!approved) return !onGithub && impediments.some((item) => !item.wait) ? "blocked" : "approve"
        if (!impediments.length) return "merge"
        if (onGithub) return "github"
        return impediments.every((item) => item.wait) ? "waiting" : "blocked"
    }
    if (pending || !children.some((child) => child.situation === "included")) return "developing"
    if (pull) return "closed"
    // Nada novo para levar: falta só a comprovação.
    return comparison?.ahead === 0 ? "merged" : "ready"
}

/** De quem é a espera: separa o tempo do dono do tempo técnico. */
export const phaseOf = (stage: PromotionStage): "owner" | "technical" => (OWNER_STAGES.has(stage) ? "owner" : "technical")

/** Sem comparação, ainda não há o que decidir: o próximo passo é do Opex. */
export const needsOwner = (repo: Pick<RepoPromotionDto, "stage" | "cleanup" | "comparison">): boolean => (OWNER_STAGES.has(repo.stage) && (repo.stage !== "ready" || repo.comparison !== null)) || repo.cleanup?.state === "pending"

/** Aprovar o conteúdo não depende do CI, mas não faz sentido com tarefa pendente ou conflito: o commit vai mudar. */
export const canApprove = (impediments: readonly Pick<PromotionImpediment, "id">[]): boolean => !impediments.some((item) => item.id === "pending" || item.id === "conflict")

export interface PromotionFacts {
    status: "open" | "delivered" | "closed"
    comparison: Pick<ComparisonSummary, "ahead"> | null
    pull: PullFacts | null
    emptyReads: number
    approval: object | null
    merge: object | null
}

/** A situação de uma entrega: a mesma conta para a tela, a varredura e as ações. */
export function evaluatePromotion(facts: PromotionFacts | null, children: readonly PromotionChildDto[]): { stage: PromotionStage; impediments: PromotionImpediment[]; acceptances: PromotionAcceptanceDto[] } {
    if (facts?.status === "delivered") return { stage: "delivered", impediments: [], acceptances: [] }
    const pull = facts?.pull ?? null
    // Logo depois do merge, o GitHub ainda pode mostrar o PR como aberto.
    const open = pull?.state === "open" && !facts?.merge ? pull : null
    const impediments = open ? impedimentsOf({ pull: open, children, emptyReads: facts!.emptyReads }) : []
    return {
        stage: stageOf({ children, comparison: facts?.comparison ?? null, pull, merged: Boolean(facts?.merge), approved: Boolean(facts?.approval), impediments }),
        impediments,
        acceptances: open ? acceptancesOf(open) : [],
    }
}
