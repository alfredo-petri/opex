import { lossesOf } from "@/features/epics/telemetry/merge"
import { DAY_MS } from "@/features/observability/constants"
import { requireObservedProject } from "@/features/observability/server/registry"
import { DomainError } from "@/lib/api/route"
import { dbConnect } from "@/lib/db"
import { ProductionTelemetryRelease, ProductionTelemetrySource, type RefusalCounts } from "@/lib/db/models/ProductionTelemetry"
import { PRODUCTION_ERRORS, type ProductionErrorCode } from "../contract"
import { detailOf } from "../detail"
import { productionStatus } from "../status"
import type { ProductionTelemetryDto, RefusalCountDto, ReleaseDetailDto } from "../types"
import { credentialBlocker, revocationBlocker } from "./credential"
import { readRelease, storedTotals } from "./read"
import { airReleases } from "./releases"

/** Leituras da aba Telemetria (OPE-294). */

const VERSIONS = 30
/** A tela lê até este período de uma versão. */
const DETAIL_DAYS = 30

const iso = (at: Date | string | null | undefined) => (at ? new Date(at).toISOString() : null)

const refusals = (counts: RefusalCounts | undefined): RefusalCountDto[] =>
    (Object.entries(counts ?? {}) as [ProductionErrorCode, number][]).filter(([, count]) => count > 0).map(([code, count]) => ({ code, message: PRODUCTION_ERRORS[code]?.message ?? code, count })).sort((a, b) => b.count - a.count)

export async function getProductionTelemetry(projectId: string, now = new Date()): Promise<ProductionTelemetryDto> {
    await dbConnect()
    const project = await requireObservedProject(projectId)
    const [source, versions, air, totals] = await Promise.all([
        ProductionTelemetrySource.findById(projectId).lean(),
        ProductionTelemetryRelease.find({ project: projectId }).select({ catalog: 0 }).lean(),
        airReleases(projectId, Number(now)),
        storedTotals(projectId),
    ])
    const lastOf = (releaseId: string) => totals.get(releaseId)?.lastReceivedAt ?? null
    const lastReceivedAt = [...totals.values()].reduce<Date | null>((last, { lastReceivedAt: at }) => (at && (!last || at > last) ? at : last), null)
    const recent = [...versions].sort((a, b) => Number(lastOf(b.releaseId) ?? b.firstReceivedAt) - Number(lastOf(a.releaseId) ?? a.firstReceivedAt)).slice(0, VERSIONS)
    const live = air.find(({ current }) => current) ?? null
    const reading = source?.current && live ? await readRelease(projectId, live, { from: Number(now) - DAY_MS, to: Number(now) }, now, { series: false }) : null
    const losses = reading?.losses ?? lossesOf([], 0)
    const coverage = reading?.coverage ?? { ratio: null, holes: [] }
    const [environment, actions] = [Boolean(project.doc.environmentId), Boolean(project.doc.deploy)]
    const time = (at: Date | null | undefined) => (at ? Number(new Date(at)) : null)
    return {
        configured: Boolean(source?.current),
        blocked: credentialBlocker(project),
        revokeBlocked: source && revocationBlocker(source),
        revision: source?.revision ?? 0,
        credentialSince: iso(source?.current?.createdAt),
        previousUntil: source?.previous && new Date(source.previous.until) > now ? iso(source.previous.until) : null,
        revokedAt: iso(source?.revokedAt),
        proof: environment && actions ? "both" : environment ? "environment" : actions ? "actions" : null,
        ...productionStatus({ configured: Boolean(source?.current), provable: environment || actions, lastReceivedAt: time(lastReceivedAt), lastRefusedAt: time(source?.lastRefusal?.at), unprovenAt: time(source?.unproven?.at), losses, coverage }, Number(now)),
        onAir: live && { id: live.id, label: live.label, since: new Date(live.spans.at(-1)!.startAt).toISOString() },
        unproven: source?.unproven ? { commit: source.unproven.commit, at: iso(source.unproven.at)! } : null,
        lastReceivedAt: iso(lastReceivedAt),
        period: reading?.period ?? null,
        coverage,
        losses,
        batches: { accepted: [...totals.values()].reduce((sum, { accepted }) => sum + accepted, 0), duplicated: source?.duplicated ?? 0, refused: refusals(source?.refused) },
        refusal: source?.lastRefusal ? { ...source.lastRefusal, at: iso(source.lastRefusal.at)! } : null,
        versions: recent.map((version) => {
            const release = air.find(({ id }) => id === version.releaseId)
            return {
                id: version.releaseId,
                label: release?.label ?? version.commit.slice(0, 7),
                current: release?.current ?? false,
                startedAt: (release?.spans ?? []).map(({ startAt }) => new Date(startAt).toISOString()),
                lastReceivedAt: iso(lastOf(version.releaseId)),
                accepted: totals.get(version.releaseId)?.accepted ?? 0,
                duplicated: version.duplicated,
                refused: refusals(version.refused),
            }
        }),
    }
}

/** O que uma versão mediu nos últimos 30 dias. */
export async function getReleaseDetail(projectId: string, releaseId: string, now = new Date()): Promise<ReleaseDetailDto> {
    await dbConnect()
    await requireObservedProject(projectId)
    const release = (await airReleases(projectId, Number(now))).find(({ id }) => id === releaseId)
    if (!release) throw new DomainError(404, "Esta versão não está no histórico do projeto.", "UNKNOWN_RELEASE")
    const reading = await readRelease(projectId, release, { from: Number(now) - DETAIL_DAYS * DAY_MS, to: Number(now) }, now)
    return detailOf(reading)
}
