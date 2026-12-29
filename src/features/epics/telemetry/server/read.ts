import { EpicTestTelemetryBatch, EpicTestTelemetryHour, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { hourOf, TELEMETRY_LIMITS, type Measurement } from "../contract"
import { collectionEnd, coverageOf, lossesOf, mergeSeries, type BatchReceipt, type CoverageSummary, type LossSummary, type TelemetryCatalog } from "../merge"
import { SILENT_AFTER_MS } from "../status"

/**
 * Leitura dos agregados de uma publicação de teste (OPE-293). Recebe a publicação já resolvida: nenhuma entrada de quem lê
 * escolhe projeto, ambiente ou outra publicação, e a produção não passa por aqui.
 */

const HOUR = 3_600_000
const CHUNK_HOURS = 48

export interface TestReading {
    /** Trecho lido, dentro da vida da publicação. */
    period: { from: string; to: string }
    series: Measurement[]
    catalog: TelemetryCatalog
    batches: number
    losses: LossSummary
    coverage: CoverageSummary
    /** Lotes que cruzam o começo ou o fim do trecho: um agregado não se divide, e eles ficam de fora. */
    cut: number
}

type Publication = Pick<IEpicTestPublication, "_id" | "createdAt" | "activatedAt" | "endedAt" | "revokedAt" | "credentialExpiresAt" | "catalog">

/** Quando a publicação deixou de receber dados; `null` = ainda recebe. */
function endOf(publication: Publication, now: Date): number | null {
    const ends = [publication.endedAt, publication.revokedAt, publication.credentialExpiresAt].flatMap((at) => (at && Number(at) <= Number(now) ? [Number(at)] : []))
    return ends.length ? Math.min(...ends) : null
}

/**
 * Limites das janelas que entram na leitura. Um trecho que começa com a versão inclui o que ela mediu antes de passar no teste de
 * saúde, e um que vai até o fim dela inclui o último envio, que pode passar alguns segundos dele.
 */
function boundsOf(publication: Publication, period: { from: Date; to: Date } | null, end: number | null): { from: number; to: number } {
    const [born, live] = [Number(publication.createdAt), Number(publication.activatedAt ?? publication.createdAt)]
    if (!period) return { from: born, to: Number.POSITIVE_INFINITY }
    return { from: Number(period.from) <= live ? born : Number(period.from), to: end !== null && Number(period.to) >= end ? Number.POSITIVE_INFINITY : Number(period.to) }
}

/** Só entram os lotes com a janela inteira no trecho. A hora que ele corta é somada de novo, lote a lote. */
export async function readPublication(publication: Publication, period: { from: Date; to: Date } | null, now = new Date(), options: { series?: boolean } = {}): Promise<TestReading> {
    const publicationId = String(publication._id)
    const end = endOf(publication, now)
    const bounds = boundsOf(publication, period, end)
    const withSeries = options.series ?? true
    const until = Math.min(bounds.to, Number(now) + TELEMETRY_LIMITS.windowAheadMs)
    let series: Measurement[] = []
    let cut = 0
    const batches: BatchReceipt[] = []
    for (let start = Number(hourOf(new Date(bounds.from))); start < until; start += CHUNK_HOURS * HOUR) {
        const hours = await EpicTestTelemetryHour.find({ publicationId, hour: { $gte: new Date(start), $lt: new Date(Math.min(until, start + CHUNK_HOURS * HOUR)) } })
            .select(withSeries ? { series: 1, batches: 1 } : { batches: 1 })
            .lean()
        for (const hour of hours) {
            const inside = hour.batches.filter(({ from, to }) => Number(from) >= bounds.from && Number(to) <= bounds.to)
            cut += hour.batches.filter((item) => !inside.includes(item) && Number(item.to) > bounds.from && Number(item.from) < bounds.to).length
            batches.push(...inside)
            if (!withSeries || !inside.length) continue
            if (inside.length === hour.batches.length) series = mergeSeries(series, hour.series)
            else series = mergeSeries(series, ...(await EpicTestTelemetryBatch.find({ publicationId, batch: { $in: inside.map(({ id }) => id) } }).lean()).map(({ measurements }) => measurements))
        }
    }
    const last = Math.min(bounds.to, end ?? Number(now), Number(now))
    const first = Math.max(bounds.from, Number(publication.activatedAt ?? publication.createdAt))
    return {
        period: { from: new Date(batches.reduce((least, { from }) => Math.min(least, Number(from)), first)).toISOString(), to: new Date(Math.max(last, first)).toISOString() },
        series,
        catalog: publication.catalog,
        batches: batches.length,
        losses: lossesOf(batches, Number(now), bounds.from <= Number(publication.createdAt)),
        coverage: coverageOf(batches, first, collectionEnd(batches, last, SILENT_AFTER_MS)),
        cut,
    }
}
