"use client"

import type { ReactNode } from "react"
import { Activity, CheckCheck, ListChecks, Expand, Focus, GitBranch, Info, Map as MapIcon, Maximize2, Minimize2, Pencil, Play, RefreshCcw, Route, Search, Shrink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { OptionTabs } from "@/components/ui/option-tabs"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import type { GraphNodeDto } from "../../graph/types"
import type { EpicGraphView } from "../../graph/view-state"
import { viewToolBlocks } from "../../graph/view-tools"
import { EdgeLegend } from "./EdgeLegend"
import { EpicNodeSearch } from "./EpicNodeSearch"

interface ToolProps {
    label: string
    onClick?: () => void
    pressed?: boolean
    disabled?: boolean
    className?: string
    children: ReactNode
}

export function GraphTool({ label, onClick, pressed, disabled, className, children }: ToolProps) {
    return (
        <Button type="button" variant="ghost" size="icon" className={cn("h-8 w-8 shrink-0", pressed && "bg-primary/15 text-primary", className)} aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
            {children}
        </Button>
    )
}

function Legend() {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Legenda das ligações" title="Legenda das ligações">
                    <Info className="h-4 w-4" aria-hidden />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-3">
                <EdgeLegend className="text-xs" />
            </PopoverContent>
        </Popover>
    )
}

export interface EpicGraphToolbarProps {
    nodes: readonly GraphNodeDto[]
    view: EpicGraphView
    onView: (change: Partial<EpicGraphView>) => void
    running: number
    /** Terminadas que podem ser recolhidas. */
    collapsible: number
    /** Ciclos de evolução encerrados; ausente = nada a recolher nesta organização. */
    cycles?: { count: number; collapsed: boolean; onToggle: () => void }
    maximized: boolean
    /** `null` = o navegador não oferece tela cheia (ex.: iPhone). */
    fullscreen: boolean | null
    editing: boolean
    /** Motivo de não editar; `null` = pode; `false` = sem edição nesta tela. */
    editBlock: string | null | false
    onPick: (node: GraphNodeDto) => void
    onFit: () => void
    onRunning: () => void
    onMaximize: () => void
    onFullscreen: () => void
    onEdit: () => void
    /** Abre a nova análise; ausente = sem análise nesta tela. */
    onAnalyze?: () => void
    /** Propostas à espera de decisão. */
    proposals: number
    onPickProposals: () => void
}

export const ARRANGEMENTS = [
    { value: "dependencies" as const, label: "Dependências" },
    { value: "waves" as const, label: "Ondas" },
]

export const MODES = [
    { value: "development" as const, label: "Desenvolvimento" },
    { value: "health" as const, label: "Saúde" },
]

/** Controles do canvas no desktop. Quebra em linhas quando o quadro é estreito; no celular vale a `EpicMobileToolbar`. */
export function EpicGraphToolbar({ nodes, view, onView, running, collapsible, cycles, maximized, fullscreen, editing, editBlock, onPick, onFit, onRunning, onMaximize, onFullscreen, onEdit, onAnalyze, proposals, onPickProposals }: EpicGraphToolbarProps) {
    const blocks = viewToolBlocks({ view, running, collapsible, editing, fullscreen })
    return (
        <div role="toolbar" aria-label="Controles do grafo" className="flex flex-wrap items-center gap-1 border-b bg-card px-2 py-1.5">
            <EpicNodeSearch
                nodes={nodes}
                onPick={onPick}
                trigger={
                    <Button type="button" variant="outline" size="sm" className="mr-auto h-8 min-w-0 gap-2 bg-transparent font-normal text-muted-foreground">
                        <Search className="h-3.5 w-3.5" aria-hidden /> Buscar no épico
                    </Button>
                }
            />
            {onAnalyze && <OptionTabs aria-label="O que os cartões mostram" size="xs" className="w-60" options={MODES} value={view.mode} onChange={(mode) => onView({ mode })} />}
            <OptionTabs aria-label="Organização do grafo" size="xs" className="w-48" options={ARRANGEMENTS} value={view.arrangement} onChange={(arrangement) => onView({ arrangement })} />
            <GraphTool label={view.criticalPath ? "Tirar o destaque do caminho crítico" : "Destacar o caminho crítico"} pressed={view.criticalPath} onClick={() => onView({ criticalPath: !view.criticalPath })}>
                <Route className="h-4 w-4" aria-hidden />
            </GraphTool>
            <GraphTool label={view.focusMode === "chain" ? "Destacar só as ligações diretas" : "Destacar a cadeia inteira"} pressed={view.focusMode === "chain"} onClick={() => onView({ focusMode: view.focusMode === "chain" ? "direct" : "chain" })}>
                <GitBranch className="h-4 w-4" aria-hidden />
            </GraphTool>
            <GraphTool label={blocks.running ?? `Focar em execução (${running})`} disabled={blocks.running !== null} onClick={onRunning}>
                <Play className="h-4 w-4" aria-hidden />
            </GraphTool>
            <GraphTool label={view.collapseDone ? "Mostrar terminadas" : "Recolher terminadas"} pressed={view.collapseDone} disabled={blocks.collapseDone !== null} onClick={() => onView({ collapseDone: !view.collapseDone })}>
                <CheckCheck className="h-4 w-4" aria-hidden />
            </GraphTool>
            {cycles && cycles.count > 0 && (
                <GraphTool label={cycles.collapsed ? "Mostrar ciclos encerrados" : "Recolher ciclos encerrados"} pressed={cycles.collapsed} disabled={blocks.collapseCycles !== null} onClick={cycles.onToggle}>
                    <RefreshCcw className="h-4 w-4" aria-hidden />
                </GraphTool>
            )}
            <GraphTool label={view.minimap ? "Ocultar minimapa" : "Mostrar minimapa"} pressed={view.minimap} onClick={() => onView({ minimap: !view.minimap })} className="hidden md:inline-flex">
                <MapIcon className="h-4 w-4" aria-hidden />
            </GraphTool>
            <GraphTool label="Ajustar à visão" onClick={onFit}>
                <Focus className="h-4 w-4" aria-hidden />
            </GraphTool>
            <Legend />
            <GraphTool label={maximized ? "Restaurar tamanho" : "Maximizar"} pressed={maximized} disabled={blocks.maximize !== null} onClick={onMaximize}>
                {maximized ? <Minimize2 className="h-4 w-4" aria-hidden /> : <Maximize2 className="h-4 w-4" aria-hidden />}
            </GraphTool>
            {fullscreen !== null && (
                <GraphTool label={fullscreen ? "Sair da tela cheia" : "Tela cheia"} pressed={fullscreen} onClick={onFullscreen}>
                    {fullscreen ? <Shrink className="h-4 w-4" aria-hidden /> : <Expand className="h-4 w-4" aria-hidden />}
                </GraphTool>
            )}
            {onAnalyze && !editing && proposals > 0 && (
                <Button type="button" variant="outline" size="sm" className="h-8" title="Escolher propostas para aprovar juntas" onClick={onPickProposals}>
                    <ListChecks className="h-3.5 w-3.5" aria-hidden /> Propostas ({proposals})
                </Button>
            )}
            {onAnalyze && !editing && (
                <Button type="button" variant="outline" size="sm" className="h-8" onClick={onAnalyze}>
                    <Activity className="h-3.5 w-3.5" aria-hidden /> Analisar
                </Button>
            )}
            {editBlock !== false && !editing && (
                <Button type="button" variant="outline" size="sm" className="h-8" disabled={editBlock !== null} title={editBlock ?? undefined} onClick={onEdit}>
                    <Pencil className="h-3.5 w-3.5" aria-hidden /> Editar estrutura
                </Button>
            )}
        </div>
    )
}
