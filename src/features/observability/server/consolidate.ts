import { TELEMETRY_OPERATION_METRIC } from "@nandobfer/integracoes/telemetria"
import { TelemetrySourceError, umamiAccessOf, umamiReader, type PrometheusReader } from "@nandobfer/integracoes/telemetria/integration/server"
import { TELEMETRY_CATALOG } from "@/features/telemetry/catalog"
import { dbConnect } from "@/lib/db"
import { ObservabilityHour, ObservabilityOperation, ObservabilityProject, ObservabilityState, type IObservabilityHour, type IObservabilityOperation, type IObservabilityRow, type IObservabilityState } from "@/lib/db/models/Observability"
import { TelemetryRollup } from "@/lib/db/models/Telemetry"
import { getIntegrationConfig } from "@/lib/integrations/runtime"
import { loggerFor } from "@/lib/logger"
import { publishAppEvent } from "@/lib/pusher/channels"
import { CLOSE_GRACE_MS, DAY_MS, HISTORY_RETENTION_DAYS, HOUR_MS, MIN_SEGMENT_MS, OBSERVABILITY_UPDATED_EVENT, OPEX_PROJECT, PROMETHEUS_RETENTION_DAYS, type ObservabilityEnvironment, type ObservabilityPart } from "../constants"
import { withoutPauses } from "../logic/mapping"
import { releaseOver, type ReleaseSpan } from "../logic/releases"
import { OTHER_FEATURE } from "../metric-types"
import { hourSegments } from "./hour-segments"
import { collectSegments, observabilityReader, withPrometheusSlot, type CollectedSegment } from "./prometheus-source"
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
/** Uma hora com deploy pode ter sido fechada antes de a versão ser registrada: as últimas são refeitas. */
const REDO_HOURS = 2

/** Sem `throwOnValidationError`, o Mongoose descarta calado o que não passa no schema, e a rotina seguiria como se tivesse gravado. */
const WRITE_OPTIONS = { ordered: false, throwOnValidationError: true } as const

const floorHour = (at: number) => Math.floor(at / HOUR_MS) * HOUR_MS
const ceilHour = (at: number) => Math.ceil(at / HOUR_MS) * HOUR_MS

/** Diferença de cobertura que a divisão de uma hora causa sozinha: uma coleta que cai na borda de um trecho. */
const COVERAGE_SLACK_MS = 60_000

interface Stretch {
    startAt: number
    endAt: number
    coverage: number
}
type ClosedHour = Pick<IObservabilityHour, "hour" | "segments">

const CLOSED_FIELDS = { hour: 1, "segments.startAt": 1, "segments.endAt": 1, "segments.coverage": 1 } as const
const coveredMs = (stretches: readonly Stretch[]) => stretches.reduce((sum, { startAt, endAt, coverage }) => sum + (endAt - startAt) * coverage, 0)
const stretchesOf = ({ segments }: ClosedHour): Stretch[] => segments.map(({ startAt, endAt, coverage }) => ({ startAt: startAt.getTime(), endAt: endAt.getTime(), coverage }))
/** Há um trecho sem coleta onde a hora gravada tem medições. */
const blankOver = (saved: readonly Stretch[], next: readonly Stretch[]) => next.some((blank) => blank.coverage === 0 && saved.some((item) => item.coverage > 0 && item.startAt < blank.endAt && item.endAt > blank.startAt))

/** Abaixo de meia medição é só a estimativa do Prometheus, que não devolve contagens inteiras. */
const LOST_COUNT = 0.5

/** Contagens de cada operação: total, por resultado, por erro e por faixa de duração. */
function countsOf(rows: readonly IObservabilityRow[]): Map<string, number> {
    const counts = new Map<string, number>()
    for (const { operation, layer, count, ok, cancelled, timed, errors, buckets } of rows) {
        const parts = { count, ok, cancelled, timed, ...Object.fromEntries([...Object.entries(errors).map(([type, value]) => [`error|${type}`, value]), ...(buckets ?? []).map((value, index) => [`bucket|${index}`, value])]) }
        for (const [part, value] of Object.entries(parts)) {
            const key = `${layer}|${operation}|${part}`
            counts.set(key, (counts.get(key) ?? 0) + value)
        }
    }
    return counts
}

/**
 * Alguma contagem gravada diminuiu. A cobertura não mostra isso: cada trecho é uma consulta, e o que aconteceu entre a última coleta
 * de um e a primeira do seguinte não aparece em nenhum dos dois.
 */
function losesCounts(saved: readonly { rows: readonly IObservabilityRow[] }[], next: readonly { rows: readonly IObservabilityRow[] }[]): boolean {
    const found = countsOf(next.flatMap(({ rows }) => rows))
    return [...countsOf(saved.flatMap(({ rows }) => rows))].some(([key, value]) => value - (found.get(key) ?? 0) >= LOST_COUNT)
}

/**
 * Horas já gravadas que a nova leitura não consegue repor inteiras: o Prometheus foi recriado ou perdeu uma parte, o trecho é
 * curto demais para ser lido ou a divisão deixou medições de fora. Vale a leitura antiga, porque substituí-la apagaria medições.
 */
async function keptHours(project: string, segments: readonly CollectedSegment[]): Promise<Set<number>> {
    const hours = [...new Set(segments.map(({ startAt }) => floorHour(startAt)))]
    const saved = await ObservabilityHour.find({ project, environment: "production", hour: { $in: hours.map((hour) => new Date(hour)) }, coverage: { $gt: 0 } }).select({ hour: 1, segments: 1 }).lean<ClosedHour[]>()
    const kept = saved.filter((item) => {
        const own = segments.filter(({ startAt }) => floorHour(startAt) === item.hour.getTime())
        const before = stretchesOf(item)
        return blankOver(before, own) || coveredMs(own) < coveredMs(before) - COVERAGE_SLACK_MS || losesCounts(item.segments, own)
    })
    return new Set(kept.map(({ hour }) => hour.getTime()))
}

/** Devolve quantas horas foram gravadas. */
async function saveHours(project: string, collected: readonly CollectedSegment[], now: Date): Promise<number> {
    const kept = await keptHours(project, collected)
    const segments = collected.filter(({ startAt }) => !kept.has(floorHour(startAt)))
    if (segments.length === 0) return 0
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
    return hours.length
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

/**
 * Uma troca comprovada só depois divide horas que já foram fechadas inteiras: elas são refeitas se o Prometheus ainda
 * repõe todos os trechos; senão, continuam inteiras e sem versão. As que não cruzam troca não precisam: a leitura já usa a versão conhecida agora.
 */
async function splitClosedHours(reader: PrometheusReader, observed: ObservedProject, spans: readonly ReleaseSpan[], from: number, now: number, deadline: number): Promise<number> {
    const { id: project, pauses } = observed
    const closed = await ObservabilityHour.find({ project, environment: "production", hour: { $gte: new Date(from) } })
        .select(CLOSED_FIELDS)
        .lean<ClosedHour[]>()
    const divided = closed.filter(({ segments }) => segments.some(({ startAt, endAt }) => releaseOver(spans, startAt.getTime(), endAt.getTime()) === undefined))
    let saved = 0
    for (const closedHour of divided) {
        if (Date.now() >= deadline) break
        const at = closedHour.hour.getTime()
        const parts = hourSegments(spans, at, at + HOUR_MS, pauses)
        // Um trecho curto demais nunca é lido: nem adianta consultar.
        const unreadable = parts.filter(({ startAt, endAt }) => endAt - startAt < MIN_SEGMENT_MS).map((part) => ({ ...part, coverage: 0 }))
        if (blankOver(stretchesOf(closedHour), unreadable)) continue
        saved += await saveHours(project, await collectSegments(reader, observed, parts), new Date(now))
    }
    return saved
}

/** Operações medidas pela primeira vez sem versão conhecida ganham a que foi comprovada depois. */
async function nameFirstReleases(project: string, spans: readonly ReleaseSpan[]): Promise<void> {
    const unnamed = await ObservabilityOperation.find({ project, environment: "production", firstReleaseId: null }).select({ firstSeenAt: 1 }).lean<(Pick<IObservabilityOperation, "firstSeenAt"> & { _id: string })[]>()
    for (const { _id, firstSeenAt } of unnamed) {
        const at = firstSeenAt.getTime()
        const releaseId = releaseOver(spans, at, floorHour(at) + HOUR_MS)
        if (releaseId) await ObservabilityOperation.updateOne({ _id, firstReleaseId: null }, { $set: { firstReleaseId: releaseId } })
    }
}

/** Fecha as horas pendentes de um projeto e refaz as que uma prova tardia dividiu. Devolve quantas foram gravadas. */
async function consolidateProject(reader: PrometheusReader, observed: ObservedProject, oldest: number | null, now: number, deadline: number): Promise<number> {
    const { id: project, pauses, archivedAt } = observed
    const [state, { spans }] = await Promise.all([ObservabilityState.findById(stateId(project)).lean<IObservabilityState>(), loadReleases(project, "production", now)])
    const available = ceilHour(Math.max(oldest ?? 0, now - PROMETHEUS_RETENTION_DAYS * DAY_MS))
    // Arquivado, fecha até a hora em que parou.
    const until = Math.min(floorHour(now - CLOSE_GRACE_MS), archivedAt ? ceilHour(archivedAt.getTime()) : Infinity)
    const done = state?.consolidatedUntil?.getTime() ?? null
    await nameFirstReleases(project, spans)
    if (archivedAt && done !== null && done >= until) return splitClosedHours(reader, observed, spans, available, now, deadline)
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
        await saveHours(project, segments, new Date(now))
        const seen = new Map<string, SeenOperation>()
        for (const { startAt, endAt, releaseId, rows } of segments) for (const { operation } of rows) seen.set(operation, { first: startAt, releaseId, ...seen.get(operation), last: endAt })
        await saveOperations(project, "production", seen)
        // Só depois das gravações: daqui em diante a leitura não busca mais estas horas no Prometheus. `$max`: outra instância pode ter ido mais longe.
        await ObservabilityState.updateOne({ _id: stateId(project) }, { $max: { consolidatedUntil: new Date(end) } }, { upsert: true })
        saved += Math.round((end - cursor) / HOUR_MS)
        cursor = end
    }
    return saved + (await splitClosedHours(reader, observed, spans, available, now, deadline))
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
