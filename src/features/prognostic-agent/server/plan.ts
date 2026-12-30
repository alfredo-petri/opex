import { DomainError } from "@/lib/api/route"
import { dbConnect } from "@/lib/db"
import { PrognosticRun, type IPrognosticRun } from "@/lib/db/models/Prognostic"
import { ACTIVE_STATUSES, activeKeyOf, type ConfigSource } from "../constants"
import { activeChoice } from "../logic/config"
import type { PrognosticSettings, StartRunData } from "../schemas"
import type { ConsumptionDto, DeliveryScopeDto, DetailDataDto, FrozenConfigDto, PreviewDto, TestOriginDto } from "../types"
import { engineStatus } from "./consumption"
import { collectDetail, projectsOf } from "./detail"
import { loadTestOrigin, previewTestData, testDeliveries, testScopeOf, testWindow } from "./origin"
import { loadDependents, loadEpicRef, loadEpicScope, loadLinks, resolveAnalysisWindow, type AnalysisWindow } from "./scope"
import { settingsForRun } from "./settings"
import { interruptStale } from "./sweep"

/** O que será analisado: prévia da tela de nova análise e a versão conferida e congelada do disparo. */

type Request = Pick<StartRunData, "epicId" | "taskIds" | "publicationId" | "period" | "from" | "to">

const activeRunOf = (epicId: string, origin: "production" | "test") =>
    PrognosticRun.findOne({ activeEpicId: activeKeyOf(epicId, origin), status: { $in: [...ACTIVE_STATUSES] } }).select({ status: 1 }).lean<Pick<IPrognosticRun, "_id" | "status"> | null>()
const isoWindow = ({ from, to, previousFrom }: AnalysisWindow) => ({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), previousFrom: new Date(previousFrom).toISOString() })

const NOTHING_PUBLISHED = "Nenhuma entrega deste épico tem registro em produção no período."

export async function previewRun(input: Request, now = Date.now()): Promise<PreviewDto> {
    await dbConnect()
    await interruptStale(new Date(now))
    if (input.publicationId) return previewTestRun(input, input.publicationId, now)
    const window = resolveAnalysisWindow(input, now)
    const [epic, scope, resolved, active] = await Promise.all([
        loadEpicRef(input.epicId),
        loadEpicScope(input.epicId, window, now),
        settingsForRun(input.epicId),
        activeRunOf(input.epicId, "production"),
    ])
    const selectable = scope.deliveries.filter((delivery) => delivery.selectable)
    const [dependents, links] = await Promise.all([loadDependents(scope.deliveries.map(({ taskId }) => taskId)), loadLinks(scope, selectable)])
    return {
        epic,
        origin: null,
        testData: null,
        window: isoWindow(window),
        deliveries: scope.deliveries,
        dependents,
        links,
        settings: { source: resolved.source === "epic" ? "epic" : "agent", settings: resolved.settings },
        activeRun: active ? { id: String(active._id), status: active.status } : null,
        blocked: scope.deliveries.length === 0 ? "Este épico ainda não tem tarefas." : selectable.length === 0 ? NOTHING_PUBLISHED : null,
    }
}

/** Dados detalhados das entregas escolhidas, antes de qualquer gasto. Não usa IA; só atualiza o histórico de deploys. */
export async function previewDetail(input: Request, now = Date.now()): Promise<DetailDataDto> {
    await dbConnect()
    if (input.publicationId) throw new DomainError(422, "O ambiente de teste não lê a produção", "TEST_ORIGIN")
    const window = resolveAnalysisWindow(input, now)
    const { deliveries } = await loadEpicScope(input.epicId, window, now)
    const wanted = new Set(input.taskIds)
    return (await collectDetail(projectsOf(deliveries.filter(({ taskId, selectable }) => selectable && (wanted.size === 0 || wanted.has(taskId)))), window, new Date(now))).data
}

async function previewTestRun(input: Request, publicationId: string, now: number): Promise<PreviewDto> {
    const { origin, record } = await loadTestOrigin(input.epicId, publicationId)
    const window = testWindow(input, origin, now)
    const frozen = { from: new Date(window.from), to: new Date(window.to), previousFrom: new Date(window.previousFrom) }
    const [epic, deliveries, testData, resolved, active] = await Promise.all([
        loadEpicRef(input.epicId),
        testDeliveries(record, origin),
        previewTestData(testScopeOf({ epicId: input.epicId, window: frozen }, origin)),
        settingsForRun(input.epicId),
        activeRunOf(input.epicId, "test"),
    ])
    return {
        epic,
        origin,
        testData,
        window: isoWindow(window),
        deliveries,
        dependents: {},
        links: [],
        settings: { source: resolved.source === "epic" ? "epic" : "agent", settings: resolved.settings },
        activeRun: active ? { id: String(active._id), status: active.status } : null,
        blocked: null,
    }
}

export interface RunPlan {
    origin: TestOriginDto | null
    window: AnalysisWindow
    whole: boolean
    deliveries: DeliveryScopeDto[]
    excluded: { taskId: string; code: string; title: string; reason: string }[]
    config: FrozenConfigDto
    consumption: ConsumptionDto
}

export async function planRun(input: Request, chosen: { source: ConfigSource; settings: PrognosticSettings }, now = Date.now()): Promise<RunPlan> {
    if (input.publicationId) return planTestRun(input, input.publicationId, chosen, now)
    const window = resolveAnalysisWindow(input, now)
    const [scope, status] = await Promise.all([loadEpicScope(input.epicId, window, now), engineStatus(chosen.settings)])
    const wanted = new Set(input.taskIds)
    const whole = wanted.size === 0
    const known = new Set(scope.deliveries.map(({ taskId }) => taskId))
    if (input.taskIds.some((id) => !known.has(id))) throw new DomainError(422, "Uma das entregas escolhidas não é deste épico", "INVALID_SCOPE")
    const deliveries = scope.deliveries.filter(({ taskId, selectable }) => selectable && (whole || wanted.has(taskId)))
    const refused = scope.deliveries.find(({ taskId, selectable }) => !selectable && wanted.has(taskId))
    if (refused) throw new DomainError(422, `${refused.code} não pode ser analisada: ${refused.reason}`, "INVALID_SCOPE")
    if (deliveries.length === 0) throw new DomainError(422, NOTHING_PUBLISHED, "NOTHING_PUBLISHED")
    const included = new Set(deliveries.map(({ taskId }) => taskId))
    return {
        origin: null,
        window,
        whole,
        deliveries,
        excluded: scope.deliveries.filter(({ taskId }) => !included.has(taskId)).map(({ taskId, code, title, reason }) => ({ taskId, code, title, reason: reason ?? "Não foi escolhida para esta análise." })),
        ...engineOf(chosen, status),
    }
}

async function planTestRun(input: Request, publicationId: string, chosen: { source: ConfigSource; settings: PrognosticSettings }, now: number): Promise<RunPlan> {
    const [{ origin, record }, status] = await Promise.all([loadTestOrigin(input.epicId, publicationId), engineStatus(chosen.settings)])
    return { origin, window: testWindow(input, origin, now), whole: true, deliveries: await testDeliveries(record, origin), excluded: [], ...engineOf(chosen, status) }
}

function engineOf({ source, settings }: { source: ConfigSource; settings: PrognosticSettings }, status: Awaited<ReturnType<typeof engineStatus>>): Pick<RunPlan, "config" | "consumption"> {
    if (!status.ok) throw new DomainError(422, status.reason ?? "O motor escolhido não está disponível.", "ENGINE_BLOCKED")
    const { provider, model, variant } = activeChoice(settings)
    return { config: { source, settings, provider, providerLabel: status.providerLabel, model, modelLabel: status.modelLabel, variant }, consumption: status.consumption }
}
