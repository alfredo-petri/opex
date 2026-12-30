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

interface HourSource {
    hours(from: Date, to: Date): Promise<{ series?: Measurement[]; batches: BatchReceipt[] }[]>
    /** Medições dos lotes pedidos que ainda estão guardadas. */
    batches(ids: string[]): Promise<{ batch: string; measurements: Measurement[] }[]>
}

export interface HoursReading {
    series: Measurement[]
    /** Lotes inteiros dentro do trecho. */
    batches: BatchReceipt[]
    /** Os de dentro e, com `before`, os anteriores a ele. */
    seen: BatchReceipt[]
    /** Lotes que cruzam uma ponta do trecho. */
    cut: number
    /** Lotes do trecho que `accepts` recusou. */
    refused: number
    /** Lotes de uma hora que precisava ser refeita, com as medições já vencidas. */
    expired: number
    /** Horas em que só parte dos lotes entra: as medições precisam ser refeitas. */
    rebuilt: number
}

interface HoursOptions {
    start: number
    until: number
    before: boolean
    withSeries: boolean
    /** Condição a mais para um lote inteiro dentro do trecho entrar na leitura. */
    accepts?: (batch: BatchReceipt) => boolean
}

/**
 * Soma as horas guardadas entre `start` e `until`. Só entram os lotes com a janela inteira em `bounds`; a hora que ele corta é somada
 * de novo, lote a lote. Um lote cujas medições já venceram fica de fora.
 */
export async function readHours(source: HourSource, bounds: { from: number; to: number }, { start, until, before, withSeries, accepts = () => true }: HoursOptions): Promise<HoursReading> {
    const found: HoursReading = { series: [], batches: [], seen: [], cut: 0, refused: 0, expired: 0, rebuilt: 0 }
    for (let at = Number(hourOf(new Date(start))); at < until; at += CHUNK_HOURS * HOUR) {
        for (const hour of await source.hours(new Date(at), new Date(Math.min(until, at + CHUNK_HOURS * HOUR)))) {
            const whole = hour.batches.filter(({ from, to }) => Number(from) >= bounds.from && Number(to) <= bounds.to)
            let inside = whole.filter(accepts)
            found.refused += whole.length - inside.length
            if (inside.length && inside.length < hour.batches.length) found.rebuilt += 1
            if (withSeries && inside.length) {
                if (inside.length === hour.batches.length) found.series = mergeSeries(found.series, hour.series ?? [])
                else {
                    const kept = await source.batches(inside.map(({ id }) => id))
                    const ids = new Set(kept.map(({ batch }) => batch))
                    found.expired += inside.filter(({ id }) => !ids.has(id)).length
                    inside = inside.filter(({ id }) => ids.has(id))
                    found.series = mergeSeries(found.series, ...kept.map(({ measurements }) => measurements))
                }
            }
            found.cut += hour.batches.filter((item) => !whole.includes(item) && Number(item.to) > bounds.from && Number(item.from) < bounds.to).length
            found.batches.push(...inside)
            found.seen.push(...(before ? hour.batches.filter(({ from }) => Number(from) < bounds.to) : whole))
        }
    }
    return found
}

/**
 * Só entram os lotes com a janela inteira no trecho, também quando ele começa ou termina com a versão. A hora que ele corta é somada
 * de novo, lote a lote. Sem `period`, a leitura é da publicação inteira.
 */
export async function readPublication(publication: Publication, period: { from: Date; to: Date } | null, now = new Date(), options: { series?: boolean } = {}): Promise<TestReading> {
    const publicationId = String(publication._id)
    const end = endOf(publication, now)
    const [born, live] = [Number(publication.createdAt), Number(publication.activatedAt ?? publication.createdAt)]
    const bounds = period ? { from: Number(period.from), to: Number(period.to) } : { from: born, to: Number.POSITIVE_INFINITY }
    // Desde o começo da versão, a sequência de cada emissor começa em 1: os lotes de antes do trecho dizem quais números chegaram.
    const fromStart = bounds.from <= live
    const withSeries = options.series ?? true
    const until = Math.min(bounds.to, Number(now) + TELEMETRY_LIMITS.windowAheadMs)
    const source: HourSource = {
        hours: (from, to) =>
            EpicTestTelemetryHour.find({ publicationId, hour: { $gte: from, $lt: to } })
                .select(withSeries ? { series: 1, batches: 1 } : { batches: 1 })
                .lean(),
        batches: (ids) => EpicTestTelemetryBatch.find({ publicationId, batch: { $in: ids } }).lean(),
    }
    const { series, batches, seen, cut, expired } = await readHours(source, bounds, { start: fromStart ? born : bounds.from, until, before: fromStart, withSeries })
    const last = Math.min(bounds.to, end ?? Number(now), Number(now))
    const first = Math.max(bounds.from, live)
    return {
        period: { from: new Date(batches.reduce((least, { from }) => Math.min(least, Number(from)), first)).toISOString(), to: new Date(Math.max(last, first)).toISOString() },
        series,
        catalog: publication.catalog,
        batches: batches.length,
        losses: lossesOf(batches, Number(now), fromStart ? born : null, seen, bounds.from),
        coverage: coverageOf(batches, first, collectionEnd(batches, last, SILENT_AFTER_MS)),
        cut: cut + expired,
    }
}
