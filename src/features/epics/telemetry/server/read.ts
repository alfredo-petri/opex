import { EpicTestTelemetryHour, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { hourOf, type Measurement } from "../contract"
import { collectionEnd, coverageOf, lossesOf, mergeSeries, type BatchReceipt, type CoverageSummary, type LossSummary, type TelemetryCatalog } from "../merge"
import { SILENT_AFTER_MS } from "../status"

/**
 * Leitura dos agregados de uma publicação de teste (OPE-293). Recebe a publicação já resolvida: nenhuma entrada de quem lê
 * escolhe projeto, ambiente ou outra publicação, e a produção não passa por aqui.
 */

const HOUR = 3_600_000
const CHUNK_HOURS = 48

export interface TestReading {
    /** Horas inteiras lidas, dentro da vida da publicação. */
    period: { from: string; to: string }
    series: Measurement[]
    catalog: TelemetryCatalog
    batches: number
    losses: LossSummary
    coverage: CoverageSummary
}

type Publication = Pick<IEpicTestPublication, "_id" | "createdAt" | "activatedAt" | "endedAt" | "revokedAt" | "credentialExpiresAt" | "catalog">

/** Quando a publicação deixou, ou deixa, de poder receber dados. */
const receivingUntil = (publication: Publication, now: Date) => Math.min(...[publication.endedAt, publication.revokedAt, publication.credentialExpiresAt, now].flatMap((at) => (at ? [Number(at)] : [])))

/** Trecho pedido, ajustado para as horas inteiras que a publicação viveu. Os agregados são por hora. */
export function readingPeriod(publication: Publication, period: { from: Date; to: Date } | null, now: Date): { from: number; to: number } {
    const [start, end] = [Number(hourOf(publication.createdAt)), Number(hourOf(receivingUntil(publication, now))) + HOUR]
    if (!period) return { from: start, to: end }
    const from = Math.min(Math.max(start, Number(hourOf(period.from))), end)
    return { from, to: Math.max(from, Math.min(end, Math.ceil(Number(period.to) / HOUR) * HOUR)) }
}

export async function readPublication(publication: Publication, period: { from: Date; to: Date } | null, now = new Date(), options: { series?: boolean } = {}): Promise<TestReading> {
    const { from, to } = readingPeriod(publication, period, now)
    const withSeries = options.series ?? true
    let series: Measurement[] = []
    const batches: BatchReceipt[] = []
    for (let start = from; start < to; start += CHUNK_HOURS * HOUR) {
        const hours = await EpicTestTelemetryHour.find({ publicationId: String(publication._id), hour: { $gte: new Date(start), $lt: new Date(Math.min(to, start + CHUNK_HOURS * HOUR)) } })
            .select(withSeries ? { series: 1, batches: 1 } : { batches: 1 })
            .lean()
        if (withSeries) series = mergeSeries(series, ...hours.map((hour) => hour.series))
        batches.push(...hours.flatMap((hour) => hour.batches))
    }
    const until = Math.min(to, receivingUntil(publication, now))
    return {
        period: { from: new Date(from).toISOString(), to: new Date(Math.min(to, Number(now))).toISOString() },
        series,
        catalog: publication.catalog,
        batches: batches.length,
        losses: lossesOf(batches, Number(now), from <= Number(publication.createdAt)),
        coverage: coverageOf(batches, Math.max(from, Number(publication.activatedAt ?? publication.createdAt)), collectionEnd(batches, until, SILENT_AFTER_MS)),
    }
}
