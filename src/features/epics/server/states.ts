import { AgenticCentral, AgenticWorkbench } from "@/lib/db/models/Agentic"
import { DevTask, type IDevTask } from "@/lib/db/models/DevTask"
import { Epic, TaskDelivery, type IEpic, type ITaskDelivery } from "@/lib/db/models/Epic"
import { GithubIssueLink } from "@/lib/db/models/Github"
import { Project, type IProject } from "@/lib/db/models/Project"
import { parseCentralConfig } from "@/features/agentic/logic"
import { DEPENDENCY_REASONS } from "../constants"
import { proofOf, type DeliveryProof } from "../delivery-proof"
import { activeIntegration, awaitingFinal, integrationProofOf, integrationRecordOf, presenceKey } from "../integration/rules"
import { issueRefKey, parseBlockerKey, taskKey } from "../keys"

/**
 * Situação das tarefas e issues envolvidas nas dependências. Lê **somente o banco local** (nunca o GitHub): é usada
 * dentro da trava de vagas da central.
 */

export type LeanTask = IDevTask & { _id: unknown }
export type LeanProject = IProject & { _id: unknown }

export interface NodeState {
    key: string
    task: LeanTask | null
    project: LeanProject | null
    issue: { repo: string; number: number; url: string; state: "open" | "closed"; stateReason: string | null } | null
    /** Na coluna de conclusão do projeto (épico: concluído). */
    concluded: boolean
    cancelled: boolean
    /** Entrega no destino final: vale para quem está fora do épico. */
    proof: DeliveryProof
    /** Entrega na branch de integração do épico (OPE-289); `null` = o repositório herda da central. */
    integrated: DeliveryProof | null
    isolated?: boolean
    historicalRepo?: string
    pendingRoutePrs?: number[]
    confirmedPresence?: string
    checkedAt: Date | null
}

export const isCancelledIssue = (issue: { state: string; stateReason: string | null } | null | undefined) => issue?.state === "closed" && issue.stateReason?.toLowerCase() === "not_planned"

/** Branch de destino do PR por projeto (centrais); projeto sem central fica fora do mapa. */
export async function targetBranchesByProject(projectIds: readonly string[]): Promise<Map<string, string>> {
    if (!projectIds.length) return new Map()
    const centrals = await AgenticCentral.find({ projectId: { $in: [...projectIds] } }).select({ projectId: 1, config: 1 }).lean()
    return new Map(centrals.map((central) => [central.projectId, parseCentralConfig(central.config).git.prTargetBranch]))
}

export const isolatedRoute = (delivery?: ITaskDelivery) => delivery?.evidence?.routes.findLast((route) => route.integrationId)

/** A central da entrega acompanha o repositório original mesmo se a tarefa mudar de projeto. */
export async function historicalTargets(tasks: readonly { _id: unknown; epicId?: string | null }[], deliveries: Map<string, ITaskDelivery>) {
    const repos = new Set(tasks.flatMap((task) => task.epicId ? [] : isolatedRoute(deliveries.get(taskKey(String(task._id))))?.repo.toLowerCase() ?? []))
    if (!repos.size) return new Map<string, string>()
    const projects = await Project.find({}).select({ repo: 1 }).lean()
    const matching = projects.filter((project) => repos.has(project.repo.toLowerCase()))
    const targets = await targetBranchesByProject(matching.map((project) => String(project._id)))
    return new Map(matching.map((project) => [project.repo.toLowerCase(), targets.get(String(project._id))]))
}

const undelivered = (reason: keyof typeof DEPENDENCY_REASONS): DeliveryProof => ({ delivered: false, reason, message: DEPENDENCY_REASONS[reason], pr: null })

/**
 * Um épico entrega quando está concluído e **todas** as filhas têm merge comprovado. A cancelada ou arquivada sem merge sai
 * do progresso, mas aqui continua pendente: libera só com uma decisão auditada (exceção na dependência ou desvincular a filha).
 */
function epicProof(epic: IEpic | undefined, children: readonly NodeState[]): DeliveryProof {
    if (epic?.status !== "concluded" && !epic?.concludedAt) return undelivered("epic_open")
    const missing = children.map((child) => child.proof).filter((proof) => !proof.delivered)
    // Tudo pronto, mas só na branch do épico: quem está fora espera o destino final.
    if (missing.length && missing.every((proof) => proof.reason === "integrated_only")) return undelivered("integrated_only")
    if (!children.length || missing.length) return undelivered("epic_unproven")
    const last = children.map((child) => child.proof).findLast((proof) => proof.delivered)
    return last?.delivered ? { delivered: true, pr: last.pr } : undelivered("epic_unproven")
}

/** Situação de cada nó (`task:<id>` ou `issue:<repo>#<n>`); nó inexistente fica fora do mapa. */
export async function loadNodeStates(keys: readonly string[]): Promise<Map<string, NodeState>> {
    const states = new Map<string, NodeState>()
    const refs = [...new Set(keys)].map((key) => ({ key, ref: parseBlockerKey(key) }))
    const taskIds = refs.flatMap(({ ref }) => (ref?.kind === "task" ? [ref.id] : []))
    const issues = refs.flatMap(({ ref }) => (ref?.kind === "issue" ? [ref] : []))
    if (!taskIds.length && !issues.length) return states

    const direct = taskIds.length ? await DevTask.find({ _id: { $in: taskIds } }).lean() : []
    const epicIds = direct.filter((task) => task.kind === "epic").map((task) => String(task._id))
    const [children, epics] = epicIds.length ? await Promise.all([DevTask.find({ epicId: { $in: epicIds } }).lean(), Epic.find({ taskId: { $in: epicIds } }).lean()]) : [[], []]
    const tasks = new Map([...direct, ...children].map((task) => [String(task._id), task as LeanTask]))

    const ids = [...tasks.keys()]
    const issueRepos = [...new Set(issues.map((issue) => issue.repo))]
    const [projects, links, deliveries] = await Promise.all([
        Project.find(issueRepos.length ? {} : { _id: { $in: [...new Set([...tasks.values()].map((task) => task.projectId))] } }).lean(),
        ids.length ? GithubIssueLink.find({ taskId: { $in: ids } }).sort({ createdAt: 1 }).lean() : [],
        TaskDelivery.find({ key: { $in: [...ids.map(taskKey), ...issues.map(issueRefKey)] } }).lean(),
    ])
    const projectById = new Map(projects.map((project) => [String(project._id), project as LeanProject]))
    const projectByRepo = new Map(projects.map((project) => [project.repo.toLowerCase(), project as LeanProject]))
    const linkByTask = new Map(links.map((link) => [link.taskId, link]))
    const deliveryByKey = new Map(deliveries.map((delivery) => [delivery.key, delivery as ITaskDelivery]))
    const historical = await historicalTargets([...tasks.values()], deliveryByKey)
    const parentIds = [...new Set([...tasks.values()].flatMap((task) => (task.epicId ? [task.epicId] : [])))]
    const [targets, parents] = await Promise.all([targetBranchesByProject([...projectById.keys()]), parentIds.length ? Epic.find({ taskId: { $in: parentIds }, "integrations.0": { $exists: true } }).select({ taskId: 1, integrations: 1 }).lean() : []])
    const integrationsOf = new Map(parents.map((epic) => [epic.taskId, epic.integrations ?? []]))
    const routes = ids.length ? await AgenticWorkbench.find({ taskId: { $in: ids } }).select({ taskId: 1, gitRoute: 1 }).lean() : []
    const frozen = new Map(routes.map((mesa) => [mesa.taskId, mesa.gitRoute?.mode ?? "inherited"]))

    const taskState = (task: LeanTask): NodeState => {
        const id = String(task._id)
        const project = projectById.get(task.projectId) ?? null
        const link = linkByTask.get(id)
        const issue = link ? { repo: link.repo, number: link.number, url: link.url, state: link.issueState, stateReason: link.issueStateReason ?? null } : null
        const delivery = deliveryByKey.get(taskKey(id))
        const isolated = isolatedRoute(delivery)
        const route = !task.epicId ? isolated : undefined
        const target = route ? historical.get(route.repo.toLowerCase()) ?? delivery?.defaultBranch ?? route.finalTarget : targets.get(task.projectId) ?? null
        const integration = task.epicId && task.taskType !== "plugin" ? activeIntegration(integrationsOf.get(task.epicId), task.projectId) : null
        const integrated = integration ? integrationProofOf(delivery, integration) : null
        const record = integration ? integrationRecordOf(delivery, integration) : null
        const proof = awaitingFinal(proofOf(delivery, target, route?.repo ?? project?.repo), integrated, record, target)
        const presence = delivery?.evidence?.presence?.find((entry) => entry.integrationId === integration?.id && entry.sha === record?.mergeSha)
        const cancelled = isCancelledIssue(issue)
        return {
            key: taskKey(id),
            isolated: Boolean(isolated) || (frozen.has(id) ? frozen.get(id) === "isolated" : Boolean(integration)),
            historicalRepo: route?.repo,
            pendingRoutePrs: delivery?.evidence?.routes.flatMap((item) =>
                item.integrationId && item.repo === (route?.repo ?? project?.repo)?.toLowerCase() &&
                !delivery.prs.some((pr) => pr.repo === item.repo && pr.number === item.pr && pr.state === "merged" && pr.mergeSha) ? [item.pr] : []),
            confirmedPresence: presence?.observation && presence.observation === delivery?.observation && !delivery?.evidence?.error ? presenceKey(presence) : undefined,
            task,
            project,
            issue,
            concluded: Boolean(project?.closedColumnKey) && project?.closedColumnKey === task.columnId,
            cancelled,
            proof: !proof.delivered && cancelled ? undelivered("cancelled") : !proof.delivered && task.taskType === "plugin" ? undelivered("no_pr_possible") : proof,
            integrated: integrated && !integrated.delivered && cancelled ? undelivered("cancelled") : integrated,
            checkedAt: delivery?.checkedAt ?? null,
        }
    }

    for (const task of tasks.values()) states.set(taskKey(String(task._id)), taskState(task))
    for (const epicId of epicIds) {
        const state = states.get(taskKey(epicId))!
        const epic = epics.find((item) => item.taskId === epicId) as IEpic | undefined
        const own = children.filter((child) => child.epicId === epicId).map((child) => states.get(taskKey(String(child._id)))!)
        states.set(state.key, { ...state, isolated: own.some((child) => child.isolated && !child.proof.delivered), concluded: epic?.status === "concluded", cancelled: false, proof: epicProof(epic, own) })
    }
    for (const ref of issues) {
        const key = issueRefKey(ref)
        const delivery = deliveryByKey.get(key)
        const project = projectByRepo.get(ref.repo.toLowerCase()) ?? null
        const issue = { repo: ref.repo, number: ref.number, url: `https://github.com/${ref.repo}/issues/${ref.number}`, state: delivery?.issueState ?? ("open" as const), stateReason: delivery?.issueStateReason ?? null }
        const proof = proofOf(delivery, project ? (targets.get(String(project._id)) ?? null) : null)
        const cancelled = isCancelledIssue(issue)
        states.set(key, { key, task: null, project, issue, concluded: false, cancelled, proof: !proof.delivered && cancelled ? undelivered("cancelled") : proof, integrated: null, checkedAt: delivery?.checkedAt ?? null })
    }
    return states
}
