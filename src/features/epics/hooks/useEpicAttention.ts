"use client"

import { useMemo } from "react"
import { attentionItems, stepAttention, type AttentionItem } from "../execution/attention"
import type { EpicTaskExecutionDto } from "../execution/types"
import type { EpicGraphDto } from "../graph/types"
import { useEpicPromotions } from "./useEpicPromotions"

const NO_TASKS: EpicTaskExecutionDto[] = []

/** "Precisa de mim" do épico aberto, com o item atual pela seleção do grafo. */
export function useEpicAttention(graph: Pick<EpicGraphDto, "epic" | "nodes" | "divergences">, tasks: readonly EpicTaskExecutionDto[] | undefined, selected: string | null, enabled = true) {
    const { data } = useEpicPromotions(graph.epic.id, enabled)
    const promotions = data?.readOnly ? undefined : data?.repos
    const { nodes, divergences } = graph
    const items = useMemo(() => attentionItems({ nodes, tasks: tasks ?? NO_TASKS, divergences: divergences.length, promotions }), [nodes, tasks, divergences.length, promotions])
    const index = items.findIndex((item) => item.key === selected)
    const step = (direction: 1 | -1): AttentionItem | null => stepAttention(items, selected, direction)
    return { items, index, step }
}
