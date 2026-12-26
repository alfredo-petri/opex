"use client"

import { BellRing, ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import { ATTENTION_LABELS, type AttentionItem } from "../../execution/attention"
import { GraphTool } from "../graph/EpicGraphToolbar"

export interface AttentionNavProps {
    attention: { items: readonly AttentionItem[]; index: number; step: (direction: 1 | -1) => AttentionItem | null }
    onAttention: (item: AttentionItem) => void
    /** Linha inteira, com alvos de toque de 44 px. */
    mobile?: boolean
}

/** "Precisa de mim": quantas pendências há e a navegação entre elas. */
export function AttentionNav({ attention: { items, index, step }, onAttention, mobile = false }: AttentionNavProps) {
    if (!items.length) return null
    const current = items[index]
    const go = (direction: 1 | -1) => {
        const item = step(direction)
        if (item) onAttention(item)
    }
    const toolClass = mobile ? "h-11 w-11" : undefined
    return (
        <div role="group" aria-label="Precisa de mim" className={cn("flex items-center border-warning/40 bg-warning/10 text-warning", mobile ? "h-12 border-b px-1" : "rounded-md border")}>
            <GraphTool label="Item anterior que precisa de mim" className={toolClass} onClick={() => go(-1)}>
                <ChevronLeft className="h-4 w-4" aria-hidden />
            </GraphTool>
            <button type="button" className={cn("flex items-center gap-1.5 whitespace-nowrap px-1 text-xs font-medium", mobile ? "h-11 flex-1 justify-center" : "h-8")} title={current && `${ATTENTION_LABELS[current.kind]}: ${current.label}`} onClick={() => go(1)}>
                <BellRing className="h-3.5 w-3.5" aria-hidden /> Precisa de mim <span aria-live="polite">{index >= 0 ? `${index + 1}/${items.length}` : `(${items.length})`}</span>
            </button>
            <GraphTool label="Próximo item que precisa de mim" className={toolClass} onClick={() => go(1)}>
                <ChevronRight className="h-4 w-4" aria-hidden />
            </GraphTool>
        </div>
    )
}
