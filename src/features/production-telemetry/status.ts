import { hasLosses, type CoverageSummary, type LossSummary } from "@/features/epics/telemetry/merge"
import { SILENT_AFTER_MS } from "@/features/epics/telemetry/status"
import { MIN_COVERAGE } from "@/features/observability/constants"

/** Situação da coleta de produção de um projeto (OPE-294). */

export type ProductionStatus = "off" | "waiting" | "receiving" | "partial" | "silent" | "refused" | "unproven"

export const PRODUCTION_STATUS: Record<ProductionStatus, { label: string; hint: string }> = {
    off: { label: "Não configurada", hint: "Gere a credencial e coloque as variáveis no servidor da aplicação." },
    waiting: { label: "Aguardando dados", hint: "Coloque as variáveis no servidor da aplicação e publique uma versão que envie telemetria." },
    receiving: { label: "Recebendo", hint: "" },
    partial: { label: "Dados parciais", hint: "Parte da coleta das últimas 24 horas não chegou. As análises mostram o que faltou." },
    silent: { label: "Sem receber", hint: "Confira se a aplicação está no ar e se as variáveis continuam no servidor dela." },
    refused: { label: "Lotes recusados", hint: "Corrija o envio na aplicação. O motivo está abaixo." },
    unproven: { label: "Versão não comprovada", hint: "A aplicação envia dados de uma versão sem deploy comprovado. Durante um deploy isso se resolve em minutos. Se continuar, confira o workflow e o job em Editar projeto." },
}

export interface ProductionFacts {
    configured: boolean
    /** O projeto tem de onde tirar a prova do deploy. */
    provable: boolean
    lastReceivedAt: number | null
    lastRefusedAt: number | null
    unprovenAt: number | null
    losses: LossSummary
    coverage: CoverageSummary
}

export function productionStatus(facts: ProductionFacts, now: number): { status: ProductionStatus; hint: string } {
    const as = (status: ProductionStatus, hint = PRODUCTION_STATUS[status].hint) => ({ status, hint })
    if (!facts.configured) return as("off")
    const recent = (at: number | null) => at !== null && now - at <= SILENT_AFTER_MS
    if (recent(facts.unprovenAt)) return facts.provable ? as("unproven") : as("unproven", "O Opex não sabe quais versões foram publicadas. Escolha em Editar projeto o ambiente do Opex ou o workflow de deploy do GitHub Actions.")
    if (recent(facts.lastRefusedAt) && facts.lastRefusedAt! >= (facts.lastReceivedAt ?? 0)) return as("refused")
    if (facts.lastReceivedAt === null) return as("waiting")
    if (!recent(facts.lastReceivedAt)) return as("silent")
    if (hasLosses(facts.losses) || (facts.coverage.ratio !== null && facts.coverage.ratio < MIN_COVERAGE)) return as("partial")
    return as("receiving")
}
