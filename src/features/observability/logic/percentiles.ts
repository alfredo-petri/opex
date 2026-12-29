import type { PercentileDto } from "../types"

/** Limite superior da faixa em que o quantil cai, na unidade dos limites. `above` = passou da última faixa: o valor é o piso. */
export function bucketQuantile(buckets: readonly number[] | null, limits: readonly number[] | null, quantile: number, minimum: number): { value: number; above: boolean } | null {
    if (!buckets || !limits?.length || buckets.length !== limits.length + 1) return null
    const total = buckets.reduce((sum, count) => sum + count, 0)
    // O aumento estimado pode dar 19,98 para 20 medições.
    if (Math.round(total) < minimum) return null
    let reached = 0
    const index = limits.findIndex((_, position) => (reached += buckets[position]) >= total * quantile - 1e-9)
    return index >= 0 ? { value: limits[index], above: false } : { value: limits[limits.length - 1], above: true }
}

/**
 * Percentil pelas faixas já somadas (limites em segundos): devolve o limite superior da faixa ("até 250 ms"). Percentis prontos
 * de horas ou operações diferentes nunca são combinados.
 */
export function percentile(buckets: readonly number[] | null, limits: readonly number[] | null, quantile: number, minimum: number): PercentileDto | null {
    const found = bucketQuantile(buckets, limits, quantile, minimum)
    return found && { ms: Math.round(found.value * 1000), above: found.above }
}

/** Faixas cumulativas do Prometheus (`le`) em contagens por faixa. `null` se faltar alguma faixa esperada. */
export function bucketsFromCumulative(byLimit: ReadonlyMap<number, number>, limits: readonly number[]): number[] | null {
    const cumulative = [...limits, Infinity].map((limit) => byLimit.get(limit))
    if (cumulative.some((value) => value === undefined)) return null
    // Cada faixa é estimada separadamente: a diferença entre duas pode ficar pouco abaixo de zero.
    let previous = 0
    return cumulative.map((value) => {
        const current = Math.max(previous, value as number)
        const own = current - previous
        previous = current
        return own
    })
}
