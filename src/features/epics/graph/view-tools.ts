import type { EpicGraphView } from "./view-state"

/** Por que cada controle de visualização não pode ser usado agora (módulo PURO). `null` = pode. */

export interface ViewToolsInput {
    view: Pick<EpicGraphView, "collapseDone">
    /** Mesas em execução. */
    running: number
    /** Terminadas que podem ser recolhidas. */
    collapsible: number
    editing: boolean
    /** Em tela cheia; `null` = o navegador não oferece. */
    fullscreen: boolean | null
}

export interface ViewToolBlocks {
    running: string | null
    collapseDone: string | null
    collapseCycles: string | null
    maximize: string | null
}

const EDITING_REASON = "Termine a edição da estrutura"

export function viewToolBlocks({ view, running, collapsible, editing, fullscreen }: ViewToolsInput): ViewToolBlocks {
    const editBlock = editing ? EDITING_REASON : null
    return {
        running: running ? null : "Nenhuma mesa em execução",
        collapseDone: editBlock ?? (!view.collapseDone && collapsible < 2 ? "Há menos de duas entregas terminadas para recolher" : null),
        collapseCycles: editBlock,
        maximize: fullscreen === true ? "Saia da tela cheia para mudar o tamanho" : null,
    }
}
