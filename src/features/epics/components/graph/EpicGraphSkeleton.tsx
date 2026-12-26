"use client"

import { Skeleton } from "@/components/ui/skeleton"
import { useFillViewportHeight } from "@/hooks/useFillViewportHeight"
import { cn } from "@/lib/utils"
import { NODE_KINDS } from "../../graph/node-kinds"
import { ExecutionMobileSkeleton } from "../execution/EpicExecutionMobileBar"
import { EXECUTION_BAR_CLASS, EXECUTION_MOBILE_CLASS } from "../execution/execution-layout"
import { GRAPH_FRAME_CLASS, GRAPH_HEADER_CLASS, GRAPH_MIN_HEIGHT, GRAPH_MOBILE_COUNTERS_ROW_CLASS, GRAPH_MOBILE_HEADER_CLASS, GRAPH_MOBILE_STATE_ROW_CLASS, GRAPH_MOBILE_TITLE_ROW_CLASS, GRAPH_MOBILE_TOOLBAR_CLASS } from "./graph-layout-classes"

const LAYERS = [1, 3, 2]

/** Mesmo quadro da página pronta. O leiaute sai por CSS, para não trocar quando a página do servidor ganha vida. */
export function EpicGraphSkeleton() {
    const { ref, height } = useFillViewportHeight<HTMLDivElement>(GRAPH_MIN_HEIGHT)
    return (
        <div role="status" aria-label="Carregando o grafo" className="space-y-3">
            <div>
                <MobileHeader />
                <DesktopHeader />
            </div>
            <div ref={ref} style={{ height: height ?? "60dvh", minHeight: GRAPH_MIN_HEIGHT }}>
                <div className={cn(GRAPH_FRAME_CLASS, "h-full")}>
                    <MobileControls />
                    <DesktopControls />
                    <div className="flex flex-1 items-center gap-24 overflow-hidden p-6">
                        {LAYERS.map((count, layer) => (
                            <div key={layer} className="flex shrink-0 flex-col gap-8">
                                {Array.from({ length: count }, (_, index) => (
                                    <Skeleton key={index} style={{ width: NODE_KINDS[layer ? "delivery" : "epic"].width, height: NODE_KINDS[layer ? "delivery" : "epic"].height }} />
                                ))}
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    )
}

function MobileHeader() {
    return (
        <div className={cn(GRAPH_MOBILE_HEADER_CLASS, "md:hidden")} data-testid="epic-skeleton-mobile-header">
            <div className={GRAPH_MOBILE_TITLE_ROW_CLASS}>
                <Skeleton className="mr-2 h-5 w-5 shrink-0" />
                <Skeleton className="h-9 min-w-0 flex-1" />
                <Skeleton className="ml-2 h-5 w-5 shrink-0" />
            </div>
            <div className={GRAPH_MOBILE_STATE_ROW_CLASS}>
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-20" />
            </div>
            <div className={GRAPH_MOBILE_STATE_ROW_CLASS}>
                <Skeleton className="h-4 w-24 shrink-0" />
                <Skeleton className="h-1.5 min-w-0 flex-1" />
            </div>
            <div className={GRAPH_MOBILE_COUNTERS_ROW_CLASS}>
                <Skeleton className="h-3 w-48" />
            </div>
        </div>
    )
}

function DesktopHeader() {
    return (
        <div className={cn(GRAPH_HEADER_CLASS, "hidden md:block")}>
            <div className="flex items-center gap-2">
                <Skeleton className="h-8 w-20" />
                <Skeleton className="h-6 w-64 max-w-[60%]" />
            </div>
            <Skeleton className="h-2 w-full" />
        </div>
    )
}

function MobileControls() {
    return (
        <div className="shrink-0 md:hidden" data-testid="epic-skeleton-mobile-controls">
            <div className={EXECUTION_MOBILE_CLASS}>
                <ExecutionMobileSkeleton />
            </div>
            <div className={GRAPH_MOBILE_TOOLBAR_CLASS}>
                <Skeleton className="h-11 min-w-0 flex-1" />
                <Skeleton className="h-11 w-28 shrink-0" />
                <Skeleton className="h-11 w-11 shrink-0" />
            </div>
        </div>
    )
}

function DesktopControls() {
    return (
        <div className="hidden shrink-0 md:block">
            <div className={EXECUTION_BAR_CLASS}>
                <Skeleton className="h-4 w-40" />
                <Skeleton className="ml-auto h-8 w-32" />
                <Skeleton className="h-8 w-36" />
            </div>
            <div className="flex items-center gap-1 border-b bg-card px-2 py-1.5">
                <Skeleton className="mr-auto h-8 w-40" />
                <Skeleton className="h-8 w-48" />
                {Array.from({ length: 6 }, (_, index) => (
                    <Skeleton key={index} className="h-8 w-8" />
                ))}
            </div>
        </div>
    )
}
