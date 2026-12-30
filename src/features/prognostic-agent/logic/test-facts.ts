import { MIN_COVERAGE, MIN_SAMPLE_COMPARE } from "@/features/observability/constants"
import type { CoverageDto } from "@/features/observability/types"
import { formatMoment } from "@/features/observability/format"
import { compareSeries, mixedLimits, mixedLimitsGaps, optionLabel, type ComparisonSide } from "@/features/epics/telemetry/compare"
import { seriesKey, type Measurement } from "@/features/epics/telemetry/contract"
import { collapse, discardedCount, statsOfMeasurement, type CoverageSummary, type MeasureStats, type TelemetryCatalog } from "@/features/epics/telemetry/merge"
import type { TestReading } from "@/features/epics/telemetry/server/read"
import type { TestReadInput } from "../schemas"
import type { EvidenceCheckDto, EvidenceGapDto, FactDraft, FactMetric, FactUnit, TestDataDto, TestOperationDto, TestOriginDto } from "../types"

/**
 * Fatos de uma publicação de teste (OPE-293) ou de uma versão em produção (OPE-294, ver `detail-facts.ts`). As medições ficam no épico: a versão reúne várias entregas e nenhuma é dona da
 * operação. Operações nunca se somam entre si, porque uma pode conter a outra.
 */

/** De onde vêm as medições. Uma leitura é sempre de uma publicação ou de uma versão só. */
export type FactOrigin = Pick<TestOriginDto, "publicationId" | "projectId" | "activatedAt"> | { projectId: string; release: { id: string; label: string } }

/** Produção não é experimento: quem usou cada lado, quando e em que aparelho não foi controlado. */
export const OBSERVATIONAL = "Comparação observacional: mostra a diferença entre os lados, não o que a causou."

export interface TestFactContext {
    origin: FactOrigin
    /** Período congelado na análise. */
    window: { from: string; to: string }
}

const UNITS: Record<Measurement["unit"], FactUnit> = { ms: "ms", bytes: "bytes", count: "unidades", ratio: "fração" }
const earlier = (a: string, b: string) => (Date.parse(a) < Date.parse(b) ? a : b)
const percent = (value: number) => `${Math.floor(value * 100)}%`

/** O que foi de fato lido, sem passar do fim pedido. */
const measuredWindow = ({ period }: TestReading, { window }: TestFactContext) => ({ from: period.from, to: earlier(period.to, window.to) })

export function coverageDto({ ratio }: CoverageSummary): CoverageDto {
    if (ratio === null) return { state: "unknown", ratio: null }
    return { state: ratio >= MIN_COVERAGE ? "ok" : "partial", ratio }
}

/** A maior amostra da operação: as métricas dela medem as mesmas execuções. */
const countOf = (series: readonly Measurement[], operation: string) => collapse(series).reduce((max, item) => (item.operation === operation && item.kind === "distribution" ? Math.max(max, item.count) : max), 0)

function unplacedGap({ unplacedBatches: lost, unplacedWithin: within }: TestReading["losses"]): string {
    if (lost === 1) return `1 lote não chegou em torno do começo do período: não dá para dizer se era dele.${within > 0 ? " Se a coleta não parou, era." : ""}`
    return `${lost} lotes não chegaram em torno do começo do período: não dá para dizer quantos eram dele.${within > 0 ? ` Se a coleta não parou, pelo menos ${within} ${within === 1 ? "era" : "eram"}.` : ""}`
}

function lossGaps({ coverage, losses, cut }: TestReading): string[] {
    const gaps: string[] = []
    if (cut > 0) gaps.push(cut === 1 ? "1 lote cruza o começo ou o fim do período e ficou de fora." : `${cut} lotes cruzam o começo ou o fim do período e ficaram de fora.`)
    if (coverage.ratio !== null && coverage.ratio < MIN_COVERAGE) gaps.push(`A coleta cobriu ${percent(coverage.ratio)} do período: a falta de medição pode ser falta de coleta.`)
    for (const { from, to } of coverage.holes.slice(0, 5)) gaps.push(`Sem coleta de ${formatMoment(from)} a ${formatMoment(to)}.`)
    if (coverage.holes.length > 5) gaps.push(`Há mais ${coverage.holes.length - 5} trechos sem coleta.`)
    if (losses.missingBatches > 0) gaps.push(`${losses.missingBatches} ${losses.missingBatches === 1 ? "lote não chegou" : "lotes não chegaram"}.`)
    if (losses.unplacedBatches > 0) gaps.push(unplacedGap(losses))
    const discarded = discardedCount(losses)
    if (discarded > 0) gaps.push(`A aplicação descartou ${discarded} ${discarded === 1 ? "medição" : "medições"} antes do envio.`)
    if (losses.sampling !== null && losses.sampling < 1) gaps.push(`A aplicação mediu só ${percent(losses.sampling)} das execuções.`)
    return gaps
}

export function testDataOf(reading: TestReading, context: TestFactContext): TestDataDto {
    const operations = reading.catalog.operations.map(({ id, label, parent }): TestOperationDto => {
        const own = reading.series.filter(({ operation }) => operation === id)
        const count = countOf(own, id)
        const gap =
            own.length === 0 ? "Nenhuma medição no período." : count === 0 ? "Só enviou totais ou razões: não dá para saber quantas execuções houve." : count < MIN_SAMPLE_COMPARE ? `Poucas medições: são necessárias ${MIN_SAMPLE_COMPARE}.` : null
        return { id, label, parent, count, gap }
    })
    return {
        period: measuredWindow(reading, context),
        batches: reading.batches,
        coverage: reading.coverage,
        losses: reading.losses,
        operations,
        gaps: [...lossGaps(reading), ...(reading.series.length > 0 ? [...compareSeries(reading.series, reading.catalog.dimensions).gaps, ...mixedLimitsGaps(reading.series, (id) => reading.catalog.operations.find((item) => item.id === id)?.label ?? id)] : [])],
        ready: operations.some(({ gap }) => gap === null),
    }
}

/** A mesma conferência das análises de produção, com um alvo só: a versão publicada. */
export function testCheck(data: TestDataDto, title: string, activatedAt: string): EvidenceCheckDto {
    const missing: EvidenceGapDto[] = []
    const count = Math.max(0, ...data.operations.map((operation) => operation.count))
    if (data.batches === 0) missing.push({ code: "source", message: "A aplicação não enviou nenhum lote no período: não dá para dizer se houve uso." })
    else if (data.operations.every((operation) => operation.count === 0)) missing.push({ code: "usage", message: data.coverage.ratio === 1 ? "Nenhuma medição no período, com a coleta comprovada: abra o ambiente e use o produto." : "Nenhuma medição no período, e a coleta não cobre todo ele." })
    else if (!data.ready) missing.push({ code: "sample", message: `Poucas medições: nenhuma operação chegou a ${MIN_SAMPLE_COMPARE}.` })
    if (data.batches > 0 && data.coverage.ratio !== null && data.coverage.ratio < MIN_COVERAGE) missing.push({ code: "coverage", message: `A coleta cobriu ${percent(data.coverage.ratio)} do período.` })
    return { taskId: null, code: null, title, ready: data.ready, publishedAt: activatedAt, hoursOnAir: null, count, coverage: coverageDto(data.coverage), operations: data.operations.filter((operation) => operation.count > 0).map(({ id, label }) => ({ operation: id, label })), missing }
}

const NAMES: Partial<Record<FactMetric, string>> = { usage: "Uso", error_rate: "Taxa de erro", average: "Tempo médio", p50: "Tempo mediano (p50)", p95: "Tempo no p95" }
const STATS: Partial<Record<FactMetric, string>> = { average: "Média", p50: "Mediana (p50)", p95: "p95", total: "Total", ratio: "Razão" }

function metricName(metric: FactMetric, item: Measurement): string {
    if (metric === "usage" || metric === "error_rate" || (item.metric === "duration" && item.unit === "ms" && NAMES[metric])) return NAMES[metric]!
    return `${STATS[metric]} de ${item.metric}`
}

/** Nomes legíveis das condições, na ordem do catálogo. */
const conditions = (catalog: TelemetryCatalog, dimensions: Record<string, string>) =>
    catalog.dimensions.flatMap((dimension) => {
        const { id, label } = dimension
        return dimensions[id] === undefined ? [] : [{ label, value: optionLabel(dimension, dimensions[id]) }]
    })

interface Reference {
    label: string
    stats: MeasureStats
    sample: number
}

function itemFacts(item: Measurement, stats: MeasureStats, reading: TestReading, context: TestFactContext, options: { usage: number | null; query: "operations" | "compare"; reference: Reference | null; dimensions: Record<string, string>; id: string }): FactDraft[] {
    const { origin, window } = context
    const { reference, dimensions, query } = options
    const operation = reading.catalog.operations.find(({ id }) => id === item.operation)
    const shown = conditions(reading.catalog, dimensions)
    const release = "release" in origin ? origin.release : null
    const evidenceId = "release" in origin ? `detail:${origin.projectId}:${origin.release.id}` : `test:${origin.publicationId}`
    const subject = `${operation?.label ?? item.operation}${shown.length ? ` (${shown.map(({ label, value }) => `${label}: ${value}`).join(", ")})` : ""}${release ? ` · versão ${release.label}` : ""}`
    const measured = measuredWindow(reading, context)
    // Dois fatos com o mesmo nome só se distinguem pelas faixas.
    const ranges = item.kind === "distribution" && mixedLimits(reading.series).has(`${item.operation}|${item.metric}`) ? [`Há medições com outras faixas. Aqui, só as de faixas ${item.limits.join(", ")}.`] : []
    const make = (metric: FactMetric, value: number, unit: FactUnit, denominator: number | null, before: { value: number | null; denominator: number | null } | null, gaps: string[] = []): FactDraft => ({
        key: [evidenceId, query, options.id, metric, window.from, window.to].join("|"),
        metric,
        label: `${metricName(metric, item)}: ${subject}`,
        value,
        unit,
        denominator,
        reference: reference && before ? { label: reference.label, ...before, comparable: before.value !== null, ...measured, view: null } : null,
        verdict: null,
        projectId: origin.projectId,
        environment: release ? "production" : "preview",
        layer: null,
        operation: item.operation,
        taskId: null,
        window: measured,
        coverage: coverageDto(reading.coverage),
        sampling: reading.losses.sampling,
        approximate: false,
        source: "mongodb",
        gaps: [...gaps, ...ranges, ...(release && reference && before ? [OBSERVATIONAL] : [])],
        evidenceId,
        query,
        view: { tab: release ? "telemetria" : "geral", ...measured, releases: [], features: [], operations: [item.operation], tasks: [], epics: [], versions: null, kind: null },
        ...("release" in origin ? { detail: { releaseId: origin.release.id, releaseLabel: origin.release.label, metric: item.metric, dimensions: shown } } : { test: { publicationId: origin.publicationId, metric: item.metric, dimensions: shown } }),
    })
    const unit = UNITS[item.unit]
    const before = reference?.stats
    if (item.kind !== "distribution") return stats.value === null ? [] : [make(item.kind, stats.value, unit, null, before ? { value: before.value, denominator: null } : null)]
    const facts: FactDraft[] = []
    // Os lados foram usados em quantidades diferentes: contagem não se compara.
    if (options.usage !== null) facts.push(make("usage", options.usage, "medições", null, null))
    if (stats.errorRate !== null) facts.push(make("error_rate", stats.errorRate, "fração", stats.attempts, before ? { value: before.errorRate, denominator: before.attempts } : null))
    facts.push(make("average", stats.value!, unit, stats.count, before ? { value: before.value, denominator: before.count } : null))
    for (const metric of ["p50", "p95"] as const) {
        const percentile = stats[metric]
        if (!percentile) continue
        const other = before?.[metric] ?? null
        // Acima da última faixa só se conhece o mínimo: não dá para dizer qual lado é maior.
        const known = other && !percentile.above && !other.above ? other.value : null
        facts.push(make(metric, percentile.value, unit, stats.count, before ? { value: known, denominator: before.count } : null, percentile.above ? ["O valor passou da última faixa medida: é o mínimo."] : []))
    }
    return facts
}

/** Uma linha por operação e métrica. As dimensões que separam os lados de uma comparação nunca são misturadas. */
export function factsFromTestOperations(reading: TestReading, context: TestFactContext, groupBy: readonly string[] = [], filter = ""): FactDraft[] {
    const apart = new Set([...groupBy, ...reading.catalog.dimensions.filter(({ comparable }) => comparable).map(({ id }) => id)])
    const series = collapse(reading.series, (id) => apart.has(id))
    const groupOf = (item: Measurement) => JSON.stringify([item.operation, Object.entries(item.dimensions).sort(([a], [b]) => (a < b ? -1 : 1))])
    const usage = new Map<string, number>()
    for (const item of series) if (item.kind === "distribution") usage.set(groupOf(item), Math.max(usage.get(groupOf(item)) ?? 0, item.count))
    const counted = new Set<string>()
    return [...series]
        .sort((a, b) => (usage.get(groupOf(b)) ?? 0) - (usage.get(groupOf(a)) ?? 0))
        .flatMap((item) => {
            const group = groupOf(item)
            const first = item.kind === "distribution" && !counted.has(group)
            if (first) counted.add(group)
            return itemFacts(item, statsOfMeasurement(item), reading, context, { usage: first ? usage.get(group)! : null, query: "operations", reference: null, dimensions: item.dimensions, id: `${seriesKey(item)}|${filter}` })
        })
}

/** Os dois lados de uma dimensão comparável, com todo o resto igual. */
export function factsFromTestComparison(reading: TestReading, context: TestFactContext, compareBy?: string): { facts: FactDraft[]; gaps: string[] } {
    const { items, gaps } = compareSeries(reading.series, compareBy ? reading.catalog.dimensions.filter(({ id }) => id === compareBy) : reading.catalog.dimensions)
    const facts = items.flatMap(({ dimension, operation, metric, kind, unit, limits, context: rest, a, b }) => {
        const side = ({ value }: ComparisonSide) => ({ ...rest, [dimension.id]: value })
        const item = { operation, metric, kind, unit, limits, dimensions: side(b) } as Measurement
        const id = JSON.stringify([operation, metric, kind, unit, limits, dimension.id, a.value, b.value, Object.entries(rest).sort(([x], [y]) => (x < y ? -1 : 1)), a.stats.count, b.stats.count])
        return itemFacts(item, b.stats, reading, context, { usage: null, query: "compare", reference: { label: `${dimension.label}: ${optionLabel(reading.catalog.dimensions.find((known) => known.id === dimension.id) ?? {}, a.value)}`, stats: a.stats, sample: a.sample }, dimensions: side(b), id })
    })
    return { facts, gaps }
}

/** Recorte pedido pelo agente. Nome desconhecido volta como lacuna, nunca como zero. */
export function readTestFacts(reading: TestReading, context: TestFactContext, input: TestReadInput): { facts: FactDraft[]; gaps: string[] } {
    const { operations = [], dimensions = {}, groupBy = [], compareBy } = input
    const { catalog } = reading
    const unknown = [
        ...operations.filter((id) => !catalog.operations.some((item) => item.id === id)).map((id) => `Operação desconhecida: ${id}.`),
        ...[...Object.keys(dimensions), ...groupBy, ...(compareBy ? [compareBy] : [])].filter((id) => !catalog.dimensions.some((item) => item.id === id)).map((id) => `Dimensão desconhecida: ${id}.`),
    ]
    if (unknown.length > 0) return { facts: [], gaps: unknown }
    const series = reading.series.filter((item) => (operations.length === 0 || operations.includes(item.operation)) && Object.entries(dimensions).every(([id, value]) => item.dimensions[id] === value))
    if (series.length === 0) return { facts: [], gaps: ["Nenhuma medição neste recorte."] }
    const scoped = { ...reading, series }
    if (input.query === "compare") return factsFromTestComparison(scoped, context, compareBy)
    const filter = Object.entries(dimensions).sort(([a], [b]) => (a < b ? -1 : 1))
    // O filtro entra como condição do fato: sem isso o valor pareceria ser da operação inteira.
    return { facts: factsFromTestOperations(scoped, context, [...groupBy, ...Object.keys(dimensions)], filter.length ? JSON.stringify(filter) : ""), gaps: [] }
}
