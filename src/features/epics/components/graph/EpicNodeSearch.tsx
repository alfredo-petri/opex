"use client"

import type { ReactElement } from "react"
import { SearchPicker } from "@/components/ui/search-picker"
import { nodeStateOf } from "../../graph/delivery-state"
import type { GraphNodeDto } from "../../graph/types"
import { StateLabel } from "./NodeShell"

const SEARCH_KEYS = ["label", "title"]

/** Busca de uma tarefa do épico; o botão que a abre muda entre o desktop e o celular. */
export function EpicNodeSearch({ nodes, trigger, onPick }: { nodes: readonly GraphNodeDto[]; trigger: ReactElement; onPick: (node: GraphNodeDto) => void }) {
    return (
        <SearchPicker
            trigger={trigger}
            items={nodes}
            getKey={(node) => node.key}
            searchKeys={SEARCH_KEYS}
            renderItem={(node) => (
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-semibold text-primary">{node.label}</span>
                        {node.kind !== "epic" && <StateLabel state={nodeStateOf(node)} className="text-[11px]" />}
                    </span>
                    <span className="truncate text-xs">{node.title}</span>
                </span>
            )}
            onPick={onPick}
            placeholder="Código ou título"
            searchLabel="Buscar tarefa no épico"
            listLabel="Tarefas do épico"
            emptyText="Nenhuma tarefa"
            emptySearchText="Nenhuma tarefa encontrada"
            contentClassName="w-[min(20rem,calc(100vw-2rem))]"
        />
    )
}
