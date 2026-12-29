import { MIN_COVERAGE } from "@/features/observability/constants"
import { hasLosses, type CoverageSummary, type LossSummary } from "./merge"

/** Situação da coleta de um ambiente de teste (OPE-293). */

export type TelemetryStatus = "off" | "waiting" | "receiving" | "partial" | "silent" | "refused"

export const TELEMETRY_STATUS: Record<TelemetryStatus, { label: string; hint: string }> = {
    off: { label: "Coleta desligada", hint: 'Atualize o ambiente com "Receber telemetria desta versão" ligado.' },
    waiting: { label: "Aguardando dados", hint: "Abra o ambiente e use o produto. O primeiro envio chega em até 5 minutos." },
    receiving: { label: "Recebendo", hint: "" },
    partial: { label: "Dados parciais", hint: "Parte da coleta não chegou. A análise mostra o que faltou." },
    silent: { label: "Sem receber", hint: "Confira se o ambiente responde." },
    refused: { label: "Lotes recusados", hint: "Corrija o envio na aplicação e atualize o ambiente." },
}

/** Dois envios perdidos (o emissor envia ao menos a cada 5 minutos), com folga. */
export const SILENT_AFTER_MS = 11 * 60_000

export interface TelemetryFacts {
    revoked: boolean
    ended: boolean
    expired: boolean
    /** O ambiente está no ar com esta publicação. */
    live: boolean
    /** Quando a versão entrou no ar. */
    activatedAt: number | null
    lastReceivedAt: number | null
    lastRefusedAt: number | null
    losses: LossSummary
    coverage: CoverageSummary
}

export function telemetryStatus(facts: TelemetryFacts | null, now: number): { status: TelemetryStatus; hint: string } {
    const as = (status: TelemetryStatus, hint = TELEMETRY_STATUS[status].hint) => ({ status, hint })
    if (!facts || facts.revoked) return as("off")
    if (facts.expired) return as("silent", "A credencial venceu. Atualize o ambiente para gerar outra.")
    if (facts.ended || !facts.live) return as("silent", "Esta versão não está no ar.")
    if (facts.lastRefusedAt !== null && facts.lastRefusedAt >= (facts.lastReceivedAt ?? 0)) return as("refused")
    if (facts.lastReceivedAt === null) {
        const waiting = facts.activatedAt === null || now - facts.activatedAt <= SILENT_AFTER_MS
        return waiting ? as("waiting") : as("silent", "A versão está no ar e ainda não enviou nada. Confira se o ambiente responde e se a aplicação envia telemetria.")
    }
    if (now - facts.lastReceivedAt > SILENT_AFTER_MS) return as("silent")
    if (hasLosses(facts.losses) || (facts.coverage.ratio !== null && facts.coverage.ratio < MIN_COVERAGE)) return as("partial")
    return as("receiving")
}

const plural = (value: number, one: string, many: string) => `${new Intl.NumberFormat("pt-BR").format(value)} ${value === 1 ? one : many}`

/** O que se perdeu e onde; `null` sem perdas. */
export function describeLosses({ discarded, missingBatches, unplacedBatches }: Pick<LossSummary, "discarded" | "missingBatches" | "unplacedBatches">): string | null {
    const parts = [
        missingBatches && plural(missingBatches, "lote não chegou", "lotes não chegaram"),
        unplacedBatches && `${plural(unplacedBatches, "lote não chegou", "lotes não chegaram")} em torno do começo do período`,
        discarded.transport && `${plural(discarded.transport, "medição perdida", "medições perdidas")} no envio`,
        discarded.invalid && plural(discarded.invalid, "medição inválida", "medições inválidas"),
        discarded.limit && `${plural(discarded.limit, "medição", "medições")} acima do limite`,
        discarded.expired && plural(discarded.expired, "medição vencida", "medições vencidas"),
    ].filter(Boolean)
    return parts.length ? parts.join(", ") : null
}
