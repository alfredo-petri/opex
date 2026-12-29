import { MIN_SAMPLE_COMPARE } from "@/features/observability/constants"
import { seriesKey, type DistributionMeasurement, type Measurement } from "./contract"
import { statsOfMeasurement, type CatalogDimension, type MeasureStats } from "./merge"

/** Comparação entre os valores de uma dimensão (ex.: dois motores), sempre com todo o resto igual (OPE-293). */

export interface ComparisonSide {
    value: string
    /** Medições da própria série neste lado. */
    sample: number
    stats: MeasureStats
}

export interface TestComparison {
    dimension: { id: string; label: string }
    operation: string
    metric: string
    kind: DistributionMeasurement["kind"]
    unit: DistributionMeasurement["unit"]
    /** Demais dimensões, iguais nos dois lados. */
    context: Record<string, string>
    a: ComparisonSide
    b: ComparisonSide
}

export interface ComparisonResult {
    items: TestComparison[]
    /** Por que uma dimensão comparável ficou sem comparação. */
    gaps: string[]
}

const without = (dimensions: Record<string, string>, id: string) => Object.fromEntries(Object.entries(dimensions).filter(([key]) => key !== id))

/**
 * Só distribuições se comparam: o contrato não diz quantas medições sustentam um total ou uma razão, e a amostra de outra métrica
 * da operação não vale para eles.
 */
export function compareSeries(series: readonly Measurement[], dimensions: readonly CatalogDimension[]): ComparisonResult {
    const items: TestComparison[] = []
    const gaps: string[] = []
    for (const { id, label } of dimensions.filter(({ comparable }) => comparable)) {
        const groups = new Map<string, DistributionMeasurement[]>()
        const values = new Set<string>()
        const uncounted = new Map<string, Set<string>>()
        for (const item of series) {
            const value = item.dimensions[id]
            if (value === undefined) continue
            values.add(value)
            if (item.kind !== "distribution") {
                uncounted.set(item.metric, (uncounted.get(item.metric) ?? new Set()).add(value))
                continue
            }
            const key = seriesKey({ ...item, dimensions: without(item.dimensions, id) })
            groups.set(key, [...(groups.get(key) ?? []), item])
        }
        const found: TestComparison[] = []
        for (const group of groups.values()) {
            const sides = group.filter(({ count }) => count >= MIN_SAMPLE_COMPARE).sort((a, b) => (a.dimensions[id]! < b.dimensions[id]! ? -1 : 1))
            const side = (item: DistributionMeasurement): ComparisonSide => ({ value: item.dimensions[id]!, sample: item.count, stats: statsOfMeasurement(item) })
            for (const [index, first] of sides.entries()) {
                for (const second of sides.slice(index + 1)) {
                    const { operation, metric, kind, unit } = first
                    found.push({ dimension: { id, label }, operation, metric, kind, unit, context: without(first.dimensions, id), a: side(first), b: side(second) })
                }
            }
        }
        items.push(...found)
        const unsupported = [...uncounted].flatMap(([metric, sides]) => (sides.size > 1 ? [metric] : [])).sort()
        if (unsupported.length) gaps.push(`${label}: sem comparação de ${unsupported.join(", ")}. Totais e razões não informam quantas medições os sustentam; para comparar, a aplicação precisa enviar uma distribuição.`)
        if (found.length) continue
        if (values.size < 2) gaps.push(values.size ? `${label}: só há medições de "${[...values][0]}", sem outro lado para comparar.` : `${label}: nenhuma medição informou esta dimensão.`)
        else gaps.push(`${label}: nenhuma operação tem ${MIN_SAMPLE_COMPARE} medições em cada lado com as mesmas condições e faixas.`)
    }
    return { items: items.sort((x, y) => Math.min(y.a.sample, y.b.sample) - Math.min(x.a.sample, x.b.sample)), gaps }
}
