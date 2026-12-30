import { TELEMETRY_OPERATION_METRIC } from "@nandobfer/integracoes/telemetria"
import { TelemetrySourceError, umamiAccessOf, umamiReader, type PrometheusReader } from "@nandobfer/integracoes/telemetria/integration/server"
import { TELEMETRY_CATALOG } from "@/features/telemetry/catalog"
import { dbConnect } from "@/lib/db"
import { ObservabilityHour, ObservabilityOperation, ObservabilityProject, ObservabilityState, type IObservabilityHour, type IObservabilityOperation, type IObservabilityRow, type IObservabilityState } from "@/lib/db/models/Observability"
import { TelemetryRollup } from "@/lib/db/models/Telemetry"
import { getIntegrationConfig } from "@/lib/integrations/runtime"
import { loggerFor } from "@/lib/logger"
import { publishAppEvent } from "@/lib/pusher/channels"
import { CLOSE_GRACE_MS, DAY_MS, HISTORY_RETENTION_DAYS, HOUR_MS, OBSERVABILITY_UPDATED_EVENT, OPEX_PROJECT, PROMETHEUS_RETENTION_DAYS, type ObservabilityEnvironment, type ObservabilityPart } from "../constants"
import { withoutPauses } from "../logic/mapping"
import { releaseOver, type ReleaseSpan } from "../logic/releases"
import { OTHER_FEATURE } from "../metric-types"
import { hourSegments } from "./hour-segments"
import { collectSegments, coveredOperations, observabilityReader, withPrometheusSlot, type CollectedSegment, type Covered } from "./prometheus-source"
import { listObservedProjects, ObservedProject } from "./registry"
import { prometheusSignal, signal, stateId, websiteSignal } from "./signals"
import { loadReleases, syncDiffs, syncReleases } from "./releases"

/**
 * Consolidação (rotina `observability-rollup`): copia para o MongoDB as horas fechadas antes que o Prometheus as apague.
 * Repetir a rotina, ou duas instâncias rodarem juntas, dá o mesmo resultado: cada hora é substituída inteira.
 */

const log = loggerFor({ feature: "observability" })
/** Horas por gravação: uma interrupção no preenchimento retroativo não perde o que já foi feito. */
const CHUNK_HOURS = 24
const RUN_BUDGET_MS = 4 * 60_000
/** As últimas horas são refeitas: uma operação do SDK descoberta há pouco ainda entra nelas. */
const REDO_HOURS = 2

/** Sem `throwOnValidationError`, o Mongoose descarta calado o que não passa no schema, e a rotina seguiria como se tivesse gravado. */
const WRITE_OPTIONS = { ordered: false, throwOnValidationError: true } as const

const floorHour = (at: number) => Math.floor(at / HOUR_MS) * HOUR_MS
const ceilHour = (at: number) => Math.ceil(at / HOUR_MS) * HOUR_MS

/** Não diminuiu, com folga só para arredondamento: a mesma consulta sobre os mesmos dados devolve os mesmos números. */
const holds = (saved: number, next: number) => next >= saved - 1e-6 * Math.max(1, saved)

const same = (a: number, b: number) => holds(a, b) && holds(b, a)

/** Medidas de uma operação, por nome. Um sucesso pode virar falha quando a série de falhas chega depois: por isso os sucessos só entram na soma dos resultados. */
const measuresOf = ({ count, ok, cancelled, timed, totalMs, errors, buckets }: IObservabilityRow): Record<string, number> => ({
    count,
    classified: ok + cancelled + Object.values(errors).reduce((sum, value) => sum + value, 0),
    cancelled,
    timed,
    totalMs,
    ...Object.fromEntries([...Object.entries(errors).map(([type, value]) => [`error|${type}`, value]), ...(buckets ?? []).map((value, index) => [`bucket|${index}`, value])]),
})

function keepsRow(saved: IObservabilityRow, rows: readonly IObservabilityRow[]): boolean {
    const found = rowIn(rows, saved)
    if (!found) return false
    const measures = measuresOf(found)
    return Object.entries(measuresOf(saved)).every(([name, value]) => holds(value, measures[name] ?? 0))
}

/** A leitura nova tem os mesmos trechos e nenhuma medida menor. Ela pode recuperar o que faltava: operações, durações ou resultados. */
const keepsHour = (saved: IObservabilityHour["segments"], next: readonly CollectedSegment[]) =>
    saved.length === next.length &&
    saved.every(({ startAt, endAt, coverage, rows }) => {
        const again = next.find((item) => item.startAt === startAt.getTime() && item.endAt === endAt.getTime())
        return again !== undefined && holds(coverage, again.coverage) && rows.every((row) => keepsRow(row, again.rows))
    })

/** A releitura trouxe algo diferente, ou o que está gravado ainda não foi comprovado. */
function unsettled(saved: IObservabilityRow, next: IObservabilityRow): boolean {
    const [before, after] = [measuresOf(saved), measuresOf(next)]
    return saved.partial === true || [...new Set([...Object.keys(before), ...Object.keys(after)])].some((name) => !same(before[name] ?? 0, after[name] ?? 0))
}

/**
 * Junta a releitura à operação já gravada. Contagem, durações e falhas são consultas separadas, e uma pode se recuperar antes da outra. O
 * que cobre a contagem nova entra inteiro. Sem essa prova, valem a duração e os resultados da amostra anterior, o que passa dela conta só
 * no uso, e a operação fica marcada como parcial.
 */
function mergeRow(saved: IObservabilityRow, next: IObservabilityRow, separateFailures: boolean, covered: Covered): IObservabilityRow {
    const sameCount = same(saved.count, next.count)
    const classified = measuresOf(saved).classified
    const provenDurations = covered.durations.has(next.operation)
    // Com o resultado na própria contagem, os dois vêm da mesma série e andam juntos.
    const provenOutcomes = !separateFailures || covered.failures.has(next.operation)
    const { timed, totalMs, buckets, limits } = provenDurations || (saved.timed > 0 ? same(saved.timed, next.timed) : sameCount) ? next : saved
    const { ok, cancelled, errors } = provenOutcomes || (sameCount && (classified === 0 || same(classified, saved.count))) ? next : saved
    return { ...next, timed, totalMs, buckets, limits, ok, cancelled, errors, ...(provenDurations && provenOutcomes ? {} : { partial: true }) }
}

const rowIn = (rows: readonly IObservabilityRow[], { layer, operation }: IObservabilityRow) => rows.find((row) => row.layer === layer && row.operation === operation)

async function mergeSegment(reader: PrometheusReader, observed: ObservedProject, before: readonly IObservabilityRow[], segment: CollectedSegment): Promise<CollectedSegment> {
    const changed = segment.rows.filter((row) => {
        const saved = rowIn(before, row)
        return saved !== undefined && unsettled(saved, row)
    })
    if (changed.length === 0) return segment
    const covered = await coveredOperations(reader, observed, segment)
    // A prova vale para o que é lido depois dela: a fonte podia ainda estar se recuperando na primeira leitura.
    const [again] = await collectSegments(reader, observed, [segment])
    const separate = (observed.mappingAt(segment.startAt)?.groups ?? []).filter(({ failures }) => failures).map(({ id }) => `${id}.`)
    const none: Covered = { durations: new Set(), failures: new Set() }
    const rows = segment.rows.map((row) => {
        const saved = rowIn(before, row)
        if (!saved || !changed.includes(row)) return row
        const fresh = rowIn(again.rows, row)
        const stable = fresh !== undefined && same(fresh.count, row.count) && keepsRow(row, again.rows)
        return mergeRow(saved, stable ? fresh : row, separate.some((prefix) => row.operation.startsWith(prefix)), stable ? covered : none)
    })
    return { ...segment, rows }
}

/**
 * O que gravar de cada hora. Fica de fora a hora já medida que a nova leitura não repõe: o Prometheus foi recriado ou perdeu uma parte, ou
 * um deploy comprovado depois mudou os trechos. Vale a gravada. Dividir uma hora perde o que aconteceu entre as duas coletas que cercam o
 * corte, e a estimativa do `increase` esconde essa perda: não há como comprovar que a divisão preserva as medições.
 */
async function reconcile(reader: PrometheusReader, observed: ObservedProject, collected: readonly CollectedSegment[]): Promise<CollectedSegment[]> {
    const byHour = Map.groupBy(collected, ({ startAt }) => floorHour(startAt))
    const saved = await ObservabilityHour.find({ project: observed.id, environment: "production", hour: { $in: [...byHour.keys()].map((hour) => new Date(hour)) }, coverage: { $gt: 0 } }).select({ hour: 1, segments: 1 }).lean<Pick<IObservabilityHour, "hour" | "segments">[]>()
    for (const { hour, segments } of saved) {
        const own = byHour.get(hour.getTime()) ?? []
        if (!keepsHour(segments, own)) {
            byHour.delete(hour.getTime())
            continue
        }
        const merged: CollectedSegment[] = []
        for (const segment of own) merged.push(await mergeSegment(reader, observed, segments.find(({ startAt }) => startAt.getTime() === segment.startAt)?.rows ?? [], segment))
        byHour.set(hour.getTime(), merged)
    }
    return [...byHour.values()].flat()
}

async function saveHours(reader: PrometheusReader, observed: ObservedProject, collected: readonly CollectedSegment[], now: Date): Promise<void> {
    const project = observed.id
    const segments = await reconcile(reader, observed, collected)
    if (segments.length === 0) return
    const hours = [...new Set(segments.map(({ startAt }) => floorHour(startAt)))]
    // Uma hora, um documento: quem lê durante a gravação vê a divisão antiga inteira ou a nova inteira, nunca as duas.
    await ObservabilityHour.bulkWrite(
        hours.map((hour) => {
            const own = segments.filter(({ startAt }) => floorHour(startAt) === hour)
            const _id = `${project}|production|${new Date(hour).toISOString()}`
            return {
                replaceOne: {
                    filter: { _id },
                    replacement: {
                        // O Mongoose valida o documento sem olhar o filtro: sem o `_id` aqui, a hora seria recusada.
                        _id,
                        project,
                        environment: "production" as const,
                        hour: new Date(hour),
                        coverage: Math.max(...own.map(({ coverage }) => coverage)),
                        segments: own.map(({ startAt, endAt, ...segment }) => ({ ...segment, startAt: new Date(startAt), endAt: new Date(endAt) })),
                        computedAt: now,
                        expiresAt: new Date(hour + HISTORY_RETENTION_DAYS * DAY_MS),
                    },
                    upsert: true,
                },
            }
        }),
        WRITE_OPTIONS,
    )
}

interface SeenOperation {
    first: number
    last: number
    releaseId: string | null
}

/** A versão da primeira medição só é gravada na criação: o preenchimento segue a ordem do tempo. */
async function saveOperations(project: string, environment: ObservabilityEnvironment, seen: ReadonlyMap<string, SeenOperation>): Promise<void> {
    if (seen.size === 0) return
    await ObservabilityOperation.bulkWrite(
        [...seen].map(([operation, { first, last, releaseId }]) => ({
            updateOne: {
                filter: { _id: `${project}|${environment}|${operation}` },
                update: { $setOnInsert: { project, environment, operation, firstSeenAt: new Date(first), firstReleaseId: releaseId }, $max: { lastSeenAt: new Date(last), expiresAt: new Date(last + HISTORY_RETENTION_DAYS * DAY_MS) } },
                upsert: true,
            },
        })),
        WRITE_OPTIONS,
    )
}

/** Operações do SDK: a contagem já está no MongoDB, aqui entra só a primeira e a última medição. */
async function syncSdkOperations(): Promise<void> {
    const found = await TelemetryRollup.aggregate<{ _id: { environment: ObservabilityEnvironment; operation: string }; first: Date; last: Date; releaseId: string | null }>([
        { $match: { kind: "operation", operation: { $in: TELEMETRY_CATALOG.operations.map(({ name }) => name) } } },
        // Na hora de um deploy há duas versões: a que parou de medir antes é a mais antiga.
        { $sort: { hour: 1, lastAt: 1 } },
        { $group: { _id: { environment: "$environment", operation: "$operation" }, first: { $min: "$hour" }, last: { $max: "$lastAt" }, releaseId: { $first: "$buildId" } } },
    ])
    for (const environment of new Set(found.map(({ _id }) => _id.environment))) {
        const own = found.filter(({ _id }) => _id.environment === environment)
        await saveOperations(OPEX_PROJECT, environment, new Map(own.map(({ _id, first, last, releaseId }) => [_id.operation, { first: first.getTime(), last: last.getTime(), releaseId }])))
    }
}

/**
 * Procura as operações do SDK na última hora. Na primeira vez marca desde quando a métrica é esperada; depois só acrescenta
 * operações novas. O Opex fica de fora: as dele vêm do MongoDB.
 */
async function syncSdk(reader: PrometheusReader, project: ObservedProject, now: Date): Promise<ObservedProject> {
    if (project.id === OPEX_PROJECT) return project
    const endAt = Math.floor(now.getTime() / 60_000) * 60_000
    const samples = await withPrometheusSlot(() => reader.increase({ project: project.id, environment: "production" }, { metric: `${TELEMETRY_OPERATION_METRIC}_count`, by: ["operation", "feature"] }, { startAt: endAt - HOUR_MS, endAt }))
    const operations = new Map(project.sdk?.operations.map((item) => [item.value, item.feature]))
    const known = operations.size
    for (const { labels } of samples) if (/^[\w.:-]{1,80}$/.test(labels.operation ?? "") && !operations.has(labels.operation)) operations.set(labels.operation, labels.feature || OTHER_FEATURE)
    if (operations.size === known) return project
    const sdk = { since: project.sdk?.since ?? new Date(floorHour(now.getTime())), operations: [...operations].map(([value, feature]) => ({ value, feature })) }
    await ObservabilityProject.updateOne({ _id: project.id }, { $set: { sdk } })
    return new ObservedProject({ ...project.doc, sdk })
}

/**
 * Marca no cadastro que o histórico começou, só se ele não mudou desde a leitura. A edição do mapeamento grava no mesmo documento
 * exigindo que a marca não exista: uma das duas perde, e o que foi lido com o mapeamento anterior nunca vira histórico do novo.
 */
const claimHistory = async ({ id, doc }: ObservedProject, now: number) => (await ObservabilityProject.updateOne({ _id: id, version: doc.version }, { $set: { historyAt: new Date(now) } })).matchedCount === 1

/** Operações medidas pela primeira vez sem versão conhecida ganham a que foi comprovada depois. */
async function nameFirstReleases(project: string, spans: readonly ReleaseSpan[]): Promise<void> {
    const unnamed = await ObservabilityOperation.find({ project, environment: "production", firstReleaseId: null }).select({ firstSeenAt: 1 }).lean<(Pick<IObservabilityOperation, "firstSeenAt"> & { _id: string })[]>()
    for (const { _id, firstSeenAt } of unnamed) {
        const at = firstSeenAt.getTime()
        const releaseId = releaseOver(spans, at, floorHour(at) + HOUR_MS)
        if (releaseId) await ObservabilityOperation.updateOne({ _id, firstReleaseId: null }, { $set: { firstReleaseId: releaseId } })
    }
}

/** Fecha as horas pendentes de um projeto. Devolve quantas foram gravadas. */
async function consolidateProject(reader: PrometheusReader, observed: ObservedProject, oldest: number | null, now: number, deadline: number): Promise<number> {
    const { id: project, pauses, archivedAt } = observed
    const [state, { spans }] = await Promise.all([ObservabilityState.findById(stateId(project)).lean<IObservabilityState>(), loadReleases(project, "production", now)])
    const available = ceilHour(Math.max(oldest ?? 0, now - PROMETHEUS_RETENTION_DAYS * DAY_MS))
    // Arquivado, fecha até a hora em que parou.
    const until = Math.min(floorHour(now - CLOSE_GRACE_MS), archivedAt ? ceilHour(archivedAt.getTime()) : Infinity)
    const done = state?.consolidatedUntil?.getTime() ?? null
    await nameFirstReleases(project, spans)
    if (archivedAt && done !== null && done >= until) return 0
    if (done !== null && done < available) {
        await ObservabilityState.updateOne({ _id: stateId(project) }, { $push: { gaps: { $each: withoutPauses({ from: done, to: available }, pauses).map(({ from, to }) => ({ from: new Date(from), to: new Date(to) })), $slice: -50 } }, $set: { consolidatedUntil: new Date(available) } })
    }
    let cursor = done === null ? available : Math.max(available, Math.min(done, until - REDO_HOURS * HOUR_MS))
    let saved = 0
    let claimed = done !== null
    while (cursor < until && Date.now() < deadline) {
        const end = Math.min(until, cursor + CHUNK_HOURS * HOUR_MS)
        const segments = await collectSegments(reader, observed, hourSegments(spans, cursor, end, pauses))
        claimed ||= await claimHistory(observed, now)
        if (!claimed) return saved
        await saveHours(reader, observed, segments, new Date(now))
        const seen = new Map<string, SeenOperation>()
        for (const { startAt, endAt, releaseId, rows } of segments) for (const { operation } of rows) seen.set(operation, { first: startAt, releaseId, ...seen.get(operation), last: endAt })
        await saveOperations(project, "production", seen)
        // Só depois das gravações: daqui em diante a leitura não busca mais estas horas no Prometheus. `$max`: outra instância pode ter ido mais longe.
        await ObservabilityState.updateOne({ _id: stateId(project) }, { $max: { consolidatedUntil: new Date(end) } }, { upsert: true })
        saved += Math.round((end - cursor) / HOUR_MS)
        cursor = end
    }
    return saved
}

async function checkUmami(projects: readonly ObservedProject[], now: Date): Promise<void> {
    const save = (project: string, umami: IObservabilityState["umami"]) => ObservabilityState.updateOne({ _id: stateId(project) }, { $set: { project, environment: "production", umami } }, { upsert: true })
    try {
        const websites = await umamiReader(umamiAccessOf(await getIntegrationConfig("telemetria"))).websites()
        await Promise.all(
            projects.map(async ({ id, doc: { website: chosen, websiteHint } }) => {
                if (!chosen && !websiteHint) return save(id, websiteSignal(null, now))
                const website = websites.find((item) => (chosen ? item.id === chosen.id : item.domain === websiteHint))
                if (!website) return save(id, signal("missing", chosen ? `O site ${chosen.domain} não existe mais no Umami. Edite o projeto e escolha outro.` : `Nenhum site com o domínio ${websiteHint} no Umami. Edite o projeto e escolha o site.`, now))
                const found = { id: website.id, name: website.name, domain: website.domain ?? website.name }
                // O filtro protege uma escolha feita pelo dono durante a verificação.
                if (!chosen || chosen.name !== found.name || chosen.domain !== found.domain) await ObservabilityProject.updateOne({ _id: id, ...(chosen ? { "website.id": chosen.id } : { website: null, websiteHint }) }, { $set: { website: found, websiteHint: null } })
                return save(id, websiteSignal(found, now))
            }),
        )
    } catch (error) {
        if (!(error instanceof TelemetrySourceError)) throw error
        await Promise.all(projects.map(({ id }) => save(id, signal("unavailable", error.message, now))))
    }
}

export async function runObservabilityRollup(now = new Date()): Promise<string> {
    await dbConnect()
    const deadline = Date.now() + RUN_BUDGET_MS
    const published = new Map<string, Set<ObservabilityPart>>()
    const mark = (project: string, part: ObservabilityPart) => published.set(project, (published.get(project) ?? new Set()).add(part))

    for (const project of await syncReleases(now)) mark(project, "releases")
    await syncSdkOperations()
    const observed = await listObservedProjects({ archived: true })
    const active = observed.filter(({ archivedAt }) => !archivedAt)
    await checkUmami(active, now)

    let hours = 0
    const failures: string[] = []
    try {
        const reader = await observabilityReader()
        const targets = (await withPrometheusSlot(() => reader.targets())).filter(({ environment }) => environment === "production")
        const oldest = await withPrometheusSlot(() => reader.oldestSampleAt())
        const projects = [...new Set([...observed.map(({ id }) => id), ...targets.map(({ project }) => project)])]
        for (const project of projects) {
            const registered = observed.find(({ id }) => id === project)
            const own = targets.filter((target) => target.project === project)
            const base = { project, environment: "production", mapped: registered !== undefined, prometheus: prometheusSignal(own.find(({ up }) => up) ?? own[0], now), lastRunAt: now }
            await ObservabilityState.updateOne({ _id: stateId(project) }, { $set: base }, { upsert: true })
            if (!registered) continue
            let lastError: string | null = null
            try {
                const current = registered.archivedAt ? registered : await syncSdk(reader, registered, now)
                if (!current.measured) continue
                const saved = await consolidateProject(reader, current, oldest, now.getTime(), deadline)
                hours += saved
                if (saved > 0) mark(project, "hours")
            } catch (error) {
                if (!(error instanceof TelemetrySourceError)) throw error
                lastError = error.message
                failures.push(project)
            } finally {
                await ObservabilityState.updateOne({ _id: stateId(project) }, { $set: { lastError } })
            }
        }
        // Um alvo sem cadastro que saiu do Prometheus deixa de aparecer.
        await ObservabilityState.deleteMany({ mapped: false, project: { $nin: projects } })
    } catch (error) {
        if (!(error instanceof TelemetrySourceError)) throw error
        failures.push("Prometheus")
        await Promise.all(observed.map(({ id }) => ObservabilityState.updateOne({ _id: stateId(id) }, { $set: { project: id, environment: "production", mapped: true, lastRunAt: now, lastError: error.message, prometheus: signal("unavailable", error.message, now) } }, { upsert: true })))
    }

    for (const project of await syncDiffs(now)) mark(project, "releases")
    for (const [project, parts] of published) for (const part of parts) await publishAppEvent(OBSERVABILITY_UPDATED_EVENT, { project, part })
    if (failures.length > 0) log.warn({ failures }, "[observability] consolidação incompleta")
    return `${hours} hora(s) consolidada(s)${failures.length ? `; falha em ${failures.join(", ")}` : ""}`
}
