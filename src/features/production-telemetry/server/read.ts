import { TELEMETRY_LIMITS } from "@/features/epics/telemetry/contract"
import { collectionEnd, coverageOf, EMPTY_CATALOG, lossesOf, type CoverageSummary } from "@/features/epics/telemetry/merge"
import { readHours } from "@/features/epics/telemetry/server/read"
import { SILENT_AFTER_MS } from "@/features/epics/telemetry/status"
import { ProductionTelemetryBatch, ProductionTelemetryHour, ProductionTelemetryRelease, ProductionTelemetrySource } from "@/lib/db/models/ProductionTelemetry"
import { HOURS_RETENTION_MS, SWAP_MARGIN_MS } from "../contract"
import type { ReleaseReading } from "../detail"
import { airReleases, type AirRelease } from "./releases"

/** Leitura dos agregados de uma versão em produção (OPE-294). Projeto e versão chegam resolvidos: quem lê não os escolhe aqui. */

interface Period {
    from: number
    to: number
}

const inside = ({ spans }: AirRelease, { from, to }: Period): Period[] => spans.map(({ startAt, endAt }) => ({ from: Math.max(from, startAt), to: Math.min(to, endAt) })).filter((span) => span.to > span.from)

/** Do primeiro ao último instante em que a versão esteve no ar dentro do período. */
function measuredPeriod(release: AirRelease, period: Period, now: Date): { from: string; to: string } {
    const spans = inside(release, { from: period.from, to: Math.min(period.to, Number(now)) })
    return { from: new Date(spans[0]?.from ?? period.from).toISOString(), to: new Date(spans.at(-1)?.to ?? period.to).toISOString() }
}

/** Cobertura somando só os trechos em que a versão esteve no ar. */
function coverageIn(spans: readonly Period[], windows: readonly { from: Date; to: Date }[]): CoverageSummary {
    const parts = spans.map(({ from, to }) => {
        // O fim de cada trecho tem folga: o último envio de uma versão que sai pode não ter acontecido.
        const end = collectionEnd(windows.filter((window) => Number(window.from) < to), to, SILENT_AFTER_MS)
        return { ...coverageOf(windows, from, end), length: Math.max(0, end - from) }
    })
    const measured = parts.filter(({ ratio }) => ratio !== null)
    const total = measured.reduce((sum, { length }) => sum + length, 0)
    return { ratio: total ? measured.reduce((sum, { ratio, length }) => sum + ratio! * length, 0) / total : null, holes: parts.flatMap(({ holes }) => holes) }
}

export async function readRelease(project: string, release: AirRelease, period: Period, now = new Date(), { series: withSeries = true }: { series?: boolean } = {}): Promise<ReleaseReading> {
    const releaseId = release.id
    const [saved, source] = await Promise.all([ProductionTelemetryRelease.findById(`${project}|${releaseId}`).lean(), ProductionTelemetrySource.findById(project).lean()])
    const born = release.spans[0]!.startAt - SWAP_MARGIN_MS
    // Desde o começo da versão, com tudo ainda guardado, a sequência de cada emissor parte de 1.
    const fromStart = period.from <= release.spans[0]!.startAt && born > Number(now) - HOURS_RETENTION_MS
    const { series, batches, seen, cut } = await readHours(
        {
            hours: (from, to) =>
                ProductionTelemetryHour.find({ project, releaseId, hour: { $gte: from, $lt: to } })
                    .select(withSeries ? { series: 1, batches: 1 } : { batches: 1 })
                    .lean(),
            batches: (ids) => ProductionTelemetryBatch.find({ project, releaseId, batch: { $in: ids } }).lean(),
        },
        period,
        { start: fromStart ? born : Math.max(period.from, Number(now) - HOURS_RETENTION_MS), until: Math.min(period.to, Number(now) + TELEMETRY_LIMITS.windowAheadMs), before: fromStart, withSeries },
    )
    // Antes de configurar não havia coleta a esperar.
    const configuredAt = source?.configuredAt ? Number(source.configuredAt) : period.from
    const spans = inside(release, { from: Math.max(period.from, configuredAt), to: Math.min(period.to, Number(now)) })
    return {
        release: { id: releaseId, label: release.label },
        period: measuredPeriod(release, period, now),
        series,
        catalog: saved?.catalog ?? EMPTY_CATALOG,
        batches,
        losses: lossesOf(batches, Number(now), fromStart ? born : null, seen, period.from),
        coverage: coverageIn(spans, batches),
        cut,
    }
}

/** Versões no ar em algum momento do período que enviaram dados, da mais recente para a mais antiga. */
export async function releasesWithData(project: string, period: Period, now = new Date()): Promise<AirRelease[]> {
    const saved = new Set((await ProductionTelemetryRelease.find({ project, accepted: { $gt: 0 } }).select({ releaseId: 1 }).lean()).map(({ releaseId }) => releaseId))
    return (await airReleases(project, Number(now))).filter((release) => saved.has(release.id) && inside(release, period).length > 0)
}
