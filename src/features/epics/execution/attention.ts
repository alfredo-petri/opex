import { workbenchPath, type WorkbenchStage } from "@/features/agentic/constants"
import { taskPath } from "@/features/tasks/constants"
import { deliveryStateOf, hasActiveWorkbench } from "../graph/delivery-state"
import type { EpicPanelTab } from "../graph/node-kinds"
import type { GraphNodeDto } from "../graph/types"
import { midSentence, PROMOTION_STAGE_LABELS } from "../promotion/constants"
import { needsOwner } from "../promotion/rules"
import type { RepoPromotionDto } from "../promotion/types"
import { INELIGIBLE_LABELS } from "./eligibility"
import type { EpicTaskExecutionDto } from "./types"

/** "Precisa de mim": o que só anda com uma ação do dono (módulo PURO). A ordem é a de quem segura mais o épico. */

export type AttentionKind = "failure" | "question" | "review" | "conflict" | "plan" | "spec" | "preview" | "pr" | "dispatch" | "unproven" | "promotion" | "divergence"

export const ATTENTION_LABELS: Record<AttentionKind, string> = {
    failure: "Mesa parada por falha",
    question: "Pergunta do agente",
    review: "Revisão bloqueada",
    conflict: "PR pede correção",
    plan: "Plano para aprovar",
    spec: "Especificação para conferir",
    preview: "Prévia para testar",
    pr: "PR espera o merge",
    dispatch: "Mesa não abriu",
    unproven: "Sem merge comprovado",
    promotion: "Entrega final",
    divergence: "Diferença com o GitHub",
}

const ORDER = Object.keys(ATTENTION_LABELS) as AttentionKind[]

const STAGE_KINDS: Partial<Record<WorkbenchStage, AttentionKind>> = {
    spec_ready: "spec",
    plan_review: "plan",
    sentinel_blocked: "review",
    adversarial_blocked: "review",
    changes_requested: "conflict",
    preview: "preview",
    pr_open: "pr",
}

/** Aba do painel em que a pendência se resolve. */
export const ATTENTION_TABS: Record<AttentionKind, EpicPanelTab> = {
    failure: "desenvolvimento",
    question: "desenvolvimento",
    review: "desenvolvimento",
    conflict: "desenvolvimento",
    plan: "desenvolvimento",
    spec: "desenvolvimento",
    preview: "desenvolvimento",
    pr: "desenvolvimento",
    dispatch: "desenvolvimento",
    unproven: "desenvolvimento",
    promotion: "entrega",
    divergence: "visao-geral",
}

/** O que fazer e onde. */
export interface AttentionAction {
    label: string
    /** `null` = resolve-se no próprio grafo. */
    href: string | null
}

export interface AttentionItem {
    /** Nó do grafo. */
    key: string
    kind: AttentionKind
    label: string
    detail: string
    action: AttentionAction
}

function actionOf(kind: AttentionKind, node: GraphNodeDto): AttentionAction {
    const { task, workbench } = node
    if (kind === "divergence") return { label: "Resolver na página do épico", href: task ? taskPath(task) : null }
    if (kind === "promotion") return { label: "Ver a entrega final", href: null }
    if (kind === "unproven") return { label: "Conferir a tarefa", href: task ? taskPath(task) : null }
    if (kind === "dispatch") return { label: "Tentar novamente", href: null }
    if (kind === "preview" && workbench?.previewUrl) return { label: "Abrir a prévia", href: workbench.previewUrl }
    if (kind === "pr" && workbench?.pr) return { label: "Abrir o PR", href: workbench.pr.url }
    return { label: "Abrir a mesa", href: task ? workbenchPath(task.id) : null }
}

function workbenchKind(node: GraphNodeDto): AttentionKind | null {
    const { workbench } = node
    if (!workbench || !hasActiveWorkbench(node) || workbench.waitingSlot) return null
    if (workbench.runState === "failed" || workbench.runState === "interrupted") return "failure"
    if (workbench.pendingRequests > 0) return "question"
    return STAGE_KINDS[workbench.stage] ?? null
}

export interface AttentionInput {
    nodes: readonly GraphNodeDto[]
    tasks: readonly EpicTaskExecutionDto[]
    divergences: number
    /** Entrega final de cada repositório do épico (OPE-291). */
    promotions?: readonly Pick<RepoPromotionDto, "projectName" | "stage" | "cleanup" | "comparison">[]
}

const divergenceText = (count: number) => (count === 1 ? "1 diferença para decidir" : `${count} diferenças para decidir`)

/** Um item só para a tarefa principal, com tudo o que espera o dono nela. */
function promotionText(promotions: NonNullable<AttentionInput["promotions"]>, divergences: number): string | null {
    const waiting = promotions.filter(needsOwner).map(({ projectName, stage, cleanup }) => `${projectName}: ${cleanup?.state === "pending" ? "limpeza da branch pendente" : midSentence(PROMOTION_STAGE_LABELS[stage])}`)
    return waiting.length ? [...waiting, ...(divergences ? [`${divergenceText(divergences)} com o GitHub`] : [])].join("; ") : null
}

export function attentionItems({ nodes, tasks, divergences, promotions = [] }: AttentionInput): AttentionItem[] {
    const final = promotionText(promotions, divergences)
    const failed = new Set(tasks.filter((task) => task.ineligible === "failed").map((task) => task.taskId))
    const items = nodes.flatMap((node): AttentionItem[] => {
        const item = (kind: AttentionKind, detail: string): AttentionItem[] => [{ key: node.key, kind, label: node.label, detail, action: actionOf(kind, node) }]
        if (node.kind === "epic") return final ? item("promotion", final) : divergences ? item("divergence", divergenceText(divergences)) : []
        if (node.kind !== "delivery") return []
        const state = deliveryStateOf(node)
        if (state.id === "concluded_unproven") return item("unproven", state.label)
        if (node.concluded || node.cancelled || node.archived) return []
        const kind = workbenchKind(node)
        if (kind) return item(kind, node.workbench?.error ?? state.label)
        return node.task && failed.has(node.task.id) ? item("dispatch", INELIGIBLE_LABELS.failed) : []
    })
    return items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.label.localeCompare(b.label, "pt-BR", { numeric: true }))
}

/** Próximo item a partir do atual, dando a volta. Sem atual, começa por uma das pontas. */
export function stepAttention(items: readonly AttentionItem[], current: string | null, step: 1 | -1): AttentionItem | null {
    if (!items.length) return null
    const index = items.findIndex((item) => item.key === current)
    if (index < 0) return step === 1 ? items[0]! : items.at(-1)!
    return items[(index + step + items.length) % items.length]!
}
