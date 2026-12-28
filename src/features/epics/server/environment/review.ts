import { createHash } from "node:crypto"
import { DevTask } from "@/lib/db/models/DevTask"
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentDelivery } from "@/lib/db/models/EpicBranches"
import { TaskDelivery } from "@/lib/db/models/Epic"
import { runEnvHost } from "@/features/environments/server/settings"
import { toGithubDomainError } from "@/features/github/server/errors"
import { isEnvironmentBusy } from "../../branches/rules"
import type { PublishReviewDto, PublishReviewRepoDto } from "../../branches/types"
import { activeIntegration } from "../../integration/rules"
import { taskKey } from "../../keys"
import { loadActiveEpic } from "../children"
import { isolationBlocker } from "../integration/compatibility"
import { branchHead, containsCommit } from "../integration/github"
import { getEpicIntegrations, loadRepo } from "../integration/service"
import { fetchBranchCommand } from "./commands"
import { hostBlocker, hostContext, inspectIsolation, planOf } from "./host"

/** Revisão da publicação do ambiente de teste (OPE-290): fixa os commits e confere o isolamento, sem gravar nada. */

const NO_VARIABLES = { variables: [], databaseKeys: [], noDatabase: false, noProduction: false } as const

/** Entregas comprovadas no commit e as que ainda faltam. */
export async function deliveriesAt(epicId: string, projectId: string, repo: string, sha: string): Promise<{ deliveries: IEpicEnvironmentDelivery[]; pending: IEpicEnvironmentDelivery[] }> {
    const tasks = await DevTask.find({ epicId, projectId, archived: { $ne: true } }).select({ code: 1, title: 1, epicOrder: 1 }).lean()
    const facts = new Map((await TaskDelivery.find({ key: { $in: tasks.map((task) => taskKey(String(task._id))) } }).lean()).map((item) => [item.key, item]))
    const checked = await Promise.all(
        [...tasks].sort((a, b) => a.epicOrder - b.epicOrder).map(async (task) => {
            const taskId = String(task._id)
            const shas = (facts.get(taskKey(taskId))?.prs ?? []).flatMap((pr) => (pr.state === "merged" && pr.mergeSha && pr.repo.toLowerCase() === repo.toLowerCase() ? [pr.mergeSha] : []))
            const found = await Promise.all(shas.map((commit) => containsCommit(repo, commit, sha)))
            return { delivery: { taskId, code: task.code, title: task.title }, included: found.includes(true) }
        }),
    )
    return { deliveries: checked.filter((item) => item.included).map((item) => item.delivery), pending: checked.filter((item) => !item.included).map((item) => item.delivery) }
}

/** O que a confirmação precisa além do que a tela recebe. */
export interface ReviewedRepo extends PublishReviewRepoDto {
    env: IEpicEnvironment | null
}

async function reviewRepo(epicId: string, epicCode: string, projectId: string): Promise<ReviewedRepo | { projectId: string; projectName: string; reason: string }> {
    const { epic, projectName, repo } = await loadRepo(epicId, projectId)
    const integration = activeIntegration(epic.integrations, projectId)
    if (!integration) return { projectId, projectName, reason: "Sem branch do épico neste repositório" }
    const [sha, env, context, hostReason] = await Promise.all([branchHead(repo, integration.branch).catch(toGithubDomainError), EpicEnvironment.findOne({ epicId, projectId }).lean(), hostContext(projectId), hostBlocker()])
    const blockers = [hostReason, context.config.environment.previewHost ? null : "A central não tem o endereço da prévia configurado.", env && isEnvironmentBusy(env.status) ? "Há uma operação em andamento neste ambiente." : null].filter((item): item is string => Boolean(item))
    let sharedVariables: string[] = []
    if (!blockers.length) {
        const plan = planOf(context, epicCode, projectId, env?.port ?? context.ports.max, env)
        const fetched = await runEnvHost(fetchBranchCommand(plan.directory, integration.branch, sha), 120_000)
        if (fetched.exitCode !== 0) blockers.push("O servidor não conseguiu buscar a branch do épico no GitHub.")
        else {
            const report = await inspectIsolation({ ...NO_VARIABLES, variables: [], databaseKeys: [], ...(env ?? {}), projectId }, plan, context, sha)
            blockers.push(...report.blockers)
            sharedVariables = report.shared
        }
    }
    const { deliveries, pending } = await deliveriesAt(epicId, projectId, repo, sha).catch(toGithubDomainError)
    const current = env?.published && !env.offline ? { sha: env.published.sha, at: new Date(env.published.at).toISOString() } : null
    return { projectId, projectName, repo, branch: integration.branch, sha, current, deliveries, pending, blockers, sharedVariables, env }
}

/** Muda com qualquer coisa que a pessoa viu na revisão: commits, versão no ar, variáveis, impedimentos e avisos. */
const tokenOf = (epicId: string, repos: readonly ReviewedRepo[]) =>
    createHash("sha256")
        .update(JSON.stringify([epicId, repos.map((item) => [item.projectId, item.repo, item.branch, item.sha, item.current?.sha ?? null, item.env?.variablesRevision ?? null, item.blockers, item.sharedVariables])]))
        .digest("hex")
        .slice(0, 32)

export async function reviewEnvironments(epicId: string, projectIds: readonly string[]): Promise<{ code: string; token: string; repos: ReviewedRepo[]; excluded: PublishReviewDto["excluded"] }> {
    const { root } = await loadActiveEpic(epicId)
    const chosen = [...new Set(projectIds)].sort()
    const reviewed = await Promise.all(chosen.map((projectId) => reviewRepo(epicId, root.code, projectId)))
    const locked = isolationBlocker()
    const repos = reviewed.filter((item): item is ReviewedRepo => "sha" in item).map((item) => (locked ? { ...item, blockers: [locked, ...item.blockers] } : item))
    const others = (await getEpicIntegrations(epicId)).repos.filter((repo) => !chosen.includes(repo.projectId))
    const excluded = [
        ...reviewed.filter((item): item is { projectId: string; projectName: string; reason: string } => "reason" in item),
        ...others.map(({ projectId, projectName, integration }) => ({ projectId, projectName, reason: integration ? "Não selecionado" : "Sem branch do épico neste repositório" })),
    ]
    return { code: root.code, token: tokenOf(epicId, repos), repos, excluded }
}

export async function reviewPublish(epicId: string, projectIds: readonly string[]): Promise<PublishReviewDto> {
    const { token, repos, excluded } = await reviewEnvironments(epicId, projectIds)
    return { token, excluded, repos: repos.map(({ env: _env, ...repo }) => repo) }
}
