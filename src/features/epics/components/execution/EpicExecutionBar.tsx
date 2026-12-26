"use client"

import { ListTodo, RotateCw, Settings2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import type { ExecutionAction, ExecutionActionId } from "../../execution/actions"
import { EPIC_EXECUTION_MODE_LABELS, EPIC_EXECUTION_STATE_LABELS } from "../../execution/constants"
import { configText, occupancyText, waitingReasons } from "../../execution/status"
import type { EpicExecutionDto } from "../../execution/types"
import type { GraphNodeDto } from "../../graph/types"
import { GraphTool } from "../graph/EpicGraphToolbar"
import { AttentionNav, type AttentionNavProps } from "./AttentionNav"
import { EXECUTION_ACTION_ICONS, EXECUTION_STATE_DOTS } from "./execution-icons"
import { EXECUTION_BAR_CLASS } from "./execution-layout"
import { WaitingReasons } from "./WaitingReasons"

export interface EpicExecutionBarProps {
    execution: EpicExecutionDto | undefined
    failed: boolean
    onRetry: () => void
    nodes: readonly GraphNodeDto[]
    attention: AttentionNavProps["attention"]
    actions: readonly ExecutionAction[]
    panelOpen: boolean
    onPanel: () => void
    onAttention: AttentionNavProps["onAttention"]
    onConfigure: () => void
    onAction: (action: ExecutionActionId) => void
}

/** Execução do épico no alto do quadro: modo, estado, limite, por que está esperando e o que dá para fazer. */
export function EpicExecutionBar({ execution, failed, onRetry, nodes, attention, actions, panelOpen, onPanel, onAttention, onConfigure, onAction }: EpicExecutionBarProps) {
    if (!execution)
        return (
            <div className={EXECUTION_BAR_CLASS}>
                {failed ? (
                    <p role="alert" className="flex items-center gap-2 text-xs text-warning">
                        Não foi possível ler a execução do épico.
                        <Button type="button" variant="outline" size="sm" className="h-8" onClick={onRetry}>
                            <RotateCw className="h-3.5 w-3.5" aria-hidden /> Tentar novamente
                        </Button>
                    </p>
                ) : (
                    <Skeleton role="status" aria-label="Carregando a execução" className="h-8 w-full" />
                )}
            </div>
        )
    const { mode, state, active } = execution
    const automatic = mode === "automatic"
    const reasons = waitingReasons({ execution, nodes, attention: attention.items.length })
    return (
        <div role="region" aria-label="Execução do épico" className={EXECUTION_BAR_CLASS}>
            <span className="flex items-center gap-1.5 text-xs font-medium" title={configText(execution)}>
                <span className={cn("h-2 w-2 shrink-0 rounded-full", active ? EXECUTION_STATE_DOTS[state] : "bg-muted-foreground")} aria-hidden />
                <span role="status">
                    {EPIC_EXECUTION_MODE_LABELS[mode]}
                    {active && automatic && ` · ${EPIC_EXECUTION_STATE_LABELS[state]}`}
                </span>
            </span>
            {active && <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{occupancyText(automatic ? execution : { ...execution, maxParallel: null })}</span>}
            {reasons.length ? <WaitingReasons reasons={reasons} /> : <span className="flex-1" />}
            <div className="flex flex-wrap items-center gap-1">
                <AttentionNav attention={attention} onAttention={onAttention} />
                <Button type="button" variant="ghost" size="sm" className={cn("h-8", panelOpen && "bg-primary/15 text-primary")} aria-pressed={panelOpen} onClick={onPanel}>
                    <ListTodo className="h-3.5 w-3.5" aria-hidden /> Próximas entregas
                </Button>
                <GraphTool label="Configurar a execução" onClick={onConfigure}>
                    <Settings2 className="h-4 w-4" aria-hidden />
                </GraphTool>
                {actions.map(({ id, label, variant, blocked }) => {
                    const Icon = EXECUTION_ACTION_ICONS[id]
                    return (
                        <Button key={id} type="button" size="sm" className="h-8" variant={variant} disabled={blocked !== null} title={blocked ?? undefined} onClick={() => onAction(id)}>
                            <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
                        </Button>
                    )
                })}
            </div>
        </div>
    )
}
