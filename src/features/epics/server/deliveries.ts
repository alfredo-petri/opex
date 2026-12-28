import { runAfterResponse } from "@/lib/after-response"
import { DomainError } from "@/lib/api/route"
import { AgenticWorkbench, type IAgenticWorkbench } from "@/lib/db/models/Agentic"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic, TaskDelivery, TaskDependency, type IDeliveryPr } from "@/lib/db/models/Epic"
import { GithubIssueLink } from "@/lib/db/models/Github"
import { Project } from "@/lib/db/models/Project"
import { logger } from "@/lib/logger"
import { repoFromPrUrl } from "@/features/agentic/logic"
import type { GitRoute } from "@/features/agentic/git-route"
import { GithubError, githubGraphql } from "@/features/github/client"
import { errorMessage } from "@/features/github/server/errors"
import { declaresClosing, matchesTaskCode, mergeDeliveryPrs, type DeliveryProof } from "../delivery-proof"
import { INTEGRATION_ERROR } from "../integration/constants"
import { mergedInto } from "../integration/rules"
import { issueRefKey, parseBlockerKey, taskKey } from "../keys"
import { saveDelivery } from "./delivery-store"
import { noteFirstMerges, refreshEvidence, routeFact } from "./integration/evidence"
import { publishDependenciesUpdated, publishEpicUpdated, wakeQueues } from "./events"
import { loadNodeStates, type NodeState } from "./states"

/**
 * Entregas: guarda os PRs de cada tarefa/issue (fatos). O merge da mesa é gravado na hora; o resto é lido do GitHub em
 * lote, só para o que ainda não tem merge comprovado. Quem decide se há prova é `proofOf`, na leitura.
 */

const BATCH = 10
const PR_FIELDS = "number title url state mergedAt baseRefName mergeCommit { oid } repository { nameWithOwner }"
const ISSUE_FIELDS = `state stateReason closedByPullRequestsReferences(first: 20, includeClosedPrs: true) { nodes { ${PR_FIELDS} } } timelineItems(last: 60, itemTypes: [CROSS_REFERENCED_EVENT]) { nodes { ... on CrossReferencedEvent { source { ... on PullRequest { ${PR_FIELDS} body } } } } }`

interface RawPr {
    number?: number
    title?: string
    url?: string
    state?: string
    mergedAt?: string | null
    baseRefName?: string
    mergeCommit?: { oid: string } | null
    repository?: { nameWithOwner: string } | null
    body?: string | null
}

interface RawIssue {
    state: string
    stateReason: string | null
    closedByPullRequestsReferences?: { nodes: (RawPr | null)[] } | null
    timelineItems?: { nodes: ({ source?: RawPr | null } | null)[] } | null
}

type RawRepo = { defaultBranchRef: { name: string } | null } & Record<string, unknown>

interface Subject {
    key: string
    repo: string
    issue: number | null
    code: string | null
    /** PRs das mesas da tarefa. */
    prs: number[]
    routes?: Map<number, GitRoute>
    deleting?: boolean
}

function toPr(raw: RawPr | null | undefined, repo: string, via: IDeliveryPr["via"]): IDeliveryPr | null {
    // Só vale PR do repositório da tarefa: a branch de destino é a dele.
    if (!raw?.number || !raw.url || raw.repository?.nameWithOwner.toLowerCase() !== repo) return null
    const state = raw.state?.toLowerCase()
    return {
        repo,
        number: raw.number,
        url: raw.url,
        title: raw.title ?? "",
        state: state === "merged" ? "merged" : state === "open" ? "open" : "closed",
        baseRef: raw.baseRefName ?? "",
        mergeSha: raw.mergeCommit?.oid ?? null,
        mergedAt: raw.mergedAt ? new Date(raw.mergedAt) : null,
        via,
    }
}

/** PRs que contam como entrega da tarefa: o da mesa, o que fecha a issue e o que traz o código dela no título. */
export function deliveryPrsOf(subject: Subject, issue: RawIssue | null, workbenchPrs: readonly (RawPr | null)[]): IDeliveryPr[] {
    const cited = (issue?.timelineItems?.nodes ?? []).flatMap((node) => {
        const raw = node?.source
        if (!raw?.number) return []
        if (subject.issue !== null && declaresClosing(raw.body, subject.repo, subject.issue)) return [toPr(raw, subject.repo, "closes")]
        return matchesTaskCode(raw.title ?? "", subject.code) ? [toPr(raw, subject.repo, "code")] : []
    })
    const found = [...cited, ...(issue?.closedByPullRequestsReferences?.nodes ?? []).map((raw) => toPr(raw, subject.repo, "closes")), ...workbenchPrs.map((raw) => toPr(raw, subject.repo, "workbench"))]
    return mergeDeliveryPrs([], found.filter((pr): pr is IDeliveryPr => pr !== null))
}

/** Tarefas/issues a consultar. Épico vira as filhas dele; plugin não tem PR. */
async function subjectsOf(keys: readonly string[]): Promise<Subject[]> {
    const refs = [...new Set(keys)].map(parseBlockerKey)
    const ids = refs.flatMap((ref) => (ref?.kind === "task" ? [ref.id] : []))
    const tasks = ids.length ? await DevTask.find({ $or: [{ _id: { $in: ids } }, { epicId: { $in: ids } }] }).select({ code: 1, projectId: 1, taskType: 1, kind: 1 }).lean() : []
    const own = tasks.filter((task) => task.kind !== "epic" && task.taskType !== "plugin")
    const taskIds = own.map((task) => String(task._id))
    const [projects, links, workbenches] = own.length
        ? await Promise.all([
              Project.find({ _id: { $in: [...new Set(own.map((task) => task.projectId))] } }).select({ repo: 1 }).lean(),
              GithubIssueLink.find({ taskId: { $in: taskIds } }).sort({ createdAt: 1 }).lean(),
              AgenticWorkbench.find({ taskId: { $in: taskIds }, pr: { $ne: null } }).select({ taskId: 1, pr: 1, gitRoute: 1 }).lean(),
          ])
        : [[], [], []]
    const repoOf = new Map(projects.map((project) => [String(project._id), project.repo]))
    const linkOf = new Map(links.map((link) => [link.taskId, link]))
    const subjects = own.flatMap((task): Subject[] => {
        const id = String(task._id)
        const link = linkOf.get(id)
        const repo = (link?.repo ?? repoOf.get(task.projectId))?.toLowerCase()
        if (!repo) return []
        const benches = workbenches.filter((doc) => doc.taskId === id && doc.pr && repoFromPrUrl(doc.pr.url)?.toLowerCase() === repo)
        const routes = new Map<number, GitRoute>()
        for (const doc of benches) if (doc.gitRoute?.mode === "isolated" && doc.gitRoute.repo.toLowerCase() === repo) routes.set(doc.pr!.number, doc.gitRoute)
        return [{ key: taskKey(id), repo, issue: link?.number ?? null, code: task.code, prs: benches.map((doc) => doc.pr!.number), routes }]
    })
    for (const ref of refs) if (ref?.kind === "issue") subjects.push({ key: issueRefKey(ref), repo: ref.repo.toLowerCase(), issue: ref.number, code: null, prs: [] })
    return subjects
}

async function readBatch(repo: string, subjects: readonly Subject[]): Promise<void> {
    const [owner, name] = repo.split("/")
    const issues = [...new Set(subjects.flatMap((subject) => (subject.issue === null ? [] : [subject.issue])))]
    const pulls = [...new Set(subjects.flatMap((subject) => subject.prs))]
    const fields = [...issues.map((number) => `i${number}: issue(number: ${number}) { ${ISSUE_FIELDS} }`), ...pulls.map((number) => `p${number}: pullRequest(number: ${number}) { ${PR_FIELDS} }`)]
    const data = await githubGraphql<{ repository: RawRepo | null }>(`query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { defaultBranchRef { name } ${fields.join("\n")} } }`, { owner, name }, { label: "épicos: entregas" })
    const repository = data?.repository
    if (!repository) throw new GithubError(`Repositório ${repo} não encontrado (ou o token não tem acesso)`, "NOT_FOUND", 404)
    for (const subject of subjects) {
        const issue = subject.issue === null ? null : ((repository[`i${subject.issue}`] as RawIssue | null | undefined) ?? null)
        const read = deliveryPrsOf(
            subject,
            issue,
            subject.prs.map((number) => (repository[`p${number}`] as RawPr | null | undefined) ?? null),
        )
        const missing = subject.issue !== null && !issue
        if (subject.deleting) {
            const pr = read[0]
            const raw = repository[`p${subject.prs[0]}`] as RawPr | null
            if (!pr || pr.number !== subject.prs[0] || !pr.baseRef || !["OPEN", "CLOSED", "MERGED"].includes(raw?.state ?? "") || (pr.state === "merged" && !pr.mergeSha))
                throw new Error("Não foi possível confirmar o PR da mesa")
        }
        // Junta com o que está gravado agora, e não antes da consulta: um merge visto pela mesa nesse intervalo não se perde.
        await saveDelivery(subject.key, (known) => {
            const prs = mergeDeliveryPrs(known.prs, read)
            let evidence = known.evidence
            for (const pr of prs) {
                const route = pr.repo === repo && (subject.deleting || pr.state === "merged") && subject.routes?.get(pr.number)
                if (route) evidence = routeFact(evidence, route, pr) ?? evidence
            }
            return {
                prs,
                ...(evidence !== known.evidence ? { evidence } : {}),
                defaultBranch: repository.defaultBranchRef?.name ?? null,
                checkedAt: new Date(),
                error: missing ? `issue ${repo}#${subject.issue} não encontrada` : null,
                ...(issue ? { issueState: issue.state.toLowerCase() === "closed" ? "closed" : "open", issueStateReason: issue.stateReason?.toLowerCase() ?? null } : {}),
            }
        })
    }
}

const proofText = (proof: DeliveryProof | null) => (!proof ? "" : proof.delivered ? "ok" : `${proof.reason}:${proof.message}`)
const fingerprint = (state: NodeState | undefined) => (state ? `${proofText(state.proof)}|${proofText(state.integrated)}` : "")

/** Falta comprovar no destino final ou, com branch de integração, nela. */
const unproven = (state: NodeState | undefined) => !state?.proof.delivered || state.integrated?.delivered === false

/** Dependentes de cada bloqueadora, contando os épicos a que ela pertence (o épico entrega pelas filhas). */
export async function notifyDeliveriesChanged(keys: readonly string[], released: boolean): Promise<void> {
    if (!keys.length) return
    const ids = keys.flatMap((key) => {
        const ref = parseBlockerKey(key)
        return ref?.kind === "task" ? [ref.id] : []
    })
    const tasks = ids.length ? await DevTask.find({ _id: { $in: ids } }).select({ epicId: 1 }).lean() : []
    const ownEpics = tasks.flatMap((task) => (task.epicId ? [task.epicId] : []))
    const dependents = await TaskDependency.find({ blockerKey: { $in: [...new Set([...keys, ...ownEpics.map(taskKey)])] } }).select({ taskId: 1 }).lean()
    const taskIds = [...new Set(dependents.map((item) => item.taskId))]
    const blocked = taskIds.length ? await DevTask.find({ _id: { $in: taskIds } }).select({ epicId: 1 }).lean() : []
    await publishDependenciesUpdated(taskIds)
    for (const epicId of new Set([...ownEpics, ...blocked.flatMap((task) => (task.epicId ? [task.epicId] : []))])) await publishEpicUpdated(epicId, "updated")
    if (released) wakeQueues(taskIds)
}

/** Consulta as entregas no GitHub e avisa quem dependia delas. Nunca lança: a falha fica gravada na entrega. */
export async function refreshDeliveries(keys: readonly string[]): Promise<{ checked: number; failed: number }> {
    const subjects = await subjectsOf(keys)
    if (!subjects.length) return { checked: 0, failed: 0 }
    const failed = new Set<string>()
    const subjectKeys = subjects.map((subject) => subject.key)
    const before = await loadNodeStates(subjectKeys)
    // A mudança de projeto não pode substituir os PRs históricos por PRs homônimos do novo repositório.
    for (const subject of subjects) {
        const state = before.get(subject.key)
        const repo = state?.historicalRepo?.toLowerCase()
        if (repo && repo !== subject.repo) {
            subject.repo = repo
            subject.issue = null
            subject.prs = []
            subject.routes = undefined
        }
        for (const number of state?.pendingRoutePrs ?? []) if (!subject.prs.includes(number)) subject.prs.push(number)
    }
    const byRepo = Map.groupBy(subjects, (subject) => subject.repo)
    for (const [repo, items] of byRepo) {
        for (let start = 0; start < items.length; start += BATCH) {
            const chunk = items.slice(start, start + BATCH)
            try {
                await readBatch(repo, chunk)
            } catch (error) {
                logger.warn({ err: error, repo }, "[epics] Falha ao consultar as entregas no GitHub")
                for (const { key } of chunk) failed.add(key)
                for (const { key } of chunk) await TaskDelivery.updateOne({ key }, { $set: { error: errorMessage(error) } }, { upsert: true })
            }
        }
    }
    // Sem a leitura das branches, a falta de prova não diz nada: conta como falha, e não como conferida.
    for (const key of await refreshEvidence(subjectKeys)) failed.add(key)
    const after = await loadNodeStates(subjectKeys)
    const changed = subjectKeys.filter((key) => fingerprint(before.get(key)) !== fingerprint(after.get(key)))
    await notifyDeliveriesChanged(
        changed,
        changed.some((key) => after.get(key)?.proof.delivered || after.get(key)?.integrated?.delivered),
    )
    return { checked: subjects.length - failed.size, failed: failed.size }
}

/**
 * Antes de a filha começar: as entregas das irmãs, integradas antes, continuam nas branches delas? Vale para bloqueadoras de
 * qualquer repositório. Sem resposta do GitHub, o início é recusado; o que mudou fica gravado para o portão decidir.
 */
export async function confirmBlockers(taskId: string): Promise<undefined | (() => Promise<void>)> {
    const task = await DevTask.findById(taskId).select({ epicId: 1 }).lean()
    if (!task?.epicId) return
    const dependencies = await TaskDependency.find({ taskId, parked: null, exception: null }).select({ blockerKey: 1 }).lean()
    if (!dependencies.length) return
    const before = await loadNodeStates(dependencies.map((item) => item.blockerKey))
    const keys = [...before].flatMap(([key, state]) => (state.integrated && state.task?.epicId === task.epicId ? [key] : []))
    if (!keys.length) return
    const confirmed = new Map<string, string>()
    const failed = await refreshEvidence(keys, confirmed)
    const after = await loadNodeStates(keys)
    await notifyDeliveriesChanged(
        keys.filter((key) => fingerprint(before.get(key)) !== fingerprint(after.get(key))),
        false,
    )
    const unknown = keys.find((key) => failed.has(key) && after.get(key)?.integrated?.delivered)
    if (unknown) throw new DomainError(409, `Não foi possível conferir no GitHub se a entrega de ${after.get(unknown)!.task!.code} continua na branch do épico. Tente de novo em instantes.`, INTEGRATION_ERROR.unavailable)
    return async () => {
        const current = await loadNodeStates(keys)
        for (const key of keys) {
            const state = current.get(key)
            if (!state?.integrated?.delivered || !state.confirmedPresence || state.confirmedPresence !== confirmed.get(key) || !after.get(key)?.integrated?.delivered) {
                throw new DomainError(409, "A prova de entrega na branch do épico mudou. Confira as dependências e tente novamente.", INTEGRATION_ERROR.unavailable)
            }
        }
    }
}

export function refreshDeliveriesLater(keys: readonly string[]): void {
    if (keys.length) runAfterResponse("epics-deliveries", () => refreshDeliveries(keys).then(() => undefined))
}

/** Filhas do épico e o que bloqueia cada uma, sem o que já está comprovado. */
export async function epicDeliveryKeys(epicIds: readonly string[]): Promise<string[]> {
    if (!epicIds.length) return []
    const children = await DevTask.find({ epicId: { $in: [...epicIds] } }).select({ _id: 1 }).lean()
    const ids = children.map((child) => String(child._id))
    const blockers = ids.length ? await TaskDependency.find({ taskId: { $in: ids } }).select({ blockerKey: 1 }).lean() : []
    return unprovenKeys([...ids.map(taskKey), ...blockers.map((item) => item.blockerKey)])
}

async function unprovenKeys(keys: readonly string[]): Promise<string[]> {
    const unique = [...new Set(keys)].filter((key) => parseBlockerKey(key)?.kind !== "deleted")
    const states = await loadNodeStates(unique)
    return unique.filter((key) => unproven(states.get(key)))
}

export function refreshEpicDeliveriesLater(epicId: string): void {
    runAfterResponse("epics-deliveries", async () => {
        await refreshDeliveries(await epicDeliveryKeys([epicId]))
    })
}

/** O que a rotina confere: épicos ativos e as bloqueadoras das demais tarefas, só o que falta comprovar. */
export async function pendingDeliveryKeys(): Promise<string[]> {
    const [epics, dependencies] = await Promise.all([Epic.find({ status: "active" }).select({ taskId: 1 }).lean(), TaskDependency.find({ parked: null }).select({ taskId: 1, blockerKey: 1 }).lean()])
    const open = new Set((await DevTask.find({ _id: { $in: [...new Set(dependencies.map((item) => item.taskId))] }, archived: { $ne: true } }).select({ _id: 1 }).lean()).map((task) => String(task._id)))
    const fromEpics = await epicDeliveryKeys(epics.map((epic) => epic.taskId))
    const fromTasks = await unprovenKeys(dependencies.filter((item) => open.has(item.taskId)).map((item) => item.blockerKey))
    return [...new Set([...fromEpics, ...fromTasks])]
}

/** A reabertura e as exclusões podem chegar antes da varredura do PR. */
export async function preserveWorkbenchDelivery({ taskId, pr, gitRoute: route }: Pick<IAgenticWorkbench, "taskId" | "pr" | "gitRoute">): Promise<void> {
    if (route?.mode !== "isolated" || !pr) return
    try {
        const repo = route.repo.toLowerCase()
        if (!route.integrationId || repoFromPrUrl(pr.url)?.toLowerCase() !== repo) throw new Error("Rota divergente")
        if (pr.state === "merged" && pr.baseRef && pr.mergeCommitSha) return await preserveMergedRoute(taskId, pr, route)
        await readBatch(repo, [{ key: taskKey(taskId), repo, issue: null, code: null, prs: [pr.number], routes: new Map([[pr.number, route]]), deleting: true }])
    } catch {
        throw new DomainError(409, `Não foi possível preservar a entrega do PR ${route.repo}#${pr.number}. Confira o PR e tente novamente.`, "EPIC_DELIVERY_NOT_SAVED")
    }
}

async function preserveMergedRoute(taskId: string, pr: NonNullable<IAgenticWorkbench["pr"]>, route: GitRoute): Promise<void> {
    const repo = route.repo.toLowerCase()
    await saveDelivery(taskKey(taskId), (known) => {
        const evidence = routeFact(known.evidence, route, { repo, number: pr.number })
        const recovered = known.prs.some((item) => item.repo === repo && item.number === pr.number && item.state === "merged" && item.mergeSha)
        if (recovered) return evidence ? { evidence } : null
        if (!pr.baseRef || repoFromPrUrl(pr.url)?.toLowerCase() !== repo) throw new Error("PR sem destino confirmado")
        const fact: IDeliveryPr = { repo, number: pr.number, url: pr.url, title: "", state: "merged", baseRef: pr.baseRef, mergeSha: pr.mergeCommitSha, mergedAt: pr.mergedAt, via: "workbench" }
        return { ...(evidence ? { evidence } : {}), prs: mergeDeliveryPrs(known.prs, [fact]), checkedAt: new Date() }
    })
}

/** Merge visto pela mesa: gravado na hora com a branch de destino; sem ela, a entrega é lida do GitHub. */
export async function recordWorkbenchMerge(taskId: string, pr: { url: string; number: number; mergedAt: Date | null; mergeCommitSha: string | null; baseRef?: string | null }, route: GitRoute | null = null): Promise<void> {
    const key = taskKey(taskId)
    const repo = repoFromPrUrl(pr.url)?.toLowerCase()
    if (!repo || !pr.baseRef) {
        refreshDeliveriesLater([key])
        return
    }
    const fact: IDeliveryPr = { repo, number: pr.number, url: pr.url, title: "", state: "merged", baseRef: pr.baseRef, mergeSha: pr.mergeCommitSha, mergedAt: pr.mergedAt, via: "workbench" }
    await saveDelivery(key, (known) => {
        // A rota com que a mesa abriu, registrada junto do PR: mudar a central ou o épico não reescreve esta entrega.
        const evidence = routeFact(known.evidence, route, { repo, number: pr.number })
        return { prs: mergeDeliveryPrs(known.prs, [fact]), checkedAt: new Date(), error: null, ...(evidence ? { evidence } : {}) }
    })
    // Sem o commit, a presença dele na branch do épico não pode ser conferida.
    if (!pr.mergeCommitSha && route?.mode === "isolated") refreshDeliveriesLater([key])
    await noteFirstMerges(taskId, (integration) => mergedInto(fact, integration))
    await notifyDeliveriesChanged([key], true)
}
