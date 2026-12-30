import { BatchRefused } from "@/features/epics/telemetry/contract"
import { OBSERVABILITY_UPDATED_EVENT } from "@/features/observability/constants"
import { provenStarts, releaseName, releaseSpans, sameCommit, type ProofCut, type ReleaseSpan } from "@/features/observability/logic/releases"
import type { ObservedProject } from "@/features/observability/server/registry"
import { proveRelease } from "@/features/observability/server/releases"
import { ObservabilityProject, ObservabilityRelease, type IObservabilityProject, type IObservabilityRelease } from "@/lib/db/models/Observability"
import { ProductionTelemetrySource } from "@/lib/db/models/ProductionTelemetry"
import { publishAppEvent } from "@/lib/pusher/channels"
import { PROOF_WAIT_MS, SWAP_MARGIN_MS } from "../contract"

/** Quando cada versão esteve comprovadamente no ar (OPE-294). O commit que o lote declara é só uma alegação. */

export interface AirSpan extends ReleaseSpan {
    /** Terminou porque a fonte de deploy saiu, e nenhuma outra comprova o que veio depois. */
    cut: boolean
}

export interface AirRelease {
    id: string
    label: string
    commit: string
    spans: AirSpan[]
    current: boolean
}

const UNPROVEN = ""

/** Trechos no ar. A saída de uma fonte de deploy encerra o que ela comprovou, até outra fonte dizer que versão estava no ar. */
function provenSpans(releases: readonly IObservabilityRelease[], cuts: readonly ProofCut[], now: number): AirSpan[] {
    const all = releaseSpans([{ id: UNPROVEN, commit: null, starts: cuts.map(({ at }) => at) }, ...releases.map(({ releaseId, commit, starts, proofs }) => ({ id: releaseId, commit, starts: provenStarts(starts, proofs ?? [], cuts) }))], now)
    const spans: AirSpan[] = []
    for (const span of all) {
        const last = spans.at(-1)
        if (span.id === UNPROVEN) {
            if (last && span.endAt > span.startAt) last.cut = true
        } else if (last?.id === span.id && last.endAt === span.startAt) last.endAt = span.endAt
        else spans.push({ ...span, cut: false })
    }
    return spans
}

/** Versões com commit conhecido, da que entrou no ar por último para a mais antiga. */
export async function airReleases(project: string, now: number): Promise<AirRelease[]> {
    const [releases, observed] = await Promise.all([
        ObservabilityRelease.find({ project, environment: "production" }).lean<IObservabilityRelease[]>(),
        ObservabilityProject.findById(project).select({ proofCuts: 1 }).lean<Pick<IObservabilityProject, "proofCuts"> | null>(),
    ])
    const spans = provenSpans(releases, observed?.proofCuts ?? [], now)
    const last = spans.at(-1)
    const current = last?.cut ? null : last?.id
    return releases
        .flatMap(({ releaseId, version, commit }) => {
            const own = spans.filter(({ id }) => id === releaseId)
            return commit && own.length > 0 ? [{ id: releaseId, label: releaseName({ version, commit, id: releaseId }), commit, spans: own, current: releaseId === current }] : []
        })
        .sort((a, b) => b.spans.at(-1)!.startAt - a.spans.at(-1)!.startAt)
}

const PROOF_EVERY_MS = 60_000
const PROOF_TIMEOUT_MS = 10_000

/** Procura o deploy no máximo uma vez por minuto por projeto, somando os processos. */
async function searchProof(project: ObservedProject, commit: string, now: Date): Promise<boolean> {
    const claimed = await ProductionTelemetrySource.updateOne({ _id: project.id, $or: [{ proofAt: null }, { proofAt: { $lte: new Date(Number(now) - PROOF_EVERY_MS) } }] }, { $set: { proofAt: now } })
    if (!claimed.matchedCount) return false
    const changed = await proveRelease(project, commit, now, AbortSignal.timeout(PROOF_TIMEOUT_MS))
    if (changed) await publishAppEvent(OBSERVABILITY_UPDATED_EVENT, { project: project.id, part: "releases" })
    return changed
}

const findRelease = async (project: string, commit: string, now: Date) => (await airReleases(project, Number(now))).find((release) => sameCommit(release.commit, commit)) ?? null

/** A versão do commit, com deploy comprovado. Lança `RELEASE_PENDING` sem prova. */
export async function provenRelease(project: ObservedProject, commit: string, now: Date): Promise<AirRelease> {
    const known = await findRelease(project.id, commit, now)
    if (known) return known
    const found = (await searchProof(project, commit, now)) ? await findRelease(project.id, commit, now) : null
    if (!found) throw new BatchRefused("RELEASE_PENDING")
    return found
}

/** A versão nova responde antes de o deploy terminar e a antiga ainda envia o que mediu: as pontas têm folga. Sem fonte que comprove a seguinte, não há folga. */
export const onAir = ({ spans }: AirRelease, window: { from: Date; to: Date }) => spans.some(({ startAt, endAt, cut }) => Number(window.from) >= startAt - SWAP_MARGIN_MS && Number(window.to) <= endAt + (cut ? 0 : SWAP_MARGIN_MS))

/** Confere se a janela cabe no período em que a versão esteve no ar. Uma versão que já saiu pode ter voltado num rollback ainda sem prova. */
export async function requireOnAir(project: ObservedProject, release: AirRelease, window: { from: Date; to: Date }, now: Date): Promise<void> {
    if (onAir(release, window)) return
    const last = release.spans.at(-1)!
    if (Number(window.to) > last.endAt) {
        const found = (await searchProof(project, release.commit, now)) ? await findRelease(project.id, release.commit, now) : null
        if (found && onAir(found, window)) return
        if (Number(now) - Number(window.to) < PROOF_WAIT_MS) throw new BatchRefused("RELEASE_PENDING")
    }
    throw new BatchRefused("RELEASE_ENDED")
}
