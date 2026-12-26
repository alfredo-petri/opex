"use client"

import { useId, type RefObject } from "react"
import { Activity, CheckCheck, Code2, Expand, GitBranch, HeartPulse, Info, ListChecks, ListTodo, Maximize2, Minimize2, Network, Pencil, Play, RefreshCcw, Route, Settings2, Shrink, Waves } from "lucide-react"
import { ActionSheet, ActionSheetItem, ActionSheetSection, ActionSheetSwitch } from "@/components/ui/action-sheet"
import { OptionTabs } from "@/components/ui/option-tabs"
import type { ExecutionAction, ExecutionActionId } from "../../../execution/actions"
import { viewToolBlocks } from "../../../graph/view-tools"
import { EXECUTION_ACTION_ICONS } from "../../execution/execution-icons"
import { EdgeLegend } from "../EdgeLegend"
import { ARRANGEMENTS, MODES, type EpicGraphToolbarProps } from "../EpicGraphToolbar"

export interface SheetExecution {
    /** Resumo da configuração (modo, limite e fluxo). */
    config: string
    /** As ações que não estão à vista na faixa. */
    actions: readonly ExecutionAction[]
    onAction: (action: ExecutionActionId) => void
    onPanel: () => void
    onConfigure: () => void
}

interface SheetProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Botão que abriu a folha: recebe o foco de volta. */
    returnFocus: RefObject<HTMLElement | null>
}

interface EpicMoreSheetProps extends SheetProps {
    tools: EpicGraphToolbarProps
    /** Na Lista, o que só vale para o grafo não aparece. */
    listing: boolean
    execution: SheetExecution | null
    onLegend: () => void
}

const MODE_ICONS = { development: Code2, health: HeartPulse } as const
const ARRANGEMENT_ICONS = { dependencies: Network, waves: Waves } as const
const MODE_OPTIONS = MODES.map((option) => ({ ...option, icon: MODE_ICONS[option.value] }))
const ARRANGEMENT_OPTIONS = ARRANGEMENTS.map((option) => ({ ...option, icon: ARRANGEMENT_ICONS[option.value] }))

/** "Mais ações" do épico no celular. Chaves e seletores deixam a folha aberta, para ajustar vários de uma vez; as ações a fecham. */
export function EpicMoreSheet({ open, onOpenChange, returnFocus, tools, listing, execution, onLegend }: EpicMoreSheetProps) {
    return (
        <ActionSheet open={open} onOpenChange={onOpenChange} returnFocus={returnFocus} title="Mais ações" testId="epic-more-sheet">
            {execution && (
                <ActionSheetSection title="Execução">
                    <ActionSheetItem icon={ListTodo} label="Próximas entregas" hint="Ordem recomendada, caminho crítico e ondas" onSelect={execution.onPanel} />
                    {execution.actions.map(({ id, label, blocked }) => (
                        <ActionSheetItem key={id} icon={EXECUTION_ACTION_ICONS[id]} label={label} disabledReason={blocked} onSelect={() => execution.onAction(id)} />
                    ))}
                    <ActionSheetItem icon={Settings2} label="Configurar a execução" hint={execution.config} onSelect={execution.onConfigure} />
                </ActionSheetSection>
            )}
            <ViewSection tools={tools} />
            {!listing && <GraphSection tools={tools} onLegend={onLegend} />}
            <EpicSection tools={tools} />
        </ActionSheet>
    )
}

function ViewSection({ tools }: { tools: EpicGraphToolbarProps }) {
    const { view, onView, cycles, maximized, fullscreen, onMaximize, onFullscreen, onAnalyze } = tools
    const id = useId()
    const blocks = viewToolBlocks(tools)
    return (
        <ActionSheetSection title="Visualização">
            {onAnalyze && <OptionTabs aria-label="O que os cartões mostram" size="touch" options={MODE_OPTIONS} value={view.mode} onChange={(mode) => onView({ mode })} />}
            <OptionTabs aria-label="Organização do grafo" size="touch" options={ARRANGEMENT_OPTIONS} value={view.arrangement} onChange={(arrangement) => onView({ arrangement })} />
            <ActionSheetSwitch id={`${id}-critical`} icon={Route} label="Caminho crítico" hint="Destaca a sequência que define o fim do épico" checked={view.criticalPath} onCheckedChange={(criticalPath) => onView({ criticalPath })} />
            <ActionSheetSwitch id={`${id}-done`} icon={CheckCheck} label="Recolher terminadas" hint="Junta as entregas já terminadas" checked={view.collapseDone} disabledReason={blocks.collapseDone} onCheckedChange={(collapseDone) => onView({ collapseDone })} />
            {cycles && cycles.count > 0 && <ActionSheetSwitch id={`${id}-cycles`} icon={RefreshCcw} label="Recolher ciclos encerrados" hint="Mostra cada ciclo encerrado num só cartão" checked={cycles.collapsed} disabledReason={blocks.collapseCycles} onCheckedChange={cycles.onToggle} />}
            <ActionSheetItem icon={maximized ? Minimize2 : Maximize2} label={maximized ? "Restaurar tamanho" : "Maximizar"} disabledReason={blocks.maximize} onSelect={onMaximize} />
            {fullscreen !== null && <ActionSheetItem icon={fullscreen ? Shrink : Expand} label={fullscreen ? "Sair da tela cheia" : "Tela cheia"} onSelect={onFullscreen} />}
        </ActionSheetSection>
    )
}

function GraphSection({ tools, onLegend }: { tools: EpicGraphToolbarProps; onLegend: () => void }) {
    const { view, onView, running, onRunning } = tools
    const id = useId()
    return (
        <ActionSheetSection title="Grafo">
            <ActionSheetSwitch id={`${id}-chain`} icon={GitBranch} label="Destacar a cadeia inteira" hint="Ao tocar num cartão, destaca tudo o que vem antes e depois dele" checked={view.focusMode === "chain"} onCheckedChange={(chain) => onView({ focusMode: chain ? "chain" : "direct" })} />
            <ActionSheetItem icon={Play} label={running ? `Focar em execução (${running})` : "Focar em execução"} disabledReason={viewToolBlocks(tools).running} onSelect={onRunning} />
            <ActionSheetItem icon={Info} label="Legenda das ligações" onSelect={onLegend} />
        </ActionSheetSection>
    )
}

function EpicSection({ tools }: { tools: EpicGraphToolbarProps }) {
    const { editing, editBlock, onAnalyze, proposals, onPickProposals, onEdit } = tools
    if (editing || (!onAnalyze && editBlock === false)) return null
    return (
        <ActionSheetSection title="Épico">
            {onAnalyze && <ActionSheetItem icon={Activity} label="Analisar" hint="Abre uma nova análise do épico" onSelect={onAnalyze} />}
            {onAnalyze && proposals > 0 && <ActionSheetItem icon={ListChecks} label={`Propostas (${proposals})`} hint="Escolher propostas para aprovar juntas" onSelect={onPickProposals} />}
            {editBlock !== false && <ActionSheetItem icon={Pencil} label="Editar estrutura" disabledReason={editBlock} onSelect={onEdit} />}
        </ActionSheetSection>
    )
}

export function EdgeLegendSheet({ open, onOpenChange, returnFocus }: SheetProps) {
    return (
        <ActionSheet open={open} onOpenChange={onOpenChange} returnFocus={returnFocus} title="Legenda das ligações">
            <EdgeLegend className="text-sm" />
        </ActionSheet>
    )
}
