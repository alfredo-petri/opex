import type { EpicExecutionDto } from "./types"

/** O que dá para fazer com a execução de um épico e qual ação fica à vista no celular (módulo PURO). */

export type ExecutionActionId = "start-available" | "start-epic" | "pause-epic" | "resume-epic" | "reopen-epic"

export interface ExecutionAction {
    id: ExecutionActionId
    label: string
    /** Ênfase do botão na barra do desktop. */
    variant: "default" | "outline"
    /** Por que não pode agora; `null` = pode. */
    blocked: string | null
}

export const EXECUTION_BUSY_REASON = "Termine a edição ou a escolha em andamento"
export const NOTHING_ELIGIBLE_REASON = "Nenhuma entrega disponível agora"

type ExecutionInput = Pick<EpicExecutionDto, "mode" | "state" | "active" | "eligible"> & Partial<Pick<EpicExecutionDto, "tasks">>

/** Ações do estado atual, na ordem da barra do desktop. `busy`: edição ou escolha em andamento. */
export function executionActions({ mode, state, active, eligible, tasks }: ExecutionInput, busy: boolean): ExecutionAction[] {
    if (!active) return [{ id: "reopen-epic", label: "Retomar desenvolvimento", variant: "default", blocked: null }]
    const automatic = mode === "automatic"
    const startBlock = busy ? EXECUTION_BUSY_REASON : null
    const actions: ExecutionAction[] = []
    const changed = tasks?.filter((task) => task.dispatch?.hold === "route_changed").length ?? 0
    const available = eligible.length + changed
    if (mode !== "manual" || changed)
        actions.push({
            id: "start-available",
            label: available ? `Iniciar disponíveis (${available})` : "Iniciar disponíveis",
            variant: automatic ? "outline" : "default",
            blocked: startBlock ?? (available ? null : NOTHING_ELIGIBLE_REASON),
        })
    if (automatic && state === "idle") actions.push({ id: "start-epic", label: "Iniciar épico", variant: "default", blocked: startBlock })
    if (state === "running") actions.push({ id: "pause-epic", label: "Pausar", variant: "outline", blocked: null })
    if (automatic && state === "paused") actions.push({ id: "resume-epic", label: "Retomar", variant: "default", blocked: startBlock })
    return actions
}

const PRIORITY: readonly ExecutionActionId[] = ["reopen-epic", "start-epic", "resume-epic", "start-available", "pause-epic"]

/**
 * No celular só uma ação fica à vista: a mais importante que puder ser usada agora. As demais vão para a folha, inclusive
 * as bloqueadas. Durante a edição ou a escolha a principal é a da barra do pé, e todas as da execução ficam na folha.
 */
export function splitExecutionActions(actions: readonly ExecutionAction[], busy: boolean): { primary: ExecutionAction | null; rest: ExecutionAction[] } {
    const free = busy ? [] : actions.filter((action) => action.blocked === null)
    const first = PRIORITY.find((id) => free.some((action) => action.id === id))
    const primary = free.find((action) => action.id === first) ?? null
    return { primary, rest: actions.filter((action) => action !== primary) }
}
