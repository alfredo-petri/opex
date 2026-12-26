"use client"

import Link from "next/link"
import { ArrowLeft, GitCompareArrows } from "lucide-react"
import { Button } from "@/components/ui/button"
import { taskPath } from "@/features/tasks/constants"
import { EPIC_GALLERY_PATH } from "../../constants"
import type { EpicGraphDto } from "../../graph/types"
import { EpicCounters } from "../EpicCounters"
import { EpicProgressBar } from "../EpicProgressBar"
import { EpicStateBadges } from "../EpicStateBadges"
import { EpicSyncBadge } from "../EpicSyncBadge"
import { EpicSwitcher } from "./EpicSwitcher"
import { GRAPH_HEADER_CLASS, GRAPH_MOBILE_COUNTERS_ROW_CLASS, GRAPH_MOBILE_HEADER_CLASS, GRAPH_MOBILE_STATE_ROW_CLASS, GRAPH_MOBILE_TITLE_ROW_CLASS } from "./graph-layout-classes"

interface EpicGraphHeaderProps {
    graph: EpicGraphDto
    readOnly: boolean
    /** Linhas compactas e alvos de toque de 44 px. */
    mobile: boolean
}

/** Volta à galeria, épico e progresso. */
export function EpicGraphHeader({ graph, readOnly, mobile }: EpicGraphHeaderProps) {
    const { epic, divergences } = graph
    const name = (
        <>
            <span className="font-mono text-sm text-primary">{epic.code}</span> {epic.title}
        </>
    )
    const title = readOnly ? name : (
        <Link href={taskPath(epic)} className="hover:underline">
            {name}
        </Link>
    )
    const states = readOnly ? <span className="text-xs text-muted-foreground">Dados de demonstração</span> : <EpicStateBadges epic={epic} />
    const sync = !readOnly && <EpicSyncBadge state={epic.sync} />
    return (
        <header className={mobile ? GRAPH_MOBILE_HEADER_CLASS : GRAPH_HEADER_CLASS}>
            {mobile ? (
                <>
                    <div className={GRAPH_MOBILE_TITLE_ROW_CLASS}>
                        <Button asChild variant="ghost" size="icon" className="-ml-3 h-11 w-11 shrink-0">
                            <Link href={EPIC_GALLERY_PATH} aria-label="Voltar aos épicos">
                                <ArrowLeft aria-hidden />
                            </Link>
                        </Button>
                        <h1 className="line-clamp-2 min-w-0 flex-1 break-words text-base font-semibold leading-tight">{title}</h1>
                        {!readOnly && <EpicSwitcher epicId={epic.id} className="-mr-3 h-11 w-11" />}
                    </div>
                    <div className={GRAPH_MOBILE_STATE_ROW_CLASS}>{states}</div>
                    <div className={GRAPH_MOBILE_STATE_ROW_CLASS}>
                        {sync}
                        <EpicProgressBar progress={epic.progress} color={epic.color} className="flex-1" />
                    </div>
                    <div className={GRAPH_MOBILE_COUNTERS_ROW_CLASS}>
                        <EpicCounters progress={epic.progress} className="min-w-0 flex-nowrap overflow-x-auto whitespace-nowrap [scrollbar-width:none] *:shrink-0" />
                    </div>
                </>
            ) : (
                <>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <Button asChild variant="ghost" size="sm" className="-ml-2 h-8 shrink-0">
                            <Link href={EPIC_GALLERY_PATH}>
                                <ArrowLeft aria-hidden /> Épicos
                            </Link>
                        </Button>
                        <h1 className="min-w-0 break-words text-lg font-semibold leading-tight">{title}</h1>
                        {!readOnly && <EpicSwitcher epicId={epic.id} />}
                        {states}
                        {sync}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <EpicProgressBar progress={epic.progress} color={epic.color} className="min-w-[180px] flex-1" />
                        <EpicCounters progress={epic.progress} />
                    </div>
                </>
            )}
            {divergences.length > 0 && (
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-warning">
                    <GitCompareArrows className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    {divergences.length === 1 ? "Uma diferença com o GitHub espera a sua decisão." : `${divergences.length} diferenças com o GitHub esperam a sua decisão.`}
                    <Link href={taskPath(epic)} className="font-medium text-primary hover:underline">
                        Resolver na página do épico
                    </Link>
                </p>
            )}
        </header>
    )
}
