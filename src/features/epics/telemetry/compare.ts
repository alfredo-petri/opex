import { MIN_SAMPLE_COMPARE } from "@/features/observability/constants"
import { seriesKey, type Measurement } from "./contract"
import { statsOfMeasurement, type CatalogDimension, type MeasureStats } from "./merge"

/** Comparação entre os valores de uma dimensão (ex.: dois motores), sempre com todo o resto igual (OPE-293). */

export interface ComparisonSide {
    value: string
    /** Medições do lado: as da própria distribuição ou, em totais e razões, as da operação com as mesmas dimensões. */
    sample: number
    stats: MeasureStats
}

export interface TestComparison {
    dimension: { id: string; label: string }
    operation: string
    metric: string
    kind: Measurement["kind"]
    unit: Measurement["unit"]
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

const contextKey = (item: Pick<Measurement, "operation" | "dimensions">) => JSON.stringify([item.operation, Object.entries(item.dimensions).sort(([a], [b]) => (a < b ? -1 : 1))])

/** Totais e razões não dizem quantas vezes foram medidos: vale a maior amostra da operação com as mesmas dimensões. */
function samplesOf(series: readonly Measurement[]): Map<string, number> {
    const samples = new Map<string, number>()
    for (const item of series) if (item.kind === "distribution") samples.set(contextKey(item), Math.max(samples.get(contextKey(item)) ?? 0, item.count))
    return samples
}

const without = (dimensions: Record<string, string>, id: string) => Object.fromEntries(Object.entries(dimensions).filter(([key]) => key !== id))

export function compareSeries(series: readonly Measurement[], dimensions: readonly CatalogDimension[]): ComparisonResult {
    const samples = samplesOf(series)
    const items: TestComparison[] = []
    const gaps: string[] = []
    for (const { id, label } of dimensions.filter(({ comparable }) => comparable)) {
        const groups = new Map<string, { item: Measurement; sample: number }[]>()
        const values = new Set<string>()
        for (const item of series) {
            const value = item.dimensions[id]
            if (value === undefined) continue
            values.add(value)
            const key = seriesKey({ ...item, dimensions: without(item.dimensions, id) })
            groups.set(key, [...(groups.get(key) ?? []), { item, sample: samples.get(contextKey(item)) ?? 0 }])
        }
        const found: TestComparison[] = []
        for (const group of groups.values()) {
            const sides = group.filter(({ sample }) => sample >= MIN_SAMPLE_COMPARE).sort((a, b) => (a.item.dimensions[id]! < b.item.dimensions[id]! ? -1 : 1))
            const side = ({ item, sample }: (typeof sides)[number]): ComparisonSide => {
                const stats = statsOfMeasurement(item)
                // Um total só se compara por medição: os lados foram usados em quantidades diferentes.
                return { value: item.dimensions[id]!, sample, stats: item.kind === "total" ? { ...stats, value: item.total / sample } : stats }
            }
            for (const [index, first] of sides.entries()) {
                for (const second of sides.slice(index + 1)) {
                    const { operation, metric, kind, unit } = first.item
                    found.push({ dimension: { id, label }, operation, metric, kind, unit, context: without(first.item.dimensions, id), a: side(first), b: side(second) })
                }
            }
        }
        items.push(...found)
        if (found.length) continue
        if (values.size < 2) gaps.push(values.size ? `${label}: só há medições de "${[...values][0]}", sem outro lado para comparar.` : `${label}: nenhuma medição informou esta dimensão.`)
        else gaps.push(`${label}: nenhuma operação tem ${MIN_SAMPLE_COMPARE} medições em cada lado com as mesmas condições e faixas.`)
    }
    return { items: items.sort((x, y) => Math.min(y.a.sample, y.b.sample) - Math.min(x.a.sample, x.b.sample)), gaps }
}
