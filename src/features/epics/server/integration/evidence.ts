import { randomUUID } from "node:crypto"
import type { GitRoute } from "@/features/agentic/git-route"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic, TaskDelivery, type IDeliveryContainment, type IDeliveryEvidence, type IEpicIntegration, type ITaskDelivery } from "@/lib/db/models/Epic"
import { logger } from "@/lib/logger"
import { telemetry } from "@/lib/telemetry/server"
import { errorMessage } from "@/features/github/server/errors"
import { activeIntegration, integrationRecordOf, mergedInto, presenceKey } from "../../integration/rules"
import { parseBlockerKey } from "../../keys"
import { saveDelivery } from "../delivery-store"
import { historicalTargets, targetBranchesByProject } from "../states"
import { containsCommit, isNotFound, mergedPulls, type GithubMergedPull } from "./github"
import { checkBranch } from "./check"
import { INVALID_REFERENCE, measurable } from "./telemetry"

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
    const tasks = ids.length ? await DevTask.find({ _id: { $in: ids } }).select({ epicId: 1, projectId: 1 }).lean() : []
    if (!tasks.length) return []
    const parents = [...new Set(tasks.flatMap((task) => task.epicId ?? []))]
    const epics = parents.length ? await Epic.find({ taskId: { $in: parents }, "integrations.0": { $exists: true } }).select({ taskId: 1, integrations: 1 }).lean() : []
    const [deliveries, targets] = await Promise.all([TaskDelivery.find({ key: { $in: tasks.map((task) => `task:${String(task._id)}`) } }).lean(), targetBranchesByProject([...new Set(tasks.map((task) => task.projectId))])])
    const integrationsOf = new Map(epics.map((epic) => [epic.taskId, (epic.integrations ?? []) as IEpicIntegration[]]))
    const deliveryOf = new Map(deliveries.map((delivery) => [delivery.key, delivery as ITaskDelivery]))
    const historical = await historicalTargets(tasks, deliveryOf)
    return tasks.flatMap((task): Pending[] => {
        const taskId = String(task._id)
        const all = (integrationsOf.get(task.epicId!) ?? []).filter((item) => item.projectId === task.projectId)
        const delivery = deliveryOf.get(`task:${taskId}`)
        const active = activeIntegration(all, task.projectId)
        const repo = (active ?? all.at(-1))?.repo.toLowerCase()
        const merged = (delivery?.prs ?? []).filter((pr) => pr.state === "merged" && pr.mergeSha && (!repo || pr.repo.toLowerCase() === repo))
        if (!delivery || !merged.length) return []
        if (!all.length) {
            // Sem integração atual, só o PR individual identificado na rota histórica pode provar a incorporação.
            return (delivery.evidence?.routes ?? []).flatMap((route): Pending[] => {
                if (!route.integrationId) return []
                const pr = merged.find((item) => item.repo === route.repo && item.number === route.pr && item.baseRef === route.target)
                if (!pr?.mergeSha) return []
                // A origem é histórica; a prova final segue o destino exigido por proofOf hoje.
                const target = (task.epicId ? targets.get(task.projectId) : historical.get(route.repo.toLowerCase())) ?? delivery.defaultBranch ?? route.finalTarget
                return [{ delivery, taskId, repo: route.repo, shas: [{ sha: pr.mergeSha, baseRef: route.target }], active: null, all: [], target }]
            })
        }
        return [{ delivery, taskId, repo: merged[0]!.repo, shas: merged.map((pr) => ({ sha: pr.mergeSha!, baseRef: pr.baseRef })), active, all, target: targets.get(task.projectId) ?? delivery.defaultBranch }]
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
        head: (repo: string, branch: string) => once(heads, `${repo}:${branch}`, async () => {
            const check = await checkBranch(repo, branch, null)
            if (check.status === "missing") return null
            if (check.status !== "ok") throw check.cause
            return check.headSha
        }),
        pulls: (repo: string, head: string, base: string) => once(pulls, `${repo}:${head}>${base}`, () => mergedPulls(repo, head, base)),
    }
}

type Presence = NonNullable<IDeliveryEvidence["presence"]>[number]

/** O que a conferência de uma entrega concluiu, na forma fechada que a telemetria conta. */
type Outcome = "confirmed" | "pending" | keyof typeof INVALID_REFERENCE | { failure: unknown }

async function refreshOne(item: Pending, reader: ReturnType<typeof createReader>, observation: string, confirmed?: Map<string, string>): Promise<Outcome> {
    const { delivery, repo, active, all, target } = item
    const before = delivery.evidence ?? emptyEvidence()
    const found: IDeliveryContainment[] = []
    const missed: IDeliveryEvidence["misses"] = []
    let presence: Presence | null = null
    let missing = false
    let failure: { failure: unknown } | null = null
    const known = (integrationId: string | null, branch: string) => [...before.contained, ...found].some((fact) => fact.repo === repo && fact.integrationId === integrationId && fact.branch === branch && item.shas.some(({ sha }) => sha === fact.sha))
    const find = async (sha: string, branch: string, integrationId: string | null, sources: readonly string[]): Promise<void> => {
        const head = await reader.head(repo, branch)
        const key = `${repo}:${branch}`
        if (!head) missing = true
        if (!head || before.misses.some((miss) => miss.branch === key && miss.sha === sha && miss.head === head)) return
        const add = (via: IDeliveryContainment["via"], pr: IDeliveryContainment["pr"]) => void found.push({ integrationId, repo, branch, sha, via, pr, at: new Date() })
        if (await containsCommit(repo, sha, head)) {
            if (integrationId) presence = { integrationId, sha, head, ok: true }
            return add("ancestor", null)
        }
        // Squash e rebase não levam o commit original: a prova é o PR da integração que o continha.
        for (const source of sources) {
            for (const pull of await reader.pulls(repo, source, branch)) {
                if (await containsCommit(repo, sha, pull.head.sha)) return add("consolidated", { number: pull.number, url: pull.html_url, mergedAt: pull.merged_at ? new Date(pull.merged_at) : null })
            }
        }
        missed.push({ branch: key, sha, head })
    }
    try {
        const record = active ? integrationRecordOf(delivery, active) : null
        if (active && record?.mergeSha) {
            // Já esteve na integração: o commit continua nela? A branch pode ter voltado a um ponto anterior ao merge.
            const sha = record.mergeSha
            const head = await reader.head(repo, active.branch)
            const last = before.presence?.find((entry) => entry.integrationId === active.id && entry.sha === sha && entry.head === head)
            presence = last ?? { integrationId: active.id, sha, head, ok: head !== null && (await containsCommit(repo, sha, head)) }
        } else if (active && !record) {
            for (const { sha } of item.shas) {
                await find(sha, active.branch, active.id, [])
                if (known(active.id, active.branch)) break
            }
        }
        if (target && !item.shas.some((merge) => merge.baseRef === target) && !known(null, target)) {
            for (const { sha, baseRef } of item.shas) {
                const sources = [...new Set(all.filter((entry) => entry.branch === baseRef || known(entry.id, entry.branch)).map((entry) => entry.branch))]
                if (!all.length) sources.push(baseRef)
                if (sources.length) await find(sha, target, null, sources)
                if (known(null, target)) break
            }
        }
    } catch (error) {
        failure = { failure: error }
        logger.warn({ err: error, repo }, "[epics] Falha ao conferir a entrega nas branches do épico")
    }
    const message = failure ? errorMessage(failure.failure) : null
    // Somado ao que está gravado agora: a rota e o merge que a mesa registrou neste intervalo não se perdem.
    await saveDelivery(delivery.key, (now) => {
        const current = now.evidence ?? emptyEvidence()
        if (now.observation !== observation) return null
        const isNew = (fact: IDeliveryContainment) => !current.contained.some((own) => own.repo === fact.repo && own.integrationId === fact.integrationId && own.branch === fact.branch && own.sha === fact.sha)
        const replaced = (miss: { branch: string; sha: string }) => missed.some((own) => own.branch === miss.branch && own.sha === miss.sha)
        const next: IDeliveryEvidence = {
            ...current,
            contained: [...current.contained, ...found.filter(isNew)],
            misses: [...current.misses.filter((miss) => !replaced(miss)), ...missed],
            ...(presence ? { presence: [...(current.presence ?? []).filter((own) => own.integrationId !== presence!.integrationId || own.sha !== presence!.sha), { ...presence, observation }] } : {}),
            error: message,
        }
        return JSON.stringify(next) === JSON.stringify(current) ? null : { evidence: next }
    })
    if (active && delivery.prs.some((pr) => mergedInto(pr, active))) await noteFirstMerges(item.taskId, (integration) => integration.id === active.id)
    if (failure) return failure
    const key = presence && presenceKey(presence)
    if (key) confirmed?.set(delivery.key, key)
    if (presence && !presence.ok) return presence.head ? "rewritten" : "missing"
    if (missing) return "missing"
    const integrated = !active || Boolean(presence?.ok) || known(active.id, active.branch)
    const arrived = !target || item.shas.some((merge) => merge.baseRef === target) || known(null, target)
    return integrated && arrived ? "confirmed" : "pending"
}

/**
 * Atualiza a evidência das tarefas de épicos com integração e devolve as que o GitHub não deixou conferir. A falha fica
 * gravada na entrega. Cada entrega é uma medição.
 */
export async function refreshEvidence(keys: readonly string[], confirmed?: Map<string, string>): Promise<Set<string>> {
    const observation = randomUUID()
    const failed = new Set<string>()
    const reader = createReader()
    const items = await pendingOf(keys)
    // A ponta é compartilhada no lote: reserve todas as entregas antes da primeira consulta.
    for (const { delivery } of items) {
        await saveDelivery(delivery.key, () => ({ observation }))
    }
    for (const item of items) {
        const measured = telemetry.start("epics.integration.confirm")
        const outcome = await refreshOne(item, reader, observation, confirmed).catch((error: unknown): Outcome => {
            logger.warn({ err: error }, "[epics] Entrega nas branches de integração não conferida")
            return { failure: error }
        })
        if (typeof outcome === "object") {
            failed.add(item.delivery.key)
            // Ausência comprovada já retorna "missing". Um 404 propagado é falha de acesso à consulta.
            measured.error(isNotFound(outcome.failure) ? { status: 403 } : measurable(outcome.failure))
        } else if (outcome === "confirmed") measured.ok()
        else if (outcome === "pending") measured.cancel()
        else measured.error(INVALID_REFERENCE[outcome])
    }
    return failed
}
