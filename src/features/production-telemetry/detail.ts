import { compareSeries, missingPairs, mixedLimitsGaps, optionLabel, timeSpent } from "@/features/epics/telemetry/compare"
import type { Measurement } from "@/features/epics/telemetry/contract"
import { collapse, statsOfMeasurement, type BatchReceipt, type CatalogDimension, type CoverageSummary, type LossSummary, type TelemetryCatalog } from "@/features/epics/telemetry/merge"
import { describeLosses } from "@/features/epics/telemetry/status"
import { MIN_COVERAGE, MIN_SAMPLE_COMPARE } from "@/features/observability/constants"
import type { MeasureRowDto, NamedValue, ReleaseDetailDto } from "./types"

/** Resumo de uma versão (funções puras): o mesmo na tela, na etapa Dados e na página da análise. Nada soma versões nem etapas. */

export interface ReleaseReading {
    release: { id: string; label: string }
    period: { from: string; to: string }
    series: Measurement[]
    catalog: TelemetryCatalog
    batches: BatchReceipt[]
    losses: LossSummary
    coverage: CoverageSummary
    /** Lotes que cruzam uma ponta do período. */
    cut: number
    /** Lotes recebidos de quando os deploys não comprovam a versão no ar. */
    offAir: number
    /** Lotes certos de uma hora que não dá mais para refazer: as medições deles já venceram. */
    expired: number
    /** Horas que só dá para somar com as medições de cada lote. */
    rebuilt: number
}

export interface DetailLimits {
    operations: number
    time: number
    pairs: number
    missing: number
}
export const SCREEN_LIMITS: DetailLimits = { operations: 300, time: 60, pairs: 100, missing: 10 }

/** Dimensão que separa os lados: a primeira que a aplicação marcou como comparável. */
export const sideDimension = ({ dimensions }: TelemetryCatalog): CatalogDimension | null => dimensions.find(({ comparable }) => comparable) ?? null

export const operationLabel = ({ operations }: TelemetryCatalog, id: string) => operations.find((item) => item.id === id)?.label ?? id

export function namedValues({ dimensions }: TelemetryCatalog, values: Readonly<Record<string, string>>): NamedValue[] {
    return Object.entries(values)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([id, value]) => {
            const dimension = dimensions.find((item) => item.id === id)
            return { label: dimension?.label ?? id, value: dimension ? optionLabel(dimension, value) : value }
        })
}

function rowsOf({ series, catalog }: Pick<ReleaseReading, "series" | "catalog">): MeasureRowDto[] {
    const by = sideDimension(catalog)
    const order = new Map(catalog.operations.map(({ id }, index) => [id, index]))
    return collapse(series, (id) => id === by?.id)
        .map((item): MeasureRowDto => {
            const { count, value, p50, p95 } = statsOfMeasurement(item)
            const side = by ? item.dimensions[by.id] : undefined
            return {
                operation: item.operation,
                label: operationLabel(catalog, item.operation),
                parent: catalog.operations.find(({ id }) => id === item.operation)?.parent ?? null,
                metric: item.metric,
                kind: item.kind,
                unit: item.unit,
                side: by && side !== undefined ? optionLabel(by, side) : null,
                count,
                value,
                p50,
                p95,
                buckets: item.kind === "distribution" ? item.buckets.map((amount, index) => ({ limit: item.limits[index] ?? null, count: amount })) : [],
            }
        })
        .sort((a, b) => (order.get(a.operation) ?? 0) - (order.get(b.operation) ?? 0) || a.metric.localeCompare(b.metric) || (a.side ?? "").localeCompare(b.side ?? ""))
}

/** O que a coleta não cobriu, em frases. */
export function collectionGaps({ batches, coverage, losses, cut, offAir, expired }: Pick<ReleaseReading, "batches" | "coverage" | "losses" | "cut" | "offAir" | "expired">): string[] {
    const left = [
        ...(cut ? [`${cut} ${cut === 1 ? "lote ficou" : "lotes ficaram"} de fora por cruzar o começo ou o fim do período.`] : []),
        ...(offAir ? [`${offAir} ${offAir === 1 ? "lote ficou" : "lotes ficaram"} de fora: os deploys não comprovam esta versão no ar naquele momento.`] : []),
        ...(expired ? [`${expired} ${expired === 1 ? "lote ficou" : "lotes ficaram"} de fora: a hora precisava ser refeita, e as medições de cada lote só ficam guardadas por 7 dias.`] : []),
    ]
    if (batches.length === 0) return ["Nenhum lote desta versão no período.", ...left]
    const lost = describeLosses(losses)
    return [
        ...(coverage.ratio !== null && coverage.ratio < MIN_COVERAGE ? [`A coleta cobriu ${Math.floor(coverage.ratio * 100)}% do tempo em que a versão esteve no ar.`] : []),
        ...(lost ? [`Perdas na coleta: ${lost}.`] : []),
        ...(losses.sampling !== null && losses.sampling < 1 ? [`Parte do uso foi medida: a menor amostragem foi de ${Math.round(losses.sampling * 100)}%.`] : []),
        ...left,
    ]
}

/** Medições que sustentam uma operação sozinhas, sem somar métricas nem lados. */
export function hasBasis({ series, catalog }: Pick<ReleaseReading, "series" | "catalog">): boolean {
    const apart = new Set(catalog.dimensions.filter(({ comparable }) => comparable).map(({ id }) => id))
    return collapse(series, (id) => apart.has(id)).some((item) => item.kind === "distribution" && item.count >= MIN_SAMPLE_COMPARE)
}

export function detailOf(reading: ReleaseReading, limits: DetailLimits = SCREEN_LIMITS): ReleaseDetailDto {
    const { series, catalog } = reading
    const { items, gaps } = compareSeries(series, catalog.dimensions)
    const dimensionOf = (id: string) => catalog.dimensions.find((item) => item.id === id)!
    const by = sideDimension(catalog)
    const rows = rowsOf(reading)
    const cutRows = rows.length > limits.operations ? [`Só as primeiras ${limits.operations} de ${rows.length} medidas aparecem.`] : []
    const cutPairs = items.length > limits.pairs ? [`Só as ${limits.pairs} comparações com mais medições, de ${items.length}, aparecem.`] : []
    return {
        release: reading.release,
        period: reading.period,
        batches: reading.batches.length,
        coverage: reading.coverage,
        losses: reading.losses,
        operations: rows.slice(0, limits.operations),
        time: timeSpent(series, catalog.dimensions, limits.time).map(({ side, operation, ...item }) => ({ ...item, operation, label: operationLabel(catalog, operation), side: by && side !== null ? optionLabel(by, side) : null })),
        pairs: items.slice(0, limits.pairs).map(({ dimension, operation, metric, unit, limits, context, a, b }) => {
            const side = ({ value, sample, stats }: typeof a) => ({ value: optionLabel(dimensionOf(dimension.id), value), sample, average: stats.value, p50: stats.p50, p95: stats.p95 })
            return { operation, label: operationLabel(catalog, operation), metric, unit, limits, dimension: dimension.label, context: namedValues(catalog, context), sides: [side(a), side(b)] }
        }),
        missing: missingPairs(series, catalog.dimensions, limits.missing).map(({ dimension, operation, metric, unit, limits, context, sides }) => ({
            operation,
            label: operationLabel(catalog, operation),
            metric,
            unit,
            limits,
            dimension: dimension.label,
            context: namedValues(catalog, context),
            sides: sides.map(({ value, sample }) => ({ value: optionLabel(dimensionOf(dimension.id), value), sample })),
            need: MIN_SAMPLE_COMPARE,
        })),
        gaps: [...collectionGaps(reading), ...(reading.batches.length ? [...gaps, ...mixedLimitsGaps(series, (id) => operationLabel(catalog, id))] : []), ...cutRows, ...cutPairs],
        ready: hasBasis(reading),
    }
}
