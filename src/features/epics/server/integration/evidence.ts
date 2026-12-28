import type { GitRoute } from "@/features/agentic/git-route"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic, TaskDelivery, type IDeliveryContainment, type IDeliveryEvidence, type IEpicIntegration, type ITaskDelivery } from "@/lib/db/models/Epic"
import { logger } from "@/lib/logger"
import { telemetry } from "@/lib/telemetry/server"
import { errorMessage } from "@/features/github/server/errors"
import { activeIntegration, mergedInto } from "../../integration/rules"
import { parseBlockerKey } from "../../keys"
import { targetBranchesByProject } from "../states"
import { branchHead, containsCommit, isNotFound, mergedPulls, type GithubMergedPull } from "./github"

/**
 * Em que branches o commit de cada entrega já está (OPE-289): na de integração, para as outras filhas do épico, e no
 * destino final, para o resto. Guarda só o que o GitHub comprovou; a falta de resposta nunca vira prova.
 */

const emptyEvidence = (): IDeliveryEvidence => ({ routes: [], contained: [], misses: [], error: null })

/** Evidência com a rota da mesa registrada; `null` = nada a gravar. */
export function routeFact(evidence: IDeliveryEvidence | null | undefined, route: GitRoute | null, pr: { repo: string; number: number }): IDeliveryEvidence | null {
    if (!route) return null
    const current = evidence ?? emptyEvidence()
    if (current.routes.some((item) => item.repo === pr.repo && item.pr === pr.number)) return null
    const { epicId, integrationId, base, target, finalTarget } = route
    return { ...current, routes: [...current.routes, { repo: pr.repo, pr: pr.number, epicId, integrationId, base, target, finalTarget }] }
}

/** Marca o primeiro merge de cada integração ativa que `match` reconhece. A marca é atômica: conta uma vez só. */
export async function noteFirstMerges(taskId: string, match: (integration: IEpicIntegration) => boolean): Promise<void> {
    const task = await DevTask.findById(taskId).select({ epicId: 1, projectId: 1 }).lean()
    if (!task?.epicId) return
    const epic = await Epic.findOne({ taskId: task.epicId }).select({ integrations: 1 }).lean()
    const integration = activeIntegration(epic?.integrations, task.projectId)
    if (!integration || !match(integration)) return
    const marked = await Epic.updateOne({ taskId: task.epicId, integrationMerges: { $ne: integration.id } }, { $addToSet: { integrationMerges: integration.id } })
    if (marked.modifiedCount) telemetry.start("epics.integration.first_merge").ok()
}

interface Pending {
    delivery: ITaskDelivery
    taskId: string
    repo: string
    /** Commits de merge fora do destino final. */
    shas: { sha: string; baseRef: string }[]
    active: IEpicIntegration | null
    /** Todas as integrações do repositório neste épico, inclusive as trocadas. */
    all: IEpicIntegration[]
    target: string | null
}

async function pendingOf(keys: readonly string[]): Promise<Pending[]> {
    const ids = keys.flatMap((key) => {
        const ref = parseBlockerKey(key)
        return ref?.kind === "task" ? [ref.id] : []
    })
    const tasks = ids.length ? await DevTask.find({ _id: { $in: ids }, epicId: { $ne: null } }).select({ epicId: 1, projectId: 1 }).lean() : []
    if (!tasks.length) return []
    const epics = await Epic.find({ taskId: { $in: [...new Set(tasks.map((task) => task.epicId))] }, "integrations.0": { $exists: true } }).select({ taskId: 1, integrations: 1 }).lean()
    if (!epics.length) return []
    const [deliveries, targets] = await Promise.all([TaskDelivery.find({ key: { $in: tasks.map((task) => `task:${String(task._id)}`) } }).lean(), targetBranchesByProject([...new Set(tasks.map((task) => task.projectId))])])
    const integrationsOf = new Map(epics.map((epic) => [epic.taskId, (epic.integrations ?? []) as IEpicIntegration[]]))
    const deliveryOf = new Map(deliveries.map((delivery) => [delivery.key, delivery as ITaskDelivery]))
    return tasks.flatMap((task): Pending[] => {
        const taskId = String(task._id)
        const all = (integrationsOf.get(task.epicId!) ?? []).filter((item) => item.projectId === task.projectId)
        const delivery = deliveryOf.get(`task:${taskId}`)
        const merged = delivery?.prs.filter((pr) => pr.state === "merged" && pr.mergeSha) ?? []
        if (!all.length || !delivery || !merged.length) return []
        return [{ delivery, taskId, repo: merged[0]!.repo, shas: merged.map((pr) => ({ sha: pr.mergeSha!, baseRef: pr.baseRef })), active: activeIntegration(all, task.projectId), all, target: targets.get(task.projectId) ?? delivery.defaultBranch }]
    })
}

/** Uma leitura por branch e por par de branches em cada passada. */
function createReader() {
    const heads = new Map<string, Promise<string | null>>()
    const pulls = new Map<string, Promise<GithubMergedPull[]>>()
    const once = <T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => {
        if (!cache.has(key)) cache.set(key, read())
        return cache.get(key)!
    }
    return {
        /** `null` = a branch não existe mais. */
        head: (repo: string, branch: string) => once(heads, `${repo}:${branch}`, () => branchHead(repo, branch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))),
        pulls: (repo: string, head: string, base: string) => once(pulls, `${repo}:${head}>${base}`, () => mergedPulls(repo, head, base)),
    }
}

async function refreshOne(item: Pending, reader: ReturnType<typeof createReader>): Promise<void> {
    const { delivery, repo, active, all, target } = item
    const before = delivery.evidence ?? emptyEvidence()
    const contained: IDeliveryContainment[] = [...before.contained]
    let misses = [...before.misses]
    let error: string | null = null
    const find = async (sha: string, branch: string, integrationId: string | null, sources: readonly string[]): Promise<void> => {
        const head = await reader.head(repo, branch)
        const key = `${repo}:${branch}`
        if (!head || misses.some((miss) => miss.branch === key && miss.sha === sha && miss.head === head)) return
        const add = (via: IDeliveryContainment["via"], pr: IDeliveryContainment["pr"]) => void contained.push({ integrationId, repo, branch, sha, via, pr, at: new Date() })
        if (await containsCommit(repo, sha, head)) return add("ancestor", null)
        // Squash e rebase não levam o commit original: a prova é o PR da integração que o continha.
        for (const source of sources) {
            for (const pull of await reader.pulls(repo, source, branch)) {
                if (await containsCommit(repo, sha, pull.head.sha)) return add("consolidated", { number: pull.number, url: pull.html_url, mergedAt: pull.merged_at ? new Date(pull.merged_at) : null })
            }
        }
        misses = [...misses.filter((miss) => miss.branch !== key || miss.sha !== sha), { branch: key, sha, head }]
    }
    try {
        const known = (integrationId: string | null, branch: string) => contained.some((fact) => fact.integrationId === integrationId && fact.branch === branch)
        if (active && !delivery.prs.some((pr) => mergedInto(pr, active)) && !known(active.id, active.branch)) {
            for (const { sha } of item.shas) {
                await find(sha, active.branch, active.id, [])
                if (known(active.id, active.branch)) break
            }
        }
        if (target && !item.shas.some((merge) => merge.baseRef === target) && !known(null, target)) {
            for (const { sha, baseRef } of item.shas) {
                const sources = [...new Set(all.filter((entry) => entry.branch === baseRef || known(entry.id, entry.branch)).map((entry) => entry.branch))]
                if (sources.length) await find(sha, target, null, sources)
                if (known(null, target)) break
            }
        }
    } catch (failure) {
        error = errorMessage(failure)
        logger.warn({ err: failure, repo }, "[epics] Falha ao conferir a entrega nas branches do épico")
    }
    if (contained.length !== before.contained.length || error !== before.error || JSON.stringify(misses) !== JSON.stringify(before.misses)) {
        // Campo a campo: a rota gravada pela mesa neste intervalo não se perde.
        const fields = { "evidence.contained": contained, "evidence.misses": misses, "evidence.error": error }
        const updated = await TaskDelivery.updateOne({ key: delivery.key, evidence: { $ne: null } }, { $set: fields })
        if (!updated.matchedCount) await TaskDelivery.updateOne({ key: delivery.key, evidence: null }, { $set: { evidence: { routes: [], contained, misses, error } } })
    }
    if (active && delivery.prs.some((pr) => mergedInto(pr, active))) await noteFirstMerges(item.taskId, (integration) => integration.id === active.id)
}

/** Atualiza a evidência das tarefas de épicos com integração. Nunca lança: a falha fica gravada na entrega. */
export async function refreshEvidence(keys: readonly string[]): Promise<void> {
    const pending = await pendingOf(keys)
    if (!pending.length) return
    await telemetry
        .measure("epics.integration.confirm", async () => {
            const reader = createReader()
            for (const item of pending) await refreshOne(item, reader)
        })
        .catch((error: unknown) => logger.warn({ err: error }, "[epics] Entregas nas branches de integração não conferidas"))
}
