"use client"

import { useRef, useState } from "react"
import { MoreHorizontal, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { OptionTabs } from "@/components/ui/option-tabs"
import type { EpicGraphToolbarProps } from "../EpicGraphToolbar"
import { EpicNodeSearch } from "../EpicNodeSearch"
import { GRAPH_MOBILE_TOOLBAR_CLASS } from "../graph-layout-classes"
import { EdgeLegendSheet, EpicMoreSheet, type SheetExecution } from "./EpicMoreSheet"

export type MobileView = "graph" | "list"
const MOBILE_VIEWS = [
    { value: "graph" as const, label: "Grafo" },
    { value: "list" as const, label: "Lista" },
]

interface EpicMobileToolbarProps {
    /** Os mesmos controles da barra do desktop, que aqui ficam na folha. */
    tools: EpicGraphToolbarProps
    mobileView: MobileView
    onMobileView: (view: MobileView) => void
    /** `null` = sem execução nesta tela, ou ainda não lida. */
    execution: SheetExecution | null
}

/** Controles do épico no celular, numa linha só: buscar, Grafo | Lista e "Mais ações". */
export function EpicMobileToolbar({ tools, mobileView, onMobileView, execution }: EpicMobileToolbarProps) {
    const [sheet, setSheet] = useState<"more" | "legend" | null>(null)
    const moreRef = useRef<HTMLButtonElement>(null)
    // Escolher um item fecha a folha dele, mas não a que ele acabou de abrir.
    const closeIf = (name: "more" | "legend") => (open: boolean) => !open && setSheet((current) => (current === name ? null : current))
    return (
        <div role="toolbar" aria-label="Controles do épico" className={GRAPH_MOBILE_TOOLBAR_CLASS}>
            <EpicNodeSearch
                nodes={tools.nodes}
                onPick={tools.onPick}
                trigger={
                    <Button type="button" variant="outline" size="sm" className="h-11 min-w-0 flex-1 justify-start gap-2 bg-transparent px-2.5 font-normal text-muted-foreground" aria-label="Buscar no épico">
                        <Search aria-hidden /> <span className="truncate">Buscar</span>
                    </Button>
                }
            />
            <OptionTabs<MobileView> aria-label="Visualização do épico" size="xs" className="h-11 shrink-0" options={MOBILE_VIEWS} value={mobileView} onChange={onMobileView} />
            <Button ref={moreRef} type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0 bg-transparent" aria-label="Mais ações" aria-haspopup="dialog" onClick={() => setSheet("more")}>
                <MoreHorizontal aria-hidden />
            </Button>
            <EpicMoreSheet open={sheet === "more"} onOpenChange={closeIf("more")} returnFocus={moreRef} tools={tools} listing={mobileView === "list"} execution={execution} onLegend={() => setSheet("legend")} />
            <EdgeLegendSheet open={sheet === "legend"} onOpenChange={closeIf("legend")} returnFocus={moreRef} />
        </div>
    )
}
