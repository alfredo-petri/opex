import type { EpicStatus } from "@/lib/db/models/Epic"

/** Estado de desenvolvimento do épico (OPE-279): calculado na leitura e independente do acompanhamento. */

export const DEVELOPMENT_STATES = ["planned", "developing", "developed", "delivered", "evolving", "archived"] as const
export type DevelopmentState = (typeof DEVELOPMENT_STATES)[number]
export const DEVELOPMENT_STATE_LABELS: Record<DevelopmentState, string> = { planned: "Planejado", developing: "Em desenvolvimento", developed: "Desenvolvido", delivered: "Entregue", evolving: "Em evolução", archived: "Arquivado" }

export interface DevelopmentFacts {
    status: EpicStatus
    /** Ciclo de desenvolvimento atual: passa de 1 ao retomar o épico. */
    cycle: number
    children: readonly DevelopmentChild[]
}

export interface DevelopmentChild {
    /** Merge comprovado no destino final. */
    delivered: boolean
    /** Merge comprovado na branch do épico; `null` = o repositório herda da central. */
    integrated?: boolean | null
    /** Mesa aberta. */
    active?: boolean
    started: boolean
    /** Nasceu de uma proposta do Agente Prognóstico. */
    fromAnalysis: boolean
}

/**
 * Pronto na branch do épico e fora do destino final (OPE-291). Só existe com branch de integração: o épico que herda da
 * central, inclusive o concluído sem prova, continua no estado de antes.
 */
function isDeveloped(status: EpicStatus, children: DevelopmentFacts["children"]): boolean {
    const outside = children.filter(({ delivered, integrated }) => !delivered && typeof integrated === "boolean")
    if (!outside.length) return false
    return status === "concluded" || children.every(({ delivered, integrated, active }) => !active && (delivered || integrated))
}

export function developmentState({ status, cycle, children }: DevelopmentFacts): DevelopmentState {
    if (status === "archived") return "archived"
    if (isDeveloped(status, children)) return "developed"
    if (status === "concluded" || (children.length > 0 && children.every(({ delivered }) => delivered))) return "delivered"
    if (cycle > 1 || children.some(({ fromAnalysis }) => fromAnalysis)) return "evolving"
    return children.some(({ delivered, started }) => delivered || started) ? "developing" : "planned"
}
