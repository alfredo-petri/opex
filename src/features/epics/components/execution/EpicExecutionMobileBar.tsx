"use client"

import type { ReactNode } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import type { ExecutionAction, ExecutionActionId } from "../../execution/actions"
import { EPIC_EXECUTION_MODE_LABELS, EPIC_EXECUTION_STATE_LABELS } from "../../execution/constants"
import { configText, occupancyText, waitingReasons } from "../../execution/status"
import type { EpicExecutionDto } from "../../execution/types"
import { AttentionNav } from "./AttentionNav"
import type { EpicExecutionBarProps } from "./EpicExecutionBar"
import { EXECUTION_ACTION_ICONS, EXECUTION_STATE_DOTS } from "./execution-icons"
import { EXECUTION_MOBILE_ACTION_CLASS, EXECUTION_MOBILE_CLASS, EXECUTION_MOBILE_STATUS_CLASS } from "./execution-layout"
import { WaitingReasons } from "./WaitingReasons"

/** Linha que entra e sai com a altura, sem empurrar o conteúdo de uma vez. */
function Collapsible({ children }: { children: ReactNode }) {
    return (
        <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18 }} className="shrink-0 overflow-hidden">
            {children}
        </motion.div>
    )
}

/** "2 de 3" à vista; o leitor de tela recebe o texto completo. */
function Occupancy({ execution }: { execution: EpicExecutionDto }) {
    const { mode, running, maxParallel } = execution
    const limit = mode === "automatic" ? maxParallel : null
    return (
        <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
            {limit === null ? occupancyText({ running, maxParallel: null }) : <>{running} de {limit}<span className="sr-only"> em execução</span></>}
        </span>
    )
}

function PrimaryAction({ action, onAction }: { action: ExecutionAction; onAction: (id: ExecutionActionId) => void }) {
    const Icon = EXECUTION_ACTION_ICONS[action.id]
    return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="shrink-0">
            <Button type="button" size="sm" className="h-11" variant={action.id === "pause-epic" ? "outline" : "default"} onClick={() => onAction(action.id)}>
                <Icon className="h-4 w-4" aria-hidden /> {action.label}
            </Button>
        </motion.div>
    )
}

interface EpicExecutionMobileBarProps extends Pick<EpicExecutionBarProps, "execution" | "failed" | "onRetry" | "nodes" | "attention" | "onAttention" | "onAction"> {
    /** A única ação à vista; as demais ficam na folha "Mais ações". */
    primary: ExecutionAction | null
    /** Edição ou escolha em andamento: só a linha do estado, para sobrar espaço ao conteúdo. */
    compact: boolean
}

/** Execução do épico no celular: estado e ocupação, o motivo da espera e uma ação. */
export function EpicExecutionMobileBar({ execution, failed, onRetry, nodes, attention, onAttention, onAction, primary, compact }: EpicExecutionMobileBarProps) {
    const reasons = execution ? waitingReasons({ execution, nodes, attention: attention.items.length }) : []
    return (
        <>
            {execution ? (
                <div role="region" aria-label="Execução do épico" className={EXECUTION_MOBILE_CLASS}>
                    <div className={EXECUTION_MOBILE_STATUS_CLASS}>
                        <span className={cn("h-2 w-2 shrink-0 rounded-full", execution.active ? EXECUTION_STATE_DOTS[execution.state] : "bg-muted-foreground")} aria-hidden />
                        <span role="status" className="min-w-0 truncate font-medium">
                            {EPIC_EXECUTION_MODE_LABELS[execution.mode]}
                            {execution.active && execution.mode === "automatic" && ` · ${EPIC_EXECUTION_STATE_LABELS[execution.state]}`}
                        </span>
                        {execution.active && <Occupancy execution={execution} />}
                    </div>
                    <AnimatePresence initial={false}>
                        {!compact && (
                            <Collapsible key="action">
                                <div className={EXECUTION_MOBILE_ACTION_CLASS}>
                                    <div className="@container min-w-11 flex-1">{reasons.length ? <WaitingReasons reasons={reasons} mobile /> : <p className="hidden text-xs text-muted-foreground @[7rem]:line-clamp-2">{configText(execution)}</p>}</div>
                                    <AnimatePresence mode="wait" initial={false}>
                                        {primary && <PrimaryAction key={primary.id} action={primary} onAction={onAction} />}
                                    </AnimatePresence>
                                </div>
                            </Collapsible>
                        )}
                    </AnimatePresence>
                </div>
            ) : (
                <div className={EXECUTION_MOBILE_CLASS}>
                    {failed ? (
                        <div role="alert" className="flex h-[66px] items-center gap-2 text-xs text-warning">
                            <p className="min-w-0 flex-1">Não foi possível ler a execução do épico.</p>
                            <Button type="button" variant="outline" size="sm" className="h-11 shrink-0" onClick={onRetry}>
                                <RotateCw className="h-4 w-4" aria-hidden /> Tentar novamente
                            </Button>
                        </div>
                    ) : (
                        <ExecutionMobileSkeleton role="status" aria-label="Carregando a execução" />
                    )}
                </div>
            )}
            <AnimatePresence initial={false}>
                {attention.items.length > 0 && (
                    <Collapsible key="attention">
                        <AttentionNav attention={attention} onAttention={onAttention} mobile />
                    </Collapsible>
                )}
            </AnimatePresence>
        </>
    )
}

/** As duas linhas da faixa enquanto a execução não chega, também no esqueleto da página. */
export function ExecutionMobileSkeleton(props: { role?: "status"; "aria-label"?: string }) {
    return (
        <div {...props}>
            <div className={EXECUTION_MOBILE_STATUS_CLASS}>
                <Skeleton className="h-3 w-36" />
                <Skeleton className="ml-auto h-3 w-10" />
            </div>
            <div className={EXECUTION_MOBILE_ACTION_CLASS}>
                <Skeleton className="h-3 min-w-0 flex-1" />
                <Skeleton className="h-11 w-36 shrink-0" />
            </div>
        </div>
    )
}
