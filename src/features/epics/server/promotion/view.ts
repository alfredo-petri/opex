import { DevTask } from "@/lib/db/models/DevTask"
import type { IEpic } from "@/lib/db/models/Epic"
import { EpicPromotion } from "@/lib/db/models/EpicPromotion"
import { Project } from "@/lib/db/models/Project"
import { taskKey } from "../../keys"
import { countsInProgress } from "../../progress"
import { APPROVAL_LOSS_LABELS } from "../../promotion/constants"
import { childrenIn, evaluatePromotion } from "../../promotion/rules"
import type { EpicPromotionsDto, PromotionChildDto, PromotionCleanupDto, RepoPromotionDto } from "../../promotion/types"
import { loadEpic } from "../children"
import { isolationBlocker } from "../integration/compatibility"
import { loadNodeStates } from "../states"
import { cleanupRefusal } from "./cleanup"
import { loadChildren, loadContexts, type PromotionContext } from "./context"
import { currentPromotion, type PromotionDoc } from "./store"

/** Consulta da entrega final (OPE-291): só o banco. Quem lê o GitHub é a varredura, "Conferir agora" e as ações. */

type RepoBase = Pick<PromotionContext, "projectId" | "projectName" | "repo" | "target" | "children" | "sharedWith"> & { branch: string }

const iso = (at: Date | string) => new Date(at).toISOString()

async function cleanupOf(doc: PromotionDoc, epic: IEpic): Promise<PromotionCleanupDto | null> {
    if (doc.status !== "delivered") return null
    if (doc.cleanup) return { state: doc.cleanup.state === "done" ? "done" : "pending", message: doc.cleanup.error, at: iso(doc.cleanup.at) }
    const refusal = await cleanupRefusal(doc, epic.integrations?.find((item) => item.id === doc.integrationId) ?? null)
    return { state: refusal ? "refused" : "available", message: refusal, at: null }
}

async function toDto(base: RepoBase, doc: PromotionDoc | null, all: readonly PromotionDoc[], epic: IEpic): Promise<RepoPromotionDto> {
    // A comparação com o destino anterior da central não descreve esta entrega.
    const comparison = doc && (doc.status !== "open" || doc.target === base.target) ? doc.comparison : null
    const children = childrenIn(base.children, doc)
    const { stage, impediments, acceptances } = evaluatePromotion(doc, children)
    return {
        projectId: base.projectId,
        projectName: base.projectName,
        repo: base.repo,
        branch: base.branch,
        target: base.target,
        stage,
        children: children.map((child) => ({ ...child, commits: comparison ? (comparison.byTask[child.taskId] ?? 0) : null })),
        comparison,
        pull: doc?.pull ?? null,
        otherPulls: (doc?.otherPulls ?? []).filter((pull) => pull.baseRef !== base.target),
        impediments,
        acceptances,
        approval: doc?.approval ? { by: doc.approval.by, at: iso(doc.approval.at) } : null,
        approvalLost: doc?.approvalLost ? { reason: doc.approvalLost, message: APPROVAL_LOSS_LABELS[doc.approvalLost] } : null,
        merge: doc?.merge ? { at: iso(doc.merge.at), sha: doc.merge.sha, via: doc.merge.via, url: doc.prUrl } : null,
        cleanup: doc ? await cleanupOf(doc, epic) : null,
        sharedWith: base.sharedWith,
        history: all.filter((item) => item.status === "delivered" && String(item._id) !== String(doc?._id)).map((item) => ({ prNumber: item.prNumber, prUrl: item.prUrl, at: iso(item.merge?.at ?? item.updatedAt) })),
        checkedAt: doc?.checkedAt ? iso(doc.checkedAt) : null,
        error: doc?.error ?? null,
    }
}

/** Entregue por aquela branch, mesmo depois de ela sair de cena. */
const carriedBy = (children: readonly PromotionChildDto[], ids: readonly string[]) => children.map((child): PromotionChildDto => (ids.includes(child.taskId) ? { ...child, situation: "included", reason: null } : child))

/** Repositórios com a branch já apagada (ou em limpeza): continuam na tela com o resultado. */
async function cleanedRepos(epicId: string, epic: IEpic, docs: readonly PromotionDoc[], shown: ReadonlySet<string>): Promise<RepoPromotionDto[]> {
    const latest = new Map<string, PromotionDoc>()
    for (const doc of docs) if (doc.cleanup && !shown.has(doc.projectId) && !latest.has(doc.projectId)) latest.set(doc.projectId, doc)
    if (!latest.size) return []
    const projects = new Map((await Project.find({ _id: { $in: [...latest.keys()] } }).select({ name: 1 }).lean()).map((project) => [String(project._id), project.name]))
    return Promise.all(
        [...latest.values()].map(async (doc) => {
            const integration = epic.integrations?.find((item) => item.id === doc.integrationId)
            const children = integration ? carriedBy((await loadChildren(epicId, integration, doc.target)).children, doc.children) : []
            const base = { projectId: doc.projectId, projectName: projects.get(doc.projectId) ?? doc.repo, repo: doc.repo, branch: doc.branch, target: doc.target, children, sharedWith: [] }
            return toDto(base, doc, docs.filter((item) => item.projectId === doc.projectId), epic)
        }),
    )
}

/** Tudo comprovado e concluído: falta só encerrar o épico, e quem faz isso é a pessoa. */
async function readyToConclude(epicId: string, epic: IEpic, repos: readonly RepoPromotionDto[]): Promise<boolean> {
    if (epic.status !== "active" || !repos.length || repos.some((repo) => repo.stage !== "delivered")) return false
    const tasks = await DevTask.find({ epicId }).select({ archived: 1 }).lean()
    const states = await loadNodeStates(tasks.map((task) => taskKey(String(task._id))))
    return tasks.every((task) => {
        const state = states.get(taskKey(String(task._id)))
        if (!state) return false
        const { concluded, cancelled, proof } = state
        const counted = countsInProgress({ concluded, cancelled, delivered: proof.delivered, archived: task.archived === true })
        return !counted || (concluded && (proof.delivered || proof.reason === "no_pr_possible"))
    })
}

export async function getEpicPromotions(epicId: string): Promise<EpicPromotionsDto> {
    const [{ epic, root }, contexts, docs] = await Promise.all([loadEpic(epicId), loadContexts(epicId), EpicPromotion.find({ epicId }).sort({ createdAt: -1 }).lean() as unknown as Promise<PromotionDoc[]>])
    const active = await Promise.all(contexts.map(async (context) => toDto({ ...context, branch: context.integration.branch }, await currentPromotion(context), docs.filter((doc) => doc.projectId === context.projectId), epic)))
    const repos = [...active, ...(await cleanedRepos(epicId, epic, docs, new Set(contexts.map((context) => context.projectId))))].sort((a, b) => a.projectName.localeCompare(b.projectName))
    return {
        epicId,
        epicCode: root.code,
        readOnly: epic.status === "archived" ? "O épico está arquivado." : isolationBlocker(),
        readyToConclude: await readyToConclude(epicId, epic, repos),
        repos,
    }
}
