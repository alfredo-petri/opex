import { DomainError } from "@/lib/api/route"
import { AgenticWorkbench } from "@/lib/db/models/Agentic"
import { DevTask, type IDevTask } from "@/lib/db/models/DevTask"
import { Epic, TaskDelivery, type IEpic, type IEpicIntegration } from "@/lib/db/models/Epic"
import { Project } from "@/lib/db/models/Project"
import { EPIC_ERROR } from "../../constants"
import { currentCycle } from "../../execution/eligibility"
import { activeIntegration, integrationRecordOf } from "../../integration/rules"
import { taskKey } from "../../keys"
import { countsInProgress } from "../../progress"
import { PROMOTION_ERROR } from "../../promotion/constants"
import type { CommitOwner } from "../../promotion/commits"
import type { PromotionChildDto } from "../../promotion/types"
import { loadEpic } from "../children"
import { loadNodeStates, targetBranchesByProject, type NodeState } from "../states"

/** O que o banco sabe de um repositório do épico na entrega final (OPE-291). Nenhuma leitura aqui vai ao GitHub. */

/** `integratedSha`: o commit que comprova a tarefa na branch do épico. */
export type PromotionOwner = CommitOwner & { integratedSha: string | null }

export interface PromotionContext {
    epicId: string
    epic: IEpic
    root: Pick<IDevTask, "code" | "title">
    cycle: number
    projectId: string
    projectName: string
    repo: string
    integration: IEpicIntegration
    /** Destino final: o da central hoje. */
    target: string
    children: PromotionChildDto[]
    owners: PromotionOwner[]
    /** Outros épicos que usam a mesma branch. */
    sharedWith: string[]
}

type ChildTask = Pick<IDevTask, "code" | "title" | "archived"> & { _id: unknown }

function situationOf(task: ChildTask, state: NodeState | undefined, active: boolean, target: string): Pick<PromotionChildDto, "situation" | "reason"> {
    if (active) return { situation: "pending", reason: "Há uma mesa aberta" }
    if (state?.integrated?.delivered) return { situation: "included", reason: null }
    const delivered = state?.proof.delivered ?? false
    if (delivered) return { situation: "excluded", reason: `Já está em ${target}, sem passar pela branch do épico` }
    const facts = { concluded: state?.concluded ?? false, delivered, archived: task.archived === true, cancelled: state?.cancelled ?? false }
    if (!countsInProgress(facts)) return { situation: "excluded", reason: facts.cancelled ? "Cancelada" : "Arquivada" }
    return { situation: "pending", reason: state?.integrated && !state.integrated.delivered ? state.integrated.message : "Sem merge comprovado na branch do épico" }
}

export async function loadChildren(epicId: string, integration: IEpicIntegration, target: string): Promise<Pick<PromotionContext, "children" | "owners">> {
    const tasks = await DevTask.find({ epicId, projectId: integration.projectId, taskType: { $ne: "plugin" } }).sort({ epicOrder: 1 }).lean()
    const ids = tasks.map((task) => String(task._id))
    if (!ids.length) return { children: [], owners: [] }
    const [states, open, deliveries] = await Promise.all([
        loadNodeStates(ids.map(taskKey)),
        AgenticWorkbench.find({ taskId: { $in: ids }, stage: { $ne: "done" } }).select({ taskId: 1 }).lean(),
        TaskDelivery.find({ key: { $in: ids.map(taskKey) } }).select({ key: 1, prs: 1, evidence: 1 }).lean(),
    ])
    const active = new Set(open.map((doc) => doc.taskId))
    const deliveryOf = new Map(deliveries.map((delivery) => [delivery.key, delivery]))
    const repo = integration.repo.toLowerCase()
    return {
        children: tasks.map((task): PromotionChildDto => {
            const id = String(task._id)
            const state = states.get(taskKey(id))
            const pr = state?.integrated?.pr ?? state?.proof.pr ?? null
            return { taskId: id, code: task.code, title: task.title, ...situationOf(task, state, active.has(id), target), delivered: state?.proof.delivered ?? false, commits: null, pr: pr ? { number: pr.number, url: pr.url } : null }
        }),
        owners: tasks.map((task) => {
            const id = String(task._id)
            const delivery = deliveryOf.get(taskKey(id))
            return { taskId: id, code: task.code, integratedSha: integrationRecordOf(delivery, integration)?.mergeSha ?? null, mergeShas: (delivery?.prs ?? []).flatMap((pr) => (pr.state === "merged" && pr.mergeSha && pr.repo.toLowerCase() === repo ? [pr.mergeSha] : [])) }
        }),
    }
}

export async function epicsSharing(epicId: string, repo: string, branch: string): Promise<string[]> {
    const others = await Epic.find({ taskId: { $ne: epicId }, integrations: { $elemMatch: { repo, branch, state: { $in: ["creating", "active"] } } } }).select({ taskId: 1 }).lean()
    return others.length ? (await DevTask.find({ _id: { $in: others.map((epic) => epic.taskId) } }).select({ code: 1 }).lean()).map((task) => task.code).sort() : []
}

/** Um contexto por branch de integração ativa. Projeto sem central ou com outro repositório fica de fora: a B01 já avisa. */
export async function loadContexts(epicId: string, onlyProject?: string): Promise<PromotionContext[]> {
    const { epic, root } = await loadEpic(epicId)
    const projectIds = [...new Set((epic.integrations ?? []).map((item) => item.projectId))].filter((id) => !onlyProject || id === onlyProject)
    if (!projectIds.length) return []
    const [projects, targets] = await Promise.all([Project.find({ _id: { $in: projectIds } }).select({ name: 1, repo: 1 }).lean(), targetBranchesByProject(projectIds)])
    const contexts: PromotionContext[] = []
    for (const project of projects) {
        const projectId = String(project._id)
        const integration = activeIntegration(epic.integrations, projectId)
        const target = targets.get(projectId)
        if (!integration || !target || integration.repo.toLowerCase() !== project.repo.toLowerCase()) continue
        contexts.push({
            epicId,
            epic,
            root,
            cycle: currentCycle(epic).number,
            projectId,
            projectName: project.name,
            repo: integration.repo,
            integration,
            target,
            ...(await loadChildren(epicId, integration, target)),
            sharedWith: await epicsSharing(epicId, integration.repo, integration.branch),
        })
    }
    return contexts.sort((a, b) => a.projectName.localeCompare(b.projectName))
}

export async function loadContext(epicId: string, projectId: string): Promise<PromotionContext> {
    const [context] = await loadContexts(epicId, projectId)
    if (!context) throw new DomainError(404, "Este repositório não tem uma branch de épico ativa", PROMOTION_ERROR.notFound)
    if (context.epic.status === "archived") throw new DomainError(409, `O épico ${context.root.code} está arquivado: reabra-o para levar o código ao destino final`, EPIC_ERROR.notActive)
    return context
}
