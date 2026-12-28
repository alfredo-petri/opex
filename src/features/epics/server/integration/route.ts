import { routeIdentity as signature, type GitRoute } from "@/features/agentic/git-route"
import { parseCentralConfig } from "@/features/agentic/logic"
import { DomainError } from "@/lib/api/route"
import { AgenticCentral, AgenticWorkbench, type IAgenticWorkbench } from "@/lib/db/models/Agentic"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic, type IEpic, type IEpicIntegration } from "@/lib/db/models/Epic"
import { Project } from "@/lib/db/models/Project"
import { telemetry } from "@/lib/telemetry/server"
import { INTEGRATION_ERROR } from "../../integration/constants"
import { activeIntegration, currentIntegration, integrationConflict, routeOf } from "../../integration/rules"
import { confirmBlockers } from "../deliveries"
import { publishEpicUpdated } from "../events"
import { checkBranch, checkIntegration, type BranchCheck } from "./check"
import { INVALID_REFERENCE, measurable } from "./telemetry"
import { assertIsolationSupported } from "./compatibility"

/**
 * Rota das mesas (OPE-289): calculada na abertura, conferida no GitHub e gravada junto com a mesa. Se a branch de
 * integração não puder ser usada, a mesa não abre: nunca há troca silenciosa para a branch da central.
 */

const unavailable = (message: string) => new DomainError(409, message, INTEGRATION_ERROR.unavailable)

/** Motivo da branch recusada, para a telemetria separar referência inválida de falha de consulta. */
const refusalOf = (check: BranchCheck): unknown => (check.status === "missing" || check.status === "rewritten" ? INVALID_REFERENCE[check.status] : measurable(check.cause))

interface RouteSource {
    epic: IEpic
    projectId: string
    repo: string
    git: { baseBranch: string; prTargetBranch: string }
}

async function readSource(taskId: string): Promise<RouteSource | null> {
    const task = await DevTask.findById(taskId).select({ epicId: 1, projectId: 1, taskType: 1 }).lean()
    // Plugin não tem PR: o código fica no próprio Opex.
    if (!task?.epicId || task.taskType === "plugin") return null
    const [epic, project, central] = await Promise.all([Epic.findOne({ taskId: task.epicId }).lean(), Project.findById(task.projectId).select({ repo: 1 }).lean(), AgenticCentral.findOne({ projectId: task.projectId }).select({ config: 1 }).lean()])
    if (!epic || !project || !central) return null
    const { baseBranch, prTargetBranch } = parseCentralConfig(central.config).git
    return { epic: epic as IEpic, projectId: task.projectId, repo: project.repo, git: { baseBranch, prTargetBranch } }
}

function resolve({ epic, projectId, repo, git }: RouteSource, at: Date): { route: GitRoute; integration: IEpicIntegration | null } {
    const integration = currentIntegration(epic.integrations, projectId)
    if (integration) assertIsolationSupported()
    if (integration?.state === "creating") throw unavailable(`A branch ${integration.branch} do épico ainda está sendo criada. Conclua a criação nas configurações do épico.`)
    const conflict = integration && integrationConflict(integration, repo, git)
    if (conflict) throw unavailable(conflict)
    return { route: routeOf({ epicId: epic.taskId, repo, git, integration, at }), integration }
}

export interface PreparedRoute {
    /** Rota conferida; `confirm` só devolve uma igual a ela. */
    route: GitRoute | null
    /** Rode sob `withLinksLock`, na gravação da mesa: recusa se o épico, a branch ou a central mudou desde a conferência. */
    confirm: () => Promise<GitRoute | null>
}

async function resolveChecked(source: RouteSource): Promise<GitRoute> {
    const measured = telemetry.start("epics.route.resolve")
    let refusal: unknown = null
    try {
        // Branch ainda em criação é espera, não erro.
        if (currentIntegration(source.epic.integrations, source.projectId)?.state === "creating") measured.cancel()
        const { route, integration } = resolve(source, new Date())
        if (integration) {
            const check = await checkIntegration(source.epic.taskId, integration, source.epic.integrationChecks?.[integration.id])
            if (check.status !== "ok") {
                refusal = refusalOf(check)
                await publishEpicUpdated(source.epic.taskId, "sync")
                throw unavailable(check.message!)
            }
        }
        measured.ok()
        return route
    } catch (error) {
        measured.error(refusal ?? error)
        throw error
    }
}

/** Resolve e confere a rota antes de abrir a mesa. Consulta o GitHub: rode fora da trava. */
export async function prepareRoute(taskId: string, expectedRoute?: string): Promise<PreparedRoute> {
    // O portão, sob a trava, lê só o banco: as entregas de que ela depende são conferidas nas branches delas agora.
    const confirmEvidence = await confirmBlockers(taskId)
    const source = await readSource(taskId)
    const prepared = source ? await resolveChecked(source) : null
    if (expectedRoute !== undefined && signature(prepared) !== expectedRoute) throw new DomainError(409, "A rota exibida mudou. Atualize as branches e confirme novamente.", INTEGRATION_ERROR.changed)
    return {
        route: prepared,
        confirm: async () => {
            await confirmEvidence?.()
            const current = await readSource(taskId)
            const route = current ? resolve(current, new Date()).route : null
            if (signature(route) !== signature(prepared)) throw new DomainError(409, "A branch de integração ou a central mudou enquanto a mesa abria. Tente de novo.", INTEGRATION_ERROR.changed)
            return route
        },
    }
}

/** Antes de cada turno de uma mesa isolada: a branch dela ainda existe com o mesmo histórico? */
export async function assertWorkbenchRoute(doc: Pick<IAgenticWorkbench, "gitRoute"> & { _id: unknown }, { implementing = false, expectedHead = "" } = {}): Promise<void> {
    const route = doc.gitRoute
    if (route?.mode !== "isolated") return
    assertIsolationSupported()
    const epic = await Epic.findOne({ taskId: route.epicId }).select({ integrations: 1, integrationChecks: 1 }).lean()
    const integration = epic?.integrations?.find((item) => item.id === route.integrationId)
    const known = integration && epic?.integrationChecks?.[integration.id]
    const check = integration ? await checkIntegration(route.epicId, integration, known) : await checkBranch(route.repo, route.base, route.baseSha)
    if (check.status !== "ok") throw unavailable(check.message!)
    if (expectedHead && check.headSha !== expectedHead) throw unavailable("A ponta da integração mudou. Aguarde a próxima conferência do PR.")
    if (implementing && !route.baseSha) await AgenticWorkbench.updateOne({ _id: doc._id, "gitRoute.baseSha": null }, { $set: { "gitRoute.baseSha": check.headSha } })
}

/** Branches de épicos em uso no repositório: nenhuma ação automática as apaga. */
export async function integrationBranchesOf(repo: string): Promise<string[]> {
    const wanted = repo.toLowerCase()
    const epics = await Epic.find({ "integrations.0": { $exists: true } }).select({ integrations: 1 }).lean()
    return epics.flatMap((epic) => (epic.integrations ?? []).flatMap((item) => (item.state !== "retired" && item.repo.toLowerCase() === wanted ? [item.branch] : [])))
}

/** Tarefas que não abrem mesa por causa da branch do épico, com o motivo. Lê só o banco: é usada dentro da fila. */
export async function routeImpediments(taskIds: readonly string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>()
    const tasks = taskIds.length ? await DevTask.find({ _id: { $in: [...taskIds] }, epicId: { $ne: null }, taskType: { $ne: "plugin" } }).select({ epicId: 1, projectId: 1 }).lean() : []
    if (!tasks.length) return result
    const epics = new Map((await Epic.find({ taskId: { $in: [...new Set(tasks.map((task) => task.epicId))] }, "integrations.0": { $exists: true } }).lean()).map((epic) => [epic.taskId, epic as IEpic]))
    for (const task of tasks) {
        const reason = epics.has(task.epicId!) ? savedImpediment(epics.get(task.epicId!)!, task.projectId) : null
        if (reason) result.set(String(task._id), reason)
    }
    return result
}

/** O que a última conferência gravada diz do repositório; `null` = nada impede. */
export function savedImpediment(epic: Pick<IEpic, "integrations" | "integrationChecks">, projectId: string): string | null {
    const integration = currentIntegration(epic.integrations, projectId)
    if (!integration) return null
    if (integration.state === "creating") return `A branch ${integration.branch} ainda está sendo criada`
    const check = epic.integrationChecks?.[integration.id]
    return check && check.status !== "ok" ? check.message : null
}

/** Uma branch com problema volta a ser conferida depois disto. */
export const RECHECK_MS = 60_000

/** Confere de novo as branches com problema, para a fila voltar sozinha quando forem corrigidas. Nunca lança. */
export async function recheckFailedRoutes(projectId: string | null = null, now = Date.now()): Promise<number> {
    const epics = await Epic.find({ status: "active", "integrations.0": { $exists: true } }).lean()
    let recovered = 0
    for (const epic of epics as IEpic[]) {
        for (const project of new Set((epic.integrations ?? []).map((item) => item.projectId))) {
            const integration = activeIntegration(epic.integrations, project)
            const check = integration && epic.integrationChecks?.[integration.id]
            if ((projectId && project !== projectId) || !check || check.status === "ok" || now - new Date(check.checkedAt).getTime() < RECHECK_MS) continue
            const next = await checkIntegration(epic.taskId, integration, check).catch(() => null)
            if (next?.status !== "ok") continue
            recovered++
            await publishEpicUpdated(epic.taskId, "updated")
        }
    }
    return recovered
}
