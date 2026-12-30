import { EMPTY, formatCount, formatMs, formatRate } from "@/features/observability/format"
import type { MeasureRowDto, NamedValue } from "./types"

/** Textos da telemetria detalhada de produção. Módulo puro. */

type Unit = MeasureRowDto["unit"]

const decimal = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 1 })

export function formatMeasure(value: number | null, unit: Unit): string {
    if (value === null) return EMPTY
    if (unit === "ms") return formatMs(value)
    if (unit === "ratio") return formatRate(value)
    if (unit === "count") return decimal(value)
    return value >= 1_000_000 ? `${decimal(value / 1_000_000)} MB` : value >= 1_000 ? `${decimal(value / 1_000)} KB` : `${decimal(value)} bytes`
}

/** A faixa em que o percentil caiu, não o valor exato. */
export const formatBand = (value: MeasureRowDto["p50"], unit: Unit) => (value ? `${value.above ? "acima de" : "até"} ${formatMeasure(value.value, unit)}` : EMPTY)

export const formatSamples = (count: number) => (count === 1 ? "1 medição" : `${formatCount(count)} medições`)

/** "duration" é o nome do contrato para o tempo da etapa; as demais métricas aparecem como a aplicação as chama. */
export const metricLabel = (metric: string) => (metric === "duration" ? "tempo" : metric)

export const formatLimits = (limits: readonly number[], unit: Unit) => limits.map((limit) => formatMeasure(limit, unit)).join(", ")
export const formatContext = (context: readonly NamedValue[]) => context.map(({ label, value }) => `${label}: ${value}`).join(" · ")
